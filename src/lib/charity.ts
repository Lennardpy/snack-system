import { prisma } from "./prisma";
import { getActivitySumup } from "./activity-sumup";
import { congressusConfig, createPppCongressusProduct } from "./congressus";
import { DONATION_NAME, isDonationName, sumupDonation } from "./price-level";
import { normalizeMilestones, type Milestone } from "./charity-milestones";

// Charity borrels (see src/lib/price-level.ts for the rules). Totals:
//   • members: what PPP members paid above the internal price (snapshotted per
//     order line as donationCents while charity mode is on),
//   • donation products: "Donation" products bought via PPP (all of it),
//   • card: SumUp — "Donation" items plus the markup on drinks above their
//     internal price (Stress's SumUp account, so Stress borrels only).

export interface CharityTotals {
  activityId: string;
  borrel: string;
  charityName: string | null;
  goalCents: number | null;
  date: Date;
  associationId: string;
  logoAt: Date | null; // set when the charity has a logo
  milestones: Milestone[];
  active: boolean;
  open: boolean;
  totalCents: number;
  membersCents: number; // PPP markup
  donationProductCents: number; // PPP "Donation" products
  donationProductCount: number;
  cardCents: number; // SumUp markup + SumUp "Donation" items
  cardMarkupCents: number;
  cardDonationCents: number;
  cardAvailable: boolean; // false when SumUp couldn't be read
  cardUnmatched: string[]; // SumUp item names with no PPP drink of that name
}

// SumUp is fetched live (many requests) while a borrel runs; the public screen
// polls, so keep the card part for a minute.
const SUMUP_TTL_MS = 60_000;
const sumupCache = new Map<string, { at: number; value: Awaited<ReturnType<typeof getActivitySumup>> }>();
async function cachedSumup(activityId: string) {
  const hit = sumupCache.get(activityId);
  if (hit && Date.now() - hit.at < SUMUP_TTL_MS) return hit.value;
  const value = await getActivitySumup(activityId).catch(() => null);
  sumupCache.set(activityId, { at: Date.now(), value });
  return value;
}

export async function charityTotals(activityId: string): Promise<CharityTotals | null> {
  const a = await prisma.pppActivity.findUnique({
    where: { id: activityId },
    select: {
      id: true, name: true, date: true, status: true, associationId: true,
      charityActive: true, charityName: true, charityGoalCents: true, charityLogoAt: true, charityMilestones: true,
    },
  });
  if (!a) return null;

  const lines = await prisma.pppInvoiceLine.findMany({
    where: { invoice: { activityId }, donationCents: { gt: 0 } },
    select: { quantity: true, donationCents: true, product: { select: { name: true } } },
  });
  let membersCents = 0;
  let donationProductCents = 0;
  let donationProductCount = 0;
  for (const l of lines) {
    if (isDonationName(l.product.name)) {
      donationProductCents += l.donationCents * l.quantity;
      donationProductCount += l.quantity;
    } else {
      membersCents += l.donationCents * l.quantity;
    }
  }

  // Card payments: only for a charity borrel on Stress's SumUp.
  let card = { donationCents: 0, markupCents: 0, productCents: 0, unmatched: [] as string[] };
  let cardAvailable = true;
  if (a.charityActive && a.associationId === "stress") {
    const sumup = await cachedSumup(activityId);
    if (!sumup) cardAvailable = false;
    else {
      const drinks = await prisma.pppProduct.findMany({
        where: { associationId: a.associationId },
        select: { name: true, price: true, specialPrice: true, archived: true },
        orderBy: { archived: "asc" }, // a current drink wins over an archived namesake
      });
      const internal = new Map<string, number>();
      for (const d of drinks) {
        const key = d.name.trim().toLowerCase();
        if (!internal.has(key)) internal.set(key, d.specialPrice ?? d.price);
      }
      card = sumupDonation(sumup.byDrink, internal);
    }
  }

  return {
    activityId: a.id,
    borrel: a.name,
    charityName: a.charityName,
    goalCents: a.charityGoalCents,
    date: a.date,
    associationId: a.associationId,
    logoAt: a.charityLogoAt,
    milestones: normalizeMilestones(a.charityMilestones),
    active: a.charityActive,
    open: a.status === "OPEN",
    totalCents: membersCents + donationProductCents + card.donationCents,
    membersCents,
    donationProductCents,
    donationProductCount,
    cardCents: card.donationCents,
    cardMarkupCents: card.markupCents,
    cardDonationCents: card.productCents,
    cardAvailable,
    cardUnmatched: card.unmatched,
  };
}

