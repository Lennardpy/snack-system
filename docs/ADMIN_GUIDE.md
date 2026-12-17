# Admin Guide (for the board)

Everything board members need for day-to-day operation. There are two separate
admin sites, each with its own login:

- **SSS admin** — the snack system, at **`snacks.51vo.nl/admin`**: Dashboard,
  Members (Stress), Products and Invoices, plus links to the Kiosk and Log out.
- **PPP admin** — the bar system for Stress and Dimensie, at
  **`ppp.51vo.nl/ppp/admin`**: Dashboard, Borrels, Invoices, Members, Member roles,
  Bartenders, Drinks, External cards and SBZ prices (see [PPP.md](PPP.md)). A Stress
  login sees Stress, a Dimensie login only Dimensie (its own drinks list for its own
  borrels; no external cards or SSS; SBZ prices read-only). The **joint** borrels
  (the Thursday weekly drink and ThuAD) are Stress's: Stress prices and bar bill, Dimensie members can pay there; the
  Dimensie admin sees it read-only. Use **Make joint / Not joint** on a Stress
  borrel's detail page if Alexia didn't mark it right. Wall Street, external cards and
  SumUp are Stress-only and don't appear on Dimensie borrels.

The **overall admin** sees everything on both sites and manages logins under
**Accounts**: per login, tick SSS and/or PPP and pick the association (Stress,
Dimensie, or All = overall admin). New logins get an emailed set-password link for
their site; "Reset link" sends a new one. Dimensie logins can't get SSS access.
Someone can have an admin login **and** a bartender account with the same email
(each its own password): signing in with the admin password opens the admin, with
the bartender password the POS. Their card only ever signs in to the bartender
account. The admin pages sign you out after **30 minutes without activity** (a
warning shows a minute before).

## Dashboard

**PPP admin:** at the top, a block per association you manage (the overall admin
sees both): active members and how many have a card, what's **still to bill**
(and orders that need a check), the last export, the specifications between Stress
and Dimensie (Stress: still to send; Dimensie: latest received), upcoming borrels,
and — for Dimensie — members without an IBAN. Below it the bar statistics; SumUp
and external-card figures are Stress-only.

**SSS admin:**

A sales overview with a timeframe selector (**7 days / 30 days / 90 days / 1 year
/ All time**):
- **KPIs:** Revenue, Active users, Orders, Items sold, Average order. *Active
  users* counts the distinct members who made at least one purchase in the period.
- **Revenue over time:** a daily bar chart (hover a bar for the date and amount).
- **Most popular items:** ranked by quantity, with revenue per item.
- **Top spenders:** the 10 members who spent the most in the period, with their
  total spend and order count.
- **Recent purchases:** a live feed of the latest orders in the period — which
  member bought which items, the order total, and how long ago.

All figures count **confirmed and exported** purchases in the chosen period.

## Members

- **Search** by name or email; filter on **All / Stress / Dimensie**. Dimensie members
  carry a "Dimensie" badge; they can't use the snack kiosk (no "Enter store") and can
  only get Dimensie roles.
- **Sync Stress / Sync Dimensie** — each syncs one association from its own
  Congressus (Dimensie: Lid and Extraordinary member) and only cleans up within that
  association. The rest of this paragraph describes the Stress sync, which
  imports/updates all Primary, Secondary & Honorary members. Run
  this whenever membership changes (new members, status changes). Inactive
  members are flagged and cannot link cards. Members **no longer in Congressus**
  (removed there, or no longer a Primary/Secondary/Honorary member) are cleaned up: those
  with no purchases are **removed**; those with purchase history are
  **deactivated** — they can't buy anymore, but their history and open invoice are
  kept. The result lists anyone who still has an **unexported balance**, so you can
  invoice them. Safety: if Congressus returns nothing or fewer than half the
  currently active members, the clean-up is skipped (nothing is removed).
