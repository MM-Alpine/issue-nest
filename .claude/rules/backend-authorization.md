---
paths:
  - "backend/src/**"
---
<!-- ac-start-project:v5-managed -->

# backend-authorization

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
