"use client";

import { useState } from "react";

// "BTW in Congressus": checks every SSS snack and Stress drink against its
// product in Stress's Congressus and pushes our VAT where it differs
// (/api/admin/congressus/vat). Only on request — it reads all products there.

type Vat = "ZERO" | "LOW" | "STANDARD";
const OURS: Record<Vat, string> = { ZERO: "0%", LOW: "9%", STANDARD: "21%" };

interface Row {
  site: "sss" | "ppp";
  productId: string;
  name: string;
  archived: boolean;
  offerId: number | null;
  ours: Vat;
  congressus: string | null;
  status: "ok" | "differs" | "missing";
}
interface Report {
  categories: { id: number; name: string; percentage: number }[];
  unmapped: Vat[];
  rows: Row[];
  unlinked: { offerId: number; name: string; archived: boolean; vat: string }[];
}

export default function VatCheck() {
  const [report, setReport] = useState<Report | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);

  // keepMessage: after a fix, so its result (and errors) stay visible.
  async function check(keepMessage = false) {
    setBusy(true);
    if (!keepMessage) setMessage(null);
    let res: Response;
    try {
      res = await fetch("/api/admin/congressus/vat", { cache: "no-store" });
    } catch (err) {
      setBusy(false);
      return setMessage(`Check failed: ${(err as Error).message}`);
    }
    const d = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
    setBusy(false);
    if (!res.ok) return setMessage((m) => [m, d.error ?? "Check failed"].filter(Boolean).join("\n"));
    setReport(d);
  }

  async function fix() {
    if (!confirm(`Set the BTW of ${differs.length} product(s) in Congressus to what SSS/PPP has?`)) return;
    setBusy(true);
    let res: Response;
    try {
      res = await fetch("/api/admin/congressus/vat", { method: "POST" });
    } catch (err) {
      setBusy(false);
      return setMessage(`Fix failed: ${(err as Error).message}`);
    }
    const d = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
    setBusy(false);
    setMessage(
      !res.ok
        ? `Fix failed: ${d.error ?? `HTTP ${res.status}`}`
        : `Updated ${d.fixed} product(s) in Congressus.${d.failed ? ` ${d.failed} failed:\n${d.errors.join("\n")}` : ""}`
    );
    await check(true);
  }

  const differs = report?.rows.filter((r) => r.status === "differs") ?? [];
  const missing = report?.rows.filter((r) => r.status === "missing" && !r.archived) ?? [];
  const shown = showAll ? report?.rows ?? [] : [...differs, ...missing];

  return (
    <section className="mb-6 rounded-2xl border border-gray-800 bg-gray-900 p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-semibold">BTW in Congressus</h2>
          <p className="text-gray-500">
            {report
              ? `${report.rows.filter((r) => r.status === "ok").length} match · ${differs.length} differ · ${missing.length} not found in Congressus · categories: ${report.categories.map((c) => `${c.name} ${c.percentage}%`).join(", ") || "none"}`
              : "Changing a product's BTW here also changes it in Congressus. Check that all products match."}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button onClick={() => check()} disabled={busy} className="rounded-lg bg-gray-800 px-3 py-1.5 font-medium hover:bg-gray-700 disabled:opacity-40">
            {busy ? "Working… (can take a minute)" : report ? "Check again" : "Check BTW"}
          </button>
          {differs.length > 0 && (
            <button onClick={fix} disabled={busy} className="rounded-lg bg-amber-600 px-3 py-1.5 font-semibold text-white hover:bg-amber-500 disabled:opacity-40">
              Fix {differs.length} in Congressus
            </button>
          )}
        </div>
      </div>

      {message && <pre className="mt-3 whitespace-pre-wrap rounded-lg bg-gray-800 p-2 text-xs text-gray-200">{message}</pre>}
      {report && report.unmapped.length > 0 && (
        <p className="mt-3 text-amber-300">
          ⚠️ Congressus has no {report.unmapped.map((v) => OURS[v]).join(" / ")} BTW category — products with that BTW can&apos;t be set there.
        </p>
      )}

      {report && (
        <>
          {shown.length > 0 && (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[28rem] text-left">
                <thead className="text-xs text-gray-500">
                  <tr>
                    <th className="py-1 pr-3 font-medium">Product</th>
                    <th className="py-1 pr-3 font-medium">Here</th>
                    <th className="py-1 pr-3 font-medium">Congressus</th>
                    <th className="py-1 font-medium" />
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r) => (
                    <tr key={r.productId} className="border-t border-gray-800">
                      <td className="py-1.5 pr-3">
                        {r.name}
                        <span className="ml-1.5 text-xs text-gray-500">{r.site === "sss" ? "snack" : "drink"}{r.archived ? " · archived" : ""}</span>
                      </td>
                      <td className="py-1.5 pr-3 tabular-nums">{OURS[r.ours]}</td>
                      <td className="py-1.5 pr-3">{r.congressus ?? "—"}</td>
                      <td className={`py-1.5 text-xs ${r.status === "ok" ? "text-green-400" : r.status === "differs" ? "text-amber-300" : "text-gray-500"}`}>
                        {r.status === "ok" ? "✓" : r.status === "differs" ? "differs" : "not in Congressus"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <button onClick={() => setShowAll((s) => !s)} className="mt-2 text-xs text-gray-400 underline hover:text-gray-200">
            {showAll ? "Only show differences" : `Show all ${report.rows.length} products`}
          </button>
          {showAll && report.unlinked.length > 0 && (
            <p className="mt-2 text-xs text-gray-500">
              In the SSS/PPP folders in Congressus but not used here:{" "}
              {report.unlinked.map((u) => `${u.name} (${u.vat}${u.archived ? ", archived" : ""})`).join(", ")}
            </p>
          )}
        </>
      )}
    </section>
  );
}