- **📊 Dashboard** (or click the name) — the member's page: total spend split
  **SSS / PPP**, the **open invoice** (confirmed but not yet exported to
  Congressus), every past purchase (filter All / SSS / PPP; each marked Open or
  Exported), their **linked cards with UIDs**, and **🎟️ Edit roles** to add/remove
  roles (bar drink discounts) — saved immediately.
- **Lost card → Unlink** — on the member dashboard, **Unlink** removes just that
  card. It stops working immediately; the member and their history are kept. The
  member can link a new (or the found) card again via the normal flow.
- **🛒 Enter store** — opens the kiosk shop **as that member** so you can place an
  order on their behalf (e.g. manual sale). It behaves exactly like a card tap.
- **Delete** — removes a member, their cards and roles. Only possible once nothing
  is left to bill: unbilled orders must be exported to Congressus (or deleted) first.
  A member with past (exported) purchases is **anonymised** rather than erased:
  their personal details go, but their old orders stay as "Deleted member" so
  revenue and P/L figures don't change. If they're still in Congressus, the next
  sync adds them again as a fresh member (without their old history).

> Cards are normally linked by members themselves via the email flow — you don't
> link cards from the admin panel.

## Products

- **Categories** — at the top of the page, add a new category by typing a name and
  pressing **Add category**. Each chip shows how many products it holds; the **×**
  deletes a category, but only once it's **empty** (move or archive its products
  first). Use the **‹ ›** arrows on a chip to reorder categories — the order sets
  both the section order and the filter-pill order in the kiosk shop. Categories
  appear as the section headers and the filter pills in the kiosk shop.
- **Add product** — name, price (€), category, **BTW** (9 % by default) and optional
  stock (blank = unlimited). Creating a product also creates a matching Congressus
  product, with that BTW, so it can appear on invoices. New products start as
  **Draft**.
- **Edit price** — click the price, type a new value, press Enter or **Save**.
  Price changes sync to Congressus.
- **BTW** — the dropdown on each product row (0 % / 9 % / 21 %). A change is also
  made on the product in Congressus (VL = 9 %, VH = 21 %; 0 % = no BTW category).
  If Congressus can't be reached you get a message and the change is only saved
  here — use **BTW in Congressus** to fix it later.
- **BTW in Congressus** (also on the PPP Drinks page, Stress side) — **Check BTW**
  compares every snack and Stress drink with its product in Congressus and lists
  the ones that differ; **Fix N in Congressus** sets them to what SSS/PPP has.
  Both can take a minute: Congressus allows 180 requests a minute, and the
  system paces itself to stay under that.
