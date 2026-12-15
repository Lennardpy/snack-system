// Borrel price levels and charity mode (client-safe, no Prisma).
//
// A borrel has a price level (Internal / Internal + 10% / Tussen / External, the
// same levels as external cards). Members pay every drink's price — and any
// special — times the level's factor. Above Internal, role discounts (Board free
// drinks, PilsCie, …) are off: everyone pays the level price. Exceptions keep
// their own price: Wall Street drinks (market price) and the "Donation" product.
//
// Charity mode: what a member pays above the internal price counts as a donation,
// and so does every "Donation" product sold (PPP and SumUp). The POS and the
// server both price through these helpers, so the screen and the bill agree.

import { PRICE_LEVELS, type ExternalPriceLevel } from "./external";

export type PriceLevel = ExternalPriceLevel;
export { PRICE_LEVELS };

export const levelFactor = (level: PriceLevel | null | undefined): number =>
  PRICE_LEVELS.find((l) => l.value === level)?.factor ?? 1;

export const atLevel = (cents: number, level: PriceLevel | null | undefined): number =>
  Math.round(cents * levelFactor(level));

// Whether role discounts (Board, PilsCie, …) apply: only at Internal prices, and
// never at a charity borrel — there everyone pays, so it all counts as donation.
export const roleDiscountsAt = (level: PriceLevel | null | undefined, charityActive = false): boolean =>
  !charityActive && levelFactor(level) === 1;

// The donation product is recognised by name, in PPP and in SumUp alike.
export const DONATION_NAME = "Donation";
export const isDonationName = (name: string | null | undefined): boolean =>
  (name ?? "").trim().toLowerCase() === DONATION_NAME.toLowerCase();

// A drink as members pay for it at this level (price and special scaled).
export function levelProduct<T extends { price: number; specialPrice: number | null }>(p: T, level: PriceLevel | null | undefined): T {
  if (levelFactor(level) === 1) return p;
  return { ...p, price: atLevel(p.price, level), specialPrice: p.specialPrice == null ? null : atLevel(p.specialPrice, level) };
}

// SumUp card sales: the donation part. A "Donation" item counts whole; a drink
// counts what was paid above its internal price (matched by name; unknown names
// count nothing and are listed so the admin can see them).
export function sumupDonation(
  byDrink: { name: string; quantity: number; revenueCents: number }[],
  internalCentsByName: Map<string, number>
): { donationCents: number; markupCents: number; productCents: number; unmatched: string[] } {
  let markupCents = 0;
  let productCents = 0;
  const unmatched: string[] = [];
  for (const d of byDrink) {
    if (isDonationName(d.name)) {
      productCents += d.revenueCents;
      continue;
    }
    const internal = internalCentsByName.get(d.name.trim().toLowerCase());
    if (internal == null) {
      if (d.revenueCents !== 0) unmatched.push(d.name);
      continue;
    }
    markupCents += Math.max(0, d.revenueCents - internal * d.quantity);
  }
  return { donationCents: markupCents + productCents, markupCents, productCents, unmatched };
}
