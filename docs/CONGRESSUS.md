# Congressus Integration

SSS syncs three things with **Congressus API v30**: members (in), products (out),
and monthly sale-invoices (out). Client code lives in `src/lib/congressus.ts`.

- **Base URL:** `https://api.congressus.nl/v30`
- **One Congressus per association.** Stress and SV Dimensie each have their own
  Congressus; `src/lib/congressus.ts` holds a config per association (`CONFIG`) and
  every call names the association it talks to:

| | Stress | Dimensie |
|---|---|---|
| Token env var | `CONGRESSUS_API_TOKEN` | `CONGRESSUS_API_TOKEN_DIMENSIE` |
| Imported member statuses | `1845` Primary, `1844` Secondary, `4119` Honorary | `1588` Lid, `1671` Extraordinary member |
| Billing | Congressus sale invoices (workflow `605`, direct debit) | **Excel sheet** — Dimensie collects itself; no Congressus invoices |
| Bank details + student number | not imported | imported (IBAN/BIC encrypted) |
| SSS (snacks) folder | `5952` | – (no kiosk) |
| PPP (drinks) folder | `8804` (`CONGRESSUS_PPP_FOLDER_ID`) | – (folder 9445 "PPP" exists from earlier, unused) |
| Fallback product | `118389` "SSS purchases Mendix" | – |
| VAT on products | yes (VL 9% / VH 21%) | none — Dimensie doesn't do VAT |

> The bar subsystem (PPP) reuses this same client. See [PPP.md](PPP.md). PPP
> products live in folder **`8804`** (`webshop/ppp`). The export puts a member's
> pending snacks AND drinks on **one** Congressus invoice per export (`"SSS & PPP <period>"`)
> — see below.

## Rate limit

