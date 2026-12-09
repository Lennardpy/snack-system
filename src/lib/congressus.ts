// Congressus API v30 client — one Congressus per association (Stress, Dimensie).
// Auth: Bearer token per association from an env var (never stored in the DB).

// Overridable only to point tests at a mock; production uses the real API.
const BASE = process.env.CONGRESSUS_API_URL ?? "https://api.congressus.nl/v30";

import type { AssociationId } from "./associations";

interface CongressusConfig {
  tokenEnv: string;
  // Only members with these status ids are synced (may drink / be invoiced).
  memberStatusIds: number[];
  invoiceWorkflowId: number;
  useDirectDebit: boolean;
  // SSS snacks folder — Stress only (Dimensie doesn't use the kiosk).
  sssFolderId: number | null;
  // Folder for PPP drinks; null until it's been created in that Congressus.
  pppFolderId: number | null;
  // Product used for lines without a mapped product offer (€0.01 × cents);
  // null = every line must have an offer.
  fallbackOfferId: number | null;
  // Bills its members from an Excel sheet (with their IBAN/BIC from Congressus)
  // instead of Congressus sale invoices — Dimensie.
  billsFromSheet: boolean;
  // Whether its products carry VAT (BTW) in Congressus — Stress yes, Dimensie no.
  vat: boolean;
  // Where the student number lives: Dimensie keeps it in the member's username
  // ("1234567" or "s1234567"); otherwise a custom field (see studentNumberOf).
  studentNumberInUsername: boolean;
}

const intEnv = (name: string): number | null => {
  const v = parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(v) ? v : null;
};

const CONFIG: Record<AssociationId, CongressusConfig> = {
  stress: {
    tokenEnv: "CONGRESSUS_API_TOKEN",
    // 1845 = The Primary Membership, 1844 = The Secondary membership, 4119 = Honorary
    memberStatusIds: [1845, 1844, 4119],
    invoiceWorkflowId: 605,
    useDirectDebit: true,
    sssFolderId: 5952, // "SSS"
    // "PPP" (id 8804), created via the API parallel to SSS.
    pppFolderId: intEnv("CONGRESSUS_PPP_FOLDER_ID") ?? 8804,
    // "SSS purchases Mendix" — €0.01 per unit, quantity = total cents.
    fallbackOfferId: intEnv("CONGRESSUS_PRODUCT_OFFER_ID") ?? 118389,
    billsFromSheet: false,
    vat: true,
    studentNumberInUsername: false,
  },
  dimensie: {
    tokenEnv: "CONGRESSUS_API_TOKEN_DIMENSIE",
    // 1588 = Lid, 1671 = Extraordinary member (not Erelid / Donateur)
    memberStatusIds: [1588, 1671],
    invoiceWorkflowId: intEnv("CONGRESSUS_DIMENSIE_WORKFLOW_ID") ?? 309,
    useDirectDebit: true,
    sssFolderId: null,
    pppFolderId: intEnv("CONGRESSUS_PPP_FOLDER_ID_DIMENSIE"),
    fallbackOfferId: intEnv("CONGRESSUS_PRODUCT_OFFER_ID_DIMENSIE"),
    billsFromSheet: true,
    vat: false,
    studentNumberInUsername: true,
  },
};

export function congressusConfig(association: AssociationId): CongressusConfig {
  return CONFIG[association];
}

// Whether this association's Congressus can be reached (its token is set).
export function congressusConfigured(association: AssociationId): boolean {
  return !!process.env[CONFIG[association].tokenEnv];
}

function headers(association: AssociationId) {
  const token = process.env[CONFIG[association].tokenEnv];
  if (!token) throw new Error(`No Congressus API token configured for ${association} (${CONFIG[association].tokenEnv})`);
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
}

