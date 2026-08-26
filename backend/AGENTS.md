<!-- ac-start-project:v5-managed:start -->
# Scoped project instructions — `backend/`

These instructions supplement the repository-root `AGENTS.md` and apply only while working in this project area. Keep cross-cutting policy in the root contract; the detailed invariants below are scoped here to avoid consuming unrelated session context.

## Scoped project invariants

### backend-authorization

**Invariant:** Server-side per-resource permissions only in shared/permissions.ts: 404 for non-members, 403 for role.

Authorization is enforced on the server for every request, re-derived from the database. The UI hiding a control is usability only, never a security control.

- All membership and role logic lives in `backend/src/shared/permissions.ts` and nowhere else. Do not inline a role check in a controller, route or React component.
- Controllers stay thin: no Prisma calls and no branching on roles. Services own authorization, business rules and Prisma, throw typed `AppError`s, and never touch `req`/`res`.
- A caller who is not a member of the project gets `404 NOT_FOUND` for the project, its members, its issues and their comments — never `403`, because `403` would confirm that a private project exists. A caller who is a member but lacks the role or ownership gets `403 FORBIDDEN` with a message naming the requirement.
- Issue field permissions (`assertCanUpdateIssue`): MAINTAINER may change any field; a MEMBER who reported the issue may change only `title`, `description` and `priority`; a MEMBER who did not report it may change nothing. `status` and `assigneeId` are maintainer-only, including at creation time — a MEMBER supplying `assigneeId` on POST gets `403`.
- `assigneeId` must reference a member of the issue's project; otherwise `422 ASSIGNEE_NOT_MEMBER`. `assigneeId: null` clears the assignment.
- Only maintainers delete issues (`204`); members and reporters get `403`. Deleting an issue cascades its comments.
- Removing a member or changing a role is maintainer-only and must never leave a project with zero maintainers (`403 LAST_MAINTAINER`); removing a member clears their assignments in that project.
- `passwordHash` is never returned. Every `User` read uses an explicit `select`; there is no `select: *` on `User`.
- JWT claims stay minimal (`sub`, `iat`, `exp`). Roles are read from the database on every request so a stale token can never carry stale permissions.

Every permission rule you touch needs a named test — the docs/06 §2 checklist is the minimum.

Sources:
- `docs/02 §6, docs/05 §1.7, docs/architecture/INVARIANTS.md #1-#5`

### backend-api-contract

**Invariant:** docs/05 is the contract of record: named envelopes, the fixed error/status table, Zod at every boundary.

Read the relevant section of `docs/05-backend-schema-api.md` in full before writing or changing an endpoint. It is the contract of record; a change that contradicts it is a contract change, not an implementation detail.

- Success bodies always use a named key (`{ user }`, `{ projects }`, `{ issues, meta }`) and never a bare array. Embedded user objects are exactly `{ id, name, email }`.
- Errors always use `{ error: { code, message, details? } }` from the single error-handling middleware. Codes and statuses are fixed by docs/02 §8. Do not invent a code or reuse one with a different status.
- Use the status-code table in docs/05 §2.0 exactly; `422` has exactly one use (assignee not a project member) and every other validation failure is `400`.
- Validation goes through the one `validate({ body?, params?, query? })` middleware, which replaces `req.*` with the parsed output so controllers receive typed, coerced data. Body schemas use `strict()` and reject unknown keys; query schemas ignore unknown keys so stale bookmarked URLs keep working. Derive types with `z.infer` — never hand-write a duplicate interface.
- Ids are validated as CUID-shaped (`/^c[a-z0-9]{20,}$/i`) so a malformed id yields `400` without a database round trip.
- Issue-list query semantics are fixed by docs/04 §10: `q` (<=200, case-insensitive contains on title only), `status`, `priority`, `assignee` (id or `unassigned`), `mine`, `sort` in {createdAt, priority, status} default `createdAt`, `order` default `desc`, `page` >= 1 default 1, `pageSize` 1-100 default 20. Filters combine with AND. Invalid values are rejected with `400` and never silently clamped. A page past the end returns `200` with an empty array and honest `meta`.
- Sorting by `priority` or `status` is semantic, not alphabetical, and relies on the Prisma enum declaration order. Always keep the `id` tiebreaker in `orderBy` so pagination is stable across equal values.
- Unexpected errors are logged server-side with their stack and answered with a fixed `"Something went wrong"`. No stack trace, Prisma message or SQL ever reaches the client. Prisma `P2002` maps to the matching `409` and `P2025` to `404`.
- Wrap async handlers in `asyncHandler` so rejections reach the error middleware.

Sources:
- `docs/05 §2.0-§2.7, docs/02 §7/§8, docs/04 §10`

### backend-persistence

**Invariant:** Committed migrations only, never db push, enum order load-bearing, multi-writes (incl. outbox) in one tx.

The database schema exists only through committed migrations.

