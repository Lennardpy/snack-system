import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { rateLimit, clientIp } from "@/lib/rate-limit";
import { currentCharityActivityId } from "@/lib/charity";

// PUBLIC — a cheap "did anything change?" stamp for the charity screen, which
// checks it every 2 s and reloads /api/charity as soon as it changes (a POS
// order with a donation, a donation added or removed by hand, new settings).
// Card payments (SumUp) don't show here; the screen's 10 s poll covers those.
export async function GET(req: NextRequest) {
  if (!rateLimit(`charity-version:${clientIp(req)}`, 120, 60_000)) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }
  const headers = { "Cache-Control": "no-store" };
  const id = await currentCharityActivityId();
  if (!id) return NextResponse.json({ v: "none" }, { headers });
  const [activity, orders, manual, removed] = await Promise.all([
    prisma.pppActivity.findUnique({ where: { id }, select: { updatedAt: true } }),
    prisma.pppInvoice.aggregate({
      where: { activityId: id, lines: { some: { donationCents: { gt: 0 } } } },
      _count: true,
      _max: { confirmedAt: true },
    }),
    prisma.pppCharityDonation.aggregate({ where: { activityId: id }, _count: true, _max: { createdAt: true } }),
    prisma.pppCharityDonation.count({ where: { activityId: id, removedAt: { not: null } } }),
  ]);
  const v = [
    id,
    activity?.updatedAt.getTime() ?? 0,
    orders._count,
    orders._max.confirmedAt?.getTime() ?? 0,
    manual._count,
    manual._max.createdAt?.getTime() ?? 0,
    removed,
  ].join(":");
  return NextResponse.json({ v }, { headers });
}