// ── Rate limit ────────────────────────────────────────────────────────────────
//
// Congressus allows 180 requests a minute and 3000 an hour per administration,
// shared by all its API keys (enforced since 2026-12-05); over that it answers 429
// with Retry-After. Every call here goes through congressusFetch, which:
//  - spaces requests to stay under 150/min and 2700/h per association (headroom
//    for other tools using the same administration),
//  - pauses until X-RateLimit-Reset when X-RateLimit-Remaining runs low,
//  - on 429 waits Retry-After and tries again (a 429 means nothing was done, so
//    retrying a POST is safe — no duplicate invoices).
// Waits are capped: a call that would have to wait longer fails with a clear error.

const PER_MINUTE = 150;
const PER_HOUR = 2700;
const MAX_WAIT_MS = 3 * 60_000;
const MAX_429_RETRIES = 4;

interface Limiter {
  stamps: number[]; // request times in the last hour
  pausedUntil: number; // from the rate-limit headers / a 429
  queue: Promise<unknown>; // serialises slot-taking so parallel calls don't race
}
const limiters = new Map<AssociationId, Limiter>();
function limiterOf(association: AssociationId): Limiter {
  let l = limiters.get(association);
  if (!l) limiters.set(association, (l = { stamps: [], pausedUntil: 0, queue: Promise.resolve() }));
  return l;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class CongressusRateLimitError extends Error {}

// Wait for a free slot, then claim it. `deadline` bounds the total wait.
function takeSlot(association: AssociationId, deadline: number): Promise<void> {
  const l = limiterOf(association);
  const next = l.queue.then(async () => {
    for (;;) {
      const now = Date.now();
      l.stamps = l.stamps.filter((t) => t > now - 3600_000);
      const lastMinute = l.stamps.filter((t) => t > now - 60_000);
      let until = l.pausedUntil;
      if (lastMinute.length >= PER_MINUTE) until = Math.max(until, lastMinute[lastMinute.length - PER_MINUTE] + 60_000);
      if (l.stamps.length >= PER_HOUR) until = Math.max(until, l.stamps[l.stamps.length - PER_HOUR] + 3600_000);
      if (until <= now) {
        l.stamps.push(now);
        return;
      }
      if (until > deadline) {
        const mins = Math.ceil((until - now) / 60_000);
        throw new CongressusRateLimitError(
          `Congressus (${association}) rate limit reached (180 requests/min, 3000/hour) — try again in about ${mins} minute${mins === 1 ? "" : "s"}.`
        );
      }
      await sleep(until - now);
    }
  });
  // A failed wait must not block the calls queued behind it.
  l.queue = next.catch(() => {});
  return next;
}

function noteRateHeaders(association: AssociationId, res: Response) {
  const l = limiterOf(association);
  const remaining = parseInt(res.headers.get("x-ratelimit-remaining") ?? "", 10);
  const reset = parseInt(res.headers.get("x-ratelimit-reset") ?? "", 10);
  if (Number.isFinite(remaining) && remaining <= 3 && Number.isFinite(reset)) {
    l.pausedUntil = Math.max(l.pausedUntil, reset * 1000 + 500);
  }
  if (res.status === 429) {
    const retryAfter = parseInt(res.headers.get("retry-after") ?? "", 10);
    const waitMs = Number.isFinite(retryAfter) ? retryAfter * 1000 : Number.isFinite(reset) ? reset * 1000 - Date.now() : 10_000;
    l.pausedUntil = Math.max(l.pausedUntil, Date.now() + Math.max(1000, waitMs) + 250);
  }
}

// fetch() for the Congressus API: adds auth, keeps to the rate limit and retries
// 429s. `timeoutMs` applies per attempt (not to time spent waiting for a slot).
async function congressusFetch(
  association: AssociationId,
  path: string,
  init: RequestInit & { timeoutMs?: number } = {}
): Promise<Response> {
  const { timeoutMs, ...rest } = init;
  const deadline = Date.now() + MAX_WAIT_MS;
  for (let attempt = 0; ; attempt++) {
    await takeSlot(association, deadline);
    const res = await fetch(`${BASE}${path}`, {
      ...rest,
      headers: headers(association),
      signal: timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined,
    });
    noteRateHeaders(association, res);
    if (res.status !== 429 || attempt >= MAX_429_RETRIES) return res;
    await res.body?.cancel();
    console.warn(`[congressus] ${association} 429 on ${rest.method ?? "GET"} ${path.split("?")[0]} — waiting and retrying`);
  }
}

// SSS lives in Stress's Congressus only.
const SSS_FOLDER_ID = CONFIG.stress.sssFolderId!;

// ── Members ───────────────────────────────────────────────────────────────────

export interface CongressusMember {
  id: number;
  username: string;
  first_name: string;
  last_name: string;
  email: string;
  status: {
    id: number;
    name: string;
    archived: boolean;
    deceased: boolean;
  };
  deleted: boolean;
  locked: boolean;
  // Only on the full member object (GET /members/{id}; the list may leave them out).
  bank_account?: { iban?: string | null; bic?: string | null } | null;
  custom_field_data?: unknown;
}

// Bank details + student number, for the associations that bill from a sheet
// instead of Congressus invoices (Dimensie).
export interface MemberBankDetails {
  iban: string | null;
  bic: string | null;
  studentNumber: string | null;
}

// A UT student number from a username such as "1234567", "s1234567" or " 1234567 "
// → "s1234567"; null when the username isn't one (e.g. a name).
export function studentNumberFromUsername(username: string | null | undefined): string | null {
  const m = (username ?? "").replace(/\s+/g, "").match(/^s?(\d{6,8})$/i);
  return m ? `s${m[1]}` : null;
}

// Otherwise the student number is a custom field in Congressus, not a standard one. Its key
// or label comes from CONGRESSUS_<ASSOC>_STUDENT_NUMBER_FIELD (e.g. "studentnummer");
// without it, any custom field whose key/label mentions "student" is used.
// Handles both shapes Congressus uses: { key: value | { value } } and
// [{ name/label/slug/key, value }].
export function studentNumberOf(data: unknown, fieldName?: string): string | null {
  const wanted = fieldName?.trim().toLowerCase();
  const matches = (k: unknown) =>
    typeof k === "string" && (wanted ? k.trim().toLowerCase() === wanted : /student/i.test(k));
  const valueOf = (v: unknown): string | null => {
    if (v && typeof v === "object" && "value" in v) v = (v as { value: unknown }).value;
    if (typeof v === "number") return String(v);
    return typeof v === "string" && v.trim() ? v.trim() : null;
  };
  if (Array.isArray(data)) {
    for (const f of data) {
      if (!f || typeof f !== "object") continue;
      const o = f as Record<string, unknown>;
      if ([o.name, o.label, o.slug, o.key, o.field_name].some(matches)) {
        const v = valueOf(o);
        if (v) return v;
      }
    }
  } else if (data && typeof data === "object") {
    for (const [k, v] of Object.entries(data)) {
      const val = matches(k) ? valueOf(v) : null;
      if (val) return val;
    }
  }
  return null;
}

function bankDetailsOf(association: AssociationId, m: CongressusMember): MemberBankDetails {
  const clean = (v: string | null | undefined) => (v ? v.replace(/\s+/g, "").toUpperCase() : null) || null;
  return {
    iban: clean(m.bank_account?.iban),
    bic: clean(m.bank_account?.bic),
    studentNumber: CONFIG[association].studentNumberInUsername
      ? studentNumberFromUsername(m.username)
      : studentNumberOf(m.custom_field_data, process.env[`CONGRESSUS_${association.toUpperCase()}_STUDENT_NUMBER_FIELD`]),
  };
}

// Bank details of these members, by Congressus id. Uses the list objects when they
// carry bank_account (Dimensie's do); otherwise fetches each member (GET /members/{id}), a few at
// a time. Throws if a fetch fails, so a sync never wipes stored details by mistake.
export async function fetchBankDetails(
  association: AssociationId,
  members: CongressusMember[]
): Promise<Map<number, MemberBankDetails>> {
  const out = new Map<number, MemberBankDetails>();
  const todo: number[] = [];
  for (const m of members) {
    if (m.bank_account !== undefined) out.set(m.id, bankDetailsOf(association, m));
    else todo.push(m.id);
  }
  for (let i = 0; i < todo.length; i += 5) {
    await Promise.all(
      todo.slice(i, i + 5).map(async (id) => {
        const res = await congressusFetch(association, `/members/${id}`);
        if (!res.ok) throw new Error(`Congressus (${association}) /members/${id} failed: ${res.status}`);
        out.set(id, bankDetailsOf(association, (await res.json()) as CongressusMember));
      })
    );
  }
  return out;
}

// Fetch all members with an allowed status from this association's Congressus,
// walking pagination.
export async function fetchAllMembers(association: AssociationId): Promise<CongressusMember[]> {
  const members: CongressusMember[] = [];

  for (const statusId of CONFIG[association].memberStatusIds) {
    let page = 1;

    while (true) {
      const res = await congressusFetch(association, `/members?page=${page}&page_size=100&status_id=${statusId}`);

      if (!res.ok) {
        throw new Error(`Congressus (${association}) /members failed: ${res.status} ${await res.text()}`);
      }

      const body: {
        data: CongressusMember[];
        has_next: boolean;
        next_num: number;
      } = await res.json();

      members.push(...body.data);
      if (!body.has_next) break;
      page = body.next_num;
    }
  }

  return members;
}

// ── Products ──────────────────────────────────────────────────────────────────
//
// How Congressus products work (discovered via API inspection):
//   GET /products?folder_id=5952 returns "product offer" objects where:
//     id             = product_offer_id  (always equal, 118xxx range)
//     product_id     = underlying product entity ID (110xxx range)
//     product_offer_id = the ID used as product_offer_id in invoice items
//   POST /products returns `id` and `product_offer_id` in the 110xxx range —
//     these are the product entity IDs, NOT the invoice offer IDs. The real
//     offer ID (118xxx) only appears once the product is in the folder listing.
//   GET /products/{id} does NOT work — returns 404 for any ID.
//   PATCH /products/{product_id} uses the product_id from the folder listing.

export interface CongressusFolderProduct {
  id: number;               // same as product_offer_id
  name: string;
  price: number;            // in euros
  product_id: number;       // underlying entity ID — used for PATCH
  product_offer_id: number; // = id — used in invoice line items
  is_archived: boolean;
}

// Fetch all products in the SSS folder from Congressus.
export async function fetchSSSFolderProducts(): Promise<CongressusFolderProduct[]> {
  const res = await congressusFetch("stress", `/products?folder_id=${SSS_FOLDER_ID}&page_size=100`);
  if (!res.ok) {
    throw new Error(`Congressus folder fetch failed: ${res.status} ${await res.text()}`);
  }
  const data: { data: CongressusFolderProduct[] } = await res.json();
  return data.data;
}

// Create a product in the SSS folder in Congressus.
// Returns the product_offer_id — used in invoice line items.
//
// NOTE: The POST response returns `id`/`product_offer_id` in the product-entity
// ID range (110xxx), but the actual offer ID used in invoices is a different
// value (118xxx range) that only appears in the folder listing. We therefore
// query the folder after creation to get the real offer ID.
export async function createCongressusProduct(
  name: string,
  priceEuros: number,
  vat: VatCategory = "LOW"
): Promise<{ offerId: number; vatError?: string }> {
  const res = await congressusFetch("stress", `/products`, {
    method: "POST",
    body: JSON.stringify({
      folder_id: SSS_FOLDER_ID,
      name,
      price: priceEuros,
    }),
  });

  if (!res.ok) {
    throw new Error(
      `Congressus create product failed: ${res.status} ${await res.text()}`
    );
  }

  // Query the folder to get the real product_offer_id (the POST response id
  // is the product entity ID, not the offer ID used in invoices).
  const folderProducts = await fetchSSSFolderProducts();
  const matches = folderProducts.filter((p) => p.name === name && !p.is_archived);

  if (matches.length === 0) {
    throw new Error(
      `Created Congressus product "${name}" but could not find it in SSS folder`
    );
  }

  // Use the highest offer ID (most recently created)
  const best = matches.reduce((a, b) =>
    a.product_offer_id > b.product_offer_id ? a : b
  );
  // Then its VAT, with an update (the create stays the proven name/price call). A
  // failure here doesn't undo the create — the offer id must still be saved.
  return { offerId: best.product_offer_id, vatError: await trySetVat("stress", best.product_offer_id, name, priceEuros, vat) };
}

// Update a Stress product's name, price and VAT in Congressus (SSS snack or PPP
// drink — the id is the product OFFER id stored locally).
export async function updateCongressusProduct(
  congressusOfferId: number,
  name: string,
  priceEuros: number,
  vat: VatCategory
): Promise<void> {
  await putCongressusProduct("stress", congressusOfferId, { name, price: priceEuros, vat });
}

// Products are updated with PUT /products/{id} — NOT PATCH (which returns 404),
// and {id} is the product OFFER id (the object's `id`), not the product entity
// id. PUT replaces the resource, so we GET the current object and resend it with
// our fields changed, keeping folder / published / archived as they are. VAT
// (BTW) is set with `vat_category_id` (writable since the API added it; before
// that every VAT write returned 500) — only for associations that do VAT.
export async function putCongressusProduct(
  association: AssociationId,
  offerId: number,
  fields: { name: string; price: number; vat?: VatCategory },
  // The product as just read from Congressus, if the caller has it (saves a request).
  current?: CongressusProductDetail
): Promise<void> {
  current ??= await getCongressusProduct(association, offerId);
  const folderId = current.folder?.id ?? current.folder_id;
  if (folderId == null) throw new Error(`Congressus product ${offerId} has no folder`);

  // Resend what we don't manage, so the replace doesn't clear it.
  const body: Record<string, unknown> = {
    folder_id: folderId,
    name: fields.name,
    price: fields.price,
    published: current.published ?? true,
    is_archived: current.is_archived ?? false,
  };
  if (current.description != null) body.description = current.description;
  if (current.memo != null) body.memo = current.memo;
  const setVat = fields.vat !== undefined && CONFIG[association].vat;
  const wantedVatId = setVat ? await vatCategoryId(association, fields.vat!) : undefined;
  if (setVat) body.vat_category_id = wantedVatId;

  const put = async (b: Record<string, unknown>) => {
    const r = await congressusFetch(association, `/products/${offerId}`, { method: "PUT", body: JSON.stringify(b) });
    return { res: r, answer: await r.text() };
  };
  let { res, answer } = await put(body);
  // Congressus answers 500 on some updates (seen 2026-12-09 on every BTW fix). Try
  // without the free-text fields, then pin down whether the VAT field is what
  // crashes it, so the error says what to report to Congressus.
  if (res.status >= 500 && (body.description !== undefined || body.memo !== undefined)) {
    const { description: _d, memo: _m, ...lean } = body;
    void _d;
    void _m;
    console.warn(`[congressus] product ${offerId}: PUT → ${res.status}; retrying without description/memo`);
    ({ res, answer } = await put(lean));
    if (res.ok) {
      delete body.description;
      delete body.memo;
    }
  }
  if (!res.ok) {
    console.error(`[congressus] product ${offerId}: PUT ${JSON.stringify(body)} → ${res.status} ${answer.slice(0, 300)}`);
    if (res.status >= 500 && setVat) {
      const { vat_category_id: _v, description: _d, memo: _m, ...noVat } = body;
      void _v;
      void _d;
      void _m;
      const probe = await put(noVat);
      if (probe.res.ok) {
        throw new Error(
          `Congressus crashes (HTTP ${res.status}) when vat_category_id=${wantedVatId} is sent for product ${offerId}; ` +
            `the same update without BTW works (name/price were saved). This is a Congressus bug — report it to their support.`
        );
      }
      throw new Error(
        `Congressus update product ${offerId} failed: ${res.status} ${answer} — also without BTW (HTTP ${probe.res.status}), so it's not the BTW field.`
      );
    }
    throw new Error(`Congressus update product ${offerId} failed: ${res.status} ${answer}`);
  }
  if (!setVat) return;

  // Congressus answers 202 (accepted), so check the VAT actually changed — give it
  // a few seconds — and say exactly what it shows if not.
  let shown: number | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    await sleep(attempt === 0 ? 1000 : 2000);
    const now = await getCongressusProduct(association, offerId);
    shown = now.vat_category?.id ?? null;
    if (shown === wantedVatId) return;
  }
  console.error(
    `[congressus] product ${offerId}: PUT vat_category_id=${wantedVatId} → HTTP ${res.status}, still vat_category ${shown}. ` +
      `Sent ${JSON.stringify(body)}; answer ${answer.slice(0, 500)}`
  );
  throw new Error(
    `Congressus accepted the update (HTTP ${res.status}) but the product still has VAT category ${shown ?? "none"} ` +
      `instead of ${wantedVatId ?? "none"}. Answer: ${answer.slice(0, 200) || "(empty)"}`
  );
}

