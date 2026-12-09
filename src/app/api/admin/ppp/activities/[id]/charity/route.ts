import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requirePpp } from "@/lib/auth";
import { activityInScope } from "@/lib/scope-db";
import { isPriceLevel } from "@/lib/external";
import { charityTotals, ensureDonationProduct, findDonationProduct } from "@/lib/charity";

// Price level + charity mode for a borrel.
// GET → settings, the donation totals, and whether the host has a Donation product.
// PATCH { priceLevel?, charityActive?, charityName?, charityGoalCents?, createDonationProduct? }
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requirePpp();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  if (!(await activityInScope(id, ctx.scope))) {
    return NextResponse.json({ error: "Activity not found" }, { status: 404 });
  }
  const a = await prisma.pppActivity.findUniqueOrThrow({
    where: { id },
    select: { associationId: true, priceLevel: true, charityActive: true, charityName: true, charityGoalCents: true, charityLogoAt: true },
  });
  const [totals, donationProduct] = await Promise.all([charityTotals(id), findDonationProduct(a.associationId)]);
  return NextResponse.json({ settings: a, totals, donationProduct });
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requirePpp();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  if (!(await activityInScope(id, ctx.scope))) {
    return NextResponse.json({ error: "Activity not found" }, { status: 404 });
  }
  const body = await req.json().catch(() => ({}));
  const data: { priceLevel?: "INTERNAL" | "INTERNAL_PLUS_10" | "TUSSEN" | "EXTERNAL"; charityActive?: boolean; charityName?: string | null; charityGoalCents?: number | null } = {};

  if (body.priceLevel !== undefined) {
    if (!isPriceLevel(body.priceLevel)) return NextResponse.json({ error: "Unknown price level" }, { status: 400 });
    data.priceLevel = body.priceLevel;
  }
  if (body.charityActive !== undefined) {
    if (typeof body.charityActive !== "boolean") return NextResponse.json({ error: "charityActive must be true or false" }, { status: 400 });
    data.charityActive = body.charityActive;
  }
  if (body.charityName !== undefined) {
    const name = typeof body.charityName === "string" ? body.charityName.trim().slice(0, 100) : "";
    data.charityName = name || null;
  }
  if (body.charityGoalCents !== undefined) {
    if (body.charityGoalCents === null || body.charityGoalCents === "") data.charityGoalCents = null;
    else {
      const goal = Math.round(Number(body.charityGoalCents));
      if (!Number.isFinite(goal) || goal < 0 || goal > 100_000_000) {
        return NextResponse.json({ error: "Goal must be a positive amount" }, { status: 400 });
      }
      data.charityGoalCents = goal || null;
    }
  }

  const a = await prisma.pppActivity.update({ where: { id }, data, select: { associationId: true } });
  let warning: string | undefined;
  if (body.createDonationProduct === true) {
    warning = (await ensureDonationProduct(a.associationId as "stress" | "dimensie")).warning;
  }
  return NextResponse.json({ ok: true, ...(warning ? { warning } : {}) });
}
