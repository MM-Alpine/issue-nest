---
paths:
  - "backend/tests/**"
  - "backend/vitest.config.ts"
  - "backend/vitest.unit.config.ts"
---
<!-- ac-start-project:v5-managed -->

# backend-testing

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