// The latest donations of a charity borrel for the public screen, newest first:
// one entry per order with a donation, named by the member's FIRST name only
// (it's a public page). Card payments aren't per person in SumUp; the screen
// shows a rise in the card total as "Card".
export interface DonationEvent {
  id: string;
  at: Date;
  name: string;
  cents: number;
}
export async function recentDonations(activityId: string, take = 8): Promise<DonationEvent[]> {
  const invoices = await prisma.pppInvoice.findMany({
    where: { activityId, lines: { some: { donationCents: { gt: 0 } } } },
    orderBy: { confirmedAt: "desc" },
    take,
    select: {
      id: true,
      confirmedAt: true,
      member: { select: { firstName: true } },
      lines: { where: { donationCents: { gt: 0 } }, select: { donationCents: true, quantity: true } },
    },
  });
  return invoices.map((i) => ({
    id: i.id,
    at: i.confirmedAt,
    name: i.member.firstName.trim().split(/\s+/)[0] || "Someone",
    cents: i.lines.reduce((s, l) => s + l.donationCents * l.quantity, 0),
  }));
}

// PNG, JPEG or WebP by their magic bytes; anything else (SVG, HTML, …) → null.
export function sniffLogoType(b: Buffer): string | null {
  if (b.length > 8 && b[0] === 0x89 && b.toString("latin1", 1, 4) === "PNG") return "image/png";
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length > 12 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return null;
}

// The charity borrel the public screen shows: an open one in charity mode (the
// latest), else the most recent charity borrel of the last two days (so the
// final total stays up after closing).
export async function currentCharityActivityId(): Promise<string | null> {
  const open = await prisma.pppActivity.findFirst({
    where: { charityActive: true, status: "OPEN" },
    orderBy: { date: "desc" },
    select: { id: true },
  });
  if (open) return open.id;
  const recent = await prisma.pppActivity.findFirst({
    where: { charityActive: true, date: { gte: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000) } },
    orderBy: { date: "desc" },
    select: { id: true },
  });
  return recent?.id ?? null;
}

// The host's "Donation" product (published, not archived), if it has one.
export async function findDonationProduct(associationId: string) {
  const list = await prisma.pppProduct.findMany({
    where: { associationId, archived: false },
    select: { id: true, name: true, price: true, published: true, vatCategory: true },
  });
  return list.find((p) => isDonationName(p.name)) ?? null;
}

// Create (or publish) the €1 "Donation" product in the host's drink list, in a
// "Charity" category shown first on the POS. 0% VAT. For Stress it's also created
// in Congressus (so it appears on invoices); a failure there is returned as a
// warning — the export falls back as for any drink without a Congressus product.
export async function ensureDonationProduct(associationId: "stress" | "dimensie"): Promise<{ created: boolean; warning?: string }> {
  const existing = await findDonationProduct(associationId);
  if (existing) {
    if (!existing.published) await prisma.pppProduct.update({ where: { id: existing.id }, data: { published: true } });
    return { created: false };
  }
  const category =
    (await prisma.pppProductCategory.findUnique({ where: { associationId_name: { associationId, name: "Charity" } } })) ??
    (await prisma.pppProductCategory.create({ data: { associationId, name: "Charity", sortOrder: -1 } }));
  const product = await prisma.pppProduct.create({
    data: {
      associationId,
      name: DONATION_NAME,
      price: 100,
      categoryId: category.id,
      vatCategory: "ZERO",
      color: "#db2777",
      published: true,
    },
  });
  if (associationId !== "stress" || congressusConfig(associationId).pppFolderId == null) return { created: true };
  try {
    const { offerId, vatError } = await createPppCongressusProduct(associationId, DONATION_NAME, 1, "ZERO");
    if (offerId !== null) {
      await prisma.pppProduct.update({
        where: { id: product.id },
        data: { congressusProductId: offerId, congressusProductOfferId: offerId },
      });
    }
    return { created: true, ...(vatError ? { warning: `Created in Congressus, but its VAT wasn't set: ${vatError}` } : {}) };
  } catch (err) {
    console.error("[charity] Congressus product for Donation failed:", err);
    return { created: true, warning: `Created here, but not in Congressus: ${(err as Error).message}` };
  }
}
