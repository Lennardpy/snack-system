# PPP — Bar POS (drinks at activities)

PPP extends SSS into a **bartender-operated point-of-sale** for selling drinks at
association activities ("borrels"). Bartenders open an activity, build a cart of
drinks, identify the member (card tap, or a one-tap "regulars" button), and
confirm. Orders are batched into **monthly Congressus invoices**, separate from
the snack (SSS) invoices.

It reuses the SSS foundation: the **same `Member` and `Card` tables** (a card
linked at the snack kiosk works at the bar with no re-registration), the same
session/auth model, the same Congressus client, and the same card-reader hook.

```
  Member card ──tap──▶ Bar POS ──confirm──▶ PppInvoice ──monthly──▶ Congressus ("SSS & PPP <month>")
```

## Surfaces

| Path | Who | Purpose |
|------|-----|---------|
| `/ppp/login` | public | Bartender sign-in: email/password **or scan a linked card** |
| `/ppp` | bartender/admin | Activity selector — auto-imports scheduled borrels from Alexia, open one or create your own; **Log out**. Shows **today's** borrels only, **plus** any still-OPEN borrel that started before today (so a borrel running past midnight stays accessible while open). Future/old borrels are hidden here — admins still see all on the admin Activities page. Lives on the PPP site **`ppp.51vo.nl`** (`/` there opens `/ppp`); a Stress or Dimensie account only sees its own association's borrels. |
| `/ppp/<activityId>` | bartender/admin | The POS screen (cart, scan, regulars, specials toggle, **Log out**) |
| `/ppp/admin/*` | admin | Management: dashboard, drinks, activities, roles, bartenders, invoices |