export interface CongressusProductDetail {
  id: number;
  name: string;
  folder?: { id: number };
  folder_id?: number;
  published?: boolean;
  is_archived?: boolean;
  description?: string | null;
  memo?: string | null;
  vat_category?: { id: number; name: string; percentage: number } | null;
  vat_percentage?: number | null;
}

export async function getCongressusProduct(association: AssociationId, offerId: number): Promise<CongressusProductDetail> {
  const res = await congressusFetch(association, `/products/${offerId}`, { cache: "no-store" });
  if (!res.ok) throw new CongressusHttpError(`Congressus get product ${offerId} failed: ${res.status} ${await res.text()}`, res.status);
  return res.json();
}

// ── VAT (BTW) ─────────────────────────────────────────────────────────────────
//
// Our three VAT levels map to the association's Congressus VAT categories by
// percentage (GET /vat-categories; Stress: VL = 9 %, VH = 21 %). ZERO → the 0 %
// category if there is one, otherwise no category (null clears it).

export type VatCategory = "ZERO" | "LOW" | "STANDARD";
export const VAT_PERCENT: Record<VatCategory, number> = { ZERO: 0, LOW: 9, STANDARD: 21 };

export interface CongressusVatCategory {
  id: number;
  name: string;
  percentage: number;
}

