<!-- ac-start-project:v5-managed:start -->
# issue-nest

**Purpose:** IssueHub — a lightweight multi-project bug tracker (Express 5 + Prisma 6 + PostgreSQL 16 API and a React 19 + Vite SPA), built as a second-round interview assignment where correctness, server-side permissions proven by tests, committed migrations, and reviewer-runnable documentation are the success measures.
**Repository lifecycle:** `IMPLEMENTED`

## Sources of truth

- `docs/01-project-requirements.md` — Product requirements: goals, roles, MVP in/out of scope, the §6.1 approved email-notification scope expansion…; intent=AUTHORITATIVE, reality=INFORMATIVE, currentness=PARTIALLY_STALE
- `docs/02-technical-requirements.md` — Stack with version targets, architecture and layer rules, auth/authz, validation, error model, CORS, testing…; intent=AUTHORITATIVE, reality=SUPPORTING, currentness=PARTIALLY_STALE
- `docs/03-ui-ux-design.md` — UI/UX specification: design principles, visual language, status/priority indicators, navigation, page wireframes…; intent=AUTHORITATIVE, reality=INFORMATIVE, currentness=PARTIALLY_STALE
- `docs/04-application-flow.md` — End-to-end flow specifications for all 17 user journeys, including documented issue-list query semantics, defaults…; intent=AUTHORITATIVE, reality=SUPPORTING, currentness=PARTIALLY_STALE
- `docs/05-backend-schema-api.md` — The authoritative data model and REST API contract: Prisma schema including NotificationOutbox (§1.8), keys/indexes…; intent=AUTHORITATIVE, reality=AUTHORITATIVE, currentness=CURRENT
- `docs/06-implementation-plan.md` — Phase plan, the mandatory test checklist (§2), delivery tiers, cut order, assignment traceability, ambiguity resolutions; intent=AUTHORITATIVE, reality=INFORMATIVE, currentness=PARTIALLY_STALE
- `docs/architecture/INVARIANTS.md` — The distilled non-negotiable rules of the codebase across security/authorization, validation/errors, data/migrations…; intent=AUTHORITATIVE, reality=SUPPORTING, currentness=CURRENT
- `docs/architecture/ENFORCEMENT.md` — Honest map of which invariants are preventively blocked, detected by tests, or advisory only; intent=AUTHORITATIVE, reality=INFORMATIVE, currentness=CURRENT
- `README.md` — Reviewer entry point: quick start, environment table, per-app scripts, architecture summary, API overview, migration…; intent=SUPPORTING, reality=AUTHORITATIVE, currentness=CURRENT
- `docs/Fullstack assignment.doc` — The original assignment brief that docs/01–06 derive from; intent=AUTHORITATIVE, reality=NONE, currentness=CURRENT

If approved design and observed implementation disagree, treat it as drift. Fix the implementation or obtain an explicit approved design change; do not silently rewrite project truth.

## Known drift and reconciliation

- **drift-docs-01-06-status-headers-stale** [DOCUMENTATION_DRIFT]: Lifecycle framing only is stale; the requirements stay authoritative.
- **drift-docs-02-env-layout-superseded** [DOCUMENTATION_DRIFT]: Layout change is intentional; §13 still governs which variables exist.
- **drift-docs-03-visual-language-superseded** [DOCUMENTATION_DRIFT]: Only the colour table is superseded; docs/03 structure still holds.
- **drift-docs-04-missing-shipped-flows** [DOCUMENTATION_DRIFT]: docs/05 is current for these endpoints; no contract ambiguity.
- **drift-no-production-rollback-runbook** [ACTION_REQUIRED]: Real gap, recorded not invented; deploys are prohibited for agents.
- **integration-suite-and-coverage-not-run** [DEFERRED_OBSERVABLE]: Partly obsolete: suite and coverage have now run and passed; Docker still required.
- **hook-runtime-loading-not-verified** [DEFERRED_OBSERVABLE]: Static validation proves syntax only, never real hook loading or trust.
- **drift-guard-text-matching-bypasses** [ACTION_REQUIRED]: Mitigated natively, not closed; a real fix needs argv tokenization upstream.
- **drift-git-hooks-not-in-protected-paths** [ACTION_REQUIRED]: Mitigated by native deny entries; protectedPaths has no input channel.
- **drift-local-dev-db-stray-duedate-column** [ACTION_REQUIRED]: Human explicitly accepted it; the only safe fix is a destructive, unapproved local rebuild.

Do not silently choose between stale documentation and observed implementation. Follow the recorded authority/currentness model and resolve material drift before architecture/security/deployment changes.

## Product behavior and scope

