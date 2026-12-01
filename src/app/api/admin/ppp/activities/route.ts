import { closeFinishedBorrels } from "@/lib/auto-close";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requirePpp } from "@/lib/auth";
import { activityWhere, activityVisibleWhere, pppInvoiceWhere } from "@/lib/scope";
import { sumLineDiscounts } from "@/lib/roles";
import { sbzCostInclCents } from "@/lib/sbz";
import { loadSbzLists, sbzCatalogAt } from "@/lib/sbz-db";
import { externalSplitByActivity } from "@/lib/external-db";

// Full activity list for the admin panel: order counts, revenue (+ saved SumUp), cost of goods
// (from entered SBZ usage), and the discount given (specials-only + total) per
// activity. OPEN ones first.
export async function GET() {
  const ctx = await requirePpp();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  await closeFinishedBorrels();

  const [activities, invoices, usage, sbzLists, external] = await Promise.all([
    // Its own borrels, plus (Dimensie) the joint ones — read-only, own members only.
    prisma.pppActivity.findMany({
      where: activityVisibleWhere(ctx.scope),
      orderBy: { date: "desc" },
      include: { sumup: { select: { revenueCents: true } } },
    }),
    prisma.pppInvoice.findMany({
      where: pppInvoiceWhere(ctx.scope),
      select: {
        activityId: true,
        totalCents: true,
        lines: {
          select: {
            quantity: true,
            unitCents: true,
            listCents: true,
            specialCents: true,
            product: { select: { price: true } },
          },
        },
      },
    }),
    prisma.pppActivityUsage.findMany({
      where: { activity: activityWhere(ctx.scope) },
      select: { activityId: true, sbzKey: true, quantity: true },
    }),
    loadSbzLists(),
    externalSplitByActivity({ activity: activityWhere(ctx.scope) }),
  ]);

  type Agg = { orders: number; revenue: number; specials: number; total: number };
  const agg = new Map<string, Agg>();
  for (const inv of invoices) {
    const e = agg.get(inv.activityId) ?? { orders: 0, revenue: 0, specials: 0, total: 0 };
    e.orders += 1;
    e.revenue += inv.totalCents;
    const d = sumLineDiscounts(inv.lines);
    e.specials += d.specialsCents;
    e.total += d.totalCents;
    agg.set(inv.activityId, e);
  }

  // Cost of goods per activity from the entered SBZ usage, priced with the SBZ
  // price list valid on that activity's date.
  const dateById = new Map(activities.map((a) => [a.id, a.date]));
  const catalogs = new Map<string, ReturnType<typeof sbzCatalogAt>>();
  const cogs = new Map<string, number>();
  for (const u of usage) {
    let catalog = catalogs.get(u.activityId);
    if (!catalog) {
      catalog = sbzCatalogAt(sbzLists, dateById.get(u.activityId) ?? new Date());
      catalogs.set(u.activityId, catalog);
    }
    cogs.set(u.activityId, (cogs.get(u.activityId) ?? 0) + sbzCostInclCents(catalog, u.sbzKey, u.quantity));
  }

  const result = activities
    .map((a) => {
      const e = agg.get(a.id);
      return {
        id: a.id,
        name: a.name,
        status: a.status,
        date: a.date,
        associationId: a.associationId,
        joint: a.joint,
        readOnly: ctx.scope !== null && a.associationId !== ctx.scope,
        orderCount: e?.orders ?? 0,
        revenueCents: e?.revenue ?? 0,
        // External cards' tabs (incl. VAT): internal-price part (revenue, in the
        // P/L) and the price level's markup (AB profit, not in the P/L).
        externalCents: external.get(a.id)?.internalCents ?? 0,
        abProfitCents: external.get(a.id)?.abProfitCents ?? 0,
        specialsDiscountCents: e?.specials ?? 0,
        totalDiscountCents: e?.total ?? 0,
        cogsInclCents: cogs.get(a.id) ?? 0,
        // Saved SumUp card revenue (null = not saved yet; the page fetches it).
        sumupCents: a.sumup?.revenueCents ?? null,
      };
    })
    // OPEN before CLOSED, preserving date order within each group.
    .sort((a, b) => Number(a.status === "CLOSED") - Number(b.status === "CLOSED"));

  return NextResponse.json({ activities: result });
}
