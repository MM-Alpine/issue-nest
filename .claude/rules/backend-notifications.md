---
paths:
  - "backend/src/modules/notifications/**"
  - "backend/src/modules/issues/issues.service.ts"
  - "backend/src/modules/comments/comments.service.ts"
  - "backend/src/modules/projects/projects.service.ts"
---
<!-- ac-start-project:v5-managed -->

# backend-notifications

Email notifications are approved scope (docs/01 §6.1, 2026-08-11) delivered by a transactional outbox. `notifications/` has no router and no controller; the expansion added no endpoint, no UI and no dependency.

- **A recipient must be a current project member, checked twice** — at enqueue inside the domain transaction and again immediately before sending. Only `filterProjectMembers` in `shared/permissions.ts` decides eligibility; a recipient who lost access is `CANCELLED`, never mailed.
- **An email link carries no authorisation of any kind** — no JWT, session, signed token, credential or query string. Build it only from `APP_BASE_URL` plus an existing SPA path.
- **Email content is whitelisted** — project name/key, issue title, a short action summary, the actor's display name, the from/to values and the deep link. Never a description, a comment body, another user's email address, or an id the recipient could not already see. HTML-escape every dynamic value.
- **The outbox row is written on the same `tx` handle as the domain change that caused it.** Never send mail inline in a request; delivery is always out of band.
- **The notification path is never an authorization mechanism** — receiving an email grants nothing, and no outbox row, link or recipient list is evidence of access.

Recipient sets, the actor/no-op exclusions, the `console`/`noop` providers, env defaults and delivery guarantees are in docs/02 §17.

Sources:
- `docs/architecture/INVARIANTS.md #19-#23, docs/02 §17, docs/01 §6.1, docs/05 §1.8`
