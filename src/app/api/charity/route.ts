import { NextRequest, NextResponse } from "next/server";
import { rateLimit, clientIp } from "@/lib/rate-limit";
import { charityTotals, currentCharityActivityId, recentDonations, topDonors } from "@/lib/charity";

// PUBLIC — the charity screen (/charity) polls this. The current charity borrel
// (or ?activityId= for one in charity mode). Exposes only the borrel and charity
// names, the amounts, the logos, the milestones, the latest donations (with what
// was ordered) and the top donors — by first name only.
export async function GET(req: NextRequest) {
  if (!rateLimit(`charity:${clientIp(req)}`, 120, 60_000)) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }
  const headers = { "Cache-Control": "no-store" };
  const id = req.nextUrl.searchParams.get("activityId") ?? (await currentCharityActivityId());
  const t = id ? await charityTotals(id) : null;
  if (!t || !t.active) return NextResponse.json({ active: false }, { headers });
  const [recent, top] = await Promise.all([recentDonations(t.activityId), topDonors(t.activityId)]);
  return NextResponse.json(
    {
      active: true,
      open: t.open,
      borrel: t.borrel,
      date: t.date,
      host: t.associationId === "dimensie" ? "Dimensie" : "Stress",
      theme: t.theme,
      logoUrl: t.logoAt ? `/api/charity/logo?activityId=${encodeURIComponent(t.activityId)}&v=${t.logoAt.getTime()}` : null,
      eventLogoUrl: t.eventLogoAt
        ? `/api/charity/logo?activityId=${encodeURIComponent(t.activityId)}&kind=event&v=${t.eventLogoAt.getTime()}`
        : null,
      extraLogoUrl: t.extraLogoAt
        ? `/api/charity/logo?activityId=${encodeURIComponent(t.activityId)}&kind=extra&v=${t.extraLogoAt.getTime()}`
        : null,
      recent: recent.map((r) => ({ id: r.id, at: r.at, name: r.name, cents: r.cents, items: r.items, manual: r.manual ?? false })),
      top,
      charityName: t.charityName,
      goalCents: t.goalCents,
      milestones: t.milestones,
      totalCents: t.totalCents,
      membersCents: t.membersCents,
      donationProductCents: t.donationProductCents,
      manualCents: t.manualCents,
      cardCents: t.cardCents,
      serverNow: new Date(),
    },
    { headers }
  );
}
