# 02 — Technical Requirements

Companion to [01-project-requirements.md](./01-project-requirements.md). Schema and API detail
lives in [05-backend-schema-api.md](./05-backend-schema-api.md); this document covers stack,
architecture, and cross-cutting technical decisions.

---

## 1. Stack

### Backend

| Concern | Choice | Version target |
|---------|--------|----------------|
| Runtime | Node.js | 20 LTS+ (dev machine: 24) |
| Framework | Express | 5.x |
| Language | TypeScript (strict) | 5.x |
| Database | PostgreSQL | 16 (Docker `postgres:16-alpine`) |
| ORM | Prisma Client | 6.x |
| Migrations | Prisma Migrate | 6.x |
| Validation | Zod | 3.x |
| Hashing | bcrypt | 6.x, cost 10 (4 under `NODE_ENV=test`) |
| Tokens | jsonwebtoken (HS256) | 9.x |
| Tests | Vitest + Supertest | latest |
| Coverage | `@vitest/coverage-v8` | latest |
| Dev runner | `tsx watch` | latest |
| CORS | `cors` | 2.x |

No Redis, no queues, no WebSockets, no GraphQL, no DI container, no logging framework beyond a
tiny wrapper around `console` used by the error handler.

**Email notifications add no dependency to this table.** No mail SDK, no `nodemailer`, no queue
client, no scheduler package: the transport is a two-method `EmailProvider` interface with two
in-repository implementations (`console`, `noop`), delivery state lives in a Postgres table read by
`setInterval`, and the rendered email is a template string. See §17.

### Frontend

| Concern | Choice | Notes |
|---------|--------|-------|
| Framework | React 19 | |
| Bundler | Vite 6 | `@vitejs/plugin-react` |
| Language | TypeScript (strict) | |
| Routing | React Router 7 (declarative `<Routes>`) | No loaders/actions — TanStack Query owns data |
| Styling | Tailwind CSS 4 | Utility-first; no component library |
| Data fetching | TanStack Query 5 over a thin `fetch` wrapper | Caching, loading/error state, invalidation |
| Forms | Controlled components + Zod schemas | No react-hook-form; forms are 2–5 fields |
| Toasts | ~60-line in-house context + `role="status"` region | Avoids a dependency for a trivial need |
| Icons | 4–6 inline SVGs in `components/icons.tsx` | Avoids an icon package |
| Global state | React Context for auth only | Everything else is server state in TanStack Query |

Rejected: Redux/Zustand (no client state to manage), MUI/Chakra/shadcn (Tailwind is enough),
Axios (`fetch` is sufficient), react-hot-toast, lodash, date-fns (`Intl.DateTimeFormat` covers
the one formatting need).

## 2. Architecture overview

Two independent applications, one Postgres instance, no shared build tooling. There is no
monorepo tool — each of `backend/` and `frontend/` has its own `package.json`. This keeps the
setup obvious to a reviewer.

```
┌──────────────────────┐        JSON / REST          ┌───────────────────────┐
│  frontend (Vite)     │  Authorization: Bearer JWT  │  backend (Express)    │
│  localhost:5173      │ ──────────────────────────► │  localhost:4000       │
│                      │ ◄────────────────────────── │                       │
│  React Router        │      { data } | { error }   │  middleware chain     │
│  TanStack Query      │                             │  → module routers     │
│  AuthContext + LS    │                             │  → controllers        │
└──────────────────────┘                             │  → services           │
                                                     │  → Prisma Client      │
                                                     └───────────┬───────────┘
                                                                 │ SQL
                                                     ┌───────────▼───────────┐
                                                     │ PostgreSQL 16 (Docker)│
                                                     │ issuehub_dev          │
                                                     │ issuehub_test         │
                                                     └───────────────────────┘
```

**Request pipeline (every protected route):**

```
cors → express.json → router
  → authenticate            (verify JWT, attach req.user)
  → validate(schema)        (Zod on body / params / query, replaces req.* with parsed output)
  → controller              (thin: call service, send response)
      → service             (authorisation + business rules + Prisma)
  → errorHandler            (any thrown AppError or unknown error → structured envelope)
```

**Layer rules**

- Controllers never touch Prisma and contain no `if` on roles.
- Services own authorisation, business rules, and Prisma calls. They throw typed `AppError`s and
  return plain objects; they never touch `req`/`res`.
- No repository/DAO/use-case/domain-event layers — see the deviation table in doc 01.
- Prisma Client is a single shared singleton (`src/lib/prisma.ts`).