const vatCache = new Map<AssociationId, { at: number; list: CongressusVatCategory[] }>();

export async function fetchVatCategories(association: AssociationId): Promise<CongressusVatCategory[]> {
  const hit = vatCache.get(association);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.list;
  const res = await congressusFetch(association, `/vat-categories?page_size=100`);
  if (!res.ok) throw new Error(`Congressus VAT categories fetch failed: ${res.status} ${await res.text()}`);
  const json: { data?: CongressusVatCategory[] } | CongressusVatCategory[] = await res.json();
  const list = (Array.isArray(json) ? json : json.data ?? []).map((c) => ({ ...c, percentage: Number(c.percentage) }));
  vatCache.set(association, { at: Date.now(), list });
  return list;
}

// The Congressus VAT category id for one of our levels (null = none).
export async function vatCategoryId(association: AssociationId, vat: VatCategory): Promise<number | null> {
  const pct = VAT_PERCENT[vat];
  const match = (await fetchVatCategories(association)).find((c) => c.percentage === pct);
  if (match) return match.id;
  if (pct === 0) return null;
  throw new Error(`No ${pct}% VAT category in ${association}'s Congressus`);
}

// Our level for a Congressus product's VAT (null category / 0 % → ZERO; a
// percentage we don't use → null, shown as a difference).
export function vatFromCongressus(percentage: number | null | undefined): VatCategory | null {
  const pct = percentage == null ? 0 : Number(percentage);
  return (Object.keys(VAT_PERCENT) as VatCategory[]).find((k) => VAT_PERCENT[k] === pct) ?? null;
}

