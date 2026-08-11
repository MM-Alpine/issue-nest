---
paths:
  - "backend/src/modules/**"
  - "backend/src/middleware/**"
  - "backend/src/shared/**"
---
<!-- ac-start-project:v5-managed -->

# backend-api-contract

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
