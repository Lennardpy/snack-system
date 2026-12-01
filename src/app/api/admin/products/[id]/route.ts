import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSss } from "@/lib/auth";
import { createCongressusProduct, updateCongressusProduct, type VatCategory } from "@/lib/congressus";

const VAT: VatCategory[] = ["ZERO", "LOW", "STANDARD"];

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const admin = await requireSss();
  if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const data = await req.json();

  const existing = await prisma.product.findUnique({ where: { id } });
  if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });

  // Coerce a best-before date string ("" / null clears it) into a Date.
  if ("expiresAt" in data) {
    data.expiresAt = data.expiresAt ? new Date(data.expiresAt) : null;
  }

  if ("vatCategory" in data && !VAT.includes(data.vatCategory)) {
    return NextResponse.json({ error: "Invalid vatCategory" }, { status: 400 });
  }

  const product = await prisma.product.update({ where: { id }, data });

  // If the name, price or VAT changed, keep Congressus in sync.
  const changed =
    (data.name !== undefined && data.name !== existing.name) ||
    (data.price !== undefined && data.price !== existing.price) ||
    (data.vatCategory !== undefined && data.vatCategory !== existing.vatCategory);
  if (!changed) return NextResponse.json({ product });

  try {
    if (product.congressusProductOfferId) {
      await updateCongressusProduct(product.congressusProductOfferId, product.name, product.price / 100, product.vatCategory);
      return NextResponse.json({ product });
    }
    // No Congressus product yet — create it now.
    const { offerId, vatError } = await createCongressusProduct(product.name, product.price / 100, product.vatCategory);
    const updated = await prisma.product.update({
      where: { id },
      data: { congressusProductId: offerId, congressusProductOfferId: offerId },
    });
    return NextResponse.json({
      product: updated,
      ...(vatError ? { warning: `Created in Congressus, but its VAT wasn't set: ${vatError}` } : {}),
    });
  } catch (err) {
    console.error(`Congressus sync of product ${id} failed:`, err);
    return NextResponse.json({ product, warning: `Saved, but Congressus wasn't updated: ${(err as Error).message}` });
  }
}