// Sets a just-created product's VAT; returns the error message instead of throwing.
async function trySetVat(association: AssociationId, offerId: number, name: string, price: number, vat: VatCategory) {
  try {
    await putCongressusProduct(association, offerId, { name, price, vat });
    return undefined;
  } catch (err) {
    console.error(`[congressus] setting VAT of product ${offerId} failed`, err);
    return (err as Error).message;
  }
}

// Every product in a Congressus folder (all pages), with its VAT.
export interface CongressusProductWithVat extends CongressusFolderProduct {
  vat_category?: { id: number; name: string; percentage: number } | null;
  vat_percentage?: number | null;
}
export async function fetchFolderProducts(association: AssociationId, folderId: number): Promise<CongressusProductWithVat[]> {
  const out: CongressusProductWithVat[] = [];
  for (let page = 1; page <= 50; page++) {
    const res = await congressusFetch(association, `/products?folder_id=${folderId}&page_size=100&page=${page}`);
    if (!res.ok) throw new Error(`Congressus folder ${folderId} fetch failed: ${res.status} ${await res.text()}`);
    const json: { data: CongressusProductWithVat[]; has_next?: boolean } = await res.json();
    out.push(...json.data);
    if (json.has_next === false || json.data.length < 100) break;
  }
  return out;
}

