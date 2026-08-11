---
name: schema-change
description: "Change the Prisma schema safely: new committed migration, regenerated client, verified SQL, replay proof, and the tests that must accompany it."
disable-model-invocation: true
---

<!-- ac-start-project:v5-managed -->
# schema-change

Change the Prisma schema safely: new committed migration, regenerated client, verified SQL, replay proof, and the tests that must accompany it.

## Prerequisite gate

Run `python3 -B scripts/agent/agent.py procedure-ready --name schema-change` before executing this workflow. If it returns `NOT_READY`, stop; do not invent missing paths, services, commands, or approvals.

## Procedure

Stop if the target database is not `issuehub_dev` or `issuehub_test`. Every step below mutates a database and needs explicit human approval before it runs.

1. Confirm the change is in scope — docs/01 §6 out-of-scope work is forbidden invented scope, and a schema change usually implies an API contract change in docs/05.
2. Edit `backend/prisma/schema.prisma`. If you are adding or changing an enum, remember the declaration order is load-bearing for semantic sorting; reordering an existing enum after its first migration requires hand-written SQL.
3. `npm run db:migrate:dev -- --name <meaningful_name>` (approval required). Never `prisma db push`.
4. **Read the generated `migration.sql`** and confirm enum value order, primary keys, unique constraints, indexes and `ON DELETE` clauses match docs/05 §1.1-§1.6.
5. `npm run prisma:generate`.
6. Update the affected Zod schemas, services and hand-written frontend types in `frontend/src/types/api.ts`, plus docs/05 if the contract changed.
7. Write or update tests first where possible: the migration smoke test must still assert the expected tables and enum value order.
8. `python3 -B scripts/agent/check.py --profile migration`.
9. Prove replayability from empty (approval required, local only): `docker compose down -v && docker compose up -d`, then `npm run db:migrate:deploy` and `npm test`. This is what catches a migration that silently depended on local state.
10. Commit `backend/prisma/migrations/` with the code change. Never edit a migration that has already been applied.

## Completion

Run the applicable completion gate after the procedure (`--profile auto` unless this procedure explicitly requires a stronger profile). High-impact actions remain subject to `PreToolUse` approval/deny policy at the actual tool call.