## 3. Backend structure

```
backend/
├── prisma/
│   ├── migrations/                    # committed; source of truth for all databases
│   ├── schema.prisma
│   └── seed.ts
├── src/
│   ├── config/
│   │   └── env.ts                     # Zod-parsed process.env, fails fast at boot
│   ├── lib/
│   │   ├── prisma.ts                  # PrismaClient singleton
│   │   ├── errors.ts                  # AppError + badRequest/unauthorized/forbidden/notFound/conflict/unprocessable
│   │   ├── password.ts                # hash / verify
│   │   └── jwt.ts                     # sign / verify
│   ├── middleware/
│   │   ├── authenticate.ts
│   │   ├── validate.ts                # validate({ body?, params?, query? })
│   │   ├── error-handler.ts
│   │   └── not-found.ts               # unmatched route → 404 envelope
│   ├── modules/
│   │   ├── auth/                      # .routes .controller .service .schema
│   │   ├── projects/                  # + members endpoints
│   │   ├── issues/                    # + query.ts (filter/sort/pagination builder)
│   │   ├── comments/
│   │   └── notifications/             # email notifications (§17) — no routes, no controller
│   │       ├── notifications.schema.ts    # Zod payload contract per event type
│   │       ├── notifications.service.ts   # recipient selection + outbox writes, in the caller's tx
│   │       ├── email.provider.ts          # EmailProvider interface + Console / Noop implementations
│   │       ├── email.templates.ts         # subject/text/html rendering, escaping, deep links
│   │       ├── notifications.processor.ts # drains PENDING rows, sends, records the outcome
│   │       ├── notifications.worker.ts    # in-process interval
│   │       └── drain.ts                   # one-shot entry point for an external scheduler
│   ├── shared/
│   │   ├── permissions.ts             # requireMembership / requireMaintainer / canUpdateIssue /
│   │   │                              #   filterProjectMembers (notification recipients)
│   │   └── pagination.ts              # page/pageSize → skip/take, meta builder
│   ├── app.ts                         # buildApp(): Express instance, no listen()
│   └── server.ts                      # env + app.listen()
├── tests/
│   ├── unit/                          # password, jwt, pagination, issue query, permissions
│   ├── integration/                   # auth, projects, members, issues, issue-query, comments, errors
│   ├── helpers/                       # factories (user/project/issue/comment), authed agent
│   └── setup/
│       ├── global-setup.ts            # prisma migrate deploy against TEST_DATABASE_URL
│       └── test-setup.ts              # truncate all tables before each test
├── .env.example
├── package.json
├── tsconfig.json
└── vitest.config.ts
```

`app.ts` exporting `buildApp()` without calling `listen()` is what lets Supertest drive the real
application in-process.

## 4. Frontend structure

```
frontend/
├── src/
│   ├── api/
│   │   ├── client.ts          # fetch wrapper: base URL, bearer header, error envelope → ApiError
│   │   ├── auth.ts  projects.ts  issues.ts  comments.ts
│   ├── components/            # Button Input Select Textarea Modal Badge Spinner Toast
│   │   │                      # EmptyState ErrorState Pagination Field icons
│   ├── features/
│   │   ├── auth/              # AuthContext, useAuth, ProtectedRoute, LoginForm, SignupForm
│   │   ├── projects/          # useProjects, useCreateProject, ProjectCard, CreateProjectModal,
│   │   │                      # MembersPanel, AddMemberForm
│   │   ├── issues/            # useIssues (+filters), useIssue, mutations, IssueTable, IssueRow,
│   │   │                      # IssueFilters, IssueFormModal, StatusBadge, PriorityBadge
│   │   └── comments/          # useComments, useAddComment, CommentList, CommentComposer
│   ├── layouts/               # AppLayout (header + wordmark + user menu), AuthLayout
│   ├── pages/                 # LoginPage SignupPage ProjectsPage ProjectDetailPage
│   │                          # IssueDetailPage NotFoundPage
│   ├── routes/                # router.tsx
│   ├── types/                 # api.ts — hand-written types mirroring API responses
│   ├── utils/                 # formatDate, roles, query-string helpers
│   ├── App.tsx  main.tsx  index.css
├── .env.example               # VITE_API_URL
├── package.json  tsconfig.json  vite.config.ts  tailwind.config.ts
```

Route table: `/login`, `/signup` (public) · `/projects`, `/projects/:projectId`,
`/issues/:issueId` (protected) · `/` → redirect to `/projects` · `*` → NotFound.

