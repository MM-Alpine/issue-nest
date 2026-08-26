# ENFORCEMENT — how each rule is (and is not) enforced

Honest map of what actually stops a mistake vs. what only advises. Do **not** describe an advisory
check as if it blocks, and do not treat the local hooks as a security boundary — they are
deterministic speed-bumps layered over Claude Code's and Codex's permission models.

Legend: **Preventive** = blocks before the effect · **Detective** = catches after · **Advisory** =
warns/guides only.

> The **Stop gate runs the `task` profile** by default: backend typecheck + lint + unit tests and
> frontend typecheck + lint. It is Docker-free, so it never fails merely because the Postgres
> container is down and it does not fight a test-first "red" phase in the integration suite. The
> **integration suite** runs at `--profile feature`, and **coverage + the frontend build** at
> `--profile release`. So "the Stop gate is green" means *it compiles, lints and the pure-logic unit
> tests pass* — not *the integration tests pass*. Do not overclaim.

## The control surface

| Control | Where | What it does |
|---|---|---|
| Pre-action safety gate | `scripts/agent/guard.py` via Claude `PreToolUse` and Codex `PreToolUse` | Classifies a command or file mutation against `agent-policy.json` and returns allow / ask / deny |
| Completion gate | `scripts/agent/check.py` via Claude/Codex `Stop` | Runs the profile's required checks, plus source-drift, control-integrity, secret-hygiene, dependency-policy, review-evidence and release-criteria checks |
| Profile selection | `scripts/agent/agent.py` via `UserPromptSubmit` | Escalates the completion profile when the prompt clearly describes feature/migration/full-project delivery |
| Native permissions | `.claude/settings.json` `permissions.deny` / `permissions.ask` | The real boundary: hard-denies secret reads, force-push, pushes to `main`/`master`/`develop`, `prisma db push`, package publish and Railway deploys; prompts for commit/push/PR, migrations, seeds, `docker compose down` and installs |
| Local pre-push hook | `.git/hooks/pre-push` (untracked, local only) | Blocks a push to a protected branch; runs the `task` profile **only when `npm` is resolvable on `PATH`**, otherwise it warns on stderr and allows the push. It is a speed bump, not a boundary — `git push --no-verify` skips it entirely (which is why `--no-verify` is denied natively) |
| Shared enforcement | `.github/workflows/ci.yml` | On PRs to `master`/`main`/`develop`: applies committed migrations, then typecheck, lint and tests with coverage; frontend typecheck and build |
| Status report | `scripts/agent/status.py` | Prints readiness, control state, review capability and known drift |

## Rule-by-rule

