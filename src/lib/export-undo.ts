import { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import type { AssociationId } from "./associations";
import { congressusConfig } from "./congressus";

// Undo one association's part of the latest automatic month-end export
// (src/lib/monthly-export.ts), e.g. when borrels were still open and got left out.
// Everything that run billed goes back to pending, so the next export (the button,
// or next month's run) bills it again together with what was left out:
//   • Stress   — the orders it marked EXPORTED / left EXPORTING go back to CONFIRMED
//                and lose their Congressus invoice id. The Congressus invoices it
//                created are NOT touched: the result lists their ids, and the
//                treasurer deletes those (concept) invoices in Congressus.
//   • Dimensie — its export sheet is removed (the orders go back to CONFIRMED) and
//                so is the specification to Stress it created, unless already sent.
// The run is recognised by its time window (startedAt … finishedAt): only rows that
// run touched are changed. The run's record stays, with `undoneAt` on the
// association's outcome, so the same month never runs automatically again.

export class UndoError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

type Outcome = { association: string; undoneAt?: string } & Record<string, unknown>;

async function latestRun() {
  const run = await prisma.monthlyExportRun.findFirst({ orderBy: { startedAt: "desc" } });
  if (!run) throw new UndoError("No automatic export has run yet.", 404);
  if (!run.finishedAt) throw new UndoError("The automatic export is still running — try again in a few minutes.", 409);
  return { ...run, finishedAt: run.finishedAt, outcomes: (Array.isArray(run.result) ? run.result : []) as Outcome[] };
}

// What undoing would change, without changing anything.
export async function undoPreview(association: AssociationId) {
  const run = await latestRun();
  const window = { gte: run.startedAt, lte: run.finishedAt };
  const outcome = run.outcomes.find((o) => o.association === association);
  const base = { period: run.period, startedAt: run.startedAt, undoneAt: outcome?.undoneAt ?? null };

  if (congressusConfig(association).billsFromSheet) {
    const batches = await prisma.pppExportBatch.findMany({
      where: { associationId: association, createdAt: window },
      select: { number: true, _count: { select: { orders: true } } },
    });
    const specs = await prisma.associationSettlement.findMany({
      where: { debtorId: association, createdAt: window },
      select: { number: true, status: true },
    });
    return {
      ...base,
      orders: batches.reduce((s, b) => s + b._count.orders, 0),
      sheets: batches.map((b) => b.number),
      specifications: specs.map((s) => ({ number: s.number, sent: s.status === "SENT" })),
      congressusInvoiceIds: [] as number[],
    };
  }

  const where = runOrdersWhere(association, run.startedAt, run.finishedAt);
  const [sss, ppp] = await Promise.all([
    association === "stress"
      ? prisma.saleInvoice.findMany({ where, select: { congressusInvoiceId: true } })
      : Promise.resolve([] as { congressusInvoiceId: number | null }[]),
    prisma.pppInvoice.findMany({ where: { ...where, exportBatchId: null }, select: { congressusInvoiceId: true } }),
  ]);
  const ids = [...new Set([...sss, ...ppp].map((o) => o.congressusInvoiceId).filter((x): x is number => x != null))];
  return {
    ...base,
    orders: sss.length + ppp.length,
    sheets: [] as string[],
    specifications: [] as { number: string; sent: boolean }[],
    congressusInvoiceIds: ids.sort((a, b) => a - b),
  };
}

// The orders the run billed in Congressus (or left "needs check") for this association.
function runOrdersWhere(association: AssociationId, from: Date, to: Date) {
  return {
    member: { associationId: association },
    OR: [
      { status: "EXPORTED" as const, exportedAt: { gte: from, lte: to } },
      { status: "EXPORTING" as const, exportClaimedAt: { gte: from, lte: to } },
    ],
  };
}

export async function undoMonthlyExport(association: AssociationId) {
  const preview = await undoPreview(association);
  if (preview.undoneAt) throw new UndoError(`This part of the ${preview.period} export was already undone.`, 409);
  if (preview.specifications.some((s) => s.sent)) {
    throw new UndoError("The specification to Dimensie from this export was already sent — it can't be undone.", 409);
  }
  const run = await latestRun();
  const window = { gte: run.startedAt, lte: run.finishedAt };
  const back = { status: "CONFIRMED" as const, exportedAt: null, exportClaim: null, exportClaimedAt: null };

  await prisma.$transaction(async (tx) => {
    if (congressusConfig(association).billsFromSheet) {
      // Specification first (it holds some of these orders), then the sheet.
      await tx.associationSettlement.deleteMany({ where: { debtorId: association, createdAt: window, status: "FINAL" } });
      const batches = await tx.pppExportBatch.findMany({ where: { associationId: association, createdAt: window }, select: { id: true } });
      const batchIds = batches.map((b) => b.id);
      await tx.pppInvoice.updateMany({
        where: { exportBatchId: { in: batchIds } },
        data: { ...back, exportBatchId: null },
      });
      await tx.pppExportBatch.deleteMany({ where: { id: { in: batchIds } } });
    } else {
      const where = runOrdersWhere(association, run.startedAt, run.finishedAt);
      const data = { ...back, congressusInvoiceId: null };
      if (association === "stress") await tx.saleInvoice.updateMany({ where, data });
      await tx.pppInvoice.updateMany({ where: { ...where, exportBatchId: null }, data });
    }
    const outcomes = run.outcomes.map((o) =>
      o.association === association ? { ...o, undoneAt: new Date().toISOString() } : o
    );
    await tx.monthlyExportRun.update({
      where: { id: run.id },
      data: { result: outcomes as unknown as Prisma.InputJsonValue },
    });
  });

  return preview;
}
