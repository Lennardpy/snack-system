import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { rateLimit, clientIp } from "@/lib/rate-limit";

// PUBLIC — the charity logo of a borrel in charity mode (the /charity screen).
// ?activityId=…&v=…[&kind=event|extra] (v is a cache-buster, so the image can be
// cached for long; kind=event serves the event logo, e.g. the Top 2000, and
// kind=extra the third one, e.g. Serious Request).
export async function GET(req: NextRequest) {
  if (!rateLimit(`charity-logo:${clientIp(req)}`, 60, 60_000)) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }
  const id = req.nextUrl.searchParams.get("activityId");
  if (!id) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const k = req.nextUrl.searchParams.get("kind");
  const event = k === "event";
  const extra = k === "extra";
  const charity = !event && !extra;
  const a = await prisma.pppActivity.findUnique({
    where: { id },
    select: {
      charityLogo: charity, charityLogoType: charity,
      charityEventLogo: event, charityEventLogoType: event,
      charityExtraLogo: extra, charityExtraLogoType: extra,
    },
  });
  const bytes = event ? a?.charityEventLogo : extra ? a?.charityExtraLogo : a?.charityLogo;
  const type = event ? a?.charityEventLogoType : extra ? a?.charityExtraLogoType : a?.charityLogoType;
  if (!bytes || !type) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return new NextResponse(new Uint8Array(bytes), {
    headers: {
      "Content-Type": type,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "public, max-age=86400",
    },
  });
}
