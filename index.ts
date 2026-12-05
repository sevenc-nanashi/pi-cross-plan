import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import {
  type ExtensionAPI,
  type ExtensionContext,
  getAgentDir,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { Value } from "typebox/value";

type Shortcut = Parameters<ExtensionAPI["registerShortcut"]>[0];
const shortcutSchema = Type.Optional(
  Type.Unsafe<Shortcut>(
    Type.String({
      pattern: String.raw`^(?!.*\b(ctrl|alt|shift|super)\+.*\b\1\+)(?:(?:ctrl|alt|shift|super)\+){0,4}(?:[a-z0-9\x21\x23-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]|esc(?:ape)?|enter|return|tab|space|backspace|delete|insert|clear|home|end|pageUp|pageDown|up|down|left|right|f(?:[1-9]|1[0-2]))$`,
    }),
  ),
);
const shortcutConfigSchema = Type.Object({ shortcut: shortcutSchema });
const configSchema = Type.Object(
  {
    provider: Type.String({ minLength: 1 }),
    model: Type.String({ minLength: 1 }),
    thinkingLevel: Type.Union([
      Type.Literal("off"),
      Type.Literal("minimal"),
      Type.Literal("low"),
      Type.Literal("medium"),
      Type.Literal("high"),
      Type.Literal("xhigh"),
      Type.Literal("max"),
    ]),
    ...shortcutConfigSchema.properties,
  },
  { additionalProperties: false },
);

function readShortcut(path: string): Shortcut | undefined {
  if (!existsSync(path)) return;
  const config: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!Value.Check(shortcutConfigSchema, config)) {
    throw new Error("Expected a Pi key such as f8 or ctrl+alt+p in shortcut.");
  }
  return config.shortcut;
}

// Adapted from Codex's conversational Plan Mode template.
const planInstructions = `# Plan Mode

You are in Plan Mode until the host removes these instructions. Treat requests to implement as requests to plan the implementation, not to perform it.

Explore before asking. Use tools and commands to inspect the environment, run static analysis, and check feasibility. Dry runs, tests, and builds are allowed if they do not change tracked files; incidental caches and build artifacts are fine. Do not edit project files, run rewriting formatters, apply patches or migrations, or make side effects that carry out the plan. If unsure whether a command mutates tracked files, inspect it or choose a non-mutating alternative.

Resolve discoverable facts through exploration. Ask only about decisions or unknowns that materially affect the plan. Prefer the existing ask_user tool when available; otherwise ask in plain text.

When the plan is complete enough to implement without further decisions, emit exactly one Markdown plan wrapped in <proposed_plan> and </proposed_plan> on their own lines. Include the intended changes, verification steps, and any important assumptions. For revisions, write a complete replacement plan. Do not emit a plan block for questions, drafts, or refusals. Do not ask for implementation approval yourself.`;
const proposedPlan = /^<proposed_plan>\r?\n([\s\S]*?)^<\/proposed_plan>\r?$/m;

