<!-- ac-start-project:v5-managed:start -->
@AGENTS.md

## Claude Code project integration

- Project-scoped rules live in `.claude/rules/`.
- Project skills live in `.claude/skills/`.
- `.claude/settings.json` wires deterministic safety/completion hooks to `scripts/agent/`.
- Run `/hooks` and `/status` in a fresh Claude Code session to verify project configuration is actually loaded.
<!-- ac-start-project:v5-managed:end -->

## Delivering a ticket

Given a real requirement ("implement JIRA-142 end to end"), act as **Engineering Lead** and follow
the `execute-engineering-work` skill: understand the requirement against `docs/`, decompose it, pick
the cheapest execution strategy (solo / subagents / Agent Team), assign disjoint file ownership,
coordinate, integrate, validate, review, remediate, and finish only when the Definition of Done in
`AGENTS.md` holds. You own the outcome; a worker finishing is not the feature being done.

Two constraints that override any plan: the backend integration suite shares one test database and
is **not** concurrency-safe, so only one `--profile feature` or higher runs at a time and workers
validate with `--profile task`; and this project defines no agents of its own, so reuse the built-in
`code-reviewer` / `security-reviewer` / `typescript-reviewer` / `database-reviewer` rather than adding
`.claude/agents/` copies that would shadow them.