// ── PPP products (drinks) ─────────────────────────────────────────────────────
//
// PPP drinks live in a SEPARATE Congressus folder from SSS snacks: for Stress
// "PPP" (id 8804), created via the API parallel to SSS (5952). Each association
// has its own folder (CongressusConfig.pppFolderId).

// Creates the drink in the association's PPP folder, then sets its VAT (Stress)
// with a separate update — the create itself stays the proven name/price call.
export async function createPppCongressusProduct(
  association: AssociationId,
  name: string,
  priceEuros: number,
  vat: VatCategory = "LOW",
  folderId: number | null = CONFIG[association].pppFolderId
): Promise<{ offerId: number | null; vatError?: string }> {
  if (folderId == null) throw new Error(`No PPP product folder configured in ${association}'s Congressus`);
  const res = await congressusFetch(association, `/products`, {
    method: "POST",
    body: JSON.stringify({
      folder_id: folderId,
      name,
      price: priceEuros,
    }),
  });

  if (!res.ok) {
    throw new Error(
      `Congressus create PPP product failed: ${res.status} ${await res.text()}`
    );
  }

  // Resolve the real offer ID from the PPP folder listing (same quirk as SSS).
  const folderRes = await congressusFetch(association, `/products?folder_id=${folderId}&page_size=100`);
  if (!folderRes.ok) {
    throw new Error(
      `Congressus PPP folder fetch failed: ${folderRes.status} ${await folderRes.text()}`
    );
  }
  const data: { data: CongressusFolderProduct[] } = await folderRes.json();
  const matches = data.data.filter((p) => p.name === name && !p.is_archived);
  if (matches.length === 0) {
    throw new Error(`Created PPP product "${name}" but could not find it in the PPP folder`);
  }
  const best = matches.reduce((a, b) =>
    a.product_offer_id > b.product_offer_id ? a : b
  );
  const vatError = CONFIG[association].vat
    ? await trySetVat(association, best.product_offer_id, name, priceEuros, vat)
    : undefined;
  return { offerId: best.product_offer_id, vatError };
}

