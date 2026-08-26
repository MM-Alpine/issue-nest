---
paths:
  - "backend/prisma/**"
  - "backend/src/lib/prisma.ts"
  - "backend/src/modules/**/*.service.ts"
---
<!-- ac-start-project:v5-managed -->

# backend-persistence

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