**Filter state lives in the URL** (`useSearchParams`), not in component state, so a filtered
issue list is shareable and survives reload — and the query string is TanStack Query's cache key.

## 5. Authentication

- **Hashing:** bcrypt, cost 10. Cost drops to 4 when `NODE_ENV=test` so the integration suite
  isn't dominated by KDF time. Only `passwordHash` is persisted.
- **Token:** JWT HS256, signed with `JWT_SECRET`, `expiresIn = JWT_EXPIRES_IN` (default `1d`).
- **Claims:** `sub` (user id), `iat`, `exp`. Nothing else — no email, no name, no roles. Roles are
  per-project and read from the database on every request, so a stale token can never carry
  stale permissions.
- **Transport:** `Authorization: Bearer <token>`.
- **Client storage:** `localStorage` under one key; `AuthContext` hydrates from it on mount and
  calls `GET /api/me` to confirm the token is still valid. A `401` from any request clears the
  token and redirects to `/login`.
- **`authenticate` middleware:** rejects a missing/malformed header, a bad signature, and an
  expired token with `401 UNAUTHORIZED`; loads the user by `sub` and `401`s if the user no longer
  exists; attaches `req.user = { id, email, name }`.
- **Logout:** `POST /api/auth/logout` → `204`. The client deletes the token and clears the query
  cache. **Server-side revocation is not implemented** — a stolen token remains valid until it
  expires. Stated in the README's limitations section.

## 6. Authorisation

Enforced only on the server; the UI hides controls purely for usability, never as a control.

Three helpers in `src/shared/permissions.ts`, used by services:

```ts
getMembership(projectId, userId)            // ProjectMember | null
requireMembership(projectId, userId)        // → membership, or throw notFound()   (hides existence)
requireMaintainer(projectId, userId)        // → membership, or throw forbidden()  (member but wrong role)
assertCanUpdateIssue(issue, membership, patchedFields)
```

`assertCanUpdateIssue` is the one non-trivial rule and is unit tested in isolation:

- `MAINTAINER` → any field.
- `MEMBER` and `issue.reporterId === userId` → only `title`, `description`, `priority`. Any
  attempt to include `status` or `assigneeId` → `403 FORBIDDEN`.
- `MEMBER` and not the reporter → `403 FORBIDDEN`.

