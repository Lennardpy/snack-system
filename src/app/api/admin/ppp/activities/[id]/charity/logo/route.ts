import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requirePpp } from "@/lib/auth";
import { activityInScope } from "@/lib/scope-db";
import { sniffLogoType } from "@/lib/charity";

// The logos on the public /charity screen (all in the masthead): the charity's,
// or with ?kind=event the event's (e.g. the Top 2000), or ?kind=extra a third
// one (e.g. Serious Request).
//   POST multipart { logo: File } → store (PNG, JPEG or WebP, ≤ 1 MB)
//   DELETE → remove
const MAX_BYTES = 1024 * 1024;
const kindOf = (req: NextRequest) => {
  const k = req.nextUrl.searchParams.get("kind");
  return k === "event" || k === "extra" ? k : "charity";
};

async function guard(params: Promise<{ id: string }>) {
  const ctx = await requirePpp();
  if (!ctx) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  const { id } = await params;
  if (!(await activityInScope(id, ctx.scope))) {
    return { error: NextResponse.json({ error: "Activity not found" }, { status: 404 }) };
  }
  return { id };
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const g = await guard(params);
  if (g.error) return g.error;
  const form = await req.formData().catch(() => null);
  const file = form?.get("logo");
  if (!(file instanceof File)) return NextResponse.json({ error: "No file" }, { status: 400 });
  if (file.size > MAX_BYTES) return NextResponse.json({ error: "Logo is too big (max 1 MB)" }, { status: 400 });
  const bytes = Buffer.from(await file.arrayBuffer());
  // Trust the bytes, not the browser's type: only real PNG/JPEG/WebP (no SVG — it can carry scripts).
  const type = sniffLogoType(bytes);
  if (!type) return NextResponse.json({ error: "Use a PNG, JPG or WebP image" }, { status: 400 });
  await prisma.pppActivity.update({
    where: { id: g.id },
    data: {
      event: { charityEventLogo: bytes, charityEventLogoType: type, charityEventLogoAt: new Date() },
      extra: { charityExtraLogo: bytes, charityExtraLogoType: type, charityExtraLogoAt: new Date() },
      charity: { charityLogo: bytes, charityLogoType: type, charityLogoAt: new Date() },
    }[kindOf(req)],
  });
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const g = await guard(params);
  if (g.error) return g.error;
  await prisma.pppActivity.update({
    where: { id: g.id },
    data: {
      event: { charityEventLogo: null, charityEventLogoType: null, charityEventLogoAt: null },
      extra: { charityExtraLogo: null, charityExtraLogoType: null, charityExtraLogoAt: null },
      charity: { charityLogo: null, charityLogoType: null, charityLogoAt: null },
    }[kindOf(req)],
  });
  return NextResponse.json({ ok: true });
}