// Create a product folder at the top level of an association's Congressus (e.g.
// "PPP" in Dimensie's, on its first export). Returns the folder id. Body shape as
// confirmed when the Stress PPP folder was created (docs/CONGRESSUS.md).
export async function createProductFolder(association: AssociationId, name: string): Promise<number> {
  const res = await congressusFetch(association, `/product-folders`, {
    method: "POST",
    body: JSON.stringify({ name, parent_id: null, published: false, slug: name.toLowerCase() }),
  });
  if (!res.ok) {
    throw new CongressusHttpError(`Congressus (${association}) create folder failed: ${res.status} ${await res.text()}`, res.status);
  }
  const folder: { id: number } = await res.json();
  return folder.id;
}

// ── Sale Invoices (export) ────────────────────────────────────────────────────


export interface InvoiceLineItem {
  productName: string;
  quantity: number;          // number of units (e.g. 3 Colas)
  unitCents: number;         // price per unit in cents
  congressusOfferId: number | null; // null → falls back to SSS Mendix method
}

// Build the Congressus items array from SSS invoice lines.
// For products with a known offer ID: one line per distinct product.
// For products without an offer ID: accumulates into one fallback line.
function buildCongressusItems(
  association: AssociationId,
  lines: InvoiceLineItem[],
  reference: string
): { product_offer_id: number; quantity: number; price: number; description: string }[] {
  const items: { product_offer_id: number; quantity: number; price: number; description: string }[] = [];
  const fallbackOfferId = CONFIG[association].fallbackOfferId;
  // Throws before anything is sent, so the export releases the orders (nothing created).
  const needFallback = () => {
    if (fallbackOfferId == null) {
      throw new CongressusHttpError(`A line has no ${association} Congressus product and there is no fallback product`, 400);
    }
    return fallbackOfferId;
  };

  let fallbackCents = 0;

  for (const line of lines) {
    if (line.congressusOfferId) {
      items.push({
        product_offer_id: line.congressusOfferId,
        quantity: line.quantity,
        price: line.unitCents / 100,
        description: line.productName,
      });
    } else {
      fallbackCents += line.quantity * line.unitCents;
    }
  }

  if (fallbackCents > 0) {
    items.push({
      product_offer_id: needFallback(),
      quantity: fallbackCents,
      price: 0.01,
      description: reference,
    });
  }

  // items array must never be empty (Congressus crashes with 500)
  if (items.length === 0) {
    const totalCents = lines.reduce((s, l) => s + l.quantity * l.unitCents, 0);
    items.push({
      product_offer_id: needFallback(),
      quantity: totalCents,
      price: 0.01,
      description: reference,
    });
  }

  return items;
}

