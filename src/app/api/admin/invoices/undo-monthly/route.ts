import { NextRequest, NextResponse } from "next/server";
import { requirePpp, requireStressExporter } from "@/lib/auth";
import { pickAssociation, type AssociationId } from "@/lib/associations";
import { undoMonthlyExport, undoPreview, UndoError } from "@/lib/export-undo";

// Undo one association's part of the latest automatic month-end export
// (src/lib/export-undo.ts). Same permissions as the export button.
//   GET  ?association=… → what undoing would change
//   POST { association } → undo it
async function allowed(association: AssociationId) {
  if (association === "stress") return (await requireStressExporter()) != null;
  const ppp = await requirePpp();
  return ppp != null && (ppp.scope === null || ppp.scope === association);
}

function fail(err: unknown) {
  if (err instanceof UndoError) return NextResponse.json({ error: err.message }, { status: err.status });
  throw err;
}

export async function GET(req: NextRequest) {
  const association = pickAssociation(req.nextUrl.searchParams.get("association"));
  if (!(await allowed(association))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    return NextResponse.json(await undoPreview(association));
  } catch (err) {
    return fail(err);
  }
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const association = pickAssociation(body?.association);
  if (!(await allowed(association))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const undone = await undoMonthlyExport(association);
    console.log(`[export-undo] ${association} ${undone.period}: ${undone.orders} order(s) back to pending`);
    return NextResponse.json({ ok: true, ...undone });
  } catch (err) {
    return fail(err);
  }
}