- **Functional scope:** EXPLICIT: Auth, projects with members and roles, issues with search/filter/sort/pagination, comments, and email notifications for the five docs/01 §6.1 events. Endpoint list: docs/05 §2 and the README.
- **Out of scope:** EXPLICIT: Email notifications are now IN scope by explicit human approval (docs/01 §6.1, 2026-08-11), which overrides exactly two entries of the docs/01 §6 list: email sending and notifications. Everything else on…
- **Roles and permissions:** EXPLICIT: Two roles scoped per project, never global: MEMBER (read project and issues, create issues, update only title/description/priority on issues they reported, read and add comments) and MAINTAINER (any issue…
- **UI/accessibility:** EXPLICIT: Every data view shows loading, empty, error and content states; accessibility basics are required (docs/03, rule frontend-conventions).
- **Coverage summary:** Build only the docs/01 §6 MVP list plus the single approved expansion in docs/01 §6.1 (email notifications, approved by the human owner on 2026-08-11), which overrides exactly two entries of the out-of-scope list — email sending and…

## Architecture and engineering model

- **Topology:** EXPLICIT: Two independently runnable applications and no monorepo tool: backend/ and frontend/, each with its own package.json, plus docs/, docker/ and a single root .env (README repository layout).
- **Architecture:** EXPLICIT: SPA -> REST/JSON with Bearer JWT -> Express 5 -> Prisma Client -> PostgreSQL 16. Backend request pipeline: cors -> express.json -> router -> authenticate -> validate(Zod) -> controller -> service ->…
- **Runtime model:** EXPLICIT: Backend Node.js 20 LTS or newer on PORT 4000; Vite SPA on 5173 in development, static build in production.
- **Language/runtime:** CONFIRMED: JavaScript/TypeScript
- **Frameworks:** CONFIRMED: ['Express', 'React', 'Vite']
- **Package management:** CONFIRMED: npm
- **Coverage summary:** Two independent apps, no monorepo tool. Backend pipeline cors -> express.json -> router -> authenticate -> validate(Zod) -> controller -> service -> errorHandler, with thin controllers, services owning authorization/business…

## Security, authorization, and trust boundaries

- **Authentication:** EXPLICIT: Email/password with bcrypt (cost 10; cost 4 under NODE_ENV=test); only passwordHash is persisted. JWT HS256 with JWT_SECRET >= 32 chars, claims limited to sub/iat/exp (docs/02 §5).
- **Authorization:** EXPLICIT: Enforced only on the server, re-derived per request from the database. backend/src/shared/permissions.ts exposes getMembership, requireMembership (404 when absent, hiding existence), requireMaintainer (403…
- **Security model:** EXPLICIT: Covered: bcrypt, no passwordHash egress, Zod at every boundary, parameterised queries via Prisma, server-side authorization. Non-goals: rate limiting, helmet, token revocation, audit log.
- **Secrets:** EXPLICIT: Secrets come only from environment variables; the root .env is git-ignored and only .env.example is committed.
- **Coverage summary:** Authorization is server-side per resource, centralised in backend/src/shared/permissions.ts: non-members get 404 to hide existence, members with insufficient role get 403, MAINTAINER may change any issue field while a reporting MEMBER…

## Contracts, data, and consistency

- **API contract:** EXPLICIT: docs/05 is the contract of record for all 20 endpoints — read the relevant section in full before changing one; the approved notification expansion added none.
- **Data model:** EXPLICIT: Six models: User, Project, ProjectMember, Issue, Comment, NotificationOutbox (docs/05 §1.1/§1.8). Five enums whose declaration order is load-bearing: Role, IssueStatus, IssuePriority, NotificationType (5…
- **Transactions:** EXPLICIT: Seven prisma.$transaction sites. Project creation inserts the Project plus the creator’s MAINTAINER membership; the issue list runs findMany + count so meta.total agrees with the page; addMember…
- **Concurrency strategy:** EXPLICIT: No queues or brokers; the only background driver is the notification worker’s setInterval, disabled under NODE_ENV=test or when the poll interval is 0.
- **Cross-cutting invariants:** EXPLICIT: The numbered non-negotiables are docs/architecture/INVARIANTS.md #1-#23.
- **API coverage summary:** docs/05 is the contract of record for 20 endpoints — the approved notification expansion added none, and there is no notification endpoint, page or frontend change. Named success envelopes, embedded users as exactly {id,name,email}, CUID…
- **Transaction/concurrency coverage summary:** Seven prisma.$transaction sites. Project creation inserts the project and the creator’s MAINTAINER membership atomically because a maintainer-less project would be unmanageable; the issue list runs findMany + count so meta.total cannot…

## Persistence and migration safety

- **Persistence model:** EXPLICIT: PostgreSQL 16 accessed only through Prisma Client from service modules; local development uses the docker-compose postgres:16-alpine container serving issuehub_dev and issuehub_test.
- **Persistence tooling:** EXPLICIT: Prisma 6 Client + Migrate; schema, committed migrations and the idempotent seed live under backend/prisma/.
- **Migration policy:** EXPLICIT: Schema exists only through committed Prisma migrations. `prisma migrate dev --name <meaningful_name>` creates and applies a change locally; `prisma migrate deploy` applies committed migrations in tests, CI…
- **Migration safety:** EXPLICIT: Enum declaration order is load-bearing; the five enums and their values are in docs/05 §1.1.
- **Coverage summary:** PostgreSQL 16 through Prisma 6 only. The schema exists solely through committed migrations: migrate dev --name for local changes, migrate deploy everywhere else, migrate reset local-only to prove replay, and prisma db push never. Applied…

## Validation and completion

- **Testing:** EXPLICIT: Vitest as runner with Supertest driving the real app in-process through buildApp(). Unit tests cover pure logic only — password hash/verify, JWT sign/verify including expiry, pagination maths, the issue…
- **Validation/error model:** EXPLICIT: One validate({body,params,query}) middleware Zod-parses and replaces req.*; body schemas are strict, query schemas tolerant (docs/02 §7).
- **Error model:** EXPLICIT: One envelope { error: { code, message, details? } } from one middleware, with the codes and statuses fixed by docs/02 §8.
- **Definition of Green:** EXPLICIT: Task level (Docker-free, runs on every Stop): backend typecheck, backend lint, backend unit tests, frontend typecheck, frontend lint. Feature/migration level adds the full backend suite (`npm test`), which…
- **Definition of Done:** EXPLICIT: Green is not done. Done additionally requires: every relevant line of the docs/06 §2 mandatory test checklist maps to a named passing test; the docs/01 §9 acceptance criteria hold (migrate deploy on an empty…
- **Validation/error coverage summary:** One validate({body,params,query}) middleware Zod-parses and replaces req.* so controllers get typed coerced data. Body schemas are strict and reject unknown keys; query schemas ignore unknown keys so stale bookmarked URLs work. Ids are…
- **Testing/Green/Done coverage summary:** Vitest + Supertest through buildApp() against a real Postgres test database; Prisma is never mocked and unit tests cover pure logic only, including the notification recipient and template helpers, with the email provider injected as a…
- Run `python3 -B scripts/agent/check.py --profile auto` before claiming work is complete. The active task context selects task/feature/migration/release validation; the Stop hook runs the same auto gate when project hooks are active.
- A lifecycle-dependent check is `NOT_YET_APPLICABLE` before its component exists, `REQUIRED` once the component is scaffolded, and blocking when required-but-missing or failing.
- Full-project/release completion also requires the source-backed release criteria in `agent-policy.json`. Deterministic criteria are checked directly; review-evidence criteria must be actually verified and recorded with `scripts/agent/agent.py release-evidence`, never fabricated.

## Dependencies and configuration

- **Dependency policy:** EXPLICIT: The dependency set is fixed by docs/02 §1; adding any package needs explicit human approval, and the docs/01 §6.1 expansion added none.
- **Configuration model:** EXPLICIT: One root .env copied from .env.example is the only local configuration source (README, docs/02 §13).
- **Environment variables/config contract:** EXPLICIT: backend/src/config/env.ts is the authority and fails fast at boot. Six notification variables: APP_BASE_URL (absolute http(s), trailing slash trimmed, default http://localhost:5173), EMAIL_PROVIDER…
- **Coverage summary:** The dependency set is fixed by docs/02 §1 and baselined as a per-application allowlist; adding any package requires human approval, and docs/01 §6.1 restates that the approved notification expansion adds no new dependency of any kind —…

## Environments, deployment, and side effects

- **Environment boundaries:** EXPLICIT: local, test, ci and production. Destructive database work is confined to issuehub_dev and issuehub_test with an explicit target; an unknown target never means local.
- **Deployment model:** EXPLICIT: Railway hosts both applications from committed Dockerfiles; migrations run as a pre-deploy step (docs/02 §16).
- **External side effects:** EXPLICIT: Still no outbound third-party call: notification delivery goes through the EmailProvider interface whose only implementations are console (logs a masked recipient, subject and plain deep link) and noop…
- **Failure/rollback:** EXPLICIT: Fix the root cause; never weaken the gate. Do not delete or skip tests, lower a threshold, replace a required command with a no-op, relax a Zod schema, or edit the Harness to reach green.
- **Environment/side-effect coverage summary:** Four environments: local (docker-compose Postgres serving issuehub_dev and issuehub_test), test (issuehub_test, rebuilt from committed migrations), ci (GitHub Actions postgres:16-alpine service with throwaway credentials) and production…
- **Deployment/release coverage summary:** Railway hosts both services from committed Dockerfiles. The backend runs migrations as a pre-deploy step rather than at container start so a deploy never serves a schema the code does not expect and migrations run once per deployment…

## Change management

- **Git/change workflow:** EXPLICIT: The default branch is main (origin/HEAD -> origin/main); develop also exists and CI runs on pull requests targeting master, main or develop. All work happens on a topic branch named feat/*, fix/*, chore/* or…
- **Change boundaries:** EXPLICIT: Application changes belong in backend/src, backend/prisma, backend/tests and frontend/src; migrations, CI, deployment configuration, secrets and the Harness surface are approval-gated.
- **Generated/managed files:** EXPLICIT: Never hand-edit node_modules/, dist/, coverage/ or the generated Prisma Client; lockfile changes need approval.
- **Coverage summary:** Default branch is main; develop exists and CI runs on PRs targeting master, main or develop. Work happens on feat/fix/chore/docs topic branches with Conventional Commit messages. Branching and editing are autonomous; committing, pushing…

## Critical project invariants

- **backend-authorization:** Server-side per-resource permissions only in shared/permissions.ts: 404 for non-members, 403 for role.
- **backend-api-contract:** docs/05 is the contract of record: named envelopes, the fixed error/status table, Zod at every boundary.
- **backend-persistence:** Committed migrations only, never db push, enum order load-bearing, multi-writes (incl. outbox) in one tx.
- **backend-testing:** Test database isolation, schema from committed migrations, Prisma never mocked, docs/06 §2 checklist.
- **backend-notifications:** Recipients are re-checked project members, links carry no authorisation, content is whitelisted, and the outbox row is written in the domain transaction.
- **frontend-conventions:** TanStack Query for server state, filters in the URL, role-gated UI is usability only, four states.


## Agent safety and approvals

- **Human approval required:** destructive_database, cloud_mutation, secret_change, git_remote_write, new_dependency, network_write, harness_change
- **Prohibited:** production_deploy, package_publish, git_history_rewrite, security_control_change
- **Autonomous:** none
- Unknown high-impact actions are never implicit permission.
- Do not weaken, delete, bypass, or rewrite tests, validation scripts, hook configuration, project rules, or acceptance criteria merely to obtain a green result.

## Review and shared enforcement

- **codeReview:** CONFIGURED (required profiles: feature, migration, release); provider: Claude Code built-in code-reviewer subagent
- **securityReview:** CONFIGURED (required profiles: feature, migration, release); provider: Claude Code built-in security-reviewer subagent
- **architectureReview:** NOT_APPLICABLE (required profiles: none)
- **Shared CI/server enforcement:** CONFIGURED; platform: github-actions.

Local agent hooks are not equivalent to shared CI/branch/server enforcement. Missing review or shared-enforcement capability must remain visible in readiness rather than being implied green.

## Procedure capability coverage

- **local-bootstrap:** REPRESENTED → skill:local-bootstrap
- **validation-workflow:** REPRESENTED → skill:full-validation
- **schema-migration-workflow:** REPRESENTED → skill:schema-change
- **api-contract-change:** RUNBOOK → rule:backend-api-contract
- **release-readiness:** RUNBOOK → policy:completionPolicy.releaseCriteria
- **production-deploy:** NOT_APPLICABLE → policy:approvals.prohibited
- **local-database-recovery:** RUNBOOK → skill:schema-change
- **production-rollback:** MISSING → drift:drift-no-production-rollback-runbook
- **notification-outbox-operations:** RUNBOOK → rule:backend-notifications

Required repeatable workflows must have a durable project skill/runbook projection; skill count itself is not a completeness metric.

## Project procedures

- `local-bootstrap` — Bring a clean checkout to a running, seeded local stack: root .env, Docker Postgres with both databases, per-app installs, Prisma client, committed…
- `full-validation` — Run the complete Definition of Green for both applications before a commit or pull request, and report exactly what ran.
- `schema-change` — Change the Prisma schema safely: new committed migration, regenerated client, verified SQL, replay proof, and the tests that must accompany it.

Detailed procedures live in project skills and are loaded only when applicable.

## Normal task workflow

1. Read the relevant source-of-truth documents and scoped rules before changing code.
2. Make the smallest coherent change that preserves approved architecture and scope.
3. Use project skills for repeatable procedures instead of improvising a parallel workflow.
4. Let `PreToolUse` safety checks handle high-impact actions; do not bypass them through alternate shell/file-edit paths.
5. Run the applicable project validation.
6. If validation fails, fix the root cause and rerun. Never make a check green by weakening the check.
7. Report completion only after the applicable completion profile is green and any required human/agent review is satisfied. For full-project/end-to-end delivery, the release profile must pass.
<!-- ac-start-project:v5-managed:end -->
