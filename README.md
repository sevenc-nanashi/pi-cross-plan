# Pi Cross Plan

A Pi extension for planning with a stronger model, reviewing the plan, and implementing it in the same conversation with your original, cheaper model and thinking level. Requires Pi 1.8.0 or later.

## Setup

Load it temporarily for a session or install from a local checkout:

```bash
# Temporary load
pi -e ./index.ts

# Install local checkout
pi install .
```

After loading the extension, run `/plan model` to configure your planning model:

- It offers Pi's scoped models when configured, or your available models otherwise.
- Next, it prompts for the model's supported reasoning levels (if only one level is supported, such as `off`, it is selected automatically).
- Your choice is saved to `~/.pi/agent/cross-plan.json` (or `cross-plan.json` in your `--agent-dir`). Pressing `Esc` cancels without saving.
- Running `/plan model` while already in plan mode applies the new planning model and reasoning level immediately without changing the remembered implementation model.

Optionally, you can create or edit `~/.pi/agent/cross-plan.json` (or `cross-plan.json` in your `--agent-dir`) manually:

```json
{
  "provider": "openai-codex",
  "model": "gpt-6.2-sol",
  "thinkingLevel": "high",
  "shortcut": "f8"
}
```

- `provider` and `model`: A configured provider and model from `pi --list-models`.
- `thinkingLevel`: One of `"off"`, `"minimal"`, `"low"`, `"medium"`, `"high"`, `"xhigh"`, or `"max"`. Pi clamps this to what the planner model supports.
- `shortcut` (optional): A Pi key such as `"f8"`. It replaces `Ctrl+Alt+P`; omit it to keep the default. Run `/reload` after editing. `/plan model` preserves this setting.

Before entering plan mode, select the implementation model and thinking level you want to use in Pi. The extension saves them on entry and restores them when implementation starts or when you toggle plan mode off.

## Usage

1. Start planning:
   - Run `/plan <request>` to switch to the planner model and immediately submit your prompt.
   - Run `/plan` (without arguments) or press the configured shortcut (default: `Ctrl+Alt+P`) to toggle plan mode without sending a prompt.
2. Review the plan:
   - When the planner finishes planning, Pi opens an **Implement plan?** prompt.
   - **Yes**: Restores your previous model and thinking level and starts implementing the plan in the same conversation.
   - **No** or **Esc**: Keeps you in plan mode so you can send feedback or request revisions.
   - To exit without implementing, toggle plan mode off with `/plan` or the same shortcut.

## Behavior and Limitations

- **Plan template**: Plan mode injects instructions adapted from [Codex's conversational plan template](https://github.com/openai/codex/blob/main/codex-rs/collaboration-mode-templates/templates/plan.md) and watches completed assistant responses for `<proposed_plan>...</proposed_plan>`.
- **Tools and safety**: The planner retains unrestricted access to its normal tools, including the shell and any existing `ask_user` tool. The instructions tell it to explore first and allow non-mutating checks (dry runs, tests, and builds that do not modify tracked files) while forbidding project edits or carrying out the plan. This is enforced by prompt instructions only—not a sandbox or a technical write block.
- **Session state**: Plan mode state is held in memory and does not persist across reloads or session switches; the plan text itself remains in the conversation history.

## License

This extension is licensed under the [MIT License](LICENSE).
