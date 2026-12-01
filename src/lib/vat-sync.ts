import { prisma } from "./prisma";
import {
  congressusConfig,
  fetchFolderProducts,
  fetchVatCategories,
  getCongressusProduct,
  putCongressusProduct,
  vatFromCongressus,
  VAT_PERCENT,
  type VatCategory,
} from "./congressus";

// BTW check: compares the VAT of every Stress product in SSS (snacks) and PPP
// (Stress drinks) with its product in Stress's Congressus, and can push ours to
// Congressus where they differ. SSS/PPP is the source of truth. Dimensie doesn't
// do VAT, so it isn't checked.

export type VatRowStatus = "ok" | "differs" | "missing";
export interface VatRow {
  site: "sss" | "ppp";
  productId: string;
  name: string;
  archived: boolean;
  offerId: number | null;
  ours: VatCategory;
  congressus: string | null; // e.g. "VL 9%", "none"
  status: VatRowStatus; // missing = no (findable) product in Congressus
}

export async function vatReport() {
  const cfg = congressusConfig("stress");
  const [categories, sssRemote, pppRemote, sss, ppp] = await Promise.all([
    fetchVatCategories("stress"),
    fetchFolderProducts("stress", cfg.sssFolderId!),
    cfg.pppFolderId != null ? fetchFolderProducts("stress", cfg.pppFolderId) : Promise.resolve([]),
    prisma.product.findMany({
      select: { id: true, name: true, archived: true, vatCategory: true, congressusProductOfferId: true },
      orderBy: { name: "asc" },
    }),
    prisma.pppProduct.findMany({
      where: { associationId: "stress" },
      select: { id: true, name: true, archived: true, vatCategory: true, congressusProductOfferId: true },
      orderBy: { name: "asc" },
    }),
  ]);
  const remote = new Map([...sssRemote, ...pppRemote].map((p) => [p.id, p]));

  // The VAT from each product itself (GET /products/{id}) — the folder listing may
  // not carry it. Five at a time.
  const offerIds = [...sss, ...ppp].map((p) => p.congressusProductOfferId).filter((x): x is number => x != null);
  const detail = new Map<number, Awaited<ReturnType<typeof getCongressusProduct>> | null>();
  for (let i = 0; i < offerIds.length; i += 5) {
    await Promise.all(
      offerIds.slice(i, i + 5).map(async (id) => {
        detail.set(id, await getCongressusProduct("stress", id).catch(() => null));
      })
    );
  }

  const rows: VatRow[] = [];
  for (const [site, list] of [["sss", sss], ["ppp", ppp]] as const) {
    for (const p of list) {
      const id = p.congressusProductOfferId;
      const r = id != null ? (detail.get(id) ?? remote.get(id)) : undefined;
      const pct = r ? (r.vat_category?.percentage ?? r.vat_percentage ?? null) : null;
      rows.push({
        site,
        productId: p.id,
        name: p.name,
        archived: p.archived,
        offerId: p.congressusProductOfferId,
        ours: p.vatCategory,
        congressus: r ? (r.vat_category ? `${r.vat_category.name} ${Number(r.vat_category.percentage)}%` : "none") : null,
        status: !r ? "missing" : vatFromCongressus(pct == null ? null : Number(pct)) === p.vatCategory ? "ok" : "differs",
      });
    }
  }
  const linked = new Set(rows.map((r) => r.offerId));
  return {
    categories: categories.map((c) => ({ id: c.id, name: c.name, percentage: c.percentage })),
    // Our levels with no matching category in Congressus (can't be set there).
    unmapped: (Object.keys(VAT_PERCENT) as VatCategory[]).filter(
      (v) => VAT_PERCENT[v] !== 0 && !categories.some((c) => c.percentage === VAT_PERCENT[v])
    ),
    rows,
    // Products in the SSS/PPP folders in Congressus that no SSS/PPP product uses.
    unlinked: [...remote.values()]
      .filter((p) => !linked.has(p.id))
      .map((p) => ({ offerId: p.id, name: p.name, archived: p.is_archived, vat: p.vat_category ? `${p.vat_category.name} ${Number(p.vat_category.percentage)}%` : "none" })),
  };
}

// Push our VAT (with the current name and price) to every product that differs.
export async function vatFix() {
  const { rows } = await vatReport();
  const todo = rows.filter((r) => r.status === "differs" && r.offerId != null);
  const products = new Map(
    [
      ...(await prisma.product.findMany({ where: { id: { in: todo.filter((r) => r.site === "sss").map((r) => r.productId) } } })),
      ...(await prisma.pppProduct.findMany({ where: { id: { in: todo.filter((r) => r.site === "ppp").map((r) => r.productId) } } })),
    ].map((p) => [p.id, p])
  );
  let fixed = 0;
  const errors: string[] = [];
  // Five at a time (each update is checked afterwards, which can take a few seconds).
  for (let i = 0; i < todo.length; i += 5) {
    await Promise.all(
      todo.slice(i, i + 5).map(async (r) => {
        const p = products.get(r.productId);
        if (!p) return;
        try {
          await putCongressusProduct("stress", r.offerId!, { name: p.name, price: p.price / 100, vat: p.vatCategory });
          fixed++;
        } catch (err) {
          errors.push(`${r.name}: ${(err as Error).message}`);
        }
      })
    );
  }
  return { fixed, failed: errors.length, errors };
}
