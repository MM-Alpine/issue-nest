---
name: local-bootstrap
description: "Bring a clean checkout to a running, seeded local stack: root .env, Docker Postgres with both databases, per-app installs, Prisma client, committed migrations, seed data."
---

<!-- ac-start-project:v5-managed -->
# local-bootstrap

Bring a clean checkout to a running, seeded local stack: root .env, Docker Postgres with both databases, per-app installs, Prisma client, committed migrations, seed data.

## Prerequisite gate

Run `python3 -B scripts/agent/agent.py procedure-ready --name local-bootstrap` before executing this workflow. If it returns `NOT_READY`, stop; do not invent missing paths, services, commands, or approvals.

## Procedure

1. `cp .env.example .env` if `.env` does not exist. The root `.env` is the single local configuration source — Compose, the backend scripts and Vite all read it. Never overwrite an existing `.env`, and never print its contents.
2. `docker compose up -d` from the repository root. On a fresh volume `docker/init-test-db.sh` creates both `issuehub_dev` and `issuehub_test`. If the test database is missing, the volume is not fresh — `docker compose down -v` first (this destroys local data and needs approval).
3. Wait for the container healthcheck to pass (`docker compose ps`).
4. `cd backend && npm install && npm run prisma:generate`.
5. `npm run db:migrate:deploy` to apply the committed migrations (approval required — this mutates a database). Use `db:migrate:dev` only when you are creating a new migration.
6. `npm run db:seed` for demo data.
7. `cd ../frontend && npm install`.
8. Verify: `cd ../backend && npm run test:unit` passes without Docker, and `npm test` passes with the container up.

Backend dev server is `npm run dev` (http://localhost:4000); frontend is `npm run dev` (http://localhost:5173).

## Completion

Run the applicable completion gate after the procedure (`--profile auto` unless this procedure explicitly requires a stronger profile). High-impact actions remain subject to `PreToolUse` approval/deny policy at the actual tool call.
