import { prisma } from "./prisma";
import {
  congressusConfig,
  CongressusHttpError,
  fetchFolderProducts,
  fetchVatCategories,
  getCongressusProduct,
  putCongressusProduct,
  vatFromCongressus,
  VAT_PERCENT,
  type CongressusProductDetail,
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
  return (await collect()).report;
}

async function collect() {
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

  // The VAT comes from the folder listings when they carry it (a few requests).
  // Reading every product one by one took hundreds of requests per click, which
  // under Congressus's rate limit ran past Railway's timeout (502, 2026-12-09).
  // A product not in those folders, or a listing without `vat_category`, is read
  // with GET /products/{id}. A product Congressus no longer has (404) shows as
  // missing; any other failure stops the check rather than showing a wrong VAT.
  const detail = new Map<number, CongressusProductDetail | null>();
  for (const [list, folderId] of [[sssRemote, cfg.sssFolderId!], [pppRemote, cfg.pppFolderId]] as const) {
    for (const p of list) {
      if ("vat_category" in p) detail.set(p.id, { ...p, folder_id: folderId ?? undefined });
    }
  }
  const offerIds = [...new Set([...sss, ...ppp].map((p) => p.congressusProductOfferId).filter((x): x is number => x != null))];
  for (const id of offerIds.filter((id) => !detail.has(id))) {
    try {
      detail.set(id, await getCongressusProduct("stress", id));
    } catch (err) {
      if (err instanceof CongressusHttpError && err.status === 404) detail.set(id, null);
      else throw err;
    }
  }

  const rows: VatRow[] = [];
  for (const [site, list] of [["sss", sss], ["ppp", ppp]] as const) {
    for (const p of list) {
      const id = p.congressusProductOfferId;
      const r = id != null ? (detail.get(id) ?? undefined) : undefined;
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
  const report = {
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
  return { report, detail };
}

// Push our VAT (with the current name and price) to every product that differs.
// One product at a time: each is a PUT plus a check that the VAT changed, and
// Congressus allows 180 requests a minute.
export async function vatFix() {
  const { report, detail } = await collect();
  const todo = report.rows.filter((r) => r.status === "differs" && r.offerId != null);
  const products = new Map(
    [
      ...(await prisma.product.findMany({ where: { id: { in: todo.filter((r) => r.site === "sss").map((r) => r.productId) } } })),
      ...(await prisma.pppProduct.findMany({ where: { id: { in: todo.filter((r) => r.site === "ppp").map((r) => r.productId) } } })),
    ].map((p) => [p.id, p])
  );
  let fixed = 0;
  const errors: string[] = [];
  for (const r of todo) {
    const p = products.get(r.productId);
    if (!p) continue;
    try {
      await putCongressusProduct(
        "stress",
        r.offerId!,
        { name: p.name, price: p.price / 100, vat: p.vatCategory },
        detail.get(r.offerId!) ?? undefined
      );
      fixed++;
    } catch (err) {
      errors.push(`${r.name}: ${(err as Error).message}`);
    }
  }
  return { fixed, failed: errors.length, errors };
}