| Rule (INVARIANTS.md) | Docs | Agent instruction | Pre-action guard | Stop gate | Test suite | CI | Type |
|---|---|---|---|---|---|---|---|
| Server-side authz / `404`-not-`403` / field perms / assignee-member | ✅ | ✅ rule `backend-authorization` | ❌ | via tests at `feature`+ | ✅ (mandatory list) | ✅* | **Detective** (tests) |
| No `passwordHash` leak | ✅ | ✅ | ❌ | via tests at `feature`+ | ✅ (asserted) | ✅* | **Detective** |
| Zod at boundaries / error envelope | ✅ | ✅ rule `backend-api-contract` | ❌ | typecheck + tests | ✅ | ✅* | **Detective** |
| Committed migrations only / never `db push` | ✅ | ✅ rule `backend-persistence` | ✅ `deny` + guard classification | — | migration smoke test | ✅* | **Preventive + Detective** |
| Migration run requires approval | ✅ | ✅ skill `schema-change` | ✅ **native** `ask` on `*prisma migrate*` — `guard.py` classifies only `migrate reset`, not `deploy`/`dev` | — | — | — | **Preventive** (prompt) |
| Enum declaration order → semantic sort | ✅ | ✅ | ❌ | — | ✅ (value order asserted) | ✅* | **Detective** |
| Test DB never = dev DB | ✅ | ✅ rule `backend-testing` | ❌ | — | `vitest.config.ts` pins `TEST_DATABASE_URL` | ✅* | **Config + Detective** |
| Dependency allowlist / rejected packages / pinned majors | ✅ | ✅ | ✅ `ask` on installs | ✅ `dependency_policy` | — | ❌ | **Preventive + Detective** |
| Secret files never read or committed | ✅ | ✅ | ✅ `deny` (Read) + guard | ✅ `secret_hygiene` (tracked secrets fail) | — | ❌ | **Preventive + Detective** |
| Push to `main`/`master`/`develop`, force-push, history rewrite | — | ✅ | ✅ `deny` | — | — | — | **Preventive** (+ local pre-push hook) |
| Production deploy / package publish | — | ✅ | ✅ `deny` | — | — | — | **Preventive** |
| Harness/control files not silently edited | — | ✅ | ✅ `harness_change` → ask | ✅ `control_integrity` (managed-file hashes) | — | — | **Preventive + Detective** |
| Authoritative docs changed without reconciliation | ✅ | ✅ | ❌ | ✅ `source_drift` (source hashes) | — | — | **Detective** |
| Code review / security review performed | ✅ | ✅ | ❌ | ✅ blocks `feature`+ until evidence recorded | — | ❌ | **Preventive** (evidence receipt) |
| Coverage ≥70% lines | ✅ | ✅ | ❌ | ✅ at `--profile release` | ✅ `coverage.thresholds.lines: 70` fails `test:coverage` itself | ✅* | **Detective** |
| Scope discipline (no invented scope) | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | **Advisory** (docs + review) |
| **#19** Notification recipients are current members (enqueue **and** send) | ✅ | ⚠️ docs only † | ❌ | via tests at `feature`+ | ⚠️ split ‡ | ✅* | **Detective** (tests) |
| **#20** No token/credential in an email link | ✅ | ⚠️ docs only † | ❌ | unit tests at `task` | ✅ `[U]` asserts no token, credential or query string, and that the link derives from `APP_BASE_URL` | ✅* | **Detective** + construction |
| **#21** Email content whitelist, HTML-escaped, subject single-lined | ✅ | ⚠️ docs only † | ❌ | typecheck + unit tests at `task` | ✅ `[U]` hostile-input cases for title / project name / recipient name / subject / text body | ✅* | **Detective** + typecheck |
| **#22** Outbox row in the same transaction as its domain change | ✅ | ⚠️ docs only † | ❌ | typecheck only | ⚠️ integration `[I]` | ✅* | **Advisory + Detective** — the `enqueue*` signatures require a `Db` handle, which does **not** prove the caller passed a transaction client rather than the singleton |
| **#23** The notification path is never an authorization mechanism | ✅ | ⚠️ docs only † | ❌ | ❌ | ⚠️ indirect (via #19/#20) | ❌ | **Advisory** (docs + review) |
| No real email sent locally or in tests | ✅ | ✅ (docs 02 §17.5) | ❌ | unit tests at `task` | ✅ `[U]` both providers resolve without a network call, and the provider module imports nothing but local modules | ✅* | **Preventive by construction + Detective** — the only two shipped providers have no transport at all |

`*` CI enforces these only if branch protection makes the workflow a **required** merge check. That
is configured on the Git host and **cannot be verified from this repository** — do not assume it.

`†` The notification invariants are recorded in `docs/architecture/INVARIANTS.md` #19–#23 and in
docs 01 §6.1 / 02 §17 / 05 §1.8, but **no `.claude/rules/*.md` file mentions them yet**, so a fresh
agent gets them from the docs rather than from an always-loaded rule. Until `backend-authorization`
and `backend-persistence` are extended, treat the agent-instruction column here as docs-only.

`‡` Recipient *selection* logic (reporter + assignee minus actor, dedupe, stable order) is covered by
Docker-free unit tests that run at `--profile task`. The membership filter at enqueue time and the
pre-send re-check that produces `CANCELLED` are database behaviour and can only be proven by
integration tests at `--profile feature` — the required lines are the **Notifications** block of
docs/06 §2.

## What this means for an agent

- The **real boundary** for destructive, secret and remote actions is the permission model in
  `.claude/settings.json` (`deny` + `ask`, with `defaultMode: default` prompting) plus human review
  at merge — **not** the guard's regexes. The guard adds deterministic classification and refuses
  unknown-environment destructive work, but command classification is bypassable by unusual shell
  shapes (path-qualified binaries, variable indirection, `bash -c`, …).
- **Codex asymmetry:** Codex has no native equivalent of Claude's `permissions.ask`, so a
  `HUMAN_APPROVAL_REQUIRED` action **fails closed** (denied) in a Codex session. Retrying the same
  action stays denied — use a separately approved path rather than trying to talk past the gate.
