import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requirePpp } from "@/lib/auth";
import { activityInScope } from "@/lib/scope-db";
import { isPriceLevel } from "@/lib/external";
import { charityTotals, ensureDonationProduct, findDonationProduct, isCharityTheme } from "@/lib/charity";
import { normalizeMilestones } from "@/lib/charity-milestones";
import { Prisma } from "@prisma/client";

// Price level + charity mode for a borrel.
// GET → settings, the donation totals, and whether the host has a Donation product.
// PATCH { priceLevel?, charityActive?, charityName?, charityGoalCents?, charityMilestones?, charityTheme?, createDonationProduct? }
//   charityTheme: null (dark) | "top2000"
//   charityMilestones: [{ cents, label, every? }] (see src/lib/charity-milestones.ts); [] clears them.
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requirePpp();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  if (!(await activityInScope(id, ctx.scope))) {
    return NextResponse.json({ error: "Activity not found" }, { status: 404 });
  }
  const a = await prisma.pppActivity.findUniqueOrThrow({
    where: { id },
    select: { associationId: true, priceLevel: true, charityActive: true, charityName: true, charityGoalCents: true, charityLogoAt: true, charityMilestones: true, charityTheme: true, charityEventLogoAt: true, charityExtraLogoAt: true },
  });
  const [totals, donationProduct] = await Promise.all([charityTotals(id), findDonationProduct(a.associationId)]);
  return NextResponse.json({
    settings: { ...a, charityMilestones: normalizeMilestones(a.charityMilestones) },
    totals,
    donationProduct,
  });
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requirePpp();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  if (!(await activityInScope(id, ctx.scope))) {
    return NextResponse.json({ error: "Activity not found" }, { status: 404 });
  }
  const body = await req.json().catch(() => ({}));
  const data: { priceLevel?: "INTERNAL" | "INTERNAL_PLUS_10" | "TUSSEN" | "EXTERNAL"; charityActive?: boolean; charityName?: string | null; charityGoalCents?: number | null; charityMilestones?: Prisma.InputJsonValue | typeof Prisma.DbNull; charityTheme?: string | null } = {};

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

  if (body.charityMilestones !== undefined) {
    if (body.charityMilestones !== null && !Array.isArray(body.charityMilestones)) {
      return NextResponse.json({ error: "Milestones must be a list" }, { status: 400 });
    }
    const list = normalizeMilestones(body.charityMilestones);
    data.charityMilestones = list.length ? (list as unknown as Prisma.InputJsonValue) : Prisma.DbNull;
  }

  if (body.charityTheme !== undefined) {
    if (body.charityTheme !== null && body.charityTheme !== "" && !isCharityTheme(body.charityTheme)) {
      return NextResponse.json({ error: "Unknown theme" }, { status: 400 });
    }
    data.charityTheme = body.charityTheme || null;
  }

  const a = await prisma.pppActivity.update({ where: { id }, data, select: { associationId: true } });
  let warning: string | undefined;
  if (body.createDonationProduct === true) {
    warning = (await ensureDonationProduct(a.associationId as "stress" | "dimensie")).warning;
  }
  return NextResponse.json({ ok: true, ...(warning ? { warning } : {}) });
}
