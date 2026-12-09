import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { rateLimit, clientIp } from "@/lib/rate-limit";

// PUBLIC — the charity logo of a borrel in charity mode (the /charity screen).
// ?activityId=…&v=… (v is a cache-buster, so the image can be cached for long).
export async function GET(req: NextRequest) {
  if (!rateLimit(`charity-logo:${clientIp(req)}`, 60, 60_000)) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }
  const id = req.nextUrl.searchParams.get("activityId");
  if (!id) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const a = await prisma.pppActivity.findUnique({
    where: { id },
    select: { charityActive: true, charityLogo: true, charityLogoType: true },
  });
  if (!a?.charityLogo || !a.charityLogoType) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return new NextResponse(new Uint8Array(a.charityLogo), {
    headers: {
      "Content-Type": a.charityLogoType,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "public, max-age=86400",
    },
  });
}