export default function crossPlan(pi: ExtensionAPI) {
  type Model = NonNullable<ExtensionContext["model"]>;
  type ThinkingLevel = ReturnType<ExtensionAPI["getThinkingLevel"]>;
  const path = join(getAgentDir(), "cross-plan.json");
  let implementation: { model: Model; thinkingLevel: ThinkingLevel } | undefined;
  let planReady = false;
  let transitioning = false;

  async function switchModel(model: Model, thinkingLevel: ThinkingLevel) {
    if (!(await pi.setModel(model))) {
      throw new Error(`No credentials for ${model.provider}/${model.id}`);
    }
    pi.setThinkingLevel(thinkingLevel);
  }

  async function leavePlanMode(ctx: ExtensionContext) {
    if (!implementation) return;
    await switchModel(implementation.model, implementation.thinkingLevel);
    implementation = undefined;
    ctx.ui.setStatus("cross-plan", undefined);
  }

  async function choosePlanner(ctx: ExtensionContext) {
    const models = new Map(
      (ctx.scopedModels.length > 0
        ? ctx.scopedModels.map(({ model }) => model)
        : ctx.modelRegistry.getAvailable()
      ).map((model) => [`${model.provider}/${model.id}`, model]),
    );
    if (models.size === 0) throw new Error("No models available. Run /login first.");

    const choice = await ctx.ui.select("Planning model", [...models.keys()].sort());
    if (choice === undefined) return;
    const model = models.get(choice);
    if (!model) throw new Error(`Unknown model: ${choice}`);

    const levels = getSupportedThinkingLevels(model);
    const level =
      levels.length === 1 ? levels[0] : await ctx.ui.select("Planning reasoning effort", levels);
    if (level === undefined) return;
    const thinkingLevel = levels.find((supported) => supported === level);
    if (!thinkingLevel) throw new Error(`Unsupported reasoning effort: ${level}`);

    const config = {
      provider: model.provider,
      model: model.id,
      thinkingLevel,
      shortcut: readShortcut(path),
    };
    const tempPath = `${path}.${randomUUID()}.tmp`;
    writeFileSync(tempPath, `${JSON.stringify(config, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    try {
      if (implementation) await switchModel(model, thinkingLevel);
      renameSync(tempPath, path);
    } finally {
      rmSync(tempPath, { force: true });
    }
    ctx.ui.notify(`Planning model saved: ${choice} (${thinkingLevel})`, "info");
  }

  async function handlePlan(ctx: ExtensionContext, prompt = "") {
    if (!ctx.hasUI) {
      ctx.ui.notify("Cross Plan requires an interactive session.", "error");
      return;
    }
    if (transitioning || !ctx.isIdle()) {
      ctx.ui.notify("Wait for the current turn to finish.", "warning");
      return;
    }

    transitioning = true;
    try {
      if (prompt === "model") {
        await choosePlanner(ctx);
        return;
      }
      if (implementation && !prompt) {
        await leavePlanMode(ctx);
        return;
      }
      if (!implementation) {
        const model = ctx.model;
        if (!model) throw new Error("Select an implementation model first.");
        const previous = { model, thinkingLevel: pi.getThinkingLevel() };
        if (!existsSync(path)) throw new Error("Run /plan model to choose a planning model.");
        const config: unknown = JSON.parse(readFileSync(path, "utf8"));
        if (!Value.Check(configSchema, config)) {
          throw new Error(
            `Invalid ${path}: expected provider, model, thinkingLevel, and optional shortcut.`,
          );
        }
        const planner = ctx.modelRegistry.find(config.provider, config.model);
        if (!planner) throw new Error(`Model not found: ${config.provider}/${config.model}`);
        await switchModel(planner, config.thinkingLevel);
        implementation = previous;
        ctx.ui.setStatus("cross-plan", "Plan mode");
      }
    } catch (error) {
      ctx.ui.notify(
        `Cross Plan: ${error instanceof Error ? error.message : String(error)}`,
        "error",
      );
      return;
    } finally {
      transitioning = false;
    }

    if (prompt) pi.sendUserMessage(prompt);
  }

  pi.registerCommand("plan", {
    description: "Create Plan or set the planning model with /plan model",
    getArgumentCompletions: (prefix) =>
      "model".startsWith(prefix) ? [{ value: "model", label: "model" }] : null,
    handler: (args, ctx) => handlePlan(ctx, args.trim()),
  });
  try {
    const shortcut = readShortcut(path);
    pi.registerShortcut(shortcut === undefined ? "ctrl+alt+p" : shortcut, {
      description: "Create Plan (toggle plan mode)",
      handler: (ctx) => handlePlan(ctx),
    });
  } catch (error) {
    pi.on("session_start", (_event, ctx) => {
      ctx.ui.notify(`Cross Plan shortcut (${path}): ${String(error)}`, "error");
    });
  }

  pi.on("input", (_event, ctx) => {
    if (!transitioning) return;
    ctx.ui.notify("Finish the plan mode action before sending a prompt.", "warning");
    return { action: "handled" };
  });

  pi.on("context_with_system", (event) => {
    if (!implementation) return;
    const [head, ...rest] = event.messages;
    if (head?.role !== "system") throw new Error("Missing system message");
    return {
      messages: [
        { ...head, sections: { ...head.sections, "cross-plan": planInstructions } },
        ...rest,
      ],
    };
  });

  pi.on("agent_start", () => {
    planReady = false;
  });
  pi.on("turn_end", (event) => {
    if (!implementation) return;
    const { message } = event;
    planReady = false;
    if (message.role !== "assistant" || message.stopReason !== "stop") return;
    const text = message.content
      .flatMap((block) => (block.type === "text" ? [block.text] : []))
      .join("\n");
    planReady = Boolean(proposedPlan.exec(text)?.[1]?.trim());
  });
  pi.on("agent_settled", async (event, ctx) => {
    if (!implementation || !planReady || event.aborted) return;
    planReady = false;
    transitioning = true;
    try {
      const choice = await ctx.ui.select("Implement plan?", ["No", "Yes"], {
        blockedKind: "permission",
      });
      if (choice !== "Yes") return;
      await leavePlanMode(ctx);
    } catch (error) {
      ctx.ui.notify(
        `Cross Plan: ${error instanceof Error ? error.message : String(error)}`,
        "error",
      );
      return;
    } finally {
      transitioning = false;
    }
    pi.sendUserMessage("Implement the plan from your preceding response.");
  });

  pi.on("session_shutdown", async (_event, ctx) => {
    await leavePlanMode(ctx);
  });
}
