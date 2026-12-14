# API Reference

All routes live under `src/app/api/`. Money is in integer **cents**. JSON unless
noted. Errors are `{ "error": "message" }` with an appropriate status.

> Covers the SSS snack kiosk + admin. The **PPP bar** routes (`/api/ppp/*`,
> `/api/admin/ppp/*`, `/api/auth/card-login`, `/api/auth/set-password`) are listed
> in [PPP.md](PPP.md#api-reference-ppp).

Authorisation classes:
- **Public** — no auth.
- **Shop token** — requires a valid `ShopSession` token (passed in the body or `?token=`).
- **Registration token** — requires a valid `CardRegistration` token.
- **Admin** — requires a valid admin session cookie for the right site (`requireSss()` on the SSS, `requirePpp()` on the PPP, `requireMemberAdmin()` for the shared member routes, `requireOverallAdmin()` for `/api/admin/accounts`); returns `401` otherwise. PPP data is scoped to the login's association — another association's record answers `404`.

---

## Public

### `GET /api/health`
Healthcheck used by Railway. Returns `200`.

### `GET /api/products`
Published, non-archived products for the kiosk. **Trimmed** payload — no internal
fields are exposed.
```json
{ "products": [
  { "id": "…", "name": "Mars", "price": 100, "imageUrl": null,
    "stock": null, "category": { "name": "Snacks" } }
] }
```

### `POST /api/card/scan`  · rate-limited 30/min/IP
Body `{ "uid": "AABBCCDD" }`. Looks up the card.
- `200 { "token": "…" }` — registered & active member; creates a fresh shop session. **No member data is returned.**
- `404 { "error": "Card not registered" }`
- `403 { "error": "Member inactive" }`

### `POST /api/card/register`  · rate-limited 10/min/IP
Body `{ "uid": "...", "email": "..." }`. Starts card linking.
- `200 { "ok": true }` — email matched an active member; a verification email was sent.
- `404 { "code": "EMAIL_NOT_FOUND", "error": "Email not found" }`
- `403 { "code": "INACTIVE", "error": "This membership is inactive…" }`
- `409 { "error": "Card already registered" }`

### `GET /api/card/verify?token=…`
Returns an **HTML** confirmation page (not JSON). Validates the registration
token; renders a form that POSTs back. Does not link the card (so email link
pre-fetch can't). Invalid/expired/used tokens render an error page.

### `POST /api/card/verify`
Form post with `token`. Links the card to the member, marks the registration
used, and returns an HTML success page. Does **not** open a shop session.

### `GET /api/cart?token=…`  · shop token
The member's current cart.
```json
{ "invoice": { "id": "…", "totalCents": 300, "lines": [ … ] } | null,
  "memberFirstName": "Lennard" }
```
`memberFirstName` is only returned here, behind a valid token.

### `POST /api/cart`  · shop token
Body `{ "token": "...", "productId": "...", "delta": 1 | -1 }`. Adds/removes one
unit, upserts the concept invoice, recomputes the total, and extends the session.

### `DELETE /api/cart?token=…`  · shop token
Ends the shop session (used by the idle auto-reset). Always `200`.

### `POST /api/orders/confirm`  · shop token
Body `{ "token": "..." }`. Marks the concept invoice `CONFIRMED`, sets
`confirmedAt`, and deletes the shop session. `400` if the cart is empty.

### `GET /api/images/products/<filename>`
Serves a product image from the upload volume. Path-traversal guarded;
long-cache headers.

---

## Auth

### `POST /api/auth/login`  · rate-limited 10/min/IP, and 10 wrong passwords / 15 min per email (`429`)
Body `{ "email": "...", "password": "..." }`. On success sets an httpOnly
`session` cookie and returns `{ "ok": true, "role": "ADMIN", "home": "…" }`.
`401` on bad credentials. An email may have an admin and a bartender account: the
one whose password was entered signs in (both match → the admin account).
Sessions slide: admin 30 min idle, bartender 2 h, max 12 h.

### `GET /api/auth/ping`
`200 { ok: true }` while the session is valid (and slides it), else `401`. Used by
the admin pages' idle logout to keep an in-use session alive.

### `POST /api/auth/logout`
Clears the session cookie and deletes the DB session.

---

## Admin — all require an admin session

### `GET /api/admin/stats?range=7d|30d|90d|365d|all|since_export`
Aggregated sales over the timeframe (based on `CONFIRMED`/`EXPORTED` invoices).
`activeUsers` is the count of distinct members who purchased in the period.
`since_export` reports the still-**unbilled** sales (status `CONFIRMED` only) — the
money still to come since the last Congressus export; `lastExportAt` is that export's
timestamp (or `null` if nothing has been exported yet). The PPP dashboard's
`GET /api/admin/ppp/stats` takes the same `since_export` range (see [PPP.md](PPP.md)).
```json
{ "range": "30d", "lastExportAt": null, "revenueCents": 1910, "orderCount": 5, "itemsSold": 18,
  "avgOrderCents": 382, "activeUsers": 4,
  "topProducts": [ { "id": "…", "name": "Mars", "quantity": 9, "revenueCents": 900 } ],
  "topSpenders": [ { "id": "…", "name": "Jane Doe", "spentCents": 1270, "orderCount": 3 } ],
  "recentPurchases": [ { "id": "…", "memberName": "Jane Doe", "at": "2026-06-04T14:23:39Z",
    "totalCents": 175, "items": [ { "name": "Cola", "quantity": 1 } ] } ],
  "series": [ { "date": "2026-06-01", "revenueCents": 455 } ] }
```

### `GET /api/admin/members`
All members with their cards, sorted by name.

### `GET /api/admin/members/[id]`
Member dashboard data: member (roles, cards with UIDs), `sss`/`ppp` totals
(`spentCents`, `openCents` = confirmed but not yet exported, `orders`) and
`purchases` — every confirmed/exported SSS + PPP invoice with lines, newest first.
Page: `/admin/members/[id]` (linked from the Members list).

### `DELETE /api/admin/members/[id]/cards/[cardId]`
Unlinks one card (e.g. a **lost card**): deletes only that `Card` row. The member,
invoices and history stay; the UID becomes unregistered and can be linked again.

### `DELETE /api/admin/members/[id]`
Deletes a member. `409` while they have unbilled orders (SSS or PPP, `CONFIRMED`/
`EXPORTING`). With no purchase history the member is removed completely (cards,
shop sessions, abandoned carts). With exported history they are **anonymised**
instead: name → "Deleted member", email erased, cards/sessions/roles/carts and any
bartender-account link removed, `congressusId` → null, `deletedAt` set — so past
orders and revenue figures stay correct. Returns `{ ok, anonymised }`.

### `POST /api/admin/members/[id]/shop`
Opens the kiosk shop **as this member**: replaces their sessions, creates a
10-min shop session, returns `{ "token": "…" }`. The admin then navigates to
`/shop/<token>`.

### `POST /api/admin/members/sync`
Pulls all Primary + Secondary + Honorary members from Congressus and upserts them, then
prunes members missing from that list: **deleted** if they have no invoices (and no
bartender login), otherwise **deactivated** (purchases blocked; history kept).
Returns `{ created, updated, skipped, total, deleted, deactivated, openInvoices:
[{ name, openCents }], pruneSkipped }` — `openInvoices` = deactivated members with
unexported (CONFIRMED) orders; `pruneSkipped` is a message when the safety guard
(empty list or < half the active members) skipped the clean-up. `502` if the
Congressus fetch fails (nothing changed).

### `POST /api/webhooks/congressus/stress`
Stress's Congressus member webhook (Dimensie has none: `404`) (no login; carries the webhook secret as `X-Webhook-Token`, Basic auth or Congressus signature, see
`docs/CONGRESSUS.md` → Member webhook). Triggers `member_added` / `member_updated` /
`member_deleted` apply the sync's rules to that one member. `200 { ok, results }`;
`401` missing, wrong or stale credentials; `503` secret not set; `500` on a database error (Congressus
retries). Other triggers: `200 { ok, ignored }`. `GET` answers `200`.

### `GET /api/admin/products`
All products (incl. archived) with categories.

### `POST /api/admin/products`
Body `{ name, price (cents), categoryId, stock? }`. Creates the product **and**
a matching Congressus product, storing its offer id. If Congressus sync fails the
product is still created locally and a `warning` is returned.

### `PATCH /api/admin/products/[id]`
Partial update (`{ price }`, `{ published }`, `{ archived }`, `{ name }`, …).
Name/price changes are synced to Congressus.

### `POST /api/admin/products/[id]/image`
`multipart/form-data` with `image`. Stores the file on the upload volume and sets
`imageUrl`. Accepts JPG/PNG/WebP/GIF.

### `POST /api/admin/sync-product-offers`
One-off backfill: matches local products to the Congressus SSS folder by
name/price and stores the offer id. `GET` on the same path returns the raw
folder + local products for debugging.

### `GET /api/admin/invoices?status=CONFIRMED|EXPORTED`
Invoices of that status with member and lines.

### `DELETE /api/admin/invoices?status=CONFIRMED|EXPORTED`
**Bulk-delete** every invoice of that status (and its lines). Used to clear test
data. Returns `{ deleted: n }`.

### `PATCH /api/admin/invoices/[id]`
Body `{ "lines": [ { "id": "...", "quantity": 2 } ] }`. Updates line quantities
(`quantity ≤ 0` removes the line) and recomputes the total. `409` if the invoice
is already `EXPORTED`.

### `DELETE /api/admin/invoices/[id]`
Deletes the invoice and its lines. `409` if already `EXPORTED`.

### `POST /api/admin/invoices/export`
Atomically claims all `CONFIRMED` SSS **and** PPP orders (`CONFIRMED → EXPORTING`,
tagged with this run's id — a concurrent run gets none), groups them by member
(whatever month) and creates **one** Congressus sale-invoice per member with both
the snack and drink lines (`"SSS & PPP <period>"`, e.g. "oktober 2026" or
"september – oktober 2026"), then marks them `EXPORTED`. A member whose orders are
all €0 (free drinks) gets no Congressus invoice — their orders are marked
`EXPORTED` without an invoice id and counted in `nothingToPay`. A
Congressus 4xx returns that group to `CONFIRMED`; an unknown outcome
(timeout/5xx/network/DB failure after success) leaves it `EXPORTING` and counts it
in `needsCheck`. No body.
```json
{ "ok": true, "exported": 18, "sssOrders": 6, "pppOrders": 12, "congressusInvoices": 5, "failed": 0, "needsCheck": 0, "errors": [] }
```

With `{ "association": "dimensie" }` (Dimensie/overall PPP admin) no Congressus call
is made: Dimensie members' `CONFIRMED` drink orders become `EXPORTED` in a new
`PppExportBatch`, and the specification for Stress is created.
```json
{ "association": "dimensie", "ok": true, "sheet": { "id": "…", "number": "DIM-EXP-2026-001", "members": 3, "totalCents": 1173 }, "specification": "STRESS-DIM-2026-003", "exported": 4, "errors": [] }
```

### `GET /api/admin/ppp/exports`
The login's sheet exports (Dimensie), newest first, each with `withoutIban` (members
on it without bank details). PPP admin, scoped.

### `GET /api/admin/ppp/exports/[id]/xlsx`
The Excel sheet of one export (contains IBANs; `Cache-Control: no-store`; each
download is logged). That association's PPP admin or the overall admin; 404 otherwise.

### `GET /api/admin/members/[id]/invoices`
The member's invoices (Dimensie: one per export; Stress: one per Congressus invoice),
`{ invoices: [{ key, association, reference, period, date, totalCents }] }`. Member
admin of that association.

### `GET /api/admin/members/[id]/invoices/[key]`
That invoice as a PDF with the association's logo, per borrel / kiosk day — to send
or show the member. 404 for another association's member or another member's invoice.

### `GET /api/admin/ppp/overview`
The dashboard's per-association block: members (active, with a card, without IBAN),
upcoming borrels, unbilled amount and needs-check count, last export, specifications.

### `POST /api/admin/invoices/reconcile`
Resolve orders stuck in `EXPORTING` after checking Congressus.
Body `{ sssIds: [...], pppIds: [...], action: "exported"|"pending", congressusInvoiceId? }` —
a combined invoice's SSS and PPP orders are resolved together.
Only claims older than 10 minutes; `409` otherwise. The invoice lists accept
`?status=EXPORTING` to list them.

## Member portal (`ppp.51vo.nl/user`)

Separate member session (`MemberSession`, cookie `member_session`, 8 h) from logging
in with the association's Congressus (OAuth 2.0). Read-only, the person's own data:
all memberships with the same email.

### `GET /api/user/oauth/start?association=stress|dimensie`
Redirects to `<domain>/oauth/authorize` (scope `openid email profile`) with a random
`state` in a 10-minute httpOnly cookie. PPP host only.

### `GET /api/user/oauth/callback?code&state`  · rate-limited 20/min/IP
Checks the state, swaps the code at `<domain>/oauth/token` (client credentials via
Basic auth), reads `<domain>/oauth/userinfo` (`user_id`, `email`) and signs in the
member with that Congressus id (else that email) in that association. Errors go to
`/user?error=expired|failed|not-a-member|unavailable|busy`.

### `GET /api/user/me`
Signed out: `{ signedIn: false, providers }`. Signed in: member, memberships,
`unbilledCents`, spending per month, purchases (≤ 200) and invoices.

### `GET /api/user/invoices/[key]`
One of the person's own invoices as a PDF (404 otherwise).

### `POST /api/user/logout`

## Cron

### `POST /api/cron/monthly-export[?force=1]`  · `Authorization: Bearer $CRON_SECRET`
The month-end export (`src/lib/monthly-export.ts`). Without `force` it only acts on
the 1st at 12:xx Amsterdam time. Bills the previous month for both associations —
orders before the 1st at **closed** borrels — at most once per month, then emails the
summaries. Returns `{ period, label, outcomes: [{ association, ok, body, waiting }], emailed }`,
or `{ skipped }`. First closes borrels that ended over 2 days ago
(`src/lib/auto-close.ts`; also hourly from `src/instrumentation.ts` and when the
admin activity list / dashboard loads).

### `GET /api/admin/invoices/undo-monthly?association=stress|dimensie` · `POST { association }`
Undo one association's part of the latest automatic export (`src/lib/export-undo.ts`),
same permissions as the export button. The run is found by its time window. GET
previews `{ period, startedAt, undoneAt, orders, sheets, specifications, congressusInvoiceIds }`;
POST puts the run's orders back to CONFIRMED (Stress: clears their Congressus
invoice id — the invoices in Congressus must be deleted by hand; Dimensie: deletes
the export batch and the unsent specification) and records `undoneAt` on the run.
409 when already undone or the specification was sent.

### `GET /api/admin/congressus/vat` · `POST`
BTW check against Stress's Congressus (`src/lib/vat-sync.ts`) — SSS admins and
Stress-side PPP admins. GET → `{ categories, unmapped, rows: [{ site, productId, name,
archived, offerId, ours, congressus, status: ok|differs|missing }], unlinked }`; POST
pushes our VAT (with current name/price) to every product that differs →
`{ fixed, failed, errors }`. Product create/edit (SSS and Stress PPP) also sends VAT
(`vat_category_id`); a failed sync returns `{ product, warning }`.
