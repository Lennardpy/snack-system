"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { useCardReader } from "@/lib/useCardReader";
import { activityDiscountedUnitPrice, activityUnitPrice, formatRoleDiscount, priceOrder } from "@/lib/roles";
import { atLevel, isDonationName, levelProduct, roleDiscountsAt, PRICE_LEVELS, type PriceLevel } from "@/lib/price-level";

interface Product {
  id: string;
  name: string;
  price: number;
  specialPrice: number | null;
  imageUrl: string | null;
  color: string | null;
  category: { id: string; name: string; sortOrder: number; bartenderFree: boolean };
}

interface Activity {
  id: string;
  name: string;
  status: "OPEN" | "CLOSED";
  associationId: "stress" | "dimensie"; // the host
  joint: boolean;
  discountsActive: boolean;
  discounts: { productId: string; priceCents: number }[];
  priceLevel: PriceLevel;
  charityActive: boolean;
  charityName: string | null;
}

interface HistoryInvoice {
  id: string;
  totalCents: number;
  confirmedAt: string;
  member: { firstName: string; lastName: string } | null;
  external?: string; // external card name (order on the borrel's external tab)
  lines: { quantity: number; unitCents: number; product: { id: string; name: string } }[];
}

interface MemberRoleInfo {
  name: string;
  discountPercent: number;
  discountCents: number;
  ownDrinkOnly?: boolean;
  color: string | null;
}
interface Customer {
  memberId: string;
  firstName: string;
  lastName: string;
  orderCount: number;
  roles: MemberRoleInfo[];
}
interface MemberSearchResult {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  associations: string[]; // memberships of this person that may pay here (one row per person)
  cardCount: number;
}
type MemberState =
  | { kind: "idle" }
  | { kind: "scanning" }
  | {
      kind: "found";
      id: string;
      firstName: string;
      lastName: string;
      associationId?: string; // the paying membership's association
      roles: MemberRoleInfo[];
    }
  // A scanned card with no linked member — the bartender links it by searching.
  | { kind: "unlinked"; uid: string }
  // An external card (no member): the order goes on the borrel's external tab.
  // limitCents: its spending limit per borrel (null = none); usedCents: spent here so far.
  | { kind: "external"; cardId: string; name: string; limitCents: number | null; usedCents: number }
  | { kind: "error"; message: string };

const WS_URL =
  process.env.NEXT_PUBLIC_PPP_CARD_READER_WS_URL ?? "ws://localhost:3000";
const PPP_MODE = process.env.NEXT_PUBLIC_PPP_CARD_READER_MODE;
const ENV_MODE = PPP_MODE === "ws" || PPP_MODE === "nfc" ? PPP_MODE : "hid";

const euro = (cents: number) => `€${(cents / 100).toFixed(2)}`;

// No order for this long → the bartender is signed out and the borrel ended, so a
// forgotten kiosk can't be used to charge members. Warn a few minutes before.
const IDLE_LIMIT_MS = 60 * 60_000;
const IDLE_WARN_MS = 5 * 60_000;

