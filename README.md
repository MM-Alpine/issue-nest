# IssueHub

IssueHub is a lightweight, multi-project issue tracker for small teams. Users can create projects,
manage project membership, file issues, assign work, track status and priority, search and filter
issue lists, and discuss issues through comments.

The application is split into two independently runnable services:

- **Backend:** Node.js 20, Express 5, TypeScript, Prisma, PostgreSQL, Zod, JWT, Vitest, Supertest
- **Frontend:** React 19, Vite, TypeScript, React Router, TanStack Query, Tailwind CSS

## Quick Start

### Prerequisites

- Node.js 20+
- npm
- Docker

### 1. Configure Environment

```bash
cp .env.example .env
```

The root `.env` file is the single source for local configuration. Docker Compose reads it when
starting PostgreSQL, backend scripts read it before running Prisma, tests, or the API, and Vite reads
it before starting the frontend.

#### PostgreSQL

| Variable | Description |
|---|---|
| `POSTGRES_HOST` | Host used by backend scripts to connect to PostgreSQL |
| `POSTGRES_USER` | Local PostgreSQL user |
| `POSTGRES_PASSWORD` | Local PostgreSQL password |
| `POSTGRES_DB` | Local application database created by the Postgres container |
| `POSTGRES_TEST_DB` | Local test database created by the init script on a fresh volume |
| `POSTGRES_PORT` | Host port mapped to PostgreSQL port `5432` |

#### Backend and Frontend

| Variable | Description |
|---|---|
| `JWT_SECRET` | Local HS256 signing secret, minimum 32 characters |
| `JWT_EXPIRES_IN` | JWT lifetime |
| `PORT` | API port |
| `CORS_ORIGIN` | Allowed frontend origin |
| `NODE_ENV` | Runtime environment |
| `VITE_API_URL` | Backend API base URL |

#### Email notifications

All six have working defaults, so an existing `.env` needs no edits. None of them is a secret.

| Variable | Default | Description |
|---|---|---|
| `APP_BASE_URL` | `http://localhost:5173` | Origin every email deep link is built from. Absolute `http(s)` URL; a trailing slash is trimmed |
| `EMAIL_PROVIDER` | `console` | `console` logs each email to the server output, `noop` discards it. Neither opens a network connection |
| `EMAIL_FROM` | `IssueHub <no-reply@issuehub.local>` | `From` header on rendered notifications |
| `NOTIFICATIONS_MAX_ATTEMPTS` | `3` | Delivery attempts before a notification is parked as failed |
| `NOTIFICATIONS_BATCH_SIZE` | `20` | Notifications processed per pass |
| `NOTIFICATIONS_POLL_INTERVAL_MS` | `15000` | Background drain interval in ms; `0` disables it |

### 2. Start PostgreSQL

```bash
docker compose up -d
```

With the default environment values, Compose creates two local databases:

- `issuehub_dev`
- `issuehub_test`

### 3. Start the Backend

From the repository root:

```bash
cd backend
npm install
npm run prisma:generate
npm run db:migrate:deploy
npm run db:seed
npm run dev
```

Backend URL: `http://localhost:4000`

### 4. Start the Frontend

Open a second terminal from the repository root:

```bash
cd frontend
npm install
npm run dev
```

Frontend URL: `http://localhost:5173`

## Scripts

### Quality Gate

The repository-wide gate is a single Python entry point (requires Python 3, no extra packages). It
reads `agent-policy.json` and runs the real per-app commands.

| Command | Description |
|---|---|
| `python3 -B scripts/agent/check.py --profile task` | Fast, Docker-free: backend typecheck + lint + unit tests, frontend typecheck + lint |
| `python3 -B scripts/agent/check.py --profile feature` | Adds the full backend suite (`npm test`) — needs the Postgres container running |
| `python3 -B scripts/agent/check.py --profile migration` | Feature checks for a schema change |
| `python3 -B scripts/agent/check.py --profile release` | Adds backend coverage (≥70% lines) and the frontend production build |
| `python3 -B scripts/agent/status.py` | Prints project readiness, controls, review capabilities and known drift |

