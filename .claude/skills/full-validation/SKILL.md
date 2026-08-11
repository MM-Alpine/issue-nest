---
name: full-validation
description: "Run the complete Definition of Green for both applications before a commit or pull request, and report exactly what ran."
---

<!-- ac-start-project:v5-managed -->
# full-validation

Run the complete Definition of Green for both applications before a commit or pull request, and report exactly what ran.

## Prerequisite gate

Run `python3 -B scripts/agent/agent.py procedure-ready --name full-validation` before executing this workflow. If it returns `NOT_READY`, stop; do not invent missing paths, services, commands, or approvals.

## Procedure

The fast, Docker-free loop is `python3 -B scripts/agent/check.py --profile task` (backend typecheck + lint + unit tests, frontend typecheck + lint). Run it constantly.

Before a commit or PR, run the full gate:

1. Ensure Postgres is up: `docker compose ps` — the integration suite needs it. If it is not running, say so rather than reporting a green suite you did not run.
2. `python3 -B scripts/agent/check.py --profile feature` — adds the full backend `npm test` (unit + integration against `issuehub_test`).
3. For a schema change use `--profile migration`; for full-project/release work use `--profile release`, which additionally runs backend coverage (>=70% lines required) and the frontend production build.
4. Fix the root cause of any failure. Never delete or skip a test, lower a threshold, relax a schema or edit the gate to reach green.

When you report, state which profile ran and what it proves. A green `task` profile proves the code compiles and lints and the pure-logic unit tests pass — it does **not** prove the integration suite, the migrations or the UI.

## Completion

Run the applicable completion gate after the procedure (`--profile auto` unless this procedure explicitly requires a stronger profile). High-impact actions remain subject to `PreToolUse` approval/deny policy at the actual tool call.