export default function PosPage() {
  const router = useRouter();
  const { activityId } = useParams<{ activityId: string }>();

  const [activity, setActivity] = useState<Activity | null>(null);
  const [rawProducts, setProducts] = useState<Product[]>([]);
  const [activeCat, setActiveCat] = useState<string>("all");
  // Wall Street: a drink outside the market the bartender tapped, waiting for
  // "are you sure" (they're on their own tab so they aren't tapped by mistake).
  const [offMarket, setOffMarket] = useState<Product | null>(null);
  const [cart, setCart] = useState<Record<string, number>>({});
  const [member, setMember] = useState<MemberState>({ kind: "idle" });
  // Wall Street mode: live market prices (polled), the tick they belong to, and
  // each drink's move since the previous tick (for the ▲▼ on the tiles).
  const [ws, setWs] = useState<{
    tickIndex: number;
    prices: Map<string, number>;
    moves: Map<string, number>;
    crash: boolean;
  } | null>(null);
  const wsPrevRef = useRef<{ tickIndex: number; prices: Map<string, number> } | null>(null);
  // Wall Street drinks are priced at the market price (it replaces the price and
  // any borrel special). External cards keep the normal internal prices.
  // The borrel's price level scales every other drink for members (not external
  // cards, not the "Donation" product) — the same rules as the server.
  const priceLevel = activity?.priceLevel ?? "INTERNAL";
  const products = useMemo(
    () =>
      member.kind === "external"
        ? rawProducts
        : rawProducts.map((p) =>
            ws?.prices.has(p.id)
              ? { ...p, price: ws.prices.get(p.id)!, specialPrice: null }
              : isDonationName(p.name)
                ? p
                : levelProduct(p, priceLevel)
          ),
    [rawProducts, ws, member.kind, priceLevel]
  );
  const [tab, setTab] = useState<"cart" | "history">("cart");
  // On phones the products grid and the cart don't fit side-by-side, so we show
  // one at a time and switch with a bottom tab bar. Ignored at lg+ (both shown).
  const [mobileView, setMobileView] = useState<"products" | "cart">("products");
  const [history, setHistory] = useState<HistoryInvoice[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [toast, setToast] = useState("");
  // The logged-in bartender's own member — they drink free from bartender-free
  // categories when charging their own card.
  // All memberships of the logged-in bartender (someone in both associations has two).
  const [selfMemberIds, setSelfMemberIds] = useState<string[]>([]);
  // The server session ended (expired / signed out elsewhere). The POS stays as it
  // is — cart and member kept — and the next card tap signs a bartender back in.
  const [authLost, setAuthLost] = useState(false);
  const authLostRef = useRef(false);
  authLostRef.current = authLost;
  const [reauthError, setReauthError] = useState("");
  // A 401 from any POS request: returns true (that request failed). Before showing
  // the "Session ended" overlay, re-check with a fresh request — a poll that was
  // already in flight during a card re-login can return a stale 401.
  const checkingAuth = useRef(false);
  const sessionGone = useCallback((res: Response) => {
    if (res.status !== 401) return false;
    if (!checkingAuth.current) {
      checkingAuth.current = true;
      fetch("/api/ppp/me")
        .then((r) => {
          if (r.status === 401) setAuthLost(true);
        })
        .catch(() => {})
        .finally(() => {
          checkingAuth.current = false;
        });
    }
    return true;
  }, []);
  // Manual card-linking (when an unrecognised card is scanned at the bar).
  const [linkQuery, setLinkQuery] = useState("");
  const [linkResults, setLinkResults] = useState<MemberSearchResult[]>([]);
  const [linking, setLinking] = useState(false);

  const productById = useMemo(
    () => new Map(products.map((p) => [p.id, p])),
    [products]
  );

  const isOpen = activity?.status === "OPEN";

  // ── Data loading ────────────────────────────────────────────────────────────
  useEffect(() => {
    (async () => {
      const [aRes, pRes] = await Promise.all([
        fetch(`/api/ppp/activities/${activityId}`),
        fetch(`/api/ppp/products?activityId=${activityId}`),
      ]);
      if (aRes.ok) setActivity((await aRes.json()).activity);
      if (pRes.ok) setProducts((await pRes.json()).products);
    })();
    loadSelf();
  }, [activityId]); // eslint-disable-line react-hooks/exhaustive-deps

  function loadSelf() {
    fetch("/api/ppp/me")
      .then((r) => (r.ok ? r.json() : { memberIds: [] }))
      .then((d) => setSelfMemberIds(d.memberIds ?? []))
      .catch(() => setSelfMemberIds([]));
  }

  // Activity drink specials, keyed by product (only when discounts are active).
  const discountsActive = activity?.discountsActive ?? false;
  const specialMap = useMemo(
    () => new Map((activity?.discounts ?? []).map((d) => [d.productId, atLevel(d.priceCents, activity?.priceLevel)])),
    [activity]
  );
  const specialFor = useCallback(
    (productId: string): number | null =>
      discountsActive && !ws?.prices.has(productId) ? specialMap.get(productId) ?? null : null,
    [discountsActive, specialMap, ws]
  );

  // Poll the Wall Street market (cheap when it's off).
  useEffect(() => {
    let stop = false;
    async function poll() {
      const res = await fetch(`/api/wallstreet?activityId=${activityId}&history=0`).catch(() => null);
      if (stop || !res?.ok) return;
      const d = await res.json();
      if (!d.active) {
        wsPrevRef.current = null;
        setWs(null);
        return;
      }
      const prices = new Map<string, number>(d.drinks.map((x: { id: string; cents: number }) => [x.id, x.cents]));
      const prev = wsPrevRef.current;
      if (prev?.tickIndex === d.tickIndex) return;
      const moves = new Map<string, number>();
      if (prev) for (const [id, c] of prices) moves.set(id, c - (prev.prices.get(id) ?? c));
      wsPrevRef.current = { tickIndex: d.tickIndex, prices };
      setWs({ tickIndex: d.tickIndex, prices, moves, crash: d.crashUntil != null });
    }
    poll();
    const t = setInterval(poll, 4_000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [activityId]);

  // Leave this borrel and go back to the activity list. (Logging out lives on the
  // selector.) Confirmed, so it's not triggered by an accidental tap mid-service.
  function endBorrel() {
    if (!confirm("End this borrel and return to the activity list?")) return;
    router.push("/ppp");
  }

  // ── Idle sign-out ───────────────────────────────────────────────────────────
  // Timestamp of the last order confirmed here (or when the borrel was opened).
  // Wall-clock based, so a phone that slept through the hour signs out on wake.
  const lastOrderAt = useRef(Date.now());
  const [idleMsLeft, setIdleMsLeft] = useState(IDLE_LIMIT_MS);
  const signingOut = useRef(false);

  useEffect(() => {
    async function check() {
      const left = IDLE_LIMIT_MS - (Date.now() - lastOrderAt.current);
      setIdleMsLeft(left);
      if (left > 0 || signingOut.current) return;
      signingOut.current = true;
      await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
      router.replace("/ppp/login?reason=idle");
      router.refresh();
    }
    const t = setInterval(check, 15_000);
    const onVisible = () => document.visibilityState === "visible" && check();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [router]);

  async function toggleSpecials() {
    if (!activity) return;
    const next = !activity.discountsActive;
    setActivity({ ...activity, discountsActive: next }); // optimistic
    const res = await fetch(`/api/ppp/activities/${activityId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ discountsActive: next }),
    });
    if (sessionGone(res)) setActivity({ ...activity, discountsActive: !next }); // revert
  }

  const loadHistory = useCallback(async () => {
    const [hRes, cRes, eRes] = await Promise.all([
      fetch(`/api/ppp/invoices?activityId=${activityId}`),
      fetch(`/api/ppp/activities/${activityId}/customers`),
      fetch(`/api/ppp/external/orders?activityId=${activityId}`),
    ]);
    if (sessionGone(hRes) || sessionGone(cRes) || sessionGone(eRes)) return;
    if (hRes.ok) {
      const invoices: HistoryInvoice[] = (await hRes.json()).invoices;
      const external: HistoryInvoice[] = eRes.ok
        ? (await eRes.json()).orders.map(
            (o: { id: string; createdAt: string; cardName: string; totalCents: number; lines: HistoryInvoice["lines"] }) => ({
              id: o.id,
              totalCents: o.totalCents,
              confirmedAt: o.createdAt,
              member: null,
              external: o.cardName,
              lines: o.lines,
            })
          )
        : [];
      setHistory(
        [...invoices, ...external].sort((a, b) => Date.parse(b.confirmedAt) - Date.parse(a.confirmedAt)).slice(0, 50)
      );
    }
    if (cRes.ok) setCustomers((await cRes.json()).customers);
  }, [activityId, sessionGone]);

  // Poll order history + customers every 10s while on the page.
  useEffect(() => {
    loadHistory();
    const t = setInterval(loadHistory, 10_000);
    return () => clearInterval(t);
  }, [loadHistory]);

  // Pick a returning customer without scanning their card.
  const selectCustomer = (c: Customer) => {
    setMember({ kind: "found", id: c.memberId, firstName: c.firstName, lastName: c.lastName, roles: c.roles });
    setMobileView("cart"); // jump to the cart to confirm (no-op on desktop)
  };

  // ── Card scanning ───────────────────────────────────────────────────────────
  // Sign a bartender back in with their card after the session ended (cart kept).
  const reauthWithCard = useCallback(async (uid: string) => {
    setReauthError("");
    try {
      const res = await fetch("/api/auth/card-login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ uid }),
      });
      if (!res.ok) {
        setReauthError((await res.json().catch(() => ({}))).error ?? "Card login failed");
        return;
      }
      setAuthLost(false);
      lastOrderAt.current = Date.now(); // a fresh sign-in restarts the idle clock
      setIdleMsLeft(IDLE_LIMIT_MS);
      loadSelf(); // possibly a different bartender now
      loadHistory();
    } catch {
      setReauthError("Connection error");
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const handleScan = useCallback(async (uid: string) => {
    if (authLostRef.current) return reauthWithCard(uid);
    setMember({ kind: "scanning" });
    try {
      const res = await fetch("/api/ppp/card/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ uid, activityId }),
      });
      if (sessionGone(res)) {
        setMember({ kind: "idle" });
        return;
      }
      const d = await res.json();
      if (res.ok && d.external) {
        setMember({ kind: "external", cardId: d.cardId, name: d.name, limitCents: d.limitCents ?? null, usedCents: d.usedCents ?? 0 });
        setMobileView("cart");
      } else if (res.ok && d.unlinked) {
        // Unrecognised card — let the bartender link it to a member by name.
        setLinkQuery("");
        setLinkResults([]);
        setMember({ kind: "unlinked", uid: d.uid });
        setMobileView("cart");
      } else if (res.ok) {
        setMember({
          kind: "found",
          id: d.memberId,
          firstName: d.firstName,
          lastName: d.lastName,
          associationId: d.associationId,
          roles: d.roles ?? [],
        });
        setMobileView("cart"); // a scanned card means we're about to confirm
      } else {
        setMember({ kind: "error", message: d.error ?? "Scan failed" });
      }
    } catch {
      setMember({ kind: "error", message: "Connection error" });
    }
  }, [reauthWithCard, sessionGone, activityId]);

  // Debounced member search while linking an unrecognised card.
  const unlinkedUid = member.kind === "unlinked" ? member.uid : null;
  useEffect(() => {
    if (unlinkedUid === null) return;
    const q = linkQuery.trim();
    if (q.length < 2) {
      setLinkResults([]);
      return;
    }
    const t = setTimeout(async () => {
      const res = await fetch(`/api/ppp/members/search?q=${encodeURIComponent(q)}&activityId=${activityId}`);
      if (sessionGone(res)) return;
      if (res.ok) setLinkResults((await res.json()).members);
    }, 250);
    return () => clearTimeout(t);
  }, [linkQuery, unlinkedUid, activityId]);

  // Link the just-scanned card to the chosen member, then charge them.
  async function linkCard(m: MemberSearchResult) {
    if (member.kind !== "unlinked") return;
    setLinking(true);
    const res = await fetch("/api/ppp/card/link", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ uid: member.uid, memberId: m.id, activityId }),
    });
    setLinking(false);
    if (sessionGone(res)) return; // keep the unlinked state; link again after re-login
    const d = await res.json();
    if (res.ok) {
      setMember({
        kind: "found",
        id: d.memberId,
        firstName: d.firstName,
        lastName: d.lastName,
        associationId: d.associationId,
        roles: d.roles ?? [],
      });
      setLinkQuery("");
      setLinkResults([]);
      flashToast(`Linked card to ${d.firstName} ${d.lastName}`);
    } else {
      setMember({ kind: "error", message: d.error ?? "Could not link card" });
    }
  }

  // Make the just-scanned unknown card an external card (no member), then charge it.
  async function makeExternal() {
    if (member.kind !== "unlinked") return;
    const name = prompt("Name for this external card (optional), e.g. the party using it:", "");
    if (name === null) return; // cancelled
    setLinking(true);
    const res = await fetch("/api/ppp/external/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ uid: member.uid, name }),
    });
    setLinking(false);
    if (sessionGone(res)) return;
    const d = await res.json();
    if (res.ok) {
      setMember({ kind: "external", cardId: d.cardId, name: d.name, limitCents: null, usedCents: 0 });
      setLinkQuery("");
      setLinkResults([]);
      flashToast(`${d.name} is now an external card`);
    } else {
      setMember({ kind: "error", message: d.error ?? "Could not register card" });
    }
  }

  const { mode, wsStatus, nfcStatus, startNfc } = useCardReader({
    onScan: handleScan,
    wsUrl: WS_URL,
    envMode: ENV_MODE,
    enabled: isOpen && !confirming,
  });

  // ── Cart ops ────────────────────────────────────────────────────────────────
  const add = (id: string) => setCart((c) => ({ ...c, [id]: (c[id] ?? 0) + 1 }));
  const dec = (id: string) =>
    setCart((c) => {
      const next = (c[id] ?? 0) - 1;
      const copy = { ...c };
      if (next <= 0) delete copy[id];
      else copy[id] = next;
      return copy;
    });
  const clearCart = () => setCart({});

  const cartLines = useMemo(
    () =>
      Object.entries(cart)
        .map(([id, qty]) => ({ product: productById.get(id), qty }))
        .filter((l): l is { product: Product; qty: number } => !!l.product),
    [cart, productById]
  );
  // Above the internal price level role discounts are off (as on the server).
  const charityOn = activity?.charityActive ?? false;
  const memberRoles = member.kind === "found" && roleDiscountsAt(priceLevel, charityOn) ? member.roles : [];
  // External cards are charged the internal selling price (no borrel specials or
  // role discounts); the board picks the invoice price level afterwards.
  const isExternal = member.kind === "external";
  const cartSpecialFor = useCallback(
    (productId: string) => (isExternal ? null : specialFor(productId)),
    [isExternal, specialFor]
  );
  // The on-shift bartender (this logged-in user) drinks free from bartender-free
  // categories when charging their OWN card.
  const chargingSelf = member.kind === "found" && selfMemberIds.includes(member.id);
  const isFreeForBartender = useCallback(
    (p: Product) => chargingSelf && p.category.bartenderFree && !isDonationName(p.name),
    [chargingSelf]
  );
  // Price the whole cart the way the server will: bartender-free drinks are €0, and
  // an own-drink-only role (PilsCie) discounts just one drink — the rest of a round
  // is charged normally. Per product: line total + whether it holds the own drink.
  const priced = useMemo(() => {
    const parts = priceOrder(
      cartLines.map((l) => ({
        productId: l.product.id,
        quantity: l.qty,
        product: l.product,
        activitySpecialCents: cartSpecialFor(l.product.id),
        free: isFreeForBartender(l.product),
        // Wall Street drinks and the Donation product: no role discounts (as the server).
        noRoleDiscount: (!isExternal && !!ws?.prices.has(l.product.id)) || isDonationName(l.product.name),
      })),
      memberRoles
    );
    const byProduct = new Map<string, { totalCents: number; ownDrink: boolean }>();
    for (const part of parts) {
      const e = byProduct.get(part.productId) ?? { totalCents: 0, ownDrink: false };
      e.totalCents += part.unitCents * part.quantity;
      byProduct.set(part.productId, e);
    }
    // Mark the line whose single unit got the own-drink discount (a split line, or
    // a quantity-1 line priced below the every-drink price).
    if (memberRoles.some((r) => r.ownDrinkOnly)) {
      for (const part of parts) {
        const everyDrink = memberRoles.filter((r) => !r.ownDrinkOnly);
        const l = cartLines.find((c) => c.product.id === part.productId);
        if (!l || isFreeForBartender(l.product) || part.quantity !== 1) continue;
        const base = activityDiscountedUnitPrice(l.product, specialFor(l.product.id), everyDrink);
        if (part.unitCents < base) byProduct.get(part.productId)!.ownDrink = true;
      }
    }
    return byProduct;
  }, [cartLines, memberRoles, specialFor, cartSpecialFor, isFreeForBartender, isExternal, ws]);
  // "Gross" = effective price (special if set) before role discounts; total = after.
  const grossCents = cartLines.reduce(
    (s, l) => s + activityUnitPrice(l.product, cartSpecialFor(l.product.id)) * l.qty,
    0
  );
  const totalCents = [...priced.values()].reduce((s, p) => s + p.totalCents, 0);
  // An external card's limit at this borrel: what's left, and whether this cart fits.
  const externalLeft =
    member.kind === "external" && member.limitCents != null ? Math.max(0, member.limitCents - member.usedCents) : null;
  const overLimit = externalLeft != null && totalCents > externalLeft;
  const hasDiscount = totalCents < grossCents;
  const itemCount = cartLines.reduce((s, l) => s + l.qty, 0);

  const flashToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(""), 3000);
  };

  async function confirmOrder() {
    if ((member.kind !== "found" && member.kind !== "external") || cartLines.length === 0) return;
    setConfirming(true);
    const lines = cartLines.map((l) => ({ productId: l.product.id, quantity: l.qty }));
    const res =
      member.kind === "external"
        ? await fetch("/api/ppp/external/orders", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ cardId: member.cardId, activityId, lines }),
          })
        : await fetch("/api/ppp/invoices", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ memberId: member.id, activityId, lines, wallstreetTick: ws?.tickIndex }),
          });
    setConfirming(false);
    if (res.ok) {
      lastOrderAt.current = Date.now();
      setIdleMsLeft(IDLE_LIMIT_MS);
      const done = await res.json().catch(() => ({}));
      flashToast(
        member.kind === "external"
          ? `Added ${euro(totalCents)} to ${member.name}'s tab` +
              (done.limitCents != null ? ` · ${euro(Math.max(0, done.limitCents - done.usedCents))} left` : "")
          : `Charged ${member.firstName} ${euro(totalCents)}`
      );
      setCart({});
      setMember({ kind: "idle" });
      setMobileView("products"); // back to the drinks grid for the next round
      loadHistory();
    } else if (sessionGone(res)) {
      // Not charged. Cart and member stay — confirm again (after a card tap if the
      // "Session ended" overlay appears).
      flashToast("Not charged — please confirm again");
    } else {
      const d = await res.json();
      // Over an external card's limit: show the latest figures on the card panel.
      if (member.kind === "external" && typeof d.usedCents === "number") {
        setMember({ ...member, limitCents: d.limitCents ?? null, usedCents: d.usedCents });
      }
      flashToast(d.error ?? "Could not confirm order");
    }
  }

  // ── Category tabs ───────────────────────────────────────────────────────────
  // While Wall Street runs, the normal tabs only hold its drinks; the rest are on a
  // separate "Not in Wall Street" tab.
  const onMarket = useCallback((id: string) => !ws || ws.prices.has(id), [ws]);
  const categories = useMemo(() => {
    const map = new Map<string, { id: string; name: string; sortOrder: number }>();
    for (const p of products) if (onMarket(p.id)) map.set(p.category.id, p.category);
    return [...map.values()].sort((a, b) => a.sortOrder - b.sortOrder);
  }, [products, onMarket]);
  const hasOffMarket = !!ws && products.some((p) => !onMarket(p.id));

  // Quantity sold per product at this borrel (from the recent history feed), used
  // to bubble the most-purchased drinks to the front of the "All" tab.
  const soldByProduct = useMemo(() => {
    const m = new Map<string, number>();
    for (const inv of history)
      for (const l of inv.lines) m.set(l.product.id, (m.get(l.product.id) ?? 0) + l.quantity);
    return m;
  }, [history]);

  const visible = useMemo(() => {
    if (activeCat === OFF_MARKET && hasOffMarket) return products.filter((p) => !onMarket(p.id));
    const market = products.filter((p) => onMarket(p.id));
    // A tab that has no Wall Street drinks (or no longer exists) shows "All".
    if (categories.some((c) => c.id === activeCat)) return market.filter((p) => p.category.id === activeCat);
    // Most-purchased first; unsold drinks keep their normal order after them.
    return market.sort((a, b) => (soldByProduct.get(b.id) ?? 0) - (soldByProduct.get(a.id) ?? 0));
  }, [activeCat, products, soldByProduct, onMarket, categories, hasOffMarket]);
  const shownCat =
    (activeCat === OFF_MARKET && hasOffMarket) || categories.some((c) => c.id === activeCat) ? activeCat : "all";

  // Tapping a drink outside Wall Street asks first (once per drink per cart);
  // external cards pay normal prices for everything, so they aren't asked.
  const tapProduct = (p: Product) => {
    if (!onMarket(p.id) && member.kind !== "external" && !cart[p.id]) setOffMarket(p);
    else add(p.id);
  };

  const memberRef = useRef<HTMLDivElement>(null);

  return (
    <div className="flex h-dvh flex-col">
      {/* Header */}
      <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-gray-800 px-3 py-2.5 lg:px-5 lg:py-3">
        <div className="flex min-w-0 items-center gap-3">
          {/* On the phone, the cart's back-arrow returns to the Drinks grid (an
              accidental tap is harmless); leaving the borrel is the End Borrel
              button. Hidden on desktop, where both panes are always visible. */}
          {mobileView === "cart" && (
            <button
              onClick={() => setMobileView("products")}
              className="flex items-center gap-1 text-gray-300 hover:text-white lg:hidden"
              aria-label="Back to drinks"
            >
              <span className="text-xl leading-none">←</span>
              <span className="text-sm font-medium">Drinks</span>
            </button>
          )}
          <h1 className="truncate font-bold">{activity?.name ?? "…"}</h1>
          {activity && !isOpen && (
            <span className="rounded-full bg-gray-700/40 px-2 py-0.5 text-xs text-gray-400">
              Closed
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 lg:gap-4">
          {ws && (
            <a
              href="/wallstreet"
              target="_blank"
              className={`rounded-full px-3 py-1.5 text-sm font-bold ${
                ws.crash ? "animate-pulse bg-red-600 text-white" : "bg-emerald-600/90 text-white"
              }`}
              title="Wall Street mode — prices move with demand. Opens the public board."
            >
              {ws.crash ? "💥 CRASH" : "📈 Wall Street"}
            </a>
          )}
          {activity?.charityActive && (
            <a
              href="/charity"
              target="_blank"
              className="rounded-full bg-pink-600 px-3 py-1.5 text-sm font-bold text-white"
              title="Charity borrel — what members pay above the internal price is donated. Opens the public screen."
            >
              ♥ {activity.charityName || "Charity"}
            </a>
          )}
          {priceLevel !== "INTERNAL" && (
            <span
              className="rounded-full bg-sky-700 px-3 py-1.5 text-sm font-semibold text-white"
              title="Members pay this price level; role discounts are off at this borrel"
            >
              {PRICE_LEVELS.find((l) => l.value === priceLevel)?.label ?? priceLevel} prices
            </span>
          )}
          {/* Specials toggle — bartenders flip this off when a special runs out. */}
          {specialMap.size > 0 && (
            <button
              onClick={toggleSpecials}
              className={`flex items-center gap-2 rounded-full px-3 py-1.5 text-sm font-semibold transition-colors ${
                discountsActive ? "bg-amber-600 text-white" : "bg-gray-800 text-gray-400"
              }`}
              title="Toggle the borrel's drink specials"
            >
              <span className={`h-2.5 w-2.5 rounded-full ${discountsActive ? "bg-white" : "bg-gray-500"}`} />
              Specials {discountsActive ? "ON" : "OFF"}
            </button>
          )}
          <div className="flex items-center gap-2 text-xs text-gray-500">
          {mode === "nfc" ? (
            nfcStatus === "scanning" ? (
              <>
                <span className="h-2 w-2 rounded-full bg-green-500" />
                Ready — tap a card
              </>
            ) : (
              <button
                onClick={startNfc}
                disabled={nfcStatus === "unsupported"}
                className="rounded-full bg-amber-600 px-3 py-1.5 font-semibold text-white hover:bg-amber-500 disabled:opacity-40"
              >
                {nfcStatus === "unsupported"
                  ? "NFC unavailable"
                  : nfcStatus === "error"
                  ? "Retry NFC"
                  : "Enable NFC"}
              </button>
            )
          ) : mode === "hid" ? (
            <>
              <span className="h-2 w-2 rounded-full bg-green-500" />
              Ready to scan
            </>
          ) : (
            <>
              <span
                className={`h-2 w-2 rounded-full ${
                  wsStatus === "connected"
                    ? "bg-green-500"
                    : wsStatus === "connecting"
                    ? "animate-pulse bg-yellow-500"
                    : "bg-red-500"
                }`}
              />
              {wsStatus === "connected" ? "Reader connected" : wsStatus === "connecting" ? "Connecting…" : "Reader offline"}
            </>
          )}
          </div>
          <button
            onClick={endBorrel}
            className="rounded-lg border border-gray-700 px-3 py-1.5 text-sm font-medium text-gray-300 transition-colors hover:border-red-600 hover:bg-red-600 hover:text-white"
          >
            End Borrel
          </button>
        </div>
      </header>

      {idleMsLeft <= IDLE_WARN_MS && (
        <div className="bg-red-900/40 px-4 py-2 text-center text-sm font-medium text-red-200">
          No orders for a while — signing out and ending the borrel in{" "}
          {Math.max(1, Math.ceil(idleMsLeft / 60_000))} min unless an order is confirmed.
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        {/* Left: products (full-width on phones; hidden there when viewing cart) */}
        <div
          className={`min-w-0 flex-1 flex-col ${
            mobileView === "cart" ? "hidden lg:flex" : "flex"
          }`}
        >
          <div className="flex flex-wrap gap-2.5 border-b border-gray-800 px-5 py-4">
            <CatPill active={shownCat === "all"} onClick={() => setActiveCat("all")}>
              {ws ? "📈 All" : "All"}
            </CatPill>
            {categories.map((c) => (
              <CatPill key={c.id} active={shownCat === c.id} onClick={() => setActiveCat(c.id)}>
                {c.name}
              </CatPill>
            ))}
            {hasOffMarket && (
              <button
                onClick={() => setActiveCat(OFF_MARKET)}
                className={`ml-auto rounded-full border border-dashed px-5 py-2.5 text-base font-semibold transition-colors active:scale-95 ${
                  shownCat === OFF_MARKET
                    ? "border-red-500 bg-red-900/60 text-white"
                    : "border-gray-600 text-gray-400 hover:bg-gray-800"
                }`}
              >
                Not in Wall Street
              </button>
            )}
          </div>
          <div className="grid flex-1 auto-rows-min grid-cols-2 gap-4 overflow-y-auto p-5 sm:grid-cols-3 lg:grid-cols-4">
            {visible.length === 0 ? (
              <p className="col-span-full text-base text-gray-500">
                No published drinks. Add some under Admin → PPP Products.
              </p>
            ) : (
              visible.map((p) => {
                const colored = !!p.color;
                const effective = activityUnitPrice(p, specialFor(p.id));
                const isSpecial = effective !== p.price;
                const onBorrelSpecial = specialFor(p.id) != null;
                const wsMove = member.kind !== "external" ? ws?.moves.get(p.id) : undefined;
                const onWallstreet = member.kind !== "external" && !!ws?.prices.has(p.id);
                const qty = cart[p.id] ?? 0;
                const free = isFreeForBartender(p);
                return (
                  <button
                    key={p.id}
                    onClick={() => tapProduct(p)}
                    disabled={!isOpen}
                    style={p.color ? { backgroundColor: p.color } : undefined}
                    className={`relative flex min-h-[7rem] flex-col items-center justify-center rounded-2xl border p-4 text-center shadow-sm transition-transform active:scale-95 disabled:opacity-40 ${
                      colored
                        ? "border-white/15 text-white hover:brightness-110"
                        : "border-gray-800 bg-gray-900 hover:border-amber-600"
                    }`}
                  >
                    {/* Live in-cart quantity — appears the moment you tap the tile */}
                    {qty > 0 && (
                      <span className="absolute -left-1.5 -top-1.5 flex h-8 min-w-[2rem] items-center justify-center rounded-full bg-amber-500 px-2 text-base font-extrabold tabular-nums text-black shadow-lg ring-2 ring-gray-950">
                        {qty}
                      </span>
                    )}
                    {onBorrelSpecial && (
                      <span className="absolute right-1.5 top-1.5 rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold text-black">
                        SPECIAL
                      </span>
                    )}
                    {onWallstreet && (
                      <span
                        className={`absolute right-1.5 top-1.5 rounded-full px-1.5 py-0.5 text-[11px] font-bold tabular-nums ${
                          wsMove && wsMove > 0
                            ? "bg-red-600 text-white"
                            : wsMove && wsMove < 0
                            ? "bg-emerald-500 text-black"
                            : "bg-gray-700 text-gray-200"
                        }`}
                      >
                        {wsMove && wsMove > 0 ? "▲" : wsMove && wsMove < 0 ? "▼" : "📈"}
                        {wsMove ? ` ${euro(Math.abs(wsMove))}` : ""}
                      </span>
                    )}
                    <span className="text-xl font-bold leading-tight">{p.name}</span>
                    {free ? (
                      <span className="mt-2 flex items-baseline gap-1.5 text-base">
                        <span className={colored ? "text-white/60 line-through" : "text-gray-500 line-through"}>
                          {euro(effective)}
                        </span>
                        <span className={colored ? "font-extrabold text-white" : "font-extrabold text-green-400"}>
                          FREE
                        </span>
                      </span>
                    ) : isSpecial ? (
                      <span className="mt-2 flex items-baseline gap-1.5 text-base">
                        <span className={colored ? "text-white/60 line-through" : "text-gray-500 line-through"}>
                          {euro(p.price)}
                        </span>
                        <span className={colored ? "font-bold text-white" : "font-bold text-amber-400"}>
                          {euro(effective)}
                        </span>
                      </span>
                    ) : (
                      <span className={`mt-2 text-base ${colored ? "text-white/90" : "text-gray-400"}`}>
                        {euro(p.price)}
                      </span>
                    )}
                  </button>
                );
              })
            )}
          </div>

          {/* Regulars — tap to charge without scanning, most orders first */}
          {customers.length > 0 && (
            <div className="border-t border-gray-800 px-4 py-3">
              <p className="mb-2 text-xs font-medium uppercase tracking-wide text-gray-500">
                Regulars — tap to charge (no scan)
              </p>
              <div className="flex gap-3 overflow-x-auto pb-1">
                {customers.map((c) => {
                  const selected = member.kind === "found" && member.id === c.memberId;
                  const initials = `${c.firstName[0] ?? ""}${c.lastName[0] ?? ""}`.toUpperCase();
                  return (
                    <button
                      key={c.memberId}
                      onClick={() => selectCustomer(c)}
                      className="flex flex-shrink-0 flex-col items-center gap-1.5 active:scale-95"
                    >
                      <span
                        className={`relative flex h-16 w-16 items-center justify-center rounded-full border-2 text-lg font-bold transition-colors ${
                          selected
                            ? "border-amber-400 bg-amber-600/30 text-amber-100"
                            : "border-gray-700 bg-gray-800 text-gray-200 hover:border-amber-500"
                        }`}
                      >
                        {initials}
                        <span className="absolute -right-1 -top-1 flex h-5 min-w-[1.25rem] items-center justify-center rounded-full bg-amber-600 px-1 text-xs font-bold text-white">
                          {c.orderCount}
                        </span>
                      </span>
                      <span className="max-w-[4.5rem] truncate text-xs text-gray-300">{c.firstName}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Right: cart + history (full-width on phones; hidden there when viewing drinks) */}
        <aside
          className={`w-full flex-col border-gray-800 lg:w-96 lg:border-l ${
            mobileView === "products" ? "hidden lg:flex" : "flex"
          }`}
        >
          <div className="flex border-b border-gray-800 text-base">
            <TabBtn active={tab === "cart"} onClick={() => setTab("cart")}>
              Cart{itemCount > 0 ? ` (${itemCount})` : ""}
            </TabBtn>
            <TabBtn active={tab === "history"} onClick={() => setTab("history")}>
              History
            </TabBtn>
          </div>

          {tab === "cart" ? (
            <>
              {/* Clear cart — kept at the top for quick reset */}
              {cartLines.length > 0 && (
                <div className="flex items-center justify-between border-b border-gray-800 px-4 py-2.5">
                  <span className="text-sm text-gray-400">{itemCount} item{itemCount === 1 ? "" : "s"}</span>
                  <button
                    onClick={clearCart}
                    className="rounded-lg bg-gray-800 px-4 py-2 text-sm font-semibold text-gray-300 transition-colors hover:bg-red-600 hover:text-white"
                  >
                    Clear cart
                  </button>
                </div>
              )}
              {/* Member chip */}
              <div ref={memberRef} className="border-b border-gray-800 p-4">
                {member.kind === "found" ? (
                  <div>
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-xs text-gray-500">Charging</p>
                        <p className="text-lg font-bold">
                          {member.firstName} {member.lastName}
                          {member.associationId === "dimensie" && (
                            <span className="ml-2 rounded-full bg-teal-900/60 px-2 py-0.5 align-middle text-xs font-semibold text-teal-300">
                              Dimensie
                            </span>
                          )}
                        </p>
                      </div>
                      <button
                        onClick={() => setMember({ kind: "idle" })}
                        className="rounded-lg bg-gray-800 px-3 py-1.5 text-sm text-gray-300 hover:bg-gray-700"
                      >
                        Change
                      </button>
                    </div>
                    {member.roles.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {member.roles.map((r) => (
                          <span
                            key={r.name}
                            className={`rounded-lg px-2 py-1 text-xs font-medium ${
                              r.discountPercent >= 100
                                ? "bg-green-500/15 text-green-400"
                                : "bg-amber-500/15 text-amber-300"
                            }`}
                          >
                            {r.name} — {r.discountPercent >= 100 ? "drinks free" : formatRoleDiscount(r)}
                          </span>
                        ))}
                        {!roleDiscountsAt(priceLevel, charityOn) && (
                          <span className="rounded-lg bg-gray-800 px-2 py-1 text-xs text-gray-400">
                            not at this borrel (
                            {charityOn ? "charity borrel" : `${PRICE_LEVELS.find((l) => l.value === priceLevel)?.label} prices`})
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                ) : member.kind === "external" ? (
                  <div>
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-xs text-gray-500">External card — goes on the borrel&apos;s tab</p>
                        <p className="text-lg font-bold">🏷️ {member.name}</p>
                      </div>
                      <button
                        onClick={() => setMember({ kind: "idle" })}
                        className="rounded-lg bg-gray-800 px-3 py-1.5 text-sm text-gray-300 hover:bg-gray-700"
                      >
                        Change
                      </button>
                    </div>
                    <p className="mt-2 text-xs text-gray-500">
                      Internal prices shown, no specials — the board sets the invoice price afterwards.
                    </p>
                    {member.limitCents != null && (
                      <div
                        className={`mt-3 rounded-xl border p-3 ${
                          externalLeft === 0 || overLimit
                            ? "border-red-600 bg-red-950/50"
                            : "border-gray-800 bg-gray-950/50"
                        }`}
                      >
                        {externalLeft === 0 ? (
                          <p className="text-base font-bold text-red-300">⛔ Limit reached — no more drinks on this card</p>
                        ) : overLimit ? (
                          <p className="text-base font-bold text-red-300">
                            ⛔ Over the limit by {euro(totalCents - externalLeft!)} — only {euro(externalLeft!)} left
                          </p>
                        ) : (
                          <p className="text-sm font-semibold text-gray-200">{euro(externalLeft!)} left on this card</p>
                        )}
                        <div className="mt-2 h-2 overflow-hidden rounded-full bg-gray-800">
                          <div
                            className={`h-full rounded-full ${
                              externalLeft === 0 || overLimit
                                ? "bg-red-500"
                                : member.usedCents / member.limitCents >= 0.8
                                ? "bg-amber-500"
                                : "bg-green-500"
                            }`}
                            style={{ width: `${Math.min(100, (member.usedCents / member.limitCents) * 100)}%` }}
                          />
                        </div>
                        <p className="mt-1 text-xs text-gray-500">
                          {euro(member.usedCents)} of {euro(member.limitCents)} used at this borrel
                        </p>
                      </div>
                    )}
                  </div>
                ) : member.kind === "scanning" ? (
                  <p className="text-sm text-amber-400">Reading card…</p>
                ) : member.kind === "unlinked" ? (
                  <div className="space-y-2">
                    <div>
                      <p className="text-sm font-semibold text-amber-400">Card not linked yet</p>
                      <p className="text-xs text-gray-500">Search the member to link this card to them.</p>
                    </div>
                    <input
                      autoFocus
                      value={linkQuery}
                      onChange={(e) => setLinkQuery(e.target.value)}
                      placeholder="Search name…"
                      className="w-full rounded-lg bg-gray-800 px-3 py-2 text-base outline-none focus:ring-2 focus:ring-amber-500"
                    />
                    {linkResults.length > 0 && (
                      <ul className="max-h-56 space-y-1 overflow-y-auto">
                        {linkResults.map((m) => (
                          <li key={m.id}>
                            <button
                              onClick={() => linkCard(m)}
                              disabled={linking}
                              className="flex w-full items-center justify-between gap-2 rounded-lg bg-gray-800 px-3 py-2.5 text-left hover:bg-gray-700 disabled:opacity-40"
                            >
                              <span className="min-w-0">
                                <span className="block truncate text-sm font-medium">
                                  {m.firstName} {m.lastName}
                                </span>
                                <span className="block truncate text-xs text-gray-500">
                                  {m.email}
                                  {m.associations.map((a) => (
                                    <span key={a} className="ml-1.5 rounded bg-gray-700 px-1.5 py-0.5 text-[10px] uppercase text-gray-300">
                                      {a}
                                    </span>
                                  ))}
                                </span>
                              </span>
                              <span className="flex-shrink-0 text-xs font-semibold text-amber-400">Link →</span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                    {linkQuery.trim().length >= 2 && linkResults.length === 0 && !linking && (
                      <p className="text-xs text-gray-600">No members found.</p>
                    )}
                    <div className="flex items-center justify-between gap-2 pt-1">
                      <button
                        onClick={() => { setMember({ kind: "idle" }); setLinkQuery(""); setLinkResults([]); }}
                        className="text-xs text-gray-500 hover:text-gray-300"
                      >
                        Cancel
                      </button>
                      {/* External cards are Stress's: only at Stress (and joint) borrels. */}
                      {activity?.associationId === "stress" && (
                        <button
                          onClick={makeExternal}
                          disabled={linking}
                          className="rounded-lg bg-gray-800 px-3 py-1.5 text-xs font-medium text-gray-300 hover:bg-gray-700 disabled:opacity-40"
                        >
                          🏷️ Not a member — use as external card
                        </button>
                      )}
                    </div>
                  </div>
                ) : member.kind === "error" ? (
                  <p className="text-sm text-red-400">{member.message} — tap again</p>
                ) : (
                  <p className="text-sm text-gray-500">Tap a member card to charge</p>
                )}
              </div>

              {/* Cart lines */}
              <div className="min-h-0 flex-1 overflow-y-auto p-4">
                {cartLines.length === 0 ? (
                  <p className="text-sm text-gray-600">Cart is empty</p>
                ) : (
                  <ul className="space-y-3">
                    {cartLines.map((l) => (
                      <li key={l.product.id} className="flex items-center justify-between gap-2">
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-base font-medium">{l.product.name}</span>
                          {priced.get(l.product.id)?.ownDrink && (
                            <span className="block text-xs text-amber-400">
                              {l.qty > 1 ? `1 own drink discounted · ${l.qty - 1} full price` : "own drink discounted"}
                            </span>
                          )}
                        </span>
                        <div className="flex items-center gap-2">
                          <button onClick={() => dec(l.product.id)} className="h-10 w-10 rounded-lg bg-gray-800 text-2xl leading-none hover:bg-gray-700 active:scale-95">
                            −
                          </button>
                          <span className="w-7 text-center text-lg font-bold tabular-nums">{l.qty}</span>
                          <button onClick={() => add(l.product.id)} className="h-10 w-10 rounded-lg bg-gray-800 text-2xl leading-none hover:bg-gray-700 active:scale-95">
                            +
                          </button>
                          <span className="w-16 text-right text-base text-gray-400 tabular-nums">
                            {isFreeForBartender(l.product) ? "FREE" : euro(priced.get(l.product.id)?.totalCents ?? 0)}
                          </span>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* Totals + confirm */}
              <div className="border-t border-gray-800 p-4">
                <div className="mb-3 flex items-center justify-between">
                  <span className="text-base text-gray-400">Total</span>
                  <span className="flex items-baseline gap-2">
                    {hasDiscount && (
                      <span className="text-base text-gray-500 line-through">{euro(grossCents)}</span>
                    )}
                    <span className="text-3xl font-extrabold tabular-nums">{euro(totalCents)}</span>
                  </span>
                </div>
                <button
                  onClick={confirmOrder}
                  disabled={
                    (member.kind !== "found" && member.kind !== "external") ||
                    cartLines.length === 0 ||
                    confirming ||
                    !isOpen ||
                    overLimit
                  }
                  className="w-full rounded-2xl bg-amber-600 py-5 text-xl font-bold transition-colors hover:bg-amber-500 active:scale-[0.99] disabled:opacity-40"
                >
                  {confirming
                    ? "Confirming…"
                    : member.kind === "found"
                    ? `Confirm — ${member.firstName}`
                    : member.kind === "external"
                    ? overLimit
                      ? externalLeft === 0
                        ? "Limit reached"
                        : "Over the card's limit"
                      : `Add to tab — ${member.name}`
                    : "Scan a card to confirm"}
                </button>
              </div>
            </>
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              {history.length === 0 ? (
                <p className="text-sm text-gray-600">No orders yet</p>
              ) : (
                <ul className="space-y-3">
                  {history.map((inv) => (
                    <li key={inv.id} className="rounded-lg border border-gray-800 p-3">
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-semibold">
                          {inv.member ? `${inv.member.firstName} ${inv.member.lastName}` : `🏷️ ${inv.external}`}
                        </span>
                        <span className="text-sm text-gray-400">{euro(inv.totalCents)}</span>
                      </div>
                      <p className="mt-1 text-xs text-gray-500">
                        {inv.lines.map((l) => `${l.quantity}× ${l.product.name}`).join(", ")}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </aside>
      </div>

      {/* Mobile view switcher — phones only; desktop shows both panes at once.
          Big finger targets; extra bottom padding clears the phone gesture bar. */}
      <nav className="flex items-stretch border-t border-gray-800 pb-[env(safe-area-inset-bottom)] lg:hidden">
        <button
          onClick={() => setMobileView("products")}
          className={`flex flex-1 items-center justify-center gap-2 border-t-2 py-5 text-lg font-bold transition-colors ${
            mobileView === "products"
              ? "border-amber-500 bg-gray-900 text-white"
              : "border-transparent text-gray-400"
          }`}
        >
          🍺 Drinks
        </button>
        <button
          onClick={() => setMobileView("cart")}
          className={`flex flex-1 items-center justify-center gap-2 border-t-2 py-5 text-lg font-bold transition-colors ${
            mobileView === "cart"
              ? "border-amber-500 bg-gray-900 text-white"
              : "border-transparent text-gray-400"
          }`}
        >
          <span>Cart{itemCount > 0 ? ` (${itemCount})` : ""}</span>
          {itemCount > 0 && <span className="tabular-nums text-amber-400">{euro(totalCents)}</span>}
        </button>
      </nav>

      {authLost && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-6">
          <div className="w-full max-w-sm rounded-2xl border border-amber-600/60 bg-gray-900 p-6 text-center">
            <p className="text-4xl">🪪</p>
            <h2 className="mt-2 text-xl font-bold">Session ended</h2>
            <p className="mt-1 text-sm text-gray-400">
              Tap a bartender card to continue. The cart and selected member are kept
              {itemCount > 0 ? ` (${itemCount} item${itemCount === 1 ? "" : "s"})` : ""}.
            </p>
            {mode === "nfc" && nfcStatus !== "scanning" && (
              <button
                onClick={startNfc}
                className="mt-4 w-full rounded-lg bg-amber-600 py-2.5 text-sm font-semibold hover:bg-amber-500"
              >
                Enable NFC scanning
              </button>
            )}
            {reauthError && <p className="mt-3 text-sm text-red-400">{reauthError}</p>}
            <a
              href={`/ppp/login?from=/ppp/${activityId}`}
              className="mt-4 inline-block text-xs text-gray-500 underline hover:text-gray-300"
            >
              Sign in with email / password instead (cart is lost)
            </a>
          </div>
        </div>
      )}

      {offMarket && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-6">
          <div className="w-full max-w-sm rounded-2xl border border-red-600/60 bg-gray-900 p-6 text-center">
            <p className="text-4xl">⚠️</p>
            <h2 className="mt-2 text-xl font-bold">Are you sure?</h2>
            <p className="mt-2 text-base text-gray-300">
              <b>{offMarket.name}</b> is not included in the stock market.
            </p>
            <p className="mt-2 text-sm text-gray-400">For a 0.0, bill a normal beer / weizen.</p>
            <div className="mt-5 flex flex-col gap-2">
              <button
                autoFocus
                onClick={() => setOffMarket(null)}
                className="w-full rounded-lg bg-amber-600 py-3 text-base font-semibold hover:bg-amber-500"
              >
                Cancel
              </button>
              <button
                onClick={() => {
                  add(offMarket.id);
                  setOffMarket(null);
                }}
                className="w-full rounded-lg bg-gray-800 py-3 text-base font-semibold text-gray-200 hover:bg-gray-700"
              >
                Add {offMarket.name} anyway
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 rounded-xl bg-amber-600 px-5 py-3 font-medium shadow-lg">
          {toast}
        </div>
      )}
    </div>
  );
}

// The POS tab for drinks outside a running Wall Street.
const OFF_MARKET = "__off-market";

function CatPill({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      className={`rounded-full px-5 py-2.5 text-base font-semibold transition-colors active:scale-95 ${
        active ? "bg-amber-600 text-white" : "bg-gray-800 text-gray-300 hover:bg-gray-700"
      }`}
    >
      {children}
    </button>
  );
}

function TabBtn({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      className={`flex-1 py-4 font-semibold transition-colors ${
        active ? "border-b-2 border-amber-500 text-white" : "text-gray-500 hover:text-gray-300"
      }`}
    >
      {children}
    </button>
  );
}
