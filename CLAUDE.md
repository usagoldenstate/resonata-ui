# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

- `npm run dev` — start Next.js dev server at http://localhost:3000
- `npm run build` — production build (fails on a TypeScript error)
- `npm run start` — serve the production build
- `npm run lint` — `eslint .`
- `npm run typecheck` — generates Next's route types, then `tsc --noEmit`
- `npm test` — the unit tests, `node --test tests/*.test.mjs` (Node's built-in runner, importing the `.ts` files in `lib/` directly). Keep logic worth testing in a pure `lib/` file so these can load it.
- `npm run check` — lint, typecheck and tests; `.github/workflows/ci.yml` runs this and the build on every push and pull request

## Architecture

This is a Next.js 16 App Router + React 19 admin UI for the Resonata voice-agent backend. It is UI-only: every page talks directly to a FastAPI backend from the browser; the only server route is `app/csp-report/route.ts`, a sink for browser CSP violation reports.

### Security headers + CSP (`lib/csp.ts`, `proxy.ts`, `next.config.mjs`)

A nonce-based Content-Security-Policy is built per-request in `proxy.ts` and enforced. Anything that loads from or connects to a **new external domain** must be allowlisted in `lib/csp.ts` or the browser blocks it (violations POST to `/csp-report` and appear in the devtools console / Vercel logs). Clerk's domains are derived from the publishable key. The per-request nonce is why all pages render dynamically (`headers()` in `app/layout.tsx` feeds it to `ClerkProvider`). `img-src` allows only our own assets, `data:`/`blob:` and Clerk's image CDN: text written by the insights chat model must never be able to load an image from elsewhere. For the same reason `components/reporting-chat/chat-message.tsx` renders no images and keeps only links of the exact form `/call-log?q=<id>`. Static fallback headers (`frame-ancestors`, `nosniff`, etc.) live in `next.config.mjs`, which also sends `Referrer-Policy: no-referrer` on the token pages below.

Public routes (no Clerk session) are listed in `proxy.ts`: sign-in/up, `/csp-report`, and the two pages opened from sales emails, `/inquiry/[token]` and `/recording/[token]`, where the signed token in the URL is the authorization.

### Backend boundary (`lib/api.ts`, `lib/env.ts`)

All backend calls go through the `api<T>(path, opts)` wrapper in `lib/api.ts`. It:

- Prefixes `NEXT_PUBLIC_API_URL` (set per-env; points at FastAPI, e.g. `http://localhost:8000` in dev).
- Reads the Clerk session token from the bridge mounted in `app/(protected)/layout.tsx` and sends it as `Authorization: Bearer ...`.
- Sends `ngrok-skip-browser-warning: true` so ngrok-fronted dev backends work.
- On a backend 401, repeats the request once with a fresh token. If that is refused too, one shared sign-out clears the stored hotel scope (`resonata.hotel_scope` + the legacy `resonata.selected_hotel_id`) and goes to `/sign-in`; with unsaved edits, the protected layout keeps the page mounted and asks first (`components/session-ended-dialog.tsx`); after "Stay on this page" only a refused save asks again, not a refused read.
- Gives up after two minutes; pass `timeoutMs` (`LONG_TIMEOUT_MS`) for work known to run longer.
- `withQuery` emits a `string[]` param as a repeated key (`?hotel_id=a&hotel_id=b`, blanks dropped, de-duplicated) — how the backend's multi-hotel scope reads it.
- Throws `ApiError` (with status + parsed body) on non-2xx. Show errors with `describeApiError(error, fallback?)` from `lib/api-error.ts`, which prefers the server's reason; do not write local formatters.

When adding backend calls, always go through `api()`; do not call `fetch` directly. Streams use `apiStream()` / `apiStreamForm()` from the same file, read with `readSseEvents` (`lib/sse.ts`).

### Loading data (`hooks/use-scoped-swr.ts`)

Pages read with SWR. Plain `useSWR` shows only the current key's data. Use `useScopedSWR(scope, key, fetcher)` where a list or report should stay painted while its filter, page or dates change: it keeps the previous data only within one scope (the hotel ids, or the record id). Do not set `keepPreviousData` globally.

### Hotel selection (`lib/hotel-context.tsx`)

`<HotelProvider>` is mounted only after Clerk reports `isLoaded && isSignedIn` in `app/(protected)/layout.tsx`. It loads `GET /api/v1/me/hotels` once on mount and falls back to the first accessible active hotel on first load.

The selection is a **scope**: one hotel (`{kind: "hotel", hotelId}`) or one organization — a management company's portfolio, every accessible hotel with that `organization_id` (`{kind: "org", organizationId}`). Only the scope's identity is persisted (`localStorage` `resonata.hotel_scope`; the legacy `resonata.selected_hotel_id` is migrated on read), and an org's hotel list is recomputed from every fresh `/me/hotels` response so membership changes and revoked grants take effect on the next load. A `?hotel_id=` URL param (the sales email's "open the call" link) always forces single-hotel scope. The sidebar groups hotels under their organization and offers "<Org> (N hotels)" once a group spans two or more visible hotels (N is the user's accessible subset, so the label is honest for a partial grant).

`useHotel()` exposes `hotelId` (null in org mode), `scope`, `scopeHotels`, `scopeLabel`, `organizations`, `setHotelId`, `setScope`. Only `/call-log` and `/sales-inquiries` render a whole organization (rows carry a hotel badge; requests send `hotel_id` repeated; the backend applies dates hotel-locally per hotel; the sales page fetches each hotel's roster — the owner filter merges them, editing uses the row's hotel roster, and detail/patch calls are keyed by the row's own `hotel_id`). Every other route is single-hotel: `ScopeGate` in the protected layout swaps it for the shared `SingleHotelRequired` prompt while the scope is an organization (allowlist `PORTFOLIO_ROUTES` — a new page gets the safe behaviour for free; never fall back to the first hotel silently). Organizations are created/renamed under Dev Pages → Organizations, attached per hotel on Settings (platform admin), and granted per user on Dev Pages → User Access (invite form, manual grant, org chips).

### Product lines (`lib/product-lines.ts`)

Each hotel carries `lines` (`reservations` | `sales` | `both`) on its `/me/hotels` item — which products it bought. `useHotel().scopeLines` is the union across the scope (null until the list loads; a missing field reads as `reservations`, so an older backend degrades to today's reservations UI). `LINE_RULES` in `lib/product-lines.ts` is the single map of line-specific routes (`/`, `/reporting/*`, `/faqs`, `/knowledge-suggestions`, `/room-mapping`, `/rate-mapping` → reservations; `/reporting/revenue`, `/reporting/not-booked` → bookings; `/sales-inquiries`, `/agent-config/sales-script` → sales; everything else shared; the first match wins, so a narrower route goes above its prefix). `bookings` means a reservations line whose agent takes bookings, so an informational-only hotel (`informational_only`) loses those two reports. The map is used by both the sidebar (hides items) and `LineGate` in the protected layout (redirects a blocked page, including a bookmarked one, to `homeRouteFor` — `/sales-inquiries` for a sales-only scope, `/` otherwise). Add a new line-specific page there, not as a one-off check. Call Log pins a single-line scope to its line and shows the Line column/filter only for `both`; Agent Configuration renders Reservations/Sales tabs only for `both` hotels and saves only the fields of the hotel's lines (the transfer-departments PUT still round-trips every department's `sales_line_transfer`, chosen via the Sales section's dropdown). `lines` itself is set by platform admins in Settings → Products.

The home page (`/`) has two versions: hotels whose guest line only answers questions (`scopeLines.reservations && !scopeLines.bookings`) get `components/informational-dashboard.tsx`, everyone else the bookings dashboard. Every number on the informational one opens the calls it counts: build the link with `informationalCallsHref` and read it in the call log with `parseDrilldown` (both in `lib/informational-calls.ts`). `INFORMATIONAL_OUTCOMES` there is the only set of result labels for informational calls: the dashboard card, the call log filter and the row badges all read it.

The call log opens on the last 30 days; a link that carries a filter but no dates (one call's id, for example) covers all time.

### Feature flags + hidden pages

Pages that aren't wired to the backend yet are hidden behind `NEXT_PUBLIC_SHOW_*` env vars (see `.env.example`). The flags are enforced in **two** places that must stay in sync:

- `components/sidebar.tsx` hides nav items.
- `proxy.ts` combines Clerk route protection with direct-navigation redirects (including bookmarks) to `/knowledge-base` as the fallback.

`lib/env.ts` exports the parsed flags (`featureFlags`, `pageFlagByPrefix`, `dashboardVisible`). The dashboard lives at `/` and is handled as an exact-match special case in the proxy — do not add it to the prefix list. The proxy runs on Node.js, but `NEXT_PUBLIC_*` values are inlined at build time, so flag changes require a redeploy.

### Sidebar and unsaved edits (`components/sidebar.tsx`, `lib/unsaved-guard.ts`)

Navigation is grouped (Workspace, Reports, Agent, Manage) with a "Find a page" search over the visible items. A page with unsaved edits calls `registerUnsavedGuard`; every link or hotel switch that leaves it must call `confirmDiscardUnsaved()` first, as the sidebar does.

### Rate Mapping (`/rate-mapping`, `components/rate-mapping.tsx`, `lib/rate-mapping.ts`)

Platform admins choose which OPERA or Cloudbeds rates the agent may offer and how it describes them; the sidebar shows it only for those two PMSs. The save sends the catalog's `revision` and the backend answers 409 when something changed since it loaded. The Cloudbeds "Cancellation & deposit policy" card in Settings first asks where the policy comes from: `smart` (each reservation's own Cloudbeds policy; no typed deadline is shown or sent, and the server refuses one) or `legacy` (the typed deadline). For `legacy` it previews the agent's sentence with `lib/cloudbeds-policy.ts`, which repeats the backend's wording (`schemas/cloudbeds_cancellation.py`): change both together.

### Agent voice (`components/agent-voice-card.tsx`)

The choices come from the backend (`HotelDetail.voice_options`). Each voice needs two samples here, `public/voice-samples/<id>-en.mp3` and `-es.mp3`.

### Knowledge Base serialization (`lib/knowledge-serialize.ts`)

The Knowledge Base editor stores rich sections (plain field lists, catalog tables, pool cards, venue cards) in-memory. `sectionsToEntries` flattens each section into two backend fields:

- `content` — human-readable text the voice agent reads in its system prompt. Metadata like confidence/source is stripped so the LLM doesn't read editor state aloud.
- `structured_content` — the raw UI section, persisted verbatim so the editor rehydrates losslessly.

`entriesToSections` rehydrates, preferring `structured_content` and falling back to a single-field placeholder for legacy YAML-seeded rows. When adding a new section type, update both the `renderSectionContent` switch and the `Section` union.

### Knowledge Base sources, review and documents

- **Sources and history** (`lib/kb-sources.ts`). Each value carries `citations` (`web`/`document`/`manual`) and its last 3 previous values (`HISTORY_LIMIT`, same constant as the backend's `services/knowledge_sources.py`). The browser only marks an edit `pending`; the server stamps who and when on save.
- **Review.** There are no confidence badges. The editor flags "Needs review" (researcher level `review`), "Weakly sourced" (`likely`) and "Missing" (an empty value; "No" is an answer), and Resolve confirms the exact current value. Editing a value settles its review.
- **Add from document** (`components/knowledge-base/document-import.tsx`, `lib/kb-documents.ts`, `lib/kb-document-upload.ts`). The backend extracts facts from a PDF or DOCX (30 MB max here); the operator reviews them against the current editor, unsaved edits included. Nothing is selected by default, a conflict keeps the current value unless changed, and staff-only facts are never bulk-selected. Accepted facts go live only on Save. A review in progress is kept in `sessionStorage` per hotel.
- **Website rescans** keep hand-edited fields, custom sections and rows accepted from a document (`lib/research-merge.ts`).
- **Save size.** `lib/kb-limits.ts` checks the request's byte size before sending. `NEXT_PUBLIC_KB_SAVE_BYTES` must match the backend's `MAX_REQUEST_BODY_BYTES_KB_SAVE`.
- **KB Suggestions** (`/knowledge-suggestions`, `lib/kb-suggestions.ts`) lists questions the agent couldn't answer or answered against the knowledge base. The page and the sidebar badge share SWR keys, so changing a status updates both.

### UI stack

- shadcn/ui (style: `new-york`, base color: `neutral`) — config in `components.json`, components in `components/ui/`. Aliases: `@/components`, `@/components/ui`, `@/lib`, `@/hooks`.
- Tailwind v4 (`@tailwindcss/postcss`), global CSS at `app/globals.css`, CSS variables enabled.
- `lucide-react` for icons, `sonner` for toasts, `recharts` for charts, `react-hook-form` for forms.

## Notes

- This repo is linked to a v0 project; v0 should work on its own branch and land through a pull request (see README). Every merge to `main` deploys via Vercel. Be aware that v0-generated commits may land alongside hand edits.
- `next.config.mjs` has `images.unoptimized: true`.
