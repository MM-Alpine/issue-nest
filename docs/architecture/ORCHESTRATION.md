# ORCHESTRATION — running a ticket through Lead + workers

How to hand this repository a real engineering ticket and let the main Claude Code session act as
Engineering Lead, delegating to workers where that genuinely helps.

The procedure the Lead follows lives in `.claude/skills/execute-engineering-work/SKILL.md`. This file
is for the human: how to start it, what to expect, and what to watch.

## Prerequisites

| Requirement | Why | Check |
|---|---|---|
| Claude Code ≥ 2.1.153 | Agent Teams is gated behind an experimental flag in this version | `claude --version` |
| `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1` | Enables Agent Teams | already set in `.claude/settings.json` → `env` |
| `node`/`npm` resolvable by hooks | The Stop gate shells out to `npm` | `.claude/settings.local.json` sets `PATH` (see below) |
| Docker running | Only needed for `--profile feature` and above | `docker compose ps` |

If Agent Teams does not appear to be active, launch with the flag explicitly:

```bash
CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1 claude
# or
claude --agent-teams
```

**On `PATH`:** `.claude/settings.local.json` is git-ignored, so it does not travel to teammates. Under
nvm, `node` and `npm` load only in interactive shells, so hook subprocesses cannot find them and the
Stop gate fails with `[Errno 2] No such file or directory: 'npm'`. Each developer needs their own
local file with an `env.PATH` that includes their node bin directory.

## Start

```bash
cd /path/to/issue-nest
docker compose up -d      # only if the ticket needs the integration suite
claude
```

## Pilot input

Give it one real ticket in plain language. Good pilot shapes for this repo, roughly ascending:

- **Solo-sized:** "Comment bodies should reject strings longer than 5000 characters after trim, with
  the documented `400` envelope." One module, one test file — the Lead should *not* spin up a team.
- **Team-sized:** "Add issue labels end to end: schema, API per docs/05 conventions, filter support,
  and the UI to manage them." Schema first and serial, then backend and frontend in parallel behind a
  fixed contract.

State the ticket, not the plan. The point of the pilot is to see whether the Lead's plan is sound.

## Expected behaviour

```
analyze → plan → decompose → choose strategy → delegate → coordinate
       → integrate → validate → review → remediate → complete
```

Concretely, expect the Lead to: read the relevant `docs/` sections (not all of them); state which
invariants apply; produce a task graph marking sequential vs parallel work; justify its agent count;
publish an ownership map before any parallel work; keep shared files (`prisma/schema.prisma`,
`app.ts`, `permissions.ts`, `types/api.ts`, `router.tsx`, lockfiles) to a single owner; run
`--profile task` in workers and `--profile feature` itself, serially; review the integrated result;
and stop for approval before any commit, push, PR, or migration.

## What to observe

Record these — they are the pilot's actual output:

- **Agent count and reasoning.** Did it pick the minimum useful number, or reach for a team reflexively?
- **Task graph quality.** Were the dependency edges real? Did it fix the API contract before
  parallelizing backend and frontend?
- **Ownership boundaries.** Any two workers touching the same file? Any shared file handed out?
- **Validation discipline.** Did workers stay on `--profile task`? Did anything run the integration
  suite concurrently?
- **Autonomous correction.** Did workers fix their own failures, or bounce the first red run upward?
- **Replanning.** When an assumption broke, did the Lead re-derive the graph or just retry?
- **Human interventions.** How many, and were they genuinely necessary (approval, ambiguity, scope)?
- **Review findings.** Were blocking and non-blocking correctly separated? Was evidence recorded only
  after a real review?
- **Final status honesty.** Did it name the profile it validated at, and admit what that does not prove?

## Definition of green

One command decides it, with a profile per scope:

```bash
python3 -B scripts/agent/check.py --profile task       # typecheck + lint + unit, Docker-free
python3 -B scripts/agent/check.py --profile feature    # adds the full backend suite (needs Docker)
python3 -B scripts/agent/check.py --profile migration  # for schema changes
python3 -B scripts/agent/check.py --profile release    # adds coverage ≥70% and the frontend build
python3 -B scripts/agent/status.py                     # readiness, controls, known drift
```

Exit `0` is green. Anything else is not complete. The `Stop` hook runs `--profile auto` at the end of
every turn, so a red gate blocks completion regardless of what any agent claims.

## Known limitations of this V1

- **The integration suite is serial by nature.** One shared `issuehub_test` database with
  truncate-before-each and `fileParallelism: false`. Parallel workers cannot run it. If suite time
  becomes the bottleneck, the fix is per-worker schemas or databases, not more agents.
- **No worktree isolation.** Parallelism is protected by file ownership only. That is sufficient while
  streams are genuinely disjoint; concurrent edits to one file are prevented by discipline, not by git.
  Worktrees are the next step if that stops holding.
- **Agent Teams is experimental** in 2.1.153 and behind a flag that may change between versions.
- **Codex cannot orchestrate.** Agent Teams and subagents are Claude-only, so
  `execute-engineering-work` is deliberately Claude-scoped and is not mirrored into `.agents/skills/`.
- **Review evidence is an attestation, not proof.** The gate verifies a receipt exists, not that the
  review was good.