Assignee validity (`assigneeId` must be a member of the issue's project) is a separate check that
throws `422 ASSIGNEE_NOT_MEMBER`.

## 7. Validation

Zod schemas live beside each module (`*.schema.ts`) and are applied by one middleware:

```ts
validate({ body: CreateIssueBody, params: ProjectIdParams, query: IssueListQuery })
```

The middleware parses and **replaces** `req.body`/`req.params`/`req.query` with the parsed
result, so controllers receive typed, coerced data (`page` is a number, not a string). Types are
derived with `z.infer` — no duplicate interface definitions.

Rules: body schemas use `strict()` and reject unknown keys; query schemas ignore unknown keys so
stale bookmarked URLs still work · strings trimmed · email lowercased and normalised · password
min 8 chars · issue title 1–200 · description ≤ 5 000 and nullable · comment body 1–5 000 after
trim · enums validated against the Prisma enum values · ids validated as non-empty CUID-shaped
strings (`/^c[a-z0-9]{20,}$/i`) so a malformed id yields `400`, not a database round trip ·
`page`/`pageSize` coerced ints with `page ≥ 1`, `1 ≤ pageSize ≤ 100`.

A Zod failure becomes `400 VALIDATION_ERROR` with `details` as a `{ field: [messages] }` map,
which the frontend maps straight onto inline field errors.

## 8. Error handling

Single envelope, from a single middleware:

```json
{ "error": { "code": "VALIDATION_ERROR", "message": "Invalid request body", "details": { "title": ["Title is required"] } } }
```

| Code | Status | Raised when |
|------|--------|-------------|
| `VALIDATION_ERROR` | 400 | Zod failure on body/params/query |
| `UNAUTHORIZED` | 401 | Missing/invalid/expired token |
| `INVALID_CREDENTIALS` | 401 | Wrong email or password (deliberately indistinguishable) |
| `FORBIDDEN` | 403 | Member of the project but insufficient role/ownership |
| `NOT_FOUND` | 404 | Resource missing **or** caller is not a member |
| `USER_NOT_FOUND` | 404 | Adding a member by email when no account exists |
| `EMAIL_ALREADY_EXISTS` | 409 | Signup with a taken email |
| `PROJECT_KEY_TAKEN` | 409 | Project key collision |
| `ALREADY_MEMBER` | 409 | Duplicate membership |
| `ASSIGNEE_NOT_MEMBER` | 422 | `assigneeId` not a member of the project |
| `SERVICE_UNAVAILABLE` | 503 | Health check cannot reach the database |
| `INTERNAL_ERROR` | 500 | Anything unexpected |

The handler distinguishes `AppError` (intentional, message safe to expose) from everything else
(logged server-side with the stack; the response is a fixed `"Something went wrong"`). Known
Prisma error codes are translated where they are reachable — `P2002` → the matching `409`,
`P2025` → `404` — and Prisma error text never reaches the client. `async` handlers are wrapped in
a tiny `asyncHandler` so rejections reach the middleware.

## 9. CORS

`cors({ origin: env.CORS_ORIGIN, credentials: false })`. `CORS_ORIGIN` defaults to
`http://localhost:5173`. No cookies are used, so no credentialed-request handling is needed.
Other hardening (helmet, rate limiting) is out of MVP scope and listed as a known limitation.

## 10. Security summary

Covered: bcrypt hashing · no plaintext or hash ever returned (services select explicit fields;
there is no `select: *` on `User`) · Zod validation at all boundaries · parameterised queries by
construction (Prisma) · server-side authorisation on every resource · `404` instead of `403` for
non-members to avoid existence leaks · generic login failure message · minimal JWT claims · env
var secrets with `.env` git-ignored and only `.env.example` committed · env schema fails fast if
`JWT_SECRET` is missing or short · no stack traces in responses.

Email notifications (§17) add these to the covered list: an email link is built only from
`APP_BASE_URL` and carries **no JWT, no session token, no signed authorisation token and no provider
credential**, so it grants nothing — the SPA's existing route guard sends an unauthenticated visitor to
`/login`, and the backend re-derives authorisation from current membership on every request afterwards ·
recipients are restricted to current project members by `filterProjectMembers()`, checked at enqueue
*and* again immediately before sending · email content is limited to a whitelist (project name/key,
issue title, action summary, actor display name, deep link) so a description or comment body never
leaves the application · dynamic values are HTML-escaped in the `html` part and stripped of CR/LF in
the subject, so neither a crafted title nor a crafted name can inject markup or a mail header · both
shipped providers open no network connection, so no test and no local run can send real mail.

Explicitly not covered (documented limitations): token revocation, refresh tokens, rate limiting
/ brute-force protection, helmet security headers, password-strength rules beyond length, audit
logging, CSRF (not applicable to a bearer-token API without cookies), and — for notifications
specifically — per-recipient send throttling, unsubscribe/preferences, and bounce or complaint
handling (§17.6).

## 11. Testing approach

Full detail and the mandatory test list are in
[06-implementation-plan.md](./06-implementation-plan.md). Summary:

- **Vitest** as runner, **Supertest** for HTTP.
- **Unit tests** for pure logic only: password hash/verify, JWT sign/verify (including expiry),
  pagination maths, issue-query builder (filters → Prisma `where`, sort → `orderBy`), permission
  helpers, and the database-free notification logic — recipient selection, email rendering/escaping/
  header sanitisation, and the local providers. No tests that merely assert Express, Prisma, bcrypt,
  or jsonwebtoken internals.
- **Integration tests** for everything else, through `buildApp()` against real Postgres: routing,
  auth middleware, validation middleware, services, Prisma, permissions, error envelopes.
- Fixture helpers (`createUser`, `createProjectWith`, `createIssue`, `authedAgent`) instead of a
  factory library.
- **Notification delivery is driven explicitly.** The interval worker is disabled under
  `NODE_ENV=test`, so tests call `processPendingNotifications({ provider })` directly with a recording
  provider. Nothing about the email path is a global that has to be reset between tests, and no test
  can send real mail because neither shipped provider can.

## 12. Test database strategy

- Separate database `issuehub_test` in the same Docker Postgres container, created by the
  container's init script. `TEST_DATABASE_URL` points at it and **never** at `issuehub_dev`.
- `vitest.config.ts` sets `globalSetup` to a script that sets `DATABASE_URL = TEST_DATABASE_URL`
  and runs `prisma migrate deploy`. The schema therefore always comes from **committed
  migrations** — no `db push`, no hand-written DDL in test setup.
- `setupFiles` runs a `beforeEach` that truncates all tables in one statement:
  `TRUNCATE TABLE "NotificationOutbox","Comment","Issue","ProjectMember","Project","User" RESTART
  IDENTITY CASCADE`. Truncate-before-each (rather than after) means a failed test leaves its data
  behind for inspection.
- `fileParallelism: false` — integration files share one database, so they run sequentially.
  This costs a little wall-clock and buys deterministic isolation, which is the right trade for
  an assignment.
- A migration smoke test asserts the expected tables and enums exist after `migrate deploy`,
  proving the committed migrations produce the schema the application expects.

## 13. Environment variables

`backend/.env.example` (committed with placeholder values only):

| Variable | Example | Purpose |
|----------|---------|---------|
| `DATABASE_URL` | `postgresql://issuehub:issuehub@localhost:5432/issuehub_dev?schema=public` | Dev/prod database |
| `TEST_DATABASE_URL` | `postgresql://issuehub:issuehub@localhost:5432/issuehub_test?schema=public` | Test database |
| `JWT_SECRET` | `change-me-in-production-min-32-chars` | HS256 signing key; ≥32 chars enforced |
| `JWT_EXPIRES_IN` | `1d` | Token lifetime |
| `PORT` | `4000` | API port |
| `CORS_ORIGIN` | `http://localhost:5173` | Allowed browser origin |
| `NODE_ENV` | `development` | `development` \| `test` \| `production` |
| `APP_BASE_URL` | `http://localhost:5173` | Origin every email deep link is built from. Absolute `http(s)` URL; a trailing slash is trimmed. Default `http://localhost:5173` |
| `EMAIL_PROVIDER` | `console` | `console` \| `noop`. Default `console`. Neither opens a network connection |
| `EMAIL_FROM` | `IssueHub <no-reply@issuehub.local>` | `From` header on rendered notifications. Default as shown |
| `NOTIFICATIONS_MAX_ATTEMPTS` | `3` | Delivery attempts before a row is parked `FAILED`. Default `3` (1–10) |
| `NOTIFICATIONS_BATCH_SIZE` | `20` | Rows drained per processor pass. Default `20` (1–200) |
| `NOTIFICATIONS_POLL_INTERVAL_MS` | `15000` | In-process drain interval in ms. Default `15000`; `0` disables the interval |

The six notification variables all have working defaults, so an existing `.env` keeps working without
edits. None of them is a secret; a real mail provider would add its credentials as environment
variables or platform secrets and never as committed values (§17.5).

`frontend/.env.example`: `VITE_API_URL=http://localhost:4000`.

`src/config/env.ts` parses `process.env` with Zod at boot and exits with a readable message if
anything is missing or malformed. No real secret is ever committed.

## 14. Local development

```bash
# 1. Database (root)
docker compose up -d                 # postgres:16-alpine, creates issuehub_dev + issuehub_test

# 2. Backend
cd backend && npm install
cp .env.example .env
npm run prisma:generate
npm run db:migrate:dev               # first run creates + applies the initial migration
npm run db:seed
npm run dev                          # tsx watch → http://localhost:4000

# 3. Frontend
cd frontend && npm install
cp .env.example .env
npm run dev                          # → http://localhost:5173

# 4. Tests (backend)
npm test                             # unit + integration
npm run test:coverage
```

**Prisma command guide** (also in the README):

| Command | When |
|---------|------|
| `prisma generate` | After changing `schema.prisma`, and after a fresh `npm install` |
| `prisma migrate dev --name <meaningful_name>` | Local development: creates a new migration from schema changes and applies it |
| `prisma migrate deploy` | CI, test setup, and any non-development database: applies committed migrations only, never generates new ones |
| `prisma migrate reset` | Local only: drops, recreates, re-applies all migrations, re-seeds. Verifies the committed migration chain works from empty |
| `prisma db seed` | Populate demo data |
| `prisma db push` | **Never used.** Bypasses migration history |

Migration rules followed: migrations are committed; applied migrations are never edited; every
schema change gets a new migration with a meaningful name; `migrate reset` is run before
submission to prove a clean database can be built from the committed chain; no cosmetic-only
migrations.

## 15. Technology trade-offs

| Decision | Alternative | Why this choice |
|----------|-------------|-----------------|
| Node + Express | FastAPI (assignment's stated preference) | The assignment permits either; TypeScript end-to-end means one language, one mental model, and shared Zod-derived types |
| Prisma | Drizzle, Kysely, TypeORM, raw SQL | First-class migration tooling, typed client, readable schema file. Drizzle is leaner but its migration story is less obvious to a reviewer |
| Prisma Client directly in services | Repository/DAO layer | The assignment hints at a `dao` layer, but Prisma already is one. A wrapper would be indirection for its own sake at this size — documented as a deliberate deviation |
| Prisma Migrate | `db push` | Committed, reviewable, replayable migration history is an explicit requirement |
| Zod | class-validator, Joi, manual checks | Runtime validation plus static types from one declaration |
| JWT in `localStorage` | httpOnly cookie + CSRF token | Simpler with a bearer API and matches the assignment's Bearer suggestion. XSS trade-off documented |
| bcrypt | argon2 | Ubiquitous, well understood, adequate; argon2 is stronger but adds a heavier native dependency |
| TanStack Query | Redux Toolkit Query, plain `useEffect` | Removes hand-rolled loading/error/cache code — exactly the states the assignment asks to show. Cheaper than either alternative |
| Tailwind | MUI/Chakra/shadcn | No bundle bloat, no fighting theme APIs, full control over a small design system |
| React Router declarative mode | Data-router `loader`s | Avoids two competing data layers |
| URL-based filter state | Component state | Shareable links, reload-safe, and a natural query cache key |
| Vitest | Jest | Native ESM + TS, no transform config, faster |
| Real Postgres in tests | Mocked Prisma / SQLite | The assignment's permission and query behaviour *is* database behaviour; mocking it would test nothing. Costs Docker as a prerequisite |
| Sequential integration tests | Parallel with per-worker schemas | Deterministic isolation for a small suite; parallel schemas are the answer only when suite time actually hurts |
| Two `package.json` files, no monorepo tool | npm workspaces, Turborepo, Nx | Zero configuration to explain; each app is independently runnable |
| Hand-written frontend types | OpenAPI codegen / tRPC | ~80 lines of types versus a generator toolchain for a 15-endpoint API |

## 16. Deployment

Doc 06 §19b treated deployment as an optional stretch item expected to be skipped. It was in fact
built, so this section documents what is committed. Everything below is derived from
`backend/railway.json`, `backend/Dockerfile`, `frontend/railway.json`, `frontend/Dockerfile` and
`frontend/Caddyfile` — those files remain the source of truth.

Both applications deploy to **Railway** as separate services, each built from its own committed
Dockerfile (`builder: DOCKERFILE`). There is no Compose or Kubernetes deployment; `docker-compose.yml`
is for local Postgres only.

### 16.1 Backend service

| Concern | Value |
|---------|-------|
| Base image | `node:20-slim`, multi-stage (`build` → `runtime`) |
| Extra packages | `openssl`, `ca-certificates` — required by Prisma's query engine on debian-slim |
| Runtime deps | `npm ci --omit=dev` plus a second `prisma generate` in the runtime stage |
| Process user | `node` (non-root) |
| Start command | `node dist/server.js` |
| Migrations | `preDeployCommand: ["npx prisma migrate deploy"]` |
| Healthcheck | `/api/health`, 120 s timeout |
| Restart policy | `ON_FAILURE`, max 10 retries |
| Port | Railway injects `PORT`; `config/env.ts` defaults to 4000 when absent |

**Migrations run as a pre-deploy step, not at container start.** Two reasons, both recorded in the
Dockerfile: a Railway start command is argv-split rather than shell-interpreted, so a
`migrate && start` chain silently degrades into arguments passed to `prisma` and the server never
boots; and a pre-deploy step runs once per deployment instead of once per replica restart. The
consequence is that a deploy can never serve a schema the code does not expect.

### 16.2 Frontend service

| Concern | Value |
|---------|-------|
| Build image | `node:20-alpine` → `npm ci` → `npm run build` |
| Runtime image | `caddy:2-alpine` serving `/srv`, port 8080 |
| Healthcheck | `/`, 60 s timeout |
| TLS | `auto_https off` — Railway terminates TLS at the edge, so Caddy serves plain HTTP |
| Caching | `/assets/*` immutable for one year; `index.html` `no-cache` so a new deploy is picked up |
| SPA routing | `try_files {path} /index.html` so deep links like `/issues/:id` reload correctly |
| Headers | `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `-Server` |

**`VITE_API_URL` is baked in at build time.** Vite inlines `import.meta.env`, and Railway passes
service variables to Docker builds as build args (hence the `ARG` in the Dockerfile). Changing the
API URL therefore requires a **rebuild**, not a restart.

### 16.3 Production environment variables

The backend contract in §13 applies unchanged, and `src/config/env.ts` still fails fast at boot.
In production: `DATABASE_URL` points at the managed Postgres instance rather than the local
container, `NODE_ENV=production`, `JWT_SECRET` must be a real secret of at least 32 characters (never
the `.env.example` placeholder), and `CORS_ORIGIN` must be the deployed frontend origin — not
`http://localhost:5173`. `TEST_DATABASE_URL` is not used in production.

### 16.4 Known operational gap

**There is no documented rollback or recovery procedure.** Prisma Migrate is forward-only — it
generates no down-migrations — so rolling back the application image does **not** roll back a schema
change that has already been applied by the pre-deploy step. Recovering from a bad migration requires
either a new corrective forward migration or a database restore, and this repository does not record
which of those is available, who is authorised to perform it, or what the backup and point-in-time
recovery guarantees of the hosting Postgres instance are. Until an operator supplies those facts, a
production migration should be treated as irreversible. This gap is tracked as
`drift-no-production-rollback-runbook` in `agent-policy.json`.

## 17. Email notifications

Approved scope expansion, 2026-08-11 — see [01 §6.1](./01-project-requirements.md) for the decision and
the five events, and [05 §1.8](./05-backend-schema-api.md) for the table contract. This section is the
architecture.

### 17.1 Why a transactional outbox

Sending mail inline from a request handler couples a user's write to a third party: a slow provider
makes `POST /api/issues/:issueId/comments` slow, and a failing one either fails the comment or silently
drops the notification. Both are worse than the problem being solved.

So the notification is a **row, not a call**. Enqueuing is one `INSERT` in the transaction that is
already committing the domain change, which costs nothing measurable and cannot fail independently of
the change itself. Delivery happens afterwards, in a separate pass, where a failure is retriable and
visible instead of user-facing. This is the standard transactional-outbox pattern, and it needs no
broker — the outbox is a Postgres table and the "worker" is a `setInterval`.

### 17.2 Module layout and data flow

```
issues / comments / projects service          notifications.service
  ── inside prisma.$transaction(tx) ─────►      filterProjectMembers(tx, …)   (shared/permissions.ts)
                                                └─► tx.notificationOutbox.createMany(PENDING rows)
                                    COMMIT
                                      │
  notifications.worker (setInterval)  │        notifications.processor
  or drain.ts (one shot)  ────────────┴──────►   claim oldest PENDING (attempts += 1)
                                                 re-check membership → CANCELLED if lost
                                                 parse payload (notifications.schema)
                                                 render (email.templates)
                                                 send (email.provider)
                                                 → SENT | FAILED(lastError)
```

Layer rules from §2 hold unchanged: controllers are untouched, business services own the decision to
notify, and `notifications/` owns everything about notifications. `notifications/` has **no router and
no controller** — it is not an HTTP module.

### 17.3 Events, recipients, and who is never notified

The five events and their recipient sets are specified in [01 §6.1](./01-project-requirements.md). Three
rules apply to all of them:

1. **The actor is never a recipient of their own action.** Assigning an issue to yourself, commenting on
   your own issue, or closing an issue you reported sends nothing.
2. **A no-op change sends nothing.** A `PATCH` that writes the same status, the same priority, or the
   same assignee produces no row. "Assigned" means the assignee actually changed to a non-null user —
   which includes creating an issue with an assignee — and clearing an assignee notifies nobody. The
   recipient set for an update is derived *after* the write, so it reflects the post-update assignee.
3. **Non-members are never recipients.** Every candidate set is filtered through
   `filterProjectMembers()` in `backend/src/shared/permissions.ts`, so all membership logic still lives
   in exactly one module (INVARIANTS #2). A stale assignee reference or a since-removed reporter is
   dropped rather than mailed.

### 17.4 Deep-link security model

An email's only interactive element is a link to an existing SPA route, built **only** from
`APP_BASE_URL`. The link is not a capability:

- It contains no JWT, no session identifier, no signed authorisation token, and no provider credential.
  Nothing in it can be replayed for access.
- Clicking it loads the SPA route. `ProtectedRoute` sends an unauthenticated visitor to `/login` while
  preserving the intended path in router state, so login continues to the resource.
- After login, every request the page makes is authorised the same way every other request is: the
  backend re-derives membership and role from the database (§6).
- A recipient who was removed from the project after the email was sent therefore gets the ordinary
  protected-resource behaviour — `404`, so the resource's existence is never confirmed. The email being
  in their inbox changes nothing.

Belt and braces: the processor re-checks membership immediately before sending and marks a suppressed
row `CANCELLED`, so in the normal case the email is not sent at all.

### 17.5 Providers, local behaviour, and production

`EmailProvider` is a two-member interface (`name`, `send(message)`), selected once from
`EMAIL_PROVIDER`:

| Variant | Behaviour |
|---------|-----------|
| `console` (default) | Logs one line through the existing tiny logger: **masked** recipient (`r***@example.com`), subject and the plain deep link — never the rendered body and never a full address, so a shared terminal or log aggregator does not become a copy of everyone's notifications or a harvestable list of user emails |
| `noop` | Discards the message. For CI and for tests that assert nothing was sent |

**Production posture, decided explicitly.** `console` is a development aid, and until a real provider
exists a deployment has no way to actually deliver mail. Production must therefore set
`EMAIL_PROVIDER=noop` rather than inherit the `console` default: notifications then accumulate as
`PENDING` outbox rows that a real provider can drain later, instead of streaming a per-recipient audit
trail into the platform's log aggregator for the life of the deployment. Address masking makes the
`console` line safe to read; it does not make it the right thing to run in production.

Neither implementation imports a client, opens a socket, or makes an outbound request, so **no test and
no local run can send real mail**. Tests inject a recording provider through the processor's `provider`
option; there is no mutable global to reset between tests.

**No real provider is implemented.** Adding one means a new `EMAIL_PROVIDER` variant — the `switch` is
exhaustive, so a new enum member fails typecheck until it is handled — whose credentials come only from
environment variables or platform secrets and never from committed values.

**Processing.** Two interchangeable drivers, both calling the same `processPendingNotifications`:

| Driver | How it runs |
|--------|-------------|
| `notifications.worker.ts` | `setInterval` every `NOTIFICATIONS_POLL_INTERVAL_MS`, started by `server.ts` and stopped on shutdown. Skips a tick while a previous pass is still in flight, `unref`s its timer so it cannot hold the process open, and is disabled entirely under `NODE_ENV=test` or when the interval is `0` |
| `drain.ts` | One batch, then exit — `npm run notifications:drain`. Exits non-zero only if the pass itself throws; an individual notification failing is a recorded outcome, not a command failure |

In production, use one or the other: the in-process interval, or `NOTIFICATIONS_POLL_INTERVAL_MS=0`
plus an external scheduler running the drain. On Railway the latter would be a scheduled job, for the
same reason migrations run as a pre-deploy step rather than at container start (§16.1): a scheduled
one-shot runs once per tick instead of once per replica.

### 17.6 Delivery guarantees, and what is deliberately not built

**What the outbox guarantees.** *At-least-once intent durability.* The intent commits with the domain
change, so a crash between the write and the send cannot lose a notification. A row is claimed before
the provider is called, by a conditional update on `(id, status, attempts)` that only increments
`attempts`: exactly one concurrent pass can win, and because the row stays `PENDING` there is no
in-flight state a dying process could strand. Retries are bounded by `NOTIFICATIONS_MAX_ATTEMPTS`; after
that the row is `FAILED` with its `lastError` and is not picked up again. `lastError` is operator-facing
text — message only, single-lined, connection strings and embedded credentials redacted, length-capped —
never a stack trace or an environment value.

A row is `CANCELLED`, never sent, when the pre-send check finds the recipient is no longer a project
member or no longer exists. A payload that fails its Zod schema is `FAILED` immediately rather than
retried, because re-reading the same stored value cannot start matching.

**What it does not guarantee.** *Exactly-once delivery.* If a provider send succeeds but the subsequent
status write fails, a later pass can send the same email again. Duplicate mail is the accepted failure
mode; a lost notification is not. There is also no ordering guarantee beyond oldest-first within a
batch.

Deliberately deferred, and out of scope for this assignment: per-recipient rate limiting or digesting,
notification preferences and unsubscribe, bounce and complaint handling, dead-letter reprocessing
tooling, and any distributed job platform (Redis, Kafka, RabbitMQ, SQS — all still rejected by
[01 §6.1](./01-project-requirements.md)).

**Retention is also deferred, and it is a real long-run gap rather than a non-issue.** Terminal rows
(`SENT`, `FAILED`, `CANCELLED`) are never purged, so `NotificationOutbox` grows without bound for the
life of a deployment. Nothing in the current volume makes that urgent — one row per notified recipient
per event, on a project tracker — and the honest reason it is not built is that a retention job is
scheduling infrastructure this assignment's scope rejects. The shape it would take is already available:
a one-shot script alongside `drain.ts`, deleting terminal rows past a cutoff, run by whatever schedules
the drain. Recorded here rather than left for someone to discover from a disk alert.