- **`prisma db push` is never used** — it bypasses migration history. Use `migrate dev --name <meaningful_name>` locally and `migrate deploy` in tests/CI/any non-dev database; the full procedure is the `schema-change` skill.
- Never edit a migration that has already been applied. Every schema change gets its own migration with a meaningful name, and no cosmetic-only migrations.
- Running any migration is a high-impact action: get explicit approval first, and never target a database other than `issuehub_dev` or `issuehub_test`.
- After changing `schema.prisma`, run `npm run prisma:generate` and read the generated SQL before committing it.
- **Enum declaration order is load-bearing.** PostgreSQL sorts enums by declaration order: `Role { MAINTAINER, MEMBER }`, `IssueStatus { OPEN, IN_PROGRESS, RESOLVED, CLOSED }`, `IssuePriority { LOW, MEDIUM, HIGH, CRITICAL }`, `NotificationType { PROJECT_MEMBER_ADDED, ISSUE_ASSIGNED, ISSUE_COMMENT_ADDED, ISSUE_STATUS_CHANGED, ISSUE_PRIORITY_CHANGED }`, `NotificationStatus { PENDING, SENT, FAILED, CANCELLED }`. This is what makes `sort=priority&order=desc` return CRITICAL first. Reordering after the first migration needs hand-written SQL.
- `ProjectMember` keeps its composite primary key `(projectId, userId)` — that pair is the identity of a membership and makes duplicate membership impossible at the database level. Keep the referential actions in docs/05 §1.6 (`Cascade` / `Restrict` / `SetNull`) and the compound indexes that lead with `projectId`.
- Multi-write operations run in one Prisma transaction: creating a project must insert the project and the creator's MAINTAINER membership atomically, the issue list must run `findMany` and `count` in one `$transaction` so `meta.total` agrees with the page, and `addMember`, `createIssue`, `updateIssue` and `createComment` must write their `NotificationOutbox` rows on the same `tx` handle as the domain change (INVARIANTS #22).
- `NotificationOutbox` (docs/05 §1.8) is the sixth model; keep `@@index([status, createdAt])`, the processor's only query, and its `Cascade`/`SetNull` referential actions.
- Rely on database constraints plus Prisma error codes for uniqueness rather than a racy read-then-write check.
- Prisma Client is a single shared singleton in `backend/src/lib/prisma.ts`. Do not construct another client.

Sources:
- `docs/02 §14, docs/05 §1.1/§1.6/§1.8/§2.8, docs/architecture/INVARIANTS.md #11-#14/#22`

### backend-testing

**Invariant:** Test database isolation, schema from committed migrations, Prisma never mocked, docs/06 §2 checklist.

Write the test first, watch it fail, then implement — that is the rhythm docs/06 assumes for every backend module.

- `TEST_DATABASE_URL` points at `issuehub_test` and **never** at `issuehub_dev`. `vitest.config.ts` pins `DATABASE_URL` to the test database for every forked worker.
- The test schema comes from committed migrations via `prisma migrate deploy` in `globalSetup`. No `db push` and no hand-written DDL in test setup, ever.
- `setupFiles` truncates all five tables before each test (`TRUNCATE ... RESTART IDENTITY CASCADE`). Truncate-before rather than after, so a failed test leaves its data for inspection.
- `fileParallelism: false` — the integration files share one database and must run sequentially. Do not turn it on to make the suite faster.
- Unit tests cover pure logic only: password hash/verify, JWT sign/verify including expiry, pagination maths, `buildIssueWhere`/`buildIssueOrderBy`, and the permission helpers including the `assertCanUpdateIssue` role x field x ownership matrix. Do not add tests that merely assert Express, Prisma, bcrypt or jsonwebtoken internals, and never pad the suite to lift a coverage number.
- **Prisma is never mocked.** Everything that is not pure logic is an integration test through `buildApp()` against the real Postgres test database.
- Use the existing fixture helpers (`createUser`, `createProjectWith`, `createIssue`, `authedAgent`) rather than adding a factory library.
- Every line of the docs/06 §2 mandatory test checklist must map to at least one named test. When you change permission, query or error behaviour, the corresponding checklist line is the minimum bar — assert the actual value order for semantic sorting, not just the status code.
- `npm run test:unit` is the Docker-free inner loop; `npm test` is the full suite and needs `docker compose up -d` first.

Sources:
- `docs/02 §11/§12, docs/06 §2, docs/architecture/INVARIANTS.md #15-#16`

### backend-notifications

**Invariant:** Recipients are re-checked project members, links carry no authorisation, content is whitelisted, and the outbox row is written in the domain transaction.

Email notifications are approved scope (docs/01 §6.1, 2026-08-11) delivered by a transactional outbox. `notifications/` has no router and no controller; the expansion added no endpoint, no UI and no dependency.

- **A recipient must be a current project member, checked twice** — at enqueue inside the domain transaction and again immediately before sending. Only `filterProjectMembers` in `shared/permissions.ts` decides eligibility; a recipient who lost access is `CANCELLED`, never mailed.
- **An email link carries no authorisation of any kind** — no JWT, session, signed token, credential or query string. Build it only from `APP_BASE_URL` plus an existing SPA path.
- **Email content is whitelisted** — project name/key, issue title, a short action summary, the actor's display name, the from/to values and the deep link. Never a description, a comment body, another user's email address, or an id the recipient could not already see. HTML-escape every dynamic value.
- **The outbox row is written on the same `tx` handle as the domain change that caused it.** Never send mail inline in a request; delivery is always out of band.
- **The notification path is never an authorization mechanism** — receiving an email grants nothing, and no outbox row, link or recipient list is evidence of access.

Recipient sets, the actor/no-op exclusions, the `console`/`noop` providers, env defaults and delivery guarantees are in docs/02 §17.

Sources:
- `docs/architecture/INVARIANTS.md #19-#23, docs/02 §17, docs/01 §6.1, docs/05 §1.8`
<!-- ac-start-project:v5-managed:end -->