- **Edit stock** — click the stock line under the product name to set a count
  (blank = unlimited). When stock reaches **0** the product is shown greyed-out
  with an **Out of stock** label in the kiosk — but members can **still buy it**
  (the count is a guide, not a hard block, in case it's wrong). **Stock decreases
  automatically** as products are bought (by the quantity in each confirmed
  order); it clamps at 0 and never goes negative, and unlimited products are
  unaffected. Set the count again when you restock.
- **Change category** — pick a different category from the dropdown on the product
  row; it moves immediately. Category is SSS-only (it doesn't affect Congressus).
- **Best before (expiry discount)** — set a best-before date on the product row.
  The price then drops automatically as it ages:
  - **final 7 days** (up to and including the best-before date) → **50% off**
    (kiosk shows a **-50%** badge),
  - **after the best-before date** → **free** (kiosk shows a **FREE** badge).

  The original price is struck through, and members are charged (and billed in
  Congressus) the discounted/zero price. Clear the date to remove the discount,
  and update it when a new batch arrives. *Note: products are not auto-hidden —
  an out-of-date product keeps being offered for free until you archive it or set
  a new date, so archive anything you no longer want given away.*
- **Image** — click the thumbnail to upload a photo (JPG/PNG/WebP/GIF).
- **Publish / Draft** — only **Published** products appear in the kiosk shop.
- **Archive** — hides a product you no longer sell.

## Invoices

Two tabs: **Pending export** (confirmed, awaiting billing) and **Exported**
(already sent to Congressus).

- **Edit** (pending only) — adjust line quantities with `−/+`, or set a line to 0
  to remove it; the total recalculates live. Use this when a member was charged
  for something by mistake or that wasn't actually in stock. **Save changes**.
- **Delete invoice** (pending only) — remove a whole invoice.
- **To Dimensie** (PPP admin; Dimensie sees **From Stress**) — each time Dimensie
  exports its invoices, a specification is created of what Dimensie members drank at
  joint borrels and Dimensie has now billed (drink prices before Dimensie's own
  discounts, incl. VAT, without bartender drinks); those orders are locked. The
  treasurer downloads the **PDF** / **CSV**, attaches it to their own invoice to
  Dimensie, books and sends it, then clicks **Mark sent to Dimensie** — only then does
  Dimensie see it. **Undo** is possible until then; **Create now** makes one by hand.
- **Automatic month-end export** — on the **1st of every month at 12:00** the
  system bills the previous month by itself: Stress's invoices in Congressus and
  Dimensie's export sheet (plus the specification for Stress). It takes only orders
  from before the 1st at **closed** borrels — a borrel that's still open waits for
  the next month. Borrels **close by themselves 2 days after they ended** (checked
  hourly, and right before the export), so only a borrel of the last two days can
  still be waiting. Afterwards the treasurers
  (treasurer@stress.utwente.nl, treasurer@svdimensie.nl) get a summary by email,
  with lennard@stress.utwente.nl in copy: what was billed, anything that needs a
  check or failed, and which open borrels are waiting. It runs once per month; the
  export buttons still work any time (they bill everything pending). The dashboard
  shows the last automatic run.
- **Undo the automatic export** — for two weeks after a run, the PPP invoices page
  shows a box per association with **Undo this export** (e.g. when borrels were
  still open and got left out). Stress: the run's orders go back to pending and the
  box lists the Congressus invoice numbers it created — **delete those (concept)
  invoices in Congressus yourself**; the system doesn't touch Congressus. Dimensie:
  the export sheet and the specification for Stress it made are removed (not
  possible once that specification is marked sent). Then press the export button to
  bill everything again. The summary emails already sent are not recalled.
- **Invoice PDF per member** — on a member's page (**Invoices**), each invoice can be
  downloaded as a PDF with the association's logo: per borrel (and kiosk day for
  Stress) what they had and paid. Use it when a member asks what their invoice is
  for. Dimensie: one per export; Stress: one per Congressus invoice (a specification).
- **Export Dimensie (Excel)** (PPP invoices page, Dimensie and overall logins) —
  bills Dimensie members' pending drinks (Dimensie and joint borrels) into an Excel
  sheet that downloads right away: one row per member with First Name, Last Name,
  Email, IBAN, BIC, Event ("Drink costs <month>"), Event price (their total, no VAT)
  and Student number. Dimensie collects from it itself. Earlier sheets can be
  downloaded again under **Dimensie exports**; members without an IBAN are flagged.
- **Export SSS + PPP to Congressus** (same button on the SSS and PPP invoices
  pages; on the PPP page "Export Stress") — bills ALL pending snack and drink orders together: **one Congressus
  invoice per member** with all their snacks and drinks — also when the orders are
  from several months ("SSS & PPP oktober 2026", or "SSS & PPP september – oktober
  2026") — so each member gets one invoice and one direct debit. Members who only
  had free (€0) orders, e.g. Board or bartender drinks, get no invoice. The orders then
  move to the Exported tab. Run this once per billing cycle (e.g. monthly).
- **⚠️ needs a check** — if Congressus didn't clearly answer (e.g. a timeout), the
  affected orders are locked and listed in a warning at the top. Check in Congressus
  whether that member has the invoice, then click **It's in Congressus → mark
  exported** or **Not in Congressus → back to pending**.
- **Clear all … (test data)** — bulk-deletes every invoice in the current tab,
  with a double confirmation. Use this to wipe test data so the dashboard counts
  fresh. **Irreversible.**

> Exported invoices are read-only here. They've been sent to Congressus, so
> corrections after export must be made in Congressus directly.

## Wall Street (bar)

Drink prices that move with demand, for a borrel game.

1. **Activities → Details / P&L → 📈 Wall Street mode.** Tick the drinks, choose the
   volatility (High is wild), the floor/ceiling (default 50%–200% of the normal
   price) and the seconds between price updates (default 20, 10–300), then **▶ Start Wall Street**.
2. Put **snacks.51vo.nl/wallstreet** on a screen at the bar (no login): a live graph
   of every drink's price, the current prices and a ticker tape.
3. At every update each drink sold pushes its price up (on High +20% per drink, so
   2 beers in one order = +40%), and the drinks nobody bought share that rise as a
   fall (at most −20% each per update), so the market as a whole stays level: what's
   popular keeps climbing, the rest gets cheaper. Plus random swings. The live prices
   in the admin panel show how many of each drink were sold since the start — if a
   drink stays at 0 while it's being sold, it's being rung up as a different drink. Next to the title you see the market's
   **profit / loss vs normal prices**: for every member purchase of a Wall Street
   drink, what was charged minus the drink's normal price (bartender free drinks and
   external cards don't count). It stays visible after stopping, until the next start. The POS charges the market price shown on its
   tiles — no member (role) discounts on Wall Street drinks; a bartender's own free
   drinks stay free.
   On the POS the drink tabs then only hold Wall Street drinks; the others are on a
   separate **Not in Wall Street** tab, and tapping one asks "Are you sure?" (for a
   0.0, bill a normal beer / weizen).
4. **💥 Crash (1 min)** — every drink at the bottom price for a minute. Fun at a
   chosen moment.
5. **■ Stop** at the end: normal prices again. (Closing the activity also stops it.)

## Price levels & charity borrels (bar)

**Activities → Details / P&L → Price level & charity.**

- **Price level for members:** Internal (normal), Internal + 10% (×1.1), Tussen
  (×1.5) or External (×2). Every drink and every special costs that much more for
  members at this borrel, from the moment you change it. Above Internal, **role
  discounts are off**: Board, PilsCie etc. pay the level price like everyone else.
  The POS shows the level in its header and notes it under the member's roles.
  Wall Street drinks keep their market price; external cards keep their own tab level.
- **♥ Start charity:** enter the charity's name and an optional goal, then start.
  It switches the borrel to External prices (unless you already chose another
  level) and adds a **€1 Donation** product to the POS (category *Charity*, 0%
  BTW, also created in Congressus so it shows on invoices). Members can tap it as
  often as they like.
- **What counts as donated:** everything members pay above the internal price,
  every Donation sold, and card payments in SumUp: items called **Donation**, plus
  what card payers paid above the internal price for a drink (matched by drink
  name). So for card payers, also **raise the prices in the SumUp app** and add a
  €1 item called exactly **Donation** there. SumUp names that match no drink here
  are listed as "not counted".
- **Milestones:** in the *Milestones* box, one per line: the amount, then what a
  PilsCie member does at that total, e.g. `152€ Jurre taphangen` or
  `80€ PilsCie says yes to rock paper scissors for 5 min`. Start a line with
  **every** to repeat it: `every 25€ Tinus does a beer chug` (at €25, €50, €75 …).
  The list next to it shows them in order; press **Save**.
- **Screen look:** *Dark*, or *Top 2000 & Christmas* (a red band with a string of
  Christmas lights, gold figures, red bars).
- **Logos:** up to three, all in the top banner next to the borrel name, each on
  a white card: *Event logo* (e.g. Top 2000), *Second event logo* (e.g. Serious
  Request) and *Charity logo* (e.g. Brandwonden Stichting). Empty white borders
  are cut off and big images made smaller before uploading.
- Put **ppp.51vo.nl/charity** on a big TV at the bar (no login). It fits one
  landscape screen: the **borrel's name** at the top, the total raised (counting up
  live), and under it **Up next**: the next milestone, how much is still to go, and
  a bar that fills towards it. When it's reached, the milestone **takes over the
  whole screen** for 12 seconds ("PilsCie, you're up") and the bar moves on to the
  next one. Along the bottom, a road shows every milestone of the night in order,
  evenly spaced (not to scale). On the right: the
  **top 3 donors** tonight, and the **latest 3 donations** with what was ordered.
  Each new donation runs as a "Just in" band with the member's **first name** (card
  payments show as "Card", SumUp doesn't say who paid, and they show up to a minute
  late). Without milestones the bar heads for the goal. It shows the open charity
  borrel, and its final total for two days after.