Setting up a clean checkout is the [Quick Start](#quick-start) sequence above.

### Backend

Run from `backend/`.

| Command | Description |
|---|---|
| `npm run dev` | Start the API in watch mode |
| `npm run build` | Compile TypeScript to `dist/` |
| `npm start` | Run the compiled API |
| `npm run typecheck` | Type-check backend code |
| `npm run lint` | Run ESLint |
| `npm test` | Run unit and integration tests |
| `npm run test:unit` | Run database-free unit tests |
| `npm run test:coverage` | Run tests with coverage |
| `npm run prisma:generate` | Generate Prisma Client |
| `npm run db:migrate:dev` | Create and apply a development migration |
| `npm run db:migrate:deploy` | Apply committed migrations |
| `npm run db:seed` | Seed local data |
| `npm run notifications:drain` | Deliver all pending email notifications once, then exit |

### Frontend

Run from `frontend/`.

| Command | Description |
|---|---|
| `npm run dev` | Start Vite dev server |
| `npm run build` | Type-check and build the optimized frontend bundle |
| `npm run preview` | Serve the built frontend bundle locally |
| `npm run typecheck` | Type-check frontend code |
| `npm run lint` | Run ESLint |

---


## Architecture

```text
React SPA (:5173)
  -> fetch client with Bearer JWT
  -> Express API (:4000)
  -> Prisma Client
  -> PostgreSQL 16
```

### Backend Structure

```text
backend/src/
  config/          environment validation
  lib/             Prisma, JWT, password hashing, errors, logging
  middleware/      auth, validation, error handling, not found handling
  modules/         auth, projects, issues, comments, health, notifications
  shared/          selectors, permissions, pagination, shared schemas
  app.ts           Express app factory
  server.ts        process entry point
```

Request flow:

```text
cors -> express.json -> router -> authenticate -> validate -> controller -> service -> Prisma
```

Controllers handle HTTP concerns. Services own business rules, authorization checks, and database
operations.

### Frontend Structure

```text
frontend/src/
  api/             API client and resource modules
  components/      shared UI primitives
  features/        auth, projects, issues, comments
  layouts/         application and auth layouts
  pages/           route-level screens
  routes/          React Router configuration
  types/           API-facing TypeScript types
  utils/           labels and formatting helpers
```

The frontend stores the JWT in `localStorage`, restores the session through `/api/me`, and uses
TanStack Query for request state and cache invalidation.

## API Overview

Base URL: `http://localhost:4000`

| Method | Path | Description |
|---|---|---|
| `POST` | `/api/auth/signup` | Create account |
| `POST` | `/api/auth/login` | Authenticate and return JWT |
| `POST` | `/api/auth/logout` | Logout endpoint |
| `GET` | `/api/me` | Current authenticated user |
| `GET` | `/api/health` | Health check |
| `GET` | `/api/projects` | List accessible projects |
| `POST` | `/api/projects` | Create project |
| `GET` | `/api/projects/:projectId` | Project detail |
| `GET` | `/api/projects/:projectId/members` | List members |
| `GET` | `/api/projects/:projectId/member-candidates` | List users who can be added to a project |
| `POST` | `/api/projects/:projectId/members` | Add member |
| `PATCH` | `/api/projects/:projectId/members/:userId` | Update member role |
| `DELETE` | `/api/projects/:projectId/members/:userId` | Remove member |
| `GET` | `/api/projects/:projectId/issues` | List issues |
| `POST` | `/api/projects/:projectId/issues` | Create issue |
| `GET` | `/api/issues/:issueId` | Issue detail |
| `PATCH` | `/api/issues/:issueId` | Update issue |
| `DELETE` | `/api/issues/:issueId` | Delete issue |
| `GET` | `/api/issues/:issueId/comments` | List comments |
| `POST` | `/api/issues/:issueId/comments` | Add comment |

Issue list query parameters:

| Parameter | Description |
|---|---|
| `q` | Case-insensitive title search |
| `status` | Filter by issue status |
| `priority` | Filter by issue priority |
| `assignee` | User id or `unassigned` |
| `mine` | `true` or `false`; when true, returns issues assigned to or reported by the current user |
| `sort` | `createdAt`, `priority`, or `status` |
| `order` | `asc` or `desc` |
| `page` | Page number, starting at 1 |
| `pageSize` | Page size, capped by API validation |

All errors use the same envelope:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Invalid request body",
    "details": {
      "title": ["Title is required"]
    }
  }
}
```

---

## Email Notifications

IssueHub sends email notifications for five events. There is **no notification endpoint and no
notification UI** — an email is a side effect of an ordinary API call, and its only interactive element
is a link back into the app.

| Event | Who is emailed |
|---|---|
| Member added to a project | The added user |
| Issue assigned | The new assignee, when the assignee actually changed |
| Comment added | The issue's reporter and current assignee |
| Status changed | The issue's reporter and current assignee |
| Priority changed | The issue's reporter and current assignee |

The user who performed the action is never emailed about it, a change that changed nothing emails
nobody, and only current project members are ever recipients — membership is re-checked immediately
before sending, so someone removed from a project in the meantime is suppressed rather than mailed.

**No real email is ever sent locally or in tests.** The two shipped providers are `console` (logs a
one-line summary — recipient, subject, link) and `noop` (discards), and neither opens a network
connection. No mail SDK is installed.

### Seeing notifications locally

With the default `EMAIL_PROVIDER=console`, notifications are drained by a background interval in the
running API and each delivery prints one line to the backend's output:

```text
email[console] to=ravi.menon@fuser.dev subject="[FUS] Assigned to you: Login button misaligned" link=http://localhost:5173/issues/c...
```

To flush the queue immediately instead of waiting for the interval:

```bash
cd backend
npm run notifications:drain
```

Set `NOTIFICATIONS_POLL_INTERVAL_MS=0` to turn the background interval off and drain only on demand.

### How it works, briefly

Each notification is written to a `NotificationOutbox` row **in the same database transaction as the
change that caused it**, then delivered by a separate pass. A slow or failing mail provider therefore
cannot slow down or fail a user's request, and a committed change cannot lose its notification. Failed
sends are retried up to `NOTIFICATIONS_MAX_ATTEMPTS` and then parked. Duplicate delivery is possible in
a narrow crash window; losing a notification is not.

Emails carry only the project name and key, the issue title, a short action summary, who acted, and the
link. **Never** an issue description, a comment body, or anyone else's email address. The link contains
no token of any kind — following it takes you to the normal login screen if you are signed out, and the
API re-checks your membership on every request afterwards.

Details: `docs/01-project-requirements.md` §6.1 (scope decision), `docs/02-technical-requirements.md`
§17 (architecture and limitations), `docs/05-backend-schema-api.md` §1.8 (table contract),
`docs/04-application-flow.md` §18–§19 (flows).

---

## Database and Migrations

Prisma schema: `backend/prisma/schema.prisma`

Migration files: `backend/prisma/migrations/`

Use committed migrations for schema changes:

```bash
cd backend
npm run db:migrate:dev -- --name <migration_name>
```

Apply existing migrations:

```bash
cd backend
npm run db:migrate:deploy
```

Regenerate Prisma Client after schema changes:

```bash
cd backend
npm run prisma:generate
```

---

## Testing and Quality

Run the full project quality gate (start Postgres first — the integration suite needs it):

```bash
docker compose up -d
python3 -B scripts/agent/check.py --profile feature
```

Run backend tests directly:

```bash
cd backend
npm test
```

Run frontend checks directly:

```bash
cd frontend
npm run typecheck
npm run lint
npm run build
```

The backend test suite includes:

- Unit tests for pure logic and permission rules
- Integration tests through the real Express app
- PostgreSQL-backed test database
- Migration verification
- Error-envelope and authorization coverage
- Notification recipient rules, email rendering/escaping, and outbox delivery — with a recording
  provider injected into the processor, so no test can send real mail

---

## Build

Backend:

```bash
cd backend
npm run build
npm start
```

Frontend:

```bash
cd frontend
npm run build
npm run preview
```

---

## Repository Layout

```text
backend/                 Express API, Prisma schema, migrations, seed data, tests
frontend/                React single-page application
docker/                  PostgreSQL initialization scripts
docs/                    Technical and product documentation
scripts/agent/           Quality gate and safety scripts used by the AI-agent harness
docker-compose.yml       Local PostgreSQL 16 setup
AGENTS.md / CLAUDE.md    Operating contract for AI coding agents (see agent-policy.json)
```

Additional technical documentation is available in `docs/`.
