import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSss } from "@/lib/auth";
import { createCongressusProduct, type VatCategory } from "@/lib/congressus";

const VAT: VatCategory[] = ["ZERO", "LOW", "STANDARD"];

export async function GET() {
  const admin = await requireSss();
  if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const [products, categories] = await Promise.all([
    prisma.product.findMany({
      include: { category: true },
      orderBy: [{ category: { sortOrder: "asc" } }, { sortOrder: "asc" }],
    }),
    prisma.productCategory.findMany({ orderBy: { sortOrder: "asc" } }),
  ]);

  return NextResponse.json({ products, categories });
}

export async function POST(req: NextRequest) {
  const admin = await requireSss();
  if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { name, price, categoryId, stock, vatCategory } = await req.json();
  // VAT (BTW): snacks are 9 % unless chosen otherwise.
  const vat: VatCategory = VAT.includes(vatCategory) ? vatCategory : "LOW";

  // Create in our DB first
  const product = await prisma.product.create({
    data: { name, price, categoryId, stock: stock ?? null, published: false, vatCategory: vat },
  });

  // Sync to Congressus — create a matching product in the SSS folder
  try {
    const { offerId, vatError } = await createCongressusProduct(name, price / 100, vat);
    const updated = await prisma.product.update({
      where: { id: product.id },
      data: {
        congressusProductId: offerId,      // store offer ID in both fields
        congressusProductOfferId: offerId,
      },
    });
    return NextResponse.json({
      product: updated,
      ...(vatError ? { warning: `Created in Congressus, but its VAT wasn't set: ${vatError}` } : {}),
    });
  } catch (err) {
    // Don't fail the create — product exists locally, Congressus sync can be retried
    console.error("Congressus product sync failed:", err);
    return NextResponse.json({
      product,
      warning: `Product created locally but Congressus sync failed: ${(err as Error).message}`,
    });
  }
}