Roles: `requireBartender()` allows `BARTENDER` **or** `ADMIN`. Admin-only PPP
management uses `requirePpp()` (PPP site, scoped to the login's association). Middleware gates `/ppp` and `/api/ppp`
(`/ppp/login` is public).

## The POS screen (`/ppp/<activityId>`)

A two-column touch UI plus a bottom "regulars" bar. It's **responsive**: at `lg`+
(laptop/tablet) both columns show side-by-side; on a **phone** the two don't fit,
so it shows one at a time with a **Drinks / Cart** bottom tab bar (the tab shows
the live item count + total). Selecting a member — by scanning a card or tapping a
regular — auto-switches to the Cart to confirm; after a charge it returns to Drinks.
This makes an Android phone (with `?mode=nfc` auto-selected) a complete standalone
POS. The columns:

- **Left** — category tabs + a grid of drink tiles (tap to add). Tiles can carry a
  background **colour** and show a **SPECIAL** badge + struck price when an
  activity special is active. The **All** tab is sorted **most-purchased first**
  (from this borrel's order history) so the popular drinks stay under the thumb.
- **Right** — the cart: the member being charged (with their role-discount chips),
  line items with big `− qty +` steppers, the live total (struck gross + final),
  and a large **Confirm** button. **Clear cart** sits at the top of the cart.
- **Header** — activity name/status, a **Specials ON/OFF** toggle (when the
  activity has specials), the reader status, and an **End Borrel** button (returns
  to the activity list; logging out lives on the selector). On a phone, the Cart
  view also shows a **← Drinks** back-arrow so the bottom tabs aren't the only way
  back — an accidental tap there is harmless, unlike leaving the borrel.
- **Idle sign-out** — if no order is confirmed on the POS for **1 hour** (counted
  from opening the borrel or the last order), the bartender is signed out (server
  session deleted) and sent to `/ppp/login` with a notice, ending the borrel on that
  device. A red banner warns during the last 5 minutes. The clock is wall-time
  based, so a phone that slept through the hour signs out as soon as it wakes.
- **Session ended overlay** — card logins are short server-side sessions (sliding
  2 h, max 16 h; see SECURITY.md). If the session ends while the POS is open, any
  request returning 401 (re-checked once, to ignore a stale poll) shows **"Session
  ended — tap a bartender card"**; the next tap signs in again in place and keeps
  the cart and selected member. A confirm that hit the ended session says "Not
  charged — please confirm again".
- **Bottom (left column)** — **Regulars**: large circular buttons of members who
  have ordered at this borrel, most orders first. Tap one to charge them **without
  scanning** a card.
- **History tab** — live order feed for the activity (polls every 10 s).

On the phone, NFC **auto-arms** on the POS if it was already granted at login
(via the Permissions API), so there's no second "Enable NFC" tap — the POS is
ready to scan the moment it opens.

Identifying the member (three ways, all set the same "charge target"):
1. **Card scan** — `POST /api/ppp/card/scan` (same `Card → Member` lookup as the
   kiosk); returns the member name + roles so discounts show before confirming.
2. **Regulars button** — one tap, no scan.
3. The bartender can **Change** at any time.

**Linking an unrecognised card.** If a scanned card isn't linked to a member yet,
the scan returns `{ unlinked: true, uid }` (not an error) and the cart shows a
**"Card not linked yet"** prompt: the bartender searches the member by name
(`GET /api/ppp/members/search`) and taps **Link →**, which creates the shared
`Card` (`POST /api/ppp/card/link`) and immediately sets that member as the charge
target. The card then works everywhere — bar and snack kiosk — exactly like one
linked via the kiosk's email flow; PPP keeps no card tables of its own. Linking a
card that's already linked is refused (`409`).

Card reader: uses the shared `useCardReader` hook (`src/lib/useCardReader.ts`) —
**`ws`** (Arago WebSocket, default in production), **`hid`** (keyboard-wedge), or
**`nfc`** (the device's own NFC chip via Web NFC), chosen by
`NEXT_PUBLIC_PPP_CARD_READER_MODE` / `?mode=` query, same as the kiosk.

### Android phone as an NFC kiosk (`?mode=nfc`)

For **outside borrels** where there's no laptop + Arago reader, any Android phone
can be the POS: just open `https://snacks.51vo.nl/ppp/login` in **Chrome or Edge
on Android** — the reader **auto-selects `nfc`** on any device that supports Web
NFC (only Chromium-on-Android exposes `NDEFReader`), so no `?mode=` query is
needed. Members' cards are read by the phone's built-in NFC chip via the
[Web NFC API](https://developer.mozilla.org/en-US/docs/Web/API/Web_NFC_API)
(`NDEFReader`); it reads the tag's **serial number**, which flows through the
exact same `onScan → normalizeUid → Card` lookup as every other reader. (You can
still force a mode with `?mode=ws|hid|nfc` — an explicit query always wins, so an
Android device driving a HID reader would use `?mode=hid`.)

Requirements & behaviour:
- **Chrome/Edge on Android only, over HTTPS.** Web NFC does not exist on iOS
  Safari or desktop browsers — there the button self-disables and the status reads
  *"Web NFC not supported (use Chrome on Android)."*
- **User gesture to arm.** The browser only lets a page start NFC after a tap, so
  the POS/login shows an **"Enable NFC scanning"** button. Tap it once per session,
  grant the NFC permission prompt, then hold cards to the back of the phone.
- **Installable full-screen (PWA).** `/ppp/*` ships a web-app manifest
  (`public/ppp.webmanifest`, linked only from `src/app/ppp/layout.tsx`) with
  `display: fullscreen`, `scope`/`start_url` `/ppp`, and app icons. In Chrome →
  **Add to Home screen / Install app**, the phone installs a standalone icon that
  launches the POS with **no browser chrome** (no URL bar). The manifest is scoped
  to `/ppp`, so the installed app opens the bar POS and the SSS kiosk is unaffected.
  (If you added it to the home screen *before* the manifest shipped, delete that
  old shortcut and re-add it — the old one opens in a normal browser tab.)
- **Fully additive.** `nfc` is entered only when selected; the `ws` WebSocket and
  `hid` keyboard listeners are untouched, so switching the phone to `?mode=nfc`
  can't affect the laptop or iPad readers.
- **Byte-order caveat.** Web NFC reports the UID in tag-read order, which *may*
  differ from the Arago reader's byte order for the same card. If a card that
  works on the laptop isn't recognised on the phone, scan one known card on both
  and add the deterministic transform in `normalizeUid()` (`src/lib/card.ts`,
  which already documents the spot). See [CARD_READER.md](CARD_READER.md).

## Stress & Dimensie: borrel types, price lists, who pays

| Borrel | Hosted by / pays the bar | Drink list | Who can pay |
|---|---|---|---|
| Stress | Stress | Stress | Stress members |
| **Joint** (Thursday weekly drink, ThuAD) | Stress | Stress | Stress **and** Dimensie members |
| Dimensie | Dimensie | Dimensie | Dimensie members |

- `PppActivity.associationId` = host, `PppActivity.joint` = both can pay. Alexia
  sets both; the admin can switch a Stress borrel to/from joint (**Make joint** on its detail page),
  but not stop it being joint once Dimensie members ordered there.
- **Drink lists** — `PppProduct`/`PppProductCategory.associationId`: each
  association manages its own on **Drinks** (the overall admin switches); the POS
  and the order route only accept the host's drinks.
- **Who pays** (`src/lib/memberships.ts`, enforced server-side on scan, link and
  order) — someone in both associations has one `Member` row per association,
  recognised by the **same email**. One card works for both: at a joint or Stress
  borrel their **Stress** membership pays, at a Dimensie borrel the Dimensie one.
  Linking a card at the bar searches by name with **one row per person**; the card
  is stored on the Stress membership if there is one (the snack kiosk is Stress's).
  Cards belong to the **person**: both associations' admins see them (and can
  unlink a lost one) on whichever membership they're stored. The member sync moves
  cards when someone joins Stress (to the new Stress membership) and when a
  membership is deactivated or removed (to their other, active membership);
  earlier orders stay with the membership that paid. A person whose Stress
  membership is inactive pays as Dimensie member at a joint borrel. Bartender
  card login finds the account on either membership.
- Roles and discounts are the paying member's own association's. A Dimensie
  bartender's own free drinks at a joint borrel are covered by Stress.
- Every order line snapshots `baseCents` (price before role discounts / comps) and
  `vatRate` — what Stress invoices Dimensie for Dimensie members' drinks.
- **Visibility** — Dimensie bartenders see Dimensie and joint borrels at the POS;
  the Dimensie admin sees joint borrels **read-only** (its members' orders only; no
  order edits, SBZ usage, specials, Wall Street, external cards). External cards
  only work at Stress borrels.

### Billing Dimensie members (`PppExportBatch`)

Dimensie collects from its members itself: **Export Dimensie (Excel)** marks their
pending orders exported in a batch and downloads a sheet with one row per member
(name, email, IBAN, BIC, "Drink costs <month>", total, student number). Bank details
and student numbers come from Dimensie's Congressus with the member sync; IBAN/BIC
are stored encrypted. See [CONGRESSUS.md](CONGRESSUS.md).

### Specification Stress → Dimensie (`AssociationSettlement`)

**PPP admin → To Dimensie** (Dimensie: **From Stress**). Created **automatically by
each Dimensie export**: it covers every order of a **Dimensie member at a borrel
Stress hosts** (the joint drink) that Dimensie has now billed (EXPORTED) and that
isn't on an earlier specification — so Stress specifies exactly what Dimensie billed
its members; orders Dimensie hasn't exported yet wait for a later one. Numbered
`STRESS-DIM-<year>-001…`; the period is taken from the borrel dates. Logic in
`src/lib/settlement.ts`, PDF/CSV in `src/lib/settlement-pdf.ts`.

- **Price** = the line's `baseCents`: the drink price before role discounts (Wall
  Street / borrel special / drink special / list) — Dimensie covers its members'
  discounts. **Bartender free drinks are excluded** (Stress covers them). Incl. VAT
  at the line's `vatRate`; excl. + VAT per rate are backed out.
- Creating it freezes the figures (`snapshot`) and locks its orders
  (`PppInvoice.settlementId`: no edits/deletes, the borrel can't stop being joint).
  **Undo** unlocks them while not sent (they go on the next one; **Create now** makes
  one by hand); **Mark sent** makes it permanent.
- The PDF is a **specification** to attach to the treasurer's own invoice: per
  borrel, each member with the drinks they had there and their subtotal, the borrel
  subtotal, and at the end the total with VAT per category (always VL 9% and VH 21%);
  the CSV has one row per purchase. The system sends nothing: the treasurer books and
  sends it, then marks it sent — **Dimensie only sees it once marked sent**. Header
  lines: `SETTLEMENT_FROM`, `SETTLEMENT_TO` (lines separated by `|`).

## Pricing & discounts

Several discount mechanisms stack in a defined order. The shared logic lives in
`src/lib/roles.ts` and is applied **identically in the POS (display) and the
invoice route (authoritative)** — the client never sets prices.

### Member roles (`MemberRole`)
A member can hold several roles (Board, PilsCie, Bartenders, …). Each role grants
a **percentage** and/or a **fixed cents** discount (they stack within a role).
Across a member's roles, the **best (largest) discount amount per drink wins** —
so a fixed-cents role and a percentage role are always compared on the same
footing. Examples: Board = 100 % (free), PilsCie = €0.72 off, Bartenders = 25 %.

**Own drink only** (`MemberRole.ownDrinkOnly`, on for PilsCie): the role's discount
applies to **one drink per order** — the member's own — and the rest of the order is
charged at the normal price. So a PilsCie member buying 3 beers (1 for themselves, 2
for friends) pays 1 discounted + 2 full price. The discounted unit is the one where
they save the most; other roles they hold (every-drink roles) still apply to the
rest. Pricing is done for the whole order in `priceOrder()` (`src/lib/roles.ts`),
server-side at confirm and identically in the POS cart (which shows "1 own drink
discounted · 2 full price"); such a line is stored split (1 × discounted + rest ×
full). Role-cost reports credit only the discount actually given
(`attributeRoleDiscount()`). Toggle it per role on **Member roles**.

### Product special price (`PppProduct.specialPrice`)
An optional permanent promo price on a drink. When set, the member pays the
special price and **only percentage role discounts apply — fixed-cent discounts
are skipped** (so an already-discounted drink doesn't also get €0.75 off).

### Activity drink specials (`PppActivityDiscount`)
A per-borrel special price for specific drinks (e.g. **Flügel Friday** → Flügel
€1.00). Configured per activity (see below). When active, an activity special
**overrides** the product price/specialPrice. Like product specials, only
percentage role discounts apply on top.

### The Specials toggle (`PppActivity.discountsActive`)
Specials often "run out" during the night. Bartenders flip **Specials OFF** in the
POS header (`PATCH /api/ppp/activities/[id] { discountsActive }`) to instantly stop
all of that activity's specials for everyone; drinks revert to their normal /
product-special price. Member role discounts are unaffected by this toggle.

**Effective unit price** (`activityDiscountedUnitPrice`):
```
base   = activitySpecial (if active)  ▸  product.specialPrice  ▸  product.price
isSpecial = base came from an activity or product special
price  = base − bestRoleDiscount(base, roles, ignoreFixed = isSpecial)   (never < 0)
```

### Discount reporting (budget per borrel)
Each invoice line **snapshots** its list price and the activity-special price that
applied (`PppInvoiceLine.listCents` / `specialCents`), so the discount given can be
reported accurately even after a special is toggled off mid-borrel. Two totals
(`sumLineDiscounts` in `roles.ts`) are shown on the admin Activities list, the
activity detail page, and **in a banner when an activity is closed**:
- **Specials discount** — only the activity drink specials: Σ (list − special) × qty.
- **Total discount given** — everything (specials + roles/free drinks): Σ (list − charged) × qty.

### Bartender free drinks (`PppProductCategory.bartenderFree`)
The bartender operating the POS drinks free from **bartender-free categories** when
they charge **their own card** — e.g. soft drinks & 0.0% for the on-shift bartender.
Toggle a category free with the **🍺** button on **Admin → PPP → Drinks** (Categories).

- Keyed off the **logged-in user's linked member** (`GET /api/ppp/me`) vs the charge
  target, so it can't be spoofed and only applies to the bartender's own card.
- Priced authoritatively in the invoice route: a matching line is comped to **€0**
  and flagged `PppInvoiceLine.bartenderFree`, snapshotting `listCents`.
- The association covers these; the **PPP dashboard** shows a **"Bartender drinks"**
  KPI = Σ `listCents` of bartender-free lines (with the free-drink count).

## Bartender accounts

Managed under **Admin → PPP → Bartenders**.

- **Create by email** — `POST /api/admin/ppp/bartenders` makes a `BARTENDER`
  `User` with an unusable random password and emails a **set-password link**. The
  link is a `PasswordSetupToken` that **never expires** and is **single-use**
  (consumed on completion). `/set-password` lets them choose a password and signs
  them in; "Reset/Resend link" re-issues a fresh token.
- **Link a member (card login)** — link a bartender to a `Member` (typeahead
  search) so they can sign in by **scanning their card**. `POST /api/auth/card-login`
  resolves a tapped UID → member → linked `BARTENDER`/`ADMIN` user → session. A
  card UID isn't a secret, so this is limited to staff-linked cards and
  rate-limited (it's a convenience, weaker than the password).

## SBZ prices (cost of goods)

What the association pays SBZ per drink lives in the database as **versioned price
lists** (`SbzPriceList` + `SbzPrice`), managed on **Admin → PPP → SBZ prices**
(`/ppp/admin/sbz`):

- Each list is **valid from a date** until the next list starts. A borrel's cost of
  goods always uses the list valid on the **borrel's date** — so a new price list
  never changes the cost of earlier borrels. The base list ("SBZ price list (April
  2026)", seeded by the migration from the old hard-coded catalog) covers everything
  before the first newer list and can't be deleted.
- **Upload price list PDF** — the SBZ PDF (e.g. "SBZ price list effective 01/10/2026
  (V2)") is parsed in memory (`src/lib/sbz-pdf.ts`, file not stored): each row's
  **New** excl./incl. price is matched to an existing item by name (unit-aware; the
  row's **Old** price is used as a tie-breaker), the **valid-from date** is read from
  the "effective dd/mm/yyyy" header. A review screen shows every item as *price
  changed* (old → new), *same price*, *new item*, or *not in PDF — kept*; adjust if
  needed, then save.
- **Edit prices** — edit any price/VAT/name, add or remove items, and save as a list
  valid from a chosen date (default today). Saving on a date that already has a list
  **replaces** that list (to correct a mistake); otherwise a new version is added.
- Older versions can be viewed and (except the base) deleted — borrels they covered
  fall back to the previous list.
- Item **keys** stay the same across versions (usage is stored against them). If an
  item is dropped from a later list, borrels with usage of it keep its last known
  price. Kegs are per **liter** (usage entered in kg ≈ liters), the rest per **unit**.
- The usage form and the Alexia usage-PDF import on a borrel's page use the list
  valid on that borrel's date; the page names which list applies.

## Admin pages (`/ppp/admin/*`)

| Page | What |
|------|------|
| **Dashboard** | A **Profit / loss** block for the range covering **only borrels with cost of goods uploaded** (so income and costs describe the same borrels) — **income split PPP (member) + SumUp (card)** minus **cost of goods** (summed SBZ usage) = one **net P/L** number (external cards count at internal prices only). Next to it, **AB Profit (via PPP)**: the markup on external cards above internal prices, kept out of the P/L. SumUp loads separately and comes from each borrel's **saved snapshot** (see below); only today's borrels hit the SumUp API. The general Revenue KPI still counts all orders. Plus financials (revenue, drinks sold, orders, borrels, drinkers, avg, **Bartender drinks** = association cost of comped bartender-free drinks) + rankings: **top borrels** by revenue, **top drinkers** by drinks, most popular drinks, and **Free drinks by role** — the association's cost of role-based free/discounted drinks split per role (e.g. Board = free drinks at list value, PilsCie = their discount); each line's discount is attributed to the role that granted it. Range selector includes **Since export** — the still-unbilled orders (status CONFIRMED) so you can see the money still to come; the subtitle shows the last export date. (The SSS dashboard has the same **Since export** range.) |
| **Drinks** | PPP catalog: categories, create/edit/publish/archive drinks with price, **special price**, VAT, and a 5-colour **tile colour** picker. |
| **Activities** | List borrels (auto-synced from Alexia + manual), close/reopen, rename, **total revenue (PPP member orders + SumUp card)** with the split underneath, **cost of goods**, and a **green ▲ profit / red ▼ loss** badge when costs are uploaded (large, per event). SumUp comes from each borrel's saved snapshot; past borrels not saved yet are fetched once in the background (which saves them) + order counts + **discount given** (specials / total), order list (each order shows the **🍺 tapper** — the bartender who rang it up). **Closing** shows the discount totals. Each links to its detail page. |
| **Delete activity** | On the Activities list, **Delete** removes an activity that has **no PPP orders** — e.g. an external activity or a free drink synced from Alexia. It's disabled (and the API returns `409`) once an activity has orders. Its specials, usage and saved SumUp go with it. Because Alexia events have no id (matched by name + day), the deleted event's key is stored in `PppDismissedEvent` so the **Alexia sync never re-imports it**. |
| **Activity detail** (`/ppp/admin/activities/[id]`) | Manage the borrel's **drink specials**, and see its full **profit/loss** (see below): revenue, cost of goods, discounts, per-drink. Manage specials as before (also in advance for future borrels). |
| **SBZ prices** | The cost prices paid to SBZ, as versioned price lists — view, edit, upload the SBZ PDF; each list applies from its date onward. See [SBZ prices](#sbz-prices-cost-of-goods). |
| **Member roles** | Create/edit roles with a `%` and/or `€` discount. Highest wins. |
| **External cards** | Bar cards **not linked to a member** (for external parties): add by tapping the card into the UID field + a name, rename, delete (past tabs are kept). See [External cards](#external-cards). |
| **Bartenders** | Invite by email, set-password link, link to a member for card login, delete. |
| **Invoices** | PPP orders grouped by borrel; status filter; **Export SSS + PPP to Congressus** (one combined invoice per member per export, whatever months the orders are from — same action as on the SSS page); delete/clear test data. **Edit** a pending (not yet exported) order: change quantities, remove lines (removing all deletes the order), and **Remove discount** on a line — it's then charged at the drink's normal list price (drops the borrel special, role discount such as PilsCie/Board, or bartender free drink) and counts as undiscounted in all reports. Each discounted line shows why it was discounted. `PATCH /api/admin/ppp/invoices/[id]` `{ lines: [{ id, quantity?, removeDiscount? }] }`; exported orders return `409`. |

Member **role assignment** is on the existing **Admin → Members** page (role chips
+ a toggle picker per member).

## Wall Street mode

A borrel game: the selected drinks' prices move with demand, shown live on the
public board **`/wallstreet`** (snacks.51vo.nl/wallstreet) for a screen at the bar.

- **Admin → Activities → Details → 📈 Wall Street mode:** choose the drinks (≥ 2),
  **volatility** (Low / Medium / High, default High), **floor** and **ceiling** (% of
  the drink's normal price, default 50–200%), **seconds between updates** (default
  20, 10–300), then **▶ Start**. **■ Stop** returns to
  normal prices. **💥 Crash (1 min)** drops every drink to the floor for 60 s,
  immediately; afterwards prices climb back. Settings can be changed while running
  (applied from the next tick; a new interval keeps the tick numbering going — the
  start time is shifted so the latest tick keeps its index). Starting again begins a fresh market (old ticks are
  deleted). It only runs while the activity is OPEN.
- **Price model** (`src/lib/wallstreet.ts`): every tick (`wallstreetTickSec`) each
  drink's multiplier `m` of its normal price (special price if set, else price)
  changes by (1) **demand** — counted over the drinks sold since the last tick (member
  orders + external cards): a drink that sold rises by *buy* × quantity; the total
  rise is shared as a fall over the drinks that didn't sell (each at most *dropCap*),
  so the market stays level overall; (2) **random noise** σ; (3) **mean reversion**
  of 3% towards the normal price. It's clamped to floor/ceiling and the price rounded
  to €0.05. Per volatility (Low / Medium / High): buy 10% / 17% / 20%, dropCap 8% / 13% /
  20%, σ 1% / 2% / 3%. Example on High with 8 drinks: 2 beers in a tick → beer +40%,
  the 7 others −5.7% each; with 4 drinks, 3 beers → beer +60%, the others −20%. The
  admin GET also returns `sold` (drinks sold per product since the start) and
  `result` `{ diffCents, chargedCents, units }`: Σ (charged − normal price) × qty over
  member lines of Wall Street drinks since the start (excl. bartender free drinks;
  external cards pay normal prices) — the market's profit / loss vs. normal prices.
- **Ticks** (`PppWallstreetTick`) are computed lazily by whichever request asks first
  (board, POS, order) and stored with a unique (activity, index) — concurrent
  requests can't compute a tick twice. The board shows the last 30 minutes.
- **At the POS:** the header shows **📈 Wall Street** (a link to the board; **💥
  CRASH** during a crash), and each Wall Street drink tile shows its market price with
  a **▲/▼ move** since the previous tick. The market price **replaces the price and any
  borrel special** and gets **no role discounts** (`noRoleDiscount` in `priceOrder`);
  a bartender's own free drinks stay free. While it runs, the POS tabs (All + categories) only show
  Wall Street drinks; the rest sit on a **Not in Wall Street** tab, and the first tap on
  such a drink per cart asks for confirmation ("not included in the stock market — for a
  0.0, bill a normal beer / weizen"). External cards aren't asked (normal prices anyway). The POS polls every 4 s and sends the tick it showed
  (`wallstreetTick`); the server charges **that tick's** prices if it's recent (≤ ~65 s),
  so a price change between tapping and confirming doesn't change the bill. Lines
  snapshot the market price as `listCents`. **External cards** keep their normal
  internal prices.
- **The board** (`src/app/wallstreet`): line chart of every drink's price (crash
  periods shaded red), a price board (vs. normal %, ▲/▼ vs. the previous tick — red =
  dearer, green = cheaper), a countdown to the next tick, a scrolling ticker tape, and
  a crash banner. Shows "The market is closed" when nothing runs and starts by itself.
  Polls `GET /api/wallstreet` every 3 s.

## Price levels & charity mode

`src/lib/price-level.ts` (shared by the POS and `POST /api/ppp/invoices`, so the
screen and the bill agree), `src/lib/charity.ts`.

- **`PppActivity.priceLevel`** (`ExternalPriceLevel`: INTERNAL ×1, INTERNAL_PLUS_10
  ×1.1, TUSSEN ×1.5, EXTERNAL ×2). Members pay `round(price × factor)` — product
  price, product special and borrel special alike. Above INTERNAL **no role
  discounts** (`roleDiscountsAt`). Exceptions: Wall Street drinks (market price) and
  the **Donation** product (by name, `isDonationName`: own price, no role
  discount, never bartender-free). External cards are unaffected (own tab level).
  Line snapshots: `listCents` = the raw price, `baseCents` = the levelled price.
- **Charity** — `charityActive`, `charityName`, `charityGoalCents`. Each order line
  snapshots **`PppInvoiceLine.donationCents`** (per unit): for Donation all of
  `unitCents`; with charity on, `unitCents −` the internal price (`activityUnitPrice`
  of the raw drink and borrel special), at least 0; otherwise 0.
- **Totals** (`charityTotals`): members' markup + Donation products (from the
  lines) + **SumUp** (Stress borrels): items named Donation + per drink
  `revenue − quantity × internal price` (matched by name to the host's drinks,
  internal = `specialPrice ?? price`, at least 0). The live SumUp read is cached 60 s.
- **Starting charity** sets EXTERNAL when the level is INTERNAL and calls
  `ensureDonationProduct` (creates/publishes "Donation", €1, ZERO VAT, category
  "Charity" sorted first; for Stress also in Congressus).
- **Public screen** `/charity` (PPP domain, no login) polls `GET /api/charity`
  (rate-limited): the open charity borrel, else the latest one of the last two
  days. It returns the borrel name, `theme`, the amounts, `logoUrl`,
  `eventLogoUrl` and `extraLogoUrl`, `milestones`, `top` (the 3 biggest donors, `topDonors`) and
  `recent` — the last 8 orders with a donation and what was ordered, by the
  member's **first name only** (`recentDonations`). The screen (`src/app/charity`, styles in `charity.css`: the
  dark default or `.is-top2000`; one landscape TV screen without scrolling) runs its main bar from the last
  milestone reached to the next one, shows a full-screen takeover for each milestone
  passed between two polls (`crossed`), announces new donations and turns a rise in
  the SumUp card total into a "Card" entry client-side.
- **Milestones** — `charityMilestones` (JSON `[{ cents, label, every? }]`, ≤ 30,
  sorted; `every` repeats each time the total grows by `cents`). Logic in
  `src/lib/charity-milestones.ts` (`parseMilestones` for the admin's one-per-line
  text, `upcoming`, `reached`, `crossed`, `lastReachedCents`).
- **Manual donations** — `PppCharityDonation` (name, cents, createdById,
  removedAt): entered in the admin via `GET/POST/DELETE
  /api/admin/ppp/activities/[id]/charity/donations` (DELETE only sets removedAt).
  Counted as `manualCents` in the total; in `recent` with `manual: true` and in
  `top` under the name entered.
- **Live updates** — the screen checks `GET /api/charity/version` (a cheap stamp:
  orders with a donation, manual donations, activity updatedAt) every 2 s and
  reloads `/api/charity` as soon as it changes; a full reload also runs every 10 s
  for SumUp card payments.
- **Theme** — `charityTheme`: null (dark) or `"top2000"` (Top 2000 / Christmas).
- **Role discounts** — `roleDiscountsAt(level, charityActive)`: never while charity
  mode is on (POS and `POST /api/ppp/invoices`), otherwise only at Internal.
- **Logos** — `charityLogo` (bytes in the DB), `charityLogoType`, `charityLogoAt`;
  the event logo as `charityEventLogo*` (`?kind=event` on both routes) and a third
  as `charityExtraLogo*` (`?kind=extra`). All three sit in the screen's masthead.
  `POST/DELETE /api/admin/ppp/activities/[id]/charity/logo` (multipart `logo`,
  ≤ 1 MB, PNG/JPEG/WebP by magic bytes — no SVG; the admin panel shrinks photos to
  ≤ 1200 px in the browser first, so phone photos fit); served publicly by
  `GET /api/charity/logo?activityId=&v=` with `nosniff`.
- Admin: `GET/PATCH /api/admin/ppp/activities/[id]/charity`
  `{ priceLevel?, charityActive?, charityName?, charityGoalCents?, charityMilestones?, charityTheme?, createDonationProduct? }`.
- `POST /api/ppp/activities` takes an optional `date` (YYYY-MM-DD) to prepare a
  borrel that isn't in Alexia.

## External cards

An **external card** (`ExternalCard`) is a bar card that isn't linked to any member,
e.g. handed to an external party at a borrel. Its UID can never also be a member
`Card` (both directions are checked: admin add, POS register, POS link, kiosk
register/verify).

- **Create:** Admin → **External cards** (**🪪 Scan card** listens to the bar's card
  reader — same reader settings as the POS: WebSocket/Arago, keyboard-wedge or the
  phone's NFC — and fills in the UID; or type/paste it; then give it a name), or at the bar: scan an unknown card → **"Not a member — use as external
  card"** (optional name; default "External card N").
- **Spending limit (optional):** `ExternalCard.limitCents`, set per card on Admin →
  External cards ("Set limit", or when adding it). It caps what the card's tab at one
  borrel may total, **at internal prices** (the invoice price level comes on top).
  The POS shows "€X left on this card" with a bar (amber from 80%), turns red with
  **"⛔ Limit reached"** / **"Over the limit by €X"** and blocks confirming; the order
  route enforces it server-side (the tab row is locked while checking, so
  simultaneous orders can't both slip under it). The borrel page shows "€X of €Y
  limit used". Cards registered at the bar start without a limit.
- **At the bar:** scanning it shows **🏷️ <name> — goes on the borrel's tab**. The cart
  is priced at the **internal selling price** — the drink's special price if set,
  else its price; **no borrel specials, role discounts or bartender free drinks**.
  **Add to tab** creates a `PppExternalOrder` on that borrel's `PppExternalTab` (one tab
  per card per borrel). Lines snapshot that internal price (`unitCents`) and the
  drink's VAT rate (`vatRate` 0/9/21). External orders show in the POS history, are
  **not** member orders and never go to Congressus.
- **On the borrel's Details page** (section **External cards**): per tab set a
  **Title** (printed on the PDF; default "<card> — <borrel>") and a **Price level**:
  Internal ×1, Internal + 10% ×1.1, Tussen ×1.5, External ×2 (default External). The
  breakdown shows per drink: qty, unit and total **excl. and incl. VAT** (VAT backed out
  of the incl. price per line at the drink's rate), VAT per rate, and the totals.
  **⬇ Download PDF** (`GET /api/admin/ppp/external-tabs/[id]/pdf`, `pdf-lib`,
  `src/lib/external-pdf.ts`) gives the same breakdown with the title and borrel; the
  price level itself isn't printed. Mistaken orders can be removed under **Show orders**.
- **Revenue vs. AB profit:** a tab's total is split. The part at **internal prices**
  counts as borrel revenue in the profit/loss — on the Details P/L ("External cards"),
  the Activities list ("External €…") and the dashboard P/L (inside "Income — PPP").
  The **markup** of the price level on top of that (Internal + 10% / Tussen / External)
  is **AB profit**: kept **out of every P/L** and shown separately — on the PPP
  dashboard as **AB Profit (via PPP)** (borrels in the range, costs uploaded or not),
  on the tab, the Details "External cards" hint and the Activities list. Both incl. VAT.
  A borrel with external orders can't be deleted.

Pricing lives in `src/lib/external.ts` (`PRICE_LEVELS`, `externalBreakdown`);
loading/revenue in `src/lib/external-db.ts`.

## Activity profit/loss

The activity detail page shows a full **profit/loss** for a borrel:

- **Revenue** = **member charges** (itemised PPP orders, billed via Congressus) +
  **external cards** (each tab at its price level, incl. VAT — see [External cards](#external-cards)) +
  **card revenue from SumUp** (fetched live for the borrel's time window). SumUp
  records the **drink** on each card payment, so card revenue is attributed **per
  drink** and merged with member charges. (Card payments made before SumUp's product
  catalog was set up have no drink name and show as "Card (unlabelled)".)
- **Cost of goods** = the **SBZ usage**: **kegs in kg** (≈ liters), **bottles/cans/
  shots as units**, priced from the **SBZ price list valid on the borrel's date**
  (see [SBZ prices](#sbz-prices-cost-of-goods)), incl./excl. BTW per item. Enter it by
  hand, or **upload the Alexia "Verbruiksformulier" PDF** to auto-fill: it's parsed
  server-side (`src/lib/verbruik.ts` via `unpdf`) — the "Verbruik" unit counts and
  "Fustbier" keg weights (Totaal Gewicht kg) are read and mapped to SBZ items;
  unmatched lines are flagged so the admin assigns them. Numbers **add onto** the
  current form values, so uploading a second document accumulates. **The PDF is not
  stored** — only the extracted numbers pre-fill the form for review before Save.
- **Net P/L** = revenue − cost of goods (incl. BTW).
- **Discounts given** (the association's cost, already reflected in member charges):
  drink specials, per-role (Board / PilsCie / …), and bartender free drinks.
- A **per-drink table** merging member charges + SumUp card sales (member/card
  quantities, total revenue, discount) so you can see each drink's profit picture.

**SumUp** (`src/lib/sumup.ts`): finds SUCCESSFUL card payments (minus refunds) between
the borrel's `startsAt`/`endsAt` (from Alexia; falls back to the `date` calendar day)
and fetches each transaction's detail for its line items, aggregating **per drink**.
Uses `SUMUP_API_KEY`. Fail-soft — no key or an error shows card revenue as "n/a" and
the rest of the P/L still renders.

**Saved SumUp snapshot** (`PppActivitySumup`, `src/lib/activity-sumup.ts`): card sales
for a past borrel don't change, so they're fetched **live on the day** and **saved the
day after** (once both the borrel's end and the midnight after its start have passed,
+1 h margin — so a borrel running past midnight is saved after it actually ends).
From then on the detail page and dashboard read the stored figures instead of calling
SumUp; the hint shows "live" or "saved <date>". **↻ Re-fetch SumUp** on the detail
page (`GET …/sumup?refresh=1`) re-fetches and overwrites the snapshot, e.g. after a
late refund.

## Congressus

PPP drinks live in their own Congressus folder, separate from SSS snacks. See
[CONGRESSUS.md](CONGRESSUS.md) for the shared client and quirks.

- **PPP product folder id `8804`** (`webshop/ppp`, created via the API; hardcoded
  default, overridable with `CONGRESSUS_PPP_FOLDER_ID`). New drinks created in the
  admin Drinks page sync here and get a `congressusProductOfferId`.
- **VAT cannot be set via the API** — every shape (`vat_category {…}`,
  `vat_percentage`, …) returns HTTP 500 server-side, so PPP products sync **without
  VAT** (like SSS products, which are all unset). VAT is kept locally on
  `PppProduct.vatCategory`; set it in the Congressus UI if needed.
- **One combined invoice** — `POST /api/admin/invoices/export` (from either
  invoices page, "Export SSS + PPP to Congressus") groups ALL `CONFIRMED` SSS and
  PPP orders by member (any month) and creates **one** Congressus sale-invoice per
  member, reference `"SSS & PPP <period>"` (e.g. "september – oktober 2026"), holding both the snack lines and the drink lines —
  so a member gets one invoice and one direct debit. PPP line descriptions include
  the activity name (`"Pils – Borrel 28 jun"`); the same product at different
  activities/prices stays on separate lines. Every line keeps its own offer id;
  lines without one use the Mendix fallback. Source rows (both tables) are marked
  `EXPORTED` with the same Congressus invoice id.

## Alexia integration (scheduled borrels)

The drinks committee schedules borrels in **Alexia** (Inter-Actief's system,
`alex.ia.utwente.nl`). PPP imports them so bartenders don't retype names and admins
can prepare specials in advance. Logic in `src/lib/alexia.ts`.

- **Public, no auth** — Alexia's `event.upcoming_list` JSON-RPC method is public:
  `POST https://alex.ia.utwente.nl/api/1/` with
  `{"jsonrpc":"2.0","method":"event.upcoming_list","params":[true],"id":1}`. Events
  carry `name`, `organizer`, `locations`, `starts_at`, `ends_at` — but **no id**.
- **Auto-sync** — `POST /api/ppp/alexia/sync` keeps borrels organised by **Stress**
  or **Dimensie** (the organiser becomes the hosting association; a Stress
  "Weekly Drink" or "ThuAD" on a Thursday is marked
  **joint**, `isJointBorrel()`; only on import — existing borrels are switched with
  **Make joint**) and
  **find-or-creates** a `PppActivity` for each (date = `starts_at`), matched by
  **name + calendar day** (no id exists). It runs when a bartender lands on `/ppp`
  **and** when an admin opens **Admin → PPP → Activities**, so new borrels appear
  automatically and the admin can pre-set specials on future ones.
- **Idempotent + fail-soft** — re-syncing creates nothing new; any Alexia
  error/timeout just yields no import and PPP keeps working. The reason is logged
  (`[alexia] …`) and returned as `{ error }`, and the admin **Activities** page
  shows it ("Alexia sync failed — …"). **↻ Sync from Alexia** there runs it on demand.
- **One at a time** — the sync takes a Postgres advisory lock
  (`pg_advisory_xact_lock`), so the POS and the admin page syncing at the same
  moment can't both create the same borrel (that made duplicates before).
- **Caveat** — because matching is name + day, **renaming** an auto-imported
  activity makes the next sync re-create the original (a duplicate). A stable Alexia
  reference field would need a schema change.

Configurable via `ALEXIA_API_URL`, `ALEXIA_ORGANIZER` (default `Stress`) and
`ALEXIA_ORGANIZER_DIMENSIE` (default `Dimensie`).

## Data model (PPP)

See [DATA_MODEL.md](DATA_MODEL.md) for the full schema. PPP adds:

- `PppProductCategory` (`bartenderFree` → drinks free for the on-shift bartender),
  `PppProduct` (price, `specialPrice?`, `color?`, `vatCategory`, Congressus ids),
  `PppActivity` (`status`, `discountsActive`, `startsAt?`/`endsAt?` for the SumUp
  window), `PppActivityUsage` (per-activity SBZ usage: `sbzKey` + `quantity`, for
  the P/L cost of goods), `SbzPriceList` (`validFrom` unique, `label`, `source`) +
  `SbzPrice` (`key`, name, section, `unit` LITER|UNIT, `vatRate`, excl./incl. cents), `PppActivityDiscount` (per-activity per-product special price),
  `PppInvoice` (defaults to CONFIRMED, no CONCEPT; `createdById?` → the bartender
  who tapped the order), `PppInvoiceLine` (`unitCents` charged + `listCents?` /
  `specialCents?` snapshots for discount reporting + `bartenderFree` marking a
  comped bartender line).
- `PppActivity.wallstreet*` (`Active`, `StartedAt`, `Volatility`, `MinPct`, `MaxPct`,
  `TickSec`, `ProductIds[]`, `CrashUntil`) + `PppWallstreetTick` (`index` unique per activity,
  `at`, `prices` JSON `{ productId: { m, c } }`, `crash`).
- `ExternalCard` (`uid` unique, `name`) → `PppExternalTab` (per activity × card:
  `title?`, `priceLevel` INTERNAL|INTERNAL_PLUS_10|TUSSEN|EXTERNAL, `cardName`
  snapshot; card deletion sets `cardId` null) → `PppExternalOrder` (`createdById?`) →
  `PppExternalLine` (`quantity`, `unitCents` internal price incl. VAT, `vatRate`).
- `MemberRole` (`discountPercent`, `discountCents`) ↔ `Member` (many-to-many).
- `PasswordSetupToken` (bartender invites; non-expiring, single-use).
- Reuses `User.memberId` to link a bartender to a member; reuses `Member` / `Card`
  unchanged for identity.

## API reference (PPP)

**Bartender** (`requireBartender`):

| Method | Path | Purpose |
|--------|------|---------|
| GET/POST | `/api/ppp/activities` | List (today + still-open past-midnight only) / create activities |
| GET/PATCH | `/api/ppp/activities/[id]` | Activity + specials + `discountsActive` / toggle, close, rename |
| GET | `/api/ppp/activities/[id]/customers` | Regulars (members who ordered, most first) |
| POST | `/api/ppp/alexia/sync` | Import upcoming Stress borrels from Alexia |
| GET | `/api/ppp/products` | Published drinks for the POS (incl. `category.bartenderFree`) |
| GET | `/api/ppp/me` | The logged-in bartender's own linked member (for the free-drink rule) |
| POST | `/api/ppp/card/scan` | UID → member (name + roles); `{ external, cardId, name }` for an external card; `{ unlinked, uid }` if the card isn't known yet |
| POST | `/api/ppp/external/register` | Make an unknown card external `{ uid, name? }` → `{ cardId, name }`; `409` if linked to a member |
| GET/POST | `/api/ppp/external/orders` | External orders at a borrel (`?activityId=`, for the POS history) / add an order to the card's tab `{ cardId, activityId, lines }` |
| GET | `/api/ppp/members/search?q=` | Member typeahead for linking an unrecognised card |
| POST | `/api/ppp/card/link` | Link a scanned card `{ uid, memberId }` → member (name + roles); `409` if already linked |
| GET/POST | `/api/ppp/invoices` | Order history (`?activityId=`, incl. the `createdBy` tapper) / confirm an order (records the tapper; `wallstreetTick` = the Wall Street tick the POS showed) |

**Public**:

| Method | Path | Purpose |
|--------|------|---------|
| POST | `/api/auth/card-login` | Sign a bartender in by card (linked member) |
| GET/POST | `/api/auth/set-password` | Validate / consume a set-password token |
| GET | `/api/wallstreet` | Wall Street board data: running market (or `?activityId=`), current prices, last hour of ticks (`?history=0` skips them); `{ active: false }` when off. Rate-limited 240/min/IP |

**Admin** (`requirePpp`, scoped): `/api/admin/ppp/products`, `…/categories`, `…/roles`,
`…/bartenders` (+`/[id]`, `/[id]/resend`), `…/activities/[id]` (GET = detail + P/L,
PUT = save SBZ usage; +`/discounts`, +`/sumup` = live card revenue, +`/import` =
extract usage from an uploaded Alexia PDF), `…/sbz` (GET = all price lists +
current; POST = save a list valid from a date, replacing one on the same date),
`…/sbz/[id]` (DELETE a version, not the base), `…/sbz/parse` (POST an SBZ PDF →
matched rows + valid-from date, nothing saved),
`…/external-cards` (GET list / POST `{ uid, name }`; +`/[id]` PATCH rename / DELETE),
`…/activities/[id]/external` (the borrel's external tabs with breakdown),
`…/activities/[id]/wallstreet` (GET settings + drinks + live state; PATCH
`{ active?, volatility?, minPct?, maxPct?, tickSec?, productIds?, crash? }`),
`…/external-tabs/[id]` (PATCH `{ title?, priceLevel? }` / DELETE; +`/pdf` download),
`…/external-orders/[id]` (DELETE one order; an emptied tab is removed),
`…/stats` (`?range=…|since_export`; returns `cogsInclCents`, `pl.externalIncomeCents` (internal prices), `abProfitCents`) +`/stats/sumup` (range card-income total), `…/invoices`; `/api/admin/members/[id]/roles`,
`/api/admin/members/search`; and `POST /api/admin/invoices/export { scope }`.

## Environment

| Variable | Default | Purpose |
|----------|---------|---------|
| `NEXT_PUBLIC_PPP_CARD_READER_MODE` | `ws` (prod) | POS/login reader mode (`ws`, `hid`, or `nfc`). Per-device override via `?mode=`. |
| `NEXT_PUBLIC_PPP_CARD_READER_WS_URL` | `ws://localhost:3000` | POS WebSocket reader address. |
| `CONGRESSUS_PPP_FOLDER_ID` | `8804` | Overrides the PPP Congressus product folder. |
| `ALEXIA_API_URL` | `https://alex.ia.utwente.nl/api/1/` | Alexia JSON-RPC endpoint for borrel sync. |
| `ALEXIA_ORGANIZER` | `Stress` | Only import borrels with this organiser. |
| `SUMUP_API_KEY` | – | SumUp secret API key (`sup_sk_…`), used as a Bearer token to pull card revenue for the activity P/L. Fail-soft if unset. |

Bartender invite + card-verification emails reuse `EMAIL_FROM` / `BASE_URL` (see
[DEPLOYMENT.md](DEPLOYMENT.md)).