- **Add a donation by hand** (cash, a bank transfer, a sponsor): under the totals,
  enter the name to show on the screen and the amount, then *Add donation*. It counts
  in the total and the milestones, shows up on the screen within 10 seconds with a
  "Just in" band, and can be in the top donors. *Remove* takes it off the total
  again (it stays in the list, crossed out).
- **Role discounts are off while charity mode is on** (Board, PilsCie, …), whatever
  the price level, so everyone pays the charity price. Bartenders charging their own
  drinks still get their free drinks.
- **■ Stop charity** stops counting new orders as donations (what's raised stays).
- A borrel that isn't in Alexia (yet) can be prepared ahead: **Activities** →
  name + **day** → **Create activity**.

## External cards (bar)

For external parties at a borrel: give them an **external card** — a bar card not
linked to any member.

- **PPP → External cards:** click **🪪 Scan card** and tap the card on the bar's
  reader (or type/paste the UID), name it, optionally set a
  **limit per borrel** (e.g. €100 at internal prices), **Add card**. **Set / Change
  limit** on an existing card. At the bar the bartender sees what's left; once the
  limit is reached the card turns red and no more drinks can be added.
  (At the bar, a bartender can also scan an unknown card → **Not a member — use as
  external card**.)
- At the bar, drinks on that card go on the **borrel's external tab** (shown at
  internal prices; no specials or discounts). They are **not** billed via Congressus.
