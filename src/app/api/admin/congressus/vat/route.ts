import { NextResponse } from "next/server";
import { requireStressExporter } from "@/lib/auth";
import { congressusConfigured } from "@/lib/congressus";
import { vatFix, vatReport } from "@/lib/vat-sync";

// BTW check against Stress's Congressus (src/lib/vat-sync.ts). SSS admins and
// Stress-side PPP admins.
//   GET  → per product: our VAT vs Congressus
//   POST → push our VAT to every product that differs
async function guard() {
  if (!(await requireStressExporter())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!congressusConfigured("stress")) return NextResponse.json({ error: "No Congressus API key configured for Stress." }, { status: 400 });
  return null;
}

export async function GET() {
  const denied = await guard();
  if (denied) return denied;
  try {
    return NextResponse.json(await vatReport());
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 502 });
  }
}

export async function POST() {
  const denied = await guard();
  if (denied) return denied;
  try {
    const result = await vatFix();
    console.log(`[vat-sync] fixed ${result.fixed}, failed ${result.failed}`);
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 502 });
  }
}