// Create a monthly sale invoice in Congressus for a member.
// Lines with a known Congressus offer ID appear as real products on the invoice.
// Lines without one fall back to "SSS purchases Mendix" at €0.01 × cents.
// Items MUST be included in the initial POST (the API crashes with 500 if omitted).
// An HTTP error response from Congressus. A 4xx means the request was rejected and
// nothing was created; a 5xx (or a timeout / network error, which throw other
// errors) leaves it unknown whether the invoice exists.
export class CongressusHttpError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
  get definitelyNotCreated(): boolean {
    return this.status >= 400 && this.status < 500;
  }
}

export async function createSaleInvoice(
  association: AssociationId,
  memberId: number,
  lines: InvoiceLineItem[],
  reference: string
): Promise<number> {
  const items = buildCongressusItems(association, lines, reference);
  const cfg = CONFIG[association];

  const res = await congressusFetch(association, `/sale-invoices`, {
    method: "POST",
    timeoutMs: 30_000,
    body: JSON.stringify({
      member_id: memberId,
      invoice_date: new Date().toISOString().split("T")[0],
      invoice_workflow_id: cfg.invoiceWorkflowId,
      use_direct_debit: cfg.useDirectDebit,
      invoice_reference: reference,
      items,
    }),
  });

  if (!res.ok) {
    throw new CongressusHttpError(
      `Congressus (${association}) create invoice failed for member ${memberId}: ${res.status} ${await res.text()}`,
      res.status
    );
  }

  const invoice: { id: number } = await res.json();
  return invoice.id;
}