Since 2026-12-10 Congressus allows **360 requests a minute and 10000 an hour per
administration** (a sliding window; 180/3000 from 2026-12-05 until then), shared by every API key of that administration (so also other
tools using Stress's Congressus). Over the limit it answers **429** with
`Retry-After`; every answer carries `X-RateLimit-Limit/Remaining/Reset`.

All calls go through `congressusFetch` in `src/lib/congressus.ts`, which per
association:

- spaces requests to at most 300/min and 9000/hour (headroom for other tools),
- pauses until `X-RateLimit-Reset` when `X-RateLimit-Remaining` drops to 3,
- on a 429 waits `Retry-After` and retries (up to 4 times). A 429 means nothing
  was processed, so retrying a `POST /sale-invoices` cannot create a duplicate,
- gives up with "rate limit reached — try again in about N minutes" if it would
  have to wait more than 3 minutes for one request.

Effect: the BTW check (one `GET` per linked product) and the month-end export
(one `POST` per member) no longer fail on 429 — with more than ~300 products or
members they simply take a little longer (about a minute per 300 requests).

## Members (Congressus → SSS)

`Members → Sync Stress` / `Sync Dimensie` calls `fetchAllMembers(association)`,
which pages through `GET /members?status_id=…` for that association's statuses and
upserts each by (association, `congressusId`). Everything stays within the one
association: the email clash check, and the clean-up of members no longer in that
Congressus — syncing Stress never deletes or deactivates a Dimensie member. Someone
in both associations has one member row per association (Congressus ids are per
instance, so the same id can belong to different people). A member is marked `active` unless Congressus says they
are deleted, locked, archived, or deceased. Members without an email are skipped
(email is the unique key used for card linking).

**Dimensie also imports bank details and the student number** (it bills from a
sheet, `billsFromSheet` in `CONFIG`): `bank_account.iban` / `.bic` from the member
object — fetched per member with `GET /members/{id}` when the list leaves them out —
stored **AES-256-GCM encrypted** (`Member.ibanEnc` / `bicEnc`, key `MEMBER_DATA_KEY`,
`src/lib/secret-box.ts`). Dimensie's member list includes `bank_account`, so no extra
calls are needed. Dimensie keeps the **student number in the member's `username`**
(`1234567` or `s1234567`; checked November 2026: 432 of 438 members, the rest have a
name there and get no student number) — stored normalised as `s1234567`
(`studentNumberInUsername` in `CONFIG`). Dimensie has no member custom fields; for an
association that does, `CONGRESSUS_<ASSOC>_STUDENT_NUMBER_FIELD` names the field. Without `MEMBER_DATA_KEY` the sync still
runs but leaves bank details as they were and says so; if fetching them fails,
nothing is changed.

### Member webhook (Congressus → SSS, live)

Instead of waiting for the next Sync, Stress's Congressus sends member changes as
they happen (Dimensie: no webhook access, so Sync only). `POST /api/webhooks/congressus/stress`
(`src/app/api/webhooks/congressus/[association]/route.ts`) takes the triggers
`member_added`, `member_updated` and `member_deleted` and applies the **same rules
as the full sync** (`src/lib/member-sync.ts`) to just that member:

- added / updated with a synced status → created or updated (Dimensie: bank
  details and student number too);
- updated to a status that isn't synced, or `deleted` → removed exactly like the
  sync's clean-up (deleted without history, otherwise deactivated, cards rehomed);
- `member_deleted` → removed the same way.

**Payload** (seen live 2026-12-14): `{ webhook_id, webhook_event: "member",
webhook_event_trigger: "member_updated", created, data: { member: {…} } }` — the full
member, with `bank_account` and `custom_field_data`. Careful: `member.status.id` is the
id of the membership *period*; the membership type (1845 = Primary …) is
`status.status_id` (`memberStatusType`). The member in the call is used as is; only when it's incomplete (or Dimensie's
`bank_account` is missing) is it read once with `GET /members/{id}`. Other triggers
are answered 200 and ignored. Congressus has **no product webhooks**, so products,
BTW and invoices stay as they are (we write those, a webhook can't help).

**Security.** Every call must carry the secret in `CONGRESSUS_WEBHOOK_SECRET`,
in one of three ways:
a custom header `X-Webhook-Token: <secret>` (set in the webhook's *Headers* box),
the password of the webhook's HTTP Basic auth, or Congressus's signature
(`X-Congressus-Signature` = `sha256=` + hex HMAC-SHA256 of
`<X-Congressus-Timestamp>.<raw body>`, older than 5 minutes refused) when the
webhook has a signing secret. Any one matching proof is enough (Congressus also signs with its own key, which needn't match). Compared in constant time. Without the env var,
calls with data get 503; a call with no data (the registration check) and `GET`
answer 200 and change nothing.

**Retries.** Any non-200 makes Congressus retry (up to 10 times, growing
intervals); a database error answers 500 for that reason.

**Setting it up** (Stress's Congressus → Webhooks → New webhook; done 2026-12-14):
URL `https://ppp.51vo.nl/api/webhooks/congressus/stress`, event
`member_*` (all member events in one webhook; `member_birthday` is harmless), and in
*Headers* `{"X-Webhook-Token": "<secret>"}` with a secret from `openssl rand -hex 32`;
put the same secret in the env var above. Keep using the Sync button now and then
as a check (it also catches anything a webhook missed).

## Products (SSS → Congressus)

When you create a product in the admin panel it is also created in the Congressus
SSS folder, and its **offer id** is stored on the local product
(`congressusProductOfferId`). Name/price edits sync too.

### ⚠️ The product id vs offer id quirk
A Congressus product has both a product entity id and a **product offer id**.
**Invoice line items reference the offer id**, not the product id.

- `POST /products` returns `id` / `product_offer_id` in the **product-entity**
  range (e.g. `110xxx`), which is **not** the id used on invoices.
- The real offer id (e.g. `118xxx`) only appears once you read the product back
  from the **folder listing** (`GET /products?folder_id=5952`).

Since 2026-11-04 the `POST` answer is the created offer itself (`id` =
`product_offer_id` ≠ `product_id`), so `createCongressusProduct()` /
`createPppCongressusProduct()` take the offer id from it (`createdOfferId`), and
only search the whole folder (every page) when the answer has the old shape. The
BTW is then set with a separate update. Using the wrong id silently produces an invoice with
**empty line items**.

> `page_size` maxes out at **100**. (`GET /products/{offerId}` works now; it used
> to return 404.)

### Updating a product (`PUT /products/{offerId}`)
Tested on the live API (2026-12-09):

- Despite being a `PUT`, it **only changes the fields you send**; the rest stays.
  `folder_id` is required. `PATCH` doesn't exist (404).
- **Sending `is_archived` makes it answer 500** — any value, even the current one.
  That's why every BTW fix failed before. `putCongressusProduct` therefore sends
  only `folder_id`, `name`, `price` and, for Stress, `vat_category_id`; it never
  touches `published`, `is_archived`, description or memo.
- The 202 answer is the updated product (with `vat_category`), so the VAT change
  is checked from the answer, with a GET as fallback.
- The BTW check/fix reads the VAT from the **folder listings** (`vat_category` is
  in them), a few requests in total; only products outside the SSS/PPP folders
  are read one by one. Reading every product separately cost hundreds of requests
  per click and, under the rate limit, ran past Railway's timeout (502).
- Every Congressus request has a 30 s timeout per attempt (`congressusFetch`).

### Backfilling existing products
Products created before offer ids were tracked can be matched to the folder by
name/price via `POST /api/admin/sync-product-offers`.

## Sale invoices (SSS → Congressus)

`Invoices → Export SSS + PPP to Congressus` (same action on both invoices pages):
1. Claim and group all `CONFIRMED` SSS **and** PPP orders by **member × calendar
   month** (see SECURITY.md for the duplicate-proof claim).
2. For each group, create one Congressus sale-invoice via `POST /sale-invoices`:
   - `invoice_workflow_id: 605`, `use_direct_debit: true`
   - `invoice_reference: "SSS & PPP <period>"` (Dutch locale: "SSS & PPP juni 2026",
     or "SSS & PPP mei – juni 2026" when the orders span months) — snack and drink
     lines on the same invoice
   - **`items[]` built from the grouped lines** — one line per product using its
     offer id; any product without an offer id is rolled into a single fallback
     line using the **"SSS purchases Mendix"** product
     (`CONGRESSUS_PRODUCT_OFFER_ID`, default `118389`) at `€0.01 × total cents`.
3. Mark each local invoice `EXPORTED` with the returned `congressusInvoiceId`.

### ⚠️ The 500-instead-of-400 quirk
`items` is **required** in the `POST /sale-invoices` body, but the API responds
with a generic **500 Internal Server Error** (not a 400 validation error) when it
is missing — and items cannot be added afterwards via a separate endpoint. The
client therefore always includes the `items` array in the initial create call.

## The "SSS purchases Mendix" fallback

This mirrors the original Mendix system's billing method: a single €0.01 product
charged `total_cents` times. It is used whenever a product has no Congressus offer
id, so an export can never fail just because one product wasn't synced. Once all
products have offer ids, invoices show real product line items instead.

## PPP (drinks) — folder, VAT, two-invoice export

The bar subsystem syncs the same way, into its own folder.

- **PPP folder `8804`** (`webshop/ppp`) — created via `POST /v30/product-folders`,
  parallel to SSS. Hardcoded default in `createPppCongressusProduct()`, overridable
  with `CONGRESSUS_PPP_FOLDER_ID`. New drinks sync here and store their offer id.
- **VAT (BTW) is synced** (Stress only — Dimensie doesn't do VAT). The API now
  has a write-only `vat_category_id` on products (an id from `GET /vat-categories`,
  or `null` to clear). Our levels map by percentage: `LOW` → VL 9 %, `STANDARD` →
  VH 21 %, `ZERO` → the 0 % category, or none (null) since Stress has none. A
  product is created with the proven name/price `POST`, then its VAT is set with a
  `PUT` (`putCongressusProduct()`); a failed VAT step is reported but keeps the new
  offer id. Every later change of name, price or VAT on an SSS snack or a Stress
  drink is sent the same way; a failure is shown to the admin ("Saved, but
  Congressus wasn't updated"). **BTW in Congressus** (SSS products page and the
  PPP drinks page, Stress side; `GET/POST /api/admin/congressus/vat`,
  `src/lib/vat-sync.ts`) compares every product with Congressus and pushes our VAT
  where it differs — SSS/PPP is the source of truth. (Before this field existed,
  every VAT write shape returned 500 or "Unknown field".) Read shape:
  `vat_category: { id, name, percentage }`. `PUT` answers **202**, so after a VAT
  change the product is read back (a few tries over ~5 s); if Congressus still
  shows the old category the admin gets "Congressus accepted the update (HTTP 202)
  but the product still has VAT category …" with its answer, and the full request
  is logged (`[congressus]`). The check reads each product with
  `GET /products/{id}` (the folder listing may not carry VAT). The `PUT` resends
  `description` and `memo`, so a replace doesn't clear them.
- **Product update endpoint** is `PUT /v30/products/{id}` (and `DELETE`); `PATCH`
  returns 404. `{id}` is the **offer id** (object `id`), not the product entity id.
- **One combined invoice** — `POST /api/admin/invoices/export` (from either
  invoices page, "Export SSS + PPP to Congressus") groups ALL `CONFIRMED` SSS and
  PPP orders by member (any month) and creates **one** Congressus sale-invoice per
  member, reference `"SSS & PPP <period>"` (e.g. "september – oktober 2026"), holding both the snack lines and the drink lines —
  so a member gets one invoice and one direct debit. PPP line descriptions include
  the activity name (`"Pils – Borrel 28 jun"`); the same product at different
  activities/prices stays on separate lines. Every line keeps its own offer id;
  lines without one use the Mendix fallback. Source rows (both tables) are marked
  `EXPORTED` with the same Congressus invoice id.

## Dimensie's export (PPP → Excel sheet)

Dimensie collects from its members itself, so its export creates **no Congressus
invoices**. `POST /api/admin/invoices/export` with `{ "association": "dimensie" }`
(PPP admin, Dimensie or overall login) marks the pending drink orders of **Dimensie
members** — at Dimensie borrels and joint borrels — `EXPORTED` and ties them to a
`PppExportBatch` (`DIM-EXP-<year>-001…`), in one transaction. The sheet
(`GET /api/admin/ppp/exports/<id>/xlsx`, `src/lib/export-sheet.ts`) has one row per
member with something to pay:

| First Name | Last Name | Email | IBAN | BIC | Event | Event price | Student number |
|---|---|---|---|---|---|---|---|
| | | | decrypted on download | | `Drink costs <period>` | member's total (€, no VAT) | |

It's built on each download from the batch's orders, so IBANs are never stored
outside the encrypted member fields. Then the specification for Stress is created
as before.

## Quick reference of quirks

| Symptom | Cause | Handling |
|---------|-------|----------|
| Invoice created but **no line items** | used the product id instead of the offer id | offer id is read from the folder listing |
| `POST /sale-invoices` → **500** | `items` array omitted | always send `items` in the create call |
| `GET /products/{id}` → **404** | endpoint not usable with these ids | read products from the folder listing |
| `422 page_size` | `page_size > 100` | cap at 100 |
| Product VAT write → **500** | `vat_category: {…}` / `vat_percentage` aren't writable | send `vat_category_id` (from `GET /vat-categories`) |
| **429** Too Many Requests | over 360 requests/min or 10000/hour (whole administration) | `congressusFetch` paces and retries — see *Rate limit* |
| Product `PUT` → **500** | the body contains `is_archived` — Congressus crashes on it, even with the current value (tested live 2026-12-09) | never send `is_archived`; `putCongressusProduct` sends only `folder_id`, `name`, `price` (+ `vat_category_id`) |
| Product `PATCH` → **404** | products use `PUT`/`DELETE`, not `PATCH` | use `PUT /products/{offerId}` |
