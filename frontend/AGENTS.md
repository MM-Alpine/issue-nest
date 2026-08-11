<!-- ac-start-project:v5-managed:start -->
# Scoped project instructions — `frontend/`

These instructions supplement the repository-root `AGENTS.md` and apply only while working in this project area. Keep cross-cutting policy in the root contract; the detailed invariants below are scoped here to avoid consuming unrelated session context.

## Scoped project invariants

### frontend-conventions

**Invariant:** Server state in TanStack Query, filter state in the URL, role-gated UI is usability only, four states on every data view, accessibility basics.

The frontend is a Vite + React 19 SPA with no component library and no client state manager.

- Server state lives in TanStack Query. React Context holds auth only. Do not add Redux, Zustand, Axios, a component library, an icon package or a date library — docs/02 §1 rejects each by name.
- Issue-list filter state lives in the URL via `useSearchParams`, not component state, so a filtered list is shareable and reload-safe, and the query string is the TanStack Query cache key. Keep the controls and the query key in sync.
- API access goes through the `src/api/client.ts` fetch wrapper: base URL, bearer header, and error-envelope to `ApiError` translation. A `401` from any request clears the token and redirects to `/login`.
- Role-gated controls are hidden for usability only. The server re-derives permission on every mutation, so never treat `viewerRole` as a security boundary, and always handle the `403`/`404`/`409`/`422` responses in the UI.
- Every data-driven view handles all four states — loading, empty, error and content — using the existing `States`, `Skeleton` and `Spinner` primitives. Every mutation gives feedback through the toast provider.
- Forms validate with Zod, and `error.details` from the API maps straight onto inline field errors.
- Accessibility is required, not optional: labelled inputs, a visible focus ring on every interactive element, keyboard-operable controls with focus management and a focus trap in modals/drawers, `aria-*` on modals/drawers/toasts, and colour never as the sole carrier of meaning. Honour `prefers-reduced-motion`.
- The app must stay usable at 360px, 768px and 1280px.
- The implemented visual language is the blue-prototype design system in `src/styles/blue-prototype.css` plus Tailwind 4 utilities; it supersedes the indigo token table in docs/03 §2. Reuse its CSS custom properties rather than introducing new colour values.
- There is deliberately no frontend test suite (docs/01 §6); do not add one without an explicit scope decision.

Sources:
- `docs/02 §1/§4, docs/03 §7/§8/§9, docs/01 §8`
<!-- ac-start-project:v5-managed:end -->
