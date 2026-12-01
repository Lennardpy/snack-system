import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requirePpp } from "@/lib/auth";
import { productWhere, categoryWhere } from "@/lib/scope";
import { putCongressusProduct } from "@/lib/congressus";

const VAT = ["ZERO", "LOW", "STANDARD"] as const;
type Vat = (typeof VAT)[number];

// Edit a PPP drink. Body may include name, price, categoryId, vatCategory,
// published, archived, sortOrder.
//
// A Stress drink's name, price and VAT go to its product in Stress's Congressus
// (Dimensie's drinks have no product of their own there; Dimensie's Congressus
// gets them, without VAT, on export — src/lib/export-offers.ts).
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requirePpp();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const current = await prisma.pppProduct.findFirst({ where: { id, ...productWhere(ctx.scope) } });
  if (!current) return NextResponse.json({ error: "Product not found" }, { status: 404 });
  const body = await req.json();

  const data: {
    name?: string;
    price?: number;
    specialPrice?: number | null;
    categoryId?: string;
    vatCategory?: Vat;
    color?: string | null;
    published?: boolean;
    archived?: boolean;
    sortOrder?: number;
  } = {};

  if (body.name !== undefined) {
    const trimmed = String(body.name).trim();
    if (!trimmed) return NextResponse.json({ error: "Name cannot be empty" }, { status: 400 });
    data.name = trimmed;
  }
  if (body.price !== undefined) {
    if (typeof body.price !== "number" || body.price < 0) {
      return NextResponse.json({ error: "price must be a non-negative number of cents" }, { status: 400 });
    }
    data.price = Math.round(body.price);
  }
  if (body.specialPrice !== undefined) {
    data.specialPrice =
      body.specialPrice === null || body.specialPrice === ""
        ? null
        : Math.max(0, Math.round(Number(body.specialPrice)));
  }
  if (body.categoryId !== undefined) {
    // Only a category of the drink's own association.
    const cat = await prisma.pppProductCategory.findFirst({
      where: { id: String(body.categoryId), associationId: current.associationId, ...categoryWhere(ctx.scope) },
    });
    if (!cat) return NextResponse.json({ error: "Category not found" }, { status: 404 });
    data.categoryId = cat.id;
  }
  if (body.color !== undefined) {
    data.color = typeof body.color === "string" && body.color.trim() ? body.color.trim() : null;
  }
  if (body.vatCategory !== undefined) {
    if (!VAT.includes(body.vatCategory)) {
      return NextResponse.json({ error: "Invalid vatCategory" }, { status: 400 });
    }
    data.vatCategory = body.vatCategory;
  }
  // Dimensie doesn't do VAT: its drinks always stay at none.
  if (current.associationId === "dimensie" && data.vatCategory !== undefined) data.vatCategory = "ZERO";
  if (body.published !== undefined) data.published = Boolean(body.published);
  if (body.archived !== undefined) data.archived = Boolean(body.archived);
  if (body.sortOrder !== undefined) data.sortOrder = Number(body.sortOrder);

  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
  }

  let product;
  try {
    product = await prisma.pppProduct.update({ where: { id }, data });
  } catch {
    return NextResponse.json({ error: "Product not found" }, { status: 404 });
  }

  const changed =
    (data.name !== undefined && data.name !== current.name) ||
    (data.price !== undefined && data.price !== current.price) ||
    (data.vatCategory !== undefined && data.vatCategory !== current.vatCategory);
  if (changed && product.associationId === "stress" && product.congressusProductOfferId) {
    try {
      await putCongressusProduct("stress", product.congressusProductOfferId, {
        name: product.name,
        price: product.price / 100,
        vat: product.vatCategory,
      });
    } catch (err) {
      console.error(`Congressus sync of drink ${id} failed:`, err);
      return NextResponse.json({ product, warning: `Saved, but Congressus wasn't updated: ${(err as Error).message}` });
    }
  }
  return NextResponse.json({ product });
}