- After the borrel: **Activities → Details / P&L → External cards**. Enter a
  **Title** (e.g. the party's name and date), choose the **Price level** —
  Internal, Internal + 10%, Tussen (1.5×) or External (2×) — check the breakdown and
  **⬇ Download PDF**: title, borrel, every drink with unit and total prices excl. and
  incl. VAT, VAT per rate and the total. Send it to the party and invoice it
  yourself. Wrong taps can be removed under **Show orders**.
- **Profit:** only the drinks at **internal prices** count in the borrel's and the
  dashboard's profit/loss. The **markup** of Internal + 10%, Tussen or External on top
  of that is **AB profit** — shown separately as **AB Profit (via PPP)** on the PPP
  dashboard, never in the P/L.

## Typical monthly routine

1. **Members → Sync from Congressus** (catch new/changed members).
2. Check the **Dashboard** for the month.
3. **Invoices → Export SSS + PPP to Congressus** to bill the month's snacks and drinks.
4. Verify the new invoices in Congressus.

## Member portal (ppp.51vo.nl/user)

Members of both associations log in with **their own Congressus account** ("Log in
with Stress" / "Log in with Dimensie") and see what they still owe, their spending
per month, every purchase, and their invoices as PDF. Someone in both associations
sees both. Each association has to register the portal as an OAuth client in its
Congressus once (see DEPLOYMENT.md).

## Member-facing flows (what members experience)

- **Tap a registered card** → the shop opens, greets them by name, they pick
  snacks and confirm. It auto-returns to the tap screen after ~1 minute idle.
- **Tap an unregistered card** → they enter their **Stress website email** → they
  get a verification email → they click **Yes, link my card** on their phone →
  the card is linked. They then tap again at the kiosk to shop.
- **"Email not found"** → they typed an email that isn't a member's. They should
  use the email they log into the Stress website with. Persisting issues → board.