- The **real guarantee** for the business and security invariants is the **test suite** — detective,
  after the edit — which is why the docs/06 §2 mandatory checklist is not optional. Those tests only
  run at `--profile feature` or higher, and they need Docker.
- **Review capability is instruction-plus-receipt:** `check.py` blocks `feature`, `migration` and
  `release` completion until grounded review evidence exists, recorded with
  `python3 -B scripts/agent/agent.py review-evidence --record <name> --evidence "<what was reviewed>"`.
  A receipt is an attestation that a review happened, **not** proof it was any good — and fabricating
  one is a serious violation.
- **Scope and architecture invariants are advisory** — enforced by the docs plus your own review, not
  by a hook. Respect docs/01 §6, the one approved expansion in §6.1, and docs/06 §4 deliberately.
- **Email notifications are contained by construction, not by a gate.** The two shipped providers
  (`console`, `noop`) have no transport, so a local run or a test genuinely cannot send mail — that is
  stronger than any hook. Everything *else* about notifications (who is a recipient, what the payload
  may carry, whether the row shares its transaction) is detective at best: adding a real provider, or
  widening a payload, removes the structural guarantee and puts the whole burden on tests and review.
- **Runtime caveat:** hook *files* are present and the scripts execute, but whether Claude Code and
  Codex actually load and trust them must be confirmed in a live session (`/hooks`, `/status`). Do
  not report the hooks as verified until you have seen them fire.

## Known bypasses (verified, not theoretical)

A security review of this control surface on 2026-08-11 confirmed the following by executing
`scripts/agent/guard.py` directly. These are **documented limits, not secrets** — an agent that
discovers them must treat them as out of bounds, not as permission.

**Both preventive layers match raw command text.** `.claude/settings.json` uses literal globs and
`guard.py::classify_command` uses whitespace-anchored regexes, so inserting empty quotes executes an
identical command while defeating both matchers at once. Verified: `npx prisma "db" "push"` and
`npm "publish"` are classified `allow` by the guard, although the unquoted forms are `deny`.

**`guard.py` does not classify these at all** (verified `allow`): `prisma migrate deploy` and
`migrate dev` (only `reset` is matched, so the fail-closed environment-target check never runs),
`npm run db:migrate:deploy`, `psql … DELETE FROM …`, `npx tsx prisma/seed.ts`, any `railway`
subcommand, `gh secret set`, `gh workflow run`, and `printenv | curl -d<glued>`. It also never
inspects a push's **destination ref** — it distinguishes only force from non-force, so
`git push origin HEAD:main` reaches the guard as an ordinary `git_remote_write` (`ask`).

**What actually contains this today, in order of strength:**

1. **No `allow` list plus `defaultMode: default`** — Claude Code prompts for essentially every Bash
   command, so an unclassified command is not silent: you see the literal text before it runs. This
   is the single most important mitigation. **Adding a broad `allow` entry, or running in
   accept-edits/bypass mode, removes it and makes every gap above exploitable in silence.**
2. **The native `deny` list** — extended after that review to cover refspec and flag forms of
   protected-branch pushes, `--no-verify` anywhere, deletion of `.git/hooks/*`, all `railway`
   subcommands, `gh pr merge`, `gh secret set/delete`, `gh workflow run`, and `gh api … DELETE`.
   Still text-matching, so still quote-splittable.
3. **The pre-push hook** — the only refspec-proof protected-branch check, because it reads git's own
   resolved `remote_ref` rather than the typed command. Its weakness is removability, now denied above.
4. **Human review at merge, and CI.**

Closing the text-matching class of bypass properly requires argv tokenization (`shlex.split`) inside
`guard.py`. That file is generated and hash-managed by `ac-start-project`, so it is fixed upstream in
the skill, not patched here — editing it in place would fail `check.py`'s `control_integrity`.

## Do not overclaim

When you report, say exactly what ran and what it proves. A green `task` profile proves lint, types
and the pure-logic unit tests for the code that exists. It does **not** prove the integration suite
(`--profile feature`), coverage or the production build (`--profile release`), that migrations are
safe on a clean database (`docker compose down -v` + `migrate deploy` + suite), that the UI works
(manual pass or CI), or that a rule with no test is upheld.
