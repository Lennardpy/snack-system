import { NextRequest, NextResponse } from "next/server";
import { rateLimit, clientIp } from "@/lib/rate-limit";
import { charityTotals, currentCharityActivityId } from "@/lib/charity";

// PUBLIC — the charity screen (/charity) polls this. The current charity borrel
// (or ?activityId= for one in charity mode). Exposes only the borrel and charity
// names and the amounts — no members, no orders.
export async function GET(req: NextRequest) {
  if (!rateLimit(`charity:${clientIp(req)}`, 120, 60_000)) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }
  const headers = { "Cache-Control": "no-store" };
  const id = req.nextUrl.searchParams.get("activityId") ?? (await currentCharityActivityId());
  const t = id ? await charityTotals(id) : null;
  if (!t || !t.active) return NextResponse.json({ active: false }, { headers });
  return NextResponse.json(
    {
      active: true,
      open: t.open,
      borrel: t.borrel,
      charityName: t.charityName,
      goalCents: t.goalCents,
      totalCents: t.totalCents,
      membersCents: t.membersCents,
      donationProductCents: t.donationProductCents,
      cardCents: t.cardCents,
      serverNow: new Date(),
    },
    { headers }
  );
}
