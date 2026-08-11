<!-- ac-start-project:v5-managed:start -->
@AGENTS.md

## Claude Code project integration

- Project-scoped rules live in `.claude/rules/`.
- Project skills live in `.claude/skills/`.
- `.claude/settings.json` wires deterministic safety/completion hooks to `scripts/agent/`.
- Run `/hooks` and `/status` in a fresh Claude Code session to verify project configuration is actually loaded.
<!-- ac-start-project:v5-managed:end -->
