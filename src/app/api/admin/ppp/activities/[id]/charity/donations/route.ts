import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requirePpp } from "@/lib/auth";
import { activityInScope } from "@/lib/scope-db";

// Donations entered by hand at a charity borrel (cash, a bank transfer, a
// sponsor). They count in the total and appear on the /charity screen.
//   GET → the list (removed ones included, marked)
//   POST { name, cents } → add one
//   DELETE ?donationId=… → mark it removed (kept for the record, no longer counted)
const MAX_CENTS = 10_000_00; // €10.000 per entry

async function guard(params: Promise<{ id: string }>) {
  const ctx = await requirePpp();
  if (!ctx) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  const { id } = await params;
  if (!(await activityInScope(id, ctx.scope))) {
    return { error: NextResponse.json({ error: "Activity not found" }, { status: 404 }) };
  }
  return { id, userId: ctx.user.id };
}

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const g = await guard(params);
  if (g.error) return g.error;
  const donations = await prisma.pppCharityDonation.findMany({
    where: { activityId: g.id },
    orderBy: { createdAt: "desc" },
    select: { id: true, name: true, cents: true, createdAt: true, removedAt: true },
  });
  return NextResponse.json({ donations });
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const g = await guard(params);
  if (g.error) return g.error;
  const body = await req.json().catch(() => ({}));
  const name = typeof body.name === "string" ? body.name.trim().replace(/\s+/g, " ").slice(0, 40) : "";
  if (!name) return NextResponse.json({ error: "Enter a name" }, { status: 400 });
  const cents = Math.round(Number(body.cents));
  if (!Number.isFinite(cents) || cents < 1 || cents > MAX_CENTS) {
    return NextResponse.json({ error: "Enter an amount between €0,01 and €10.000" }, { status: 400 });
  }
  const d = await prisma.pppCharityDonation.create({
    data: { activityId: g.id, name, cents, createdById: g.userId },
    select: { id: true },
  });
  return NextResponse.json({ ok: true, id: d.id });
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const g = await guard(params);
  if (g.error) return g.error;
  const donationId = req.nextUrl.searchParams.get("donationId") ?? "";
  const r = await prisma.pppCharityDonation.updateMany({
    where: { id: donationId, activityId: g.id, removedAt: null },
    data: { removedAt: new Date() },
  });
  if (r.count === 0) return NextResponse.json({ error: "Donation not found" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
