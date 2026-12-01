"use client";

import { EXPORT_CONFIRM, DIMENSIE_EXPORT_CONFIRM, exportResultMessage, sheetExportMessage } from "@/lib/export-message";
import { usePppMe } from "@/lib/usePppMe";
import NeedsCheck from "@/components/NeedsCheck";
import { useEffect, useMemo, useState } from "react";

interface Line {
  id: string;
  quantity: number;
  unitCents: number;
  listCents: number | null; // normal price at sale time (null on old orders)
  specialCents: number | null; // borrel special that applied
  bartenderFree: boolean;
  product: { name: string; price: number };
}
interface Invoice {
  id: string;
  status: string;
  totalCents: number;
  confirmedAt: string;
  congressusInvoiceId: number | null;
  memberId: string;
  member: { firstName: string; lastName: string; email: string };
  activity: { name: string };
  lines: Line[];
}

const euro = (c: number) => `€${(c / 100).toFixed(2)}`;

// The line's normal (undiscounted) unit price and why it was discounted, if it was.
function lineDiscount(l: Line): { listCents: number; reason: string | null } {
  const listCents = l.listCents ?? l.product.price;
  if (l.unitCents >= listCents) return { listCents, reason: null };
  if (l.bartenderFree) return { listCents, reason: "bartender free drink" };
  const special = l.specialCents != null;
  const role = l.unitCents < (l.specialCents ?? listCents);
  return {
    listCents,
    reason: special && role ? "special + role discount" : special ? "borrel special" : "role discount",
  };
}

interface LineDraft {
  quantity: number;
  removeDiscount: boolean;
}

export default function PppInvoicesPage() {
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [filter, setFilter] = useState<"CONFIRMED" | "EXPORTED">("CONFIRMED");
  const [exporting, setExporting] = useState(false);
  // Each association bills its own members: Stress via Congressus (one SSS + PPP
  // invoice per Stress member), Dimensie from an Excel sheet (drinks only, no VAT).
  const me = usePppMe();
  const stressSide = me != null && (me.associationId === null || me.associationId === "stress");
  const dimensieSide = me != null && (me.associationId === null || me.associationId === "dimensie");
  const [result, setResult] = useState<string | null>(null);
  const [checkKey, setCheckKey] = useState(0); // refreshes the "needs check" panel
  const [busy, setBusy] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Record<string, LineDraft>>({});

  function load() {
    fetch(`/api/admin/ppp/invoices?status=${filter}`)
      .then((r) => r.json())
      .then((d) => setInvoices(d.invoices ?? []));
  }
  useEffect(load, [filter]); // eslint-disable-line react-hooks/exhaustive-deps

  async function runExport(association: "stress" | "dimensie") {
    if (!confirm(association === "stress" ? EXPORT_CONFIRM : DIMENSIE_EXPORT_CONFIRM)) return;
    setExporting(true);
    setResult(null);
    const res = await fetch("/api/admin/invoices/export", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ association }),
    });
    const data = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
    if (association === "dimensie") {
      setResult(sheetExportMessage(data));
      if (data.sheet) window.location.href = `/api/admin/ppp/exports/${data.sheet.id}/xlsx`;
    } else {
      setResult(exportResultMessage(data));
    }
    setExporting(false);
    setCheckKey((k) => k + 1);
    load();
  }


  async function deleteInvoice(inv: Invoice) {
    if (!confirm(`Delete this order for ${inv.member.firstName} ${inv.member.lastName} (${euro(inv.totalCents)})?`)) return;
    setBusy(true);
    const res = await fetch(`/api/admin/ppp/invoices/${inv.id}`, { method: "DELETE" });
    setBusy(false);
    if (res.ok) setInvoices((prev) => prev.filter((x) => x.id !== inv.id));
    else alert((await res.json()).error ?? "Could not delete.");
  }

  function startEdit(inv: Invoice) {
    setEditId(inv.id);
    setDraft(Object.fromEntries(inv.lines.map((l) => [l.id, { quantity: l.quantity, removeDiscount: false }])));
  }
  const patchLine = (lineId: string, patch: Partial<LineDraft>) =>
    setDraft((d) => ({ ...d, [lineId]: { ...d[lineId], ...patch } }));

  // Unit price a line will have after the draft (list price when its discount is removed).
  const draftUnit = (l: Line) => (draft[l.id]?.removeDiscount ? lineDiscount(l).listCents : l.unitCents);
  const draftTotal = (inv: Invoice) =>
    inv.lines.reduce((s, l) => s + (draft[l.id]?.quantity ?? l.quantity) * draftUnit(l), 0);

  async function saveEdit(inv: Invoice) {
    const lines = inv.lines.map((l) => ({
      id: l.id,
      quantity: draft[l.id]?.quantity ?? l.quantity,
      removeDiscount: draft[l.id]?.removeDiscount ?? false,
    }));
    if (lines.every((l) => l.quantity <= 0) && !confirm("All lines are removed — delete this order?")) return;
    setBusy(true);
    const res = await fetch(`/api/admin/ppp/invoices/${inv.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lines }),
    });
    const d = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return alert(d.error ?? "Could not save changes.");
    setEditId(null);
    setResult(
      d.deleted
        ? `Deleted the order for ${inv.member.firstName} ${inv.member.lastName} (no lines left).`
        : `Updated the order for ${inv.member.firstName} ${inv.member.lastName}: ${euro(inv.totalCents)} → ${euro(d.totalCents)}.`
    );
    load();
  }

  async function clearAll() {
    const label = filter === "EXPORTED" ? "exported" : "pending (confirmed)";
    if (!confirm(`Delete ALL ${invoices.length} ${label} PPP order(s)? Permanent.`)) return;
    setBusy(true);
    const res = await fetch(`/api/admin/ppp/invoices?status=${filter}`, { method: "DELETE" });
    const d = await res.json();
    setBusy(false);
    if (res.ok) {
      setInvoices([]);
      setResult(`Deleted ${d.deleted} ${label} order(s).`);
    } else alert(d.error ?? "Could not clear.");
  }

  // Group orders by activity (borrel) for a clearer overview.
  const byActivity = useMemo(() => {
    const m = new Map<string, { name: string; total: number; invoices: Invoice[] }>();
    for (const inv of invoices) {
      const key = inv.activity.name;
      if (!m.has(key)) m.set(key, { name: key, total: 0, invoices: [] });
      const g = m.get(key)!;
      g.invoices.push(inv);
      g.total += inv.totalCents;
    }
    return [...m.values()];
  }, [invoices]);

  return (
    <div className="p-4 sm:p-6 lg:p-8">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold sm:text-3xl">PPP invoices</h1>
          <p className="text-gray-500">Borrel drink orders · {invoices.length} {filter.toLowerCase()}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {stressSide && (
            <button
              onClick={() => runExport("stress")}
              disabled={exporting}
              className="rounded-xl bg-green-600 px-5 py-2.5 font-semibold transition-colors hover:bg-green-500 disabled:opacity-40"
            >
              {exporting ? "Exporting…" : "Export Stress (SSS + PPP) to Congressus"}
            </button>
          )}
          {dimensieSide && (
            <button
              onClick={() => runExport("dimensie")}
              disabled={exporting}
              className="rounded-xl bg-teal-600 px-5 py-2.5 font-semibold transition-colors hover:bg-teal-500 disabled:opacity-40"
            >
              {exporting ? "Exporting…" : "Export Dimensie (Excel)"}
            </button>
          )}
        </div>
      </div>

      {result && (
        <pre className={`mb-4 whitespace-pre-wrap rounded-lg p-3 text-sm ${result.includes("failed") || result.includes("Errors") ? "bg-red-900/40 text-red-300" : "bg-green-900/40 text-green-300"}`}>
          {result}
        </pre>
      )}

      {stressSide && <UndoMonthly association="stress" refreshKey={checkKey} onDone={(m) => { setResult(m); setCheckKey((k) => k + 1); load(); }} />}
      {dimensieSide && <UndoMonthly association="dimensie" refreshKey={checkKey} onDone={(m) => { setResult(m); setCheckKey((k) => k + 1); load(); }} />}
      <NeedsCheck refreshKey={checkKey} onResolved={load} />
      {dimensieSide && <SheetExports refreshKey={checkKey} />}

      <div className="mb-6 flex flex-wrap items-center gap-2">
        {(["CONFIRMED", "EXPORTED"] as const).map((s) => (
          <button
            key={s}
            onClick={() => setFilter(s)}
            className={`rounded-full px-4 py-1.5 text-sm font-medium ${filter === s ? "bg-white text-gray-900" : "bg-gray-800 text-gray-300 hover:bg-gray-700"}`}
          >
            {s === "CONFIRMED" ? "Pending export" : "Exported"}
          </button>
        ))}
        {invoices.length > 0 && (
          <button
            onClick={clearAll}
            disabled={busy}
            className="ml-auto rounded-lg border border-red-900 bg-red-900/30 px-4 py-1.5 text-sm font-medium text-red-300 transition-colors hover:bg-red-600 hover:text-white disabled:opacity-40"
          >
            Clear all {filter === "EXPORTED" ? "exported" : "pending"} (test data)
          </button>
        )}
      </div>

      {invoices.length === 0 ? (
        <p className="text-gray-500">No {filter.toLowerCase()} PPP orders.</p>
      ) : (
        <div className="space-y-6">
          {byActivity.map((group) => (
            <section key={group.name}>
              <div className="mb-2 flex items-baseline justify-between">
                <h2 className="text-lg font-semibold">{group.name}</h2>
                <span className="text-sm text-gray-500">
                  {group.invoices.length} order{group.invoices.length === 1 ? "" : "s"} · {euro(group.total)}
                </span>
              </div>
              <div className="space-y-2">
                {group.invoices.map((inv) => (
                  <div key={inv.id} className="rounded-2xl border border-gray-800 bg-gray-900 p-4">
                    <div className="flex items-start justify-between gap-4">
                      <div className="min-w-0">
                        <a href={`/ppp/admin/members/${inv.memberId}`} className="font-semibold hover:text-blue-400 hover:underline">
                          {inv.member.firstName} {inv.member.lastName}
                        </a>
                        <p className="truncate text-sm text-gray-400">{inv.member.email}</p>
                        <p className="mt-1 text-xs text-gray-500">
                          {inv.confirmedAt ? new Date(inv.confirmedAt).toLocaleString() : "—"}
                          {inv.congressusInvoiceId && ` · Congressus #${inv.congressusInvoiceId}`}
                        </p>
                      </div>
                      <p className="flex-shrink-0 text-2xl font-bold tabular-nums">{euro(inv.totalCents)}</p>
                    </div>
                    {editId === inv.id ? (
                      <div className="mt-4 space-y-2 border-t border-gray-800 pt-4">
                        {inv.lines.map((l) => {
                          const d = draft[l.id] ?? { quantity: l.quantity, removeDiscount: false };
                          const { listCents, reason } = lineDiscount(l);
                          const unit = draftUnit(l);
                          return (
                            <div key={l.id} className={`flex flex-wrap items-center gap-3 ${d.quantity === 0 ? "opacity-40" : ""}`}>
                              <span className="min-w-0 flex-1">
                                <span className="block truncate">{l.product.name}</span>
                                {reason && (
                                  <span className={`text-xs ${d.removeDiscount ? "text-gray-500 line-through" : "text-amber-400"}`}>
                                    {reason}
                                  </span>
                                )}
                              </span>
                              <span className="text-sm text-gray-500">
                                {unit < listCents && <span className="mr-1 line-through">{euro(listCents)}</span>}
                                {euro(unit)} each
                              </span>
                              {reason && (
                                <button
                                  onClick={() => patchLine(l.id, { removeDiscount: !d.removeDiscount })}
                                  className={`rounded-lg px-2.5 py-1.5 text-xs font-medium ${
                                    d.removeDiscount
                                      ? "bg-amber-600 text-white hover:bg-amber-500"
                                      : "bg-gray-800 text-gray-300 hover:bg-gray-700"
                                  }`}
                                  title="Charge this line at the drink's normal list price"
                                >
                                  {d.removeDiscount ? "↶ Keep discount" : "Remove discount"}
                                </button>
                              )}
                              <div className="flex items-center gap-1">
                                <button
                                  onClick={() => patchLine(l.id, { quantity: Math.max(0, d.quantity - 1) })}
                                  className="flex h-9 w-9 items-center justify-center rounded-lg bg-gray-800 text-xl hover:bg-red-600"
                                >
                                  −
                                </button>
                                <span className="w-8 text-center font-bold tabular-nums">{d.quantity}</span>
                                <button
                                  onClick={() => patchLine(l.id, { quantity: d.quantity + 1 })}
                                  className="flex h-9 w-9 items-center justify-center rounded-lg bg-gray-800 text-xl hover:bg-green-600"
                                >
                                  +
                                </button>
                              </div>
                              <span className="w-20 text-right font-medium tabular-nums">{euro(d.quantity * unit)}</span>
                            </div>
                          );
                        })}
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                          <span className="text-sm text-gray-400">
                            New total <b className="text-white tabular-nums">{euro(draftTotal(inv))}</b>
                            {draftTotal(inv) !== inv.totalCents && (
                              <span className="ml-1 text-gray-500">(was {euro(inv.totalCents)})</span>
                            )}
                          </span>
                          <div className="flex gap-2">
                            <button onClick={() => setEditId(null)} className="rounded-lg px-4 py-2 text-sm text-gray-400 hover:text-white">
                              Cancel
                            </button>
                            <button
                              onClick={() => saveEdit(inv)}
                              disabled={busy}
                              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold hover:bg-blue-500 disabled:opacity-40"
                            >
                              Save changes
                            </button>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="mt-3 flex items-center justify-between gap-4">
                        <p className="min-w-0 truncate text-sm text-gray-400">
                          {inv.lines.map((l) => `${l.quantity}× ${l.product.name}`).join(", ")}
                        </p>
                        {inv.status === "CONFIRMED" && (
                          <div className="flex flex-shrink-0 gap-2">
                            <button
                              onClick={() => startEdit(inv)}
                              className="rounded-lg bg-gray-800 px-3 py-1.5 text-sm font-medium text-gray-200 hover:bg-gray-700"
                            >
                              Edit
                            </button>
                            <button
                              onClick={() => deleteInvoice(inv)}
                              disabled={busy}
                              className="rounded-lg bg-gray-800 px-3 py-1.5 text-sm font-medium text-red-300 hover:bg-red-600 hover:text-white disabled:opacity-40"
                            >
                              Delete
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

interface SheetExport {
  id: string;
  number: string;
  period: string;
  members: number;
  totalCents: number;
  createdAt: string;
  withoutIban: number;
}

// Dimensie's earlier exports, to download their sheet again.
function SheetExports({ refreshKey }: { refreshKey: number }) {
  const [rows, setRows] = useState<SheetExport[] | null>(null);
  useEffect(() => {
    fetch("/api/admin/ppp/exports")
      .then((r) => (r.ok ? r.json() : { exports: [] }))
      .then((d) => setRows(d.exports));
  }, [refreshKey]);
  if (!rows || rows.length === 0) return null;
  return (
    <details className="mb-6 rounded-xl border border-gray-800 bg-gray-900 px-4 py-3">
      <summary className="cursor-pointer font-semibold">Dimensie exports ({rows.length})</summary>
      <ul className="mt-3 space-y-2">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 text-sm">
            <span>
              <b>{r.number}</b> · {r.period} · {r.members} member(s) · {euro(r.totalCents)}
              <span className="text-gray-500"> · {new Date(r.createdAt).toLocaleDateString("en-GB")}</span>
              {r.withoutIban > 0 && <span className="ml-2 text-amber-400">⚠ {r.withoutIban} without IBAN</span>}
            </span>
            <a href={`/api/admin/ppp/exports/${r.id}/xlsx`} className="rounded-lg bg-gray-800 px-3 py-1.5 text-gray-200 hover:bg-gray-700">
              ⬇ Excel
            </a>
          </li>
        ))}
      </ul>
    </details>
  );
}

interface UndoInfo {
  period: string;
  startedAt: string;
  undoneAt: string | null;
  orders: number;
  sheets: string[];
  specifications: { number: string; sent: boolean }[];
  congressusInvoiceIds: number[];
}

const ASSOC_NAME = { stress: "Stress", dimensie: "Dimensie" } as const;

// Undo the latest automatic month-end export for one association (e.g. when borrels
// were still open): its orders go back to pending, to be billed by the next export.
function UndoMonthly({
  association,
  refreshKey,
  onDone,
}: {
  association: "stress" | "dimensie";
  refreshKey: number;
  onDone: (message: string) => void;
}) {
  const [info, setInfo] = useState<UndoInfo | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    fetch(`/api/admin/invoices/undo-monthly?association=${association}`)
      .then((r) => (r.ok ? r.json() : null))
      .then(setInfo)
      .catch(() => setInfo(null));
  }, [association, refreshKey]);

  // Only shown for a couple of weeks after the run.
  const recent = info != null && Date.parse(info.startedAt) > Date.now() - 14 * 24 * 3600 * 1000; // eslint-disable-line react-hooks/purity
  if (!info || !recent || info.undoneAt || info.orders === 0) return null;
  const name = ASSOC_NAME[association];
  const ids = info.congressusInvoiceIds;
  const [y, m] = info.period.split("-").map(Number);
  const month = new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString("en-GB", { month: "long", year: "numeric" });

  async function undo() {
    const what =
      association === "stress"
        ? `${info!.orders} order(s) go back to pending. The ${ids.length} invoice(s) it created in Congressus are NOT deleted — delete those yourself.`
        : `${info!.orders} order(s) go back to pending; sheet ${info!.sheets.join(", ")}${info!.specifications.length ? ` and specification ${info!.specifications.map((s) => s.number).join(", ")}` : ""} are removed.`;
    if (!confirm(`Undo the automatic ${name} export of ${month}?\n\n${what}`)) return;
    setBusy(true);
    const res = await fetch("/api/admin/invoices/undo-monthly", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ association }),
    });
    const d = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
    setBusy(false);
    if (!res.ok) return alert(d.error ?? "Could not undo.");
    onDone(
      `Undid the automatic ${name} export of ${month}: ${d.orders} order(s) are pending again.` +
        (d.congressusInvoiceIds?.length ? `\nDelete these Congressus invoices: ${d.congressusInvoiceIds.map((i: number) => `#${i}`).join(", ")}` : "")
    );
  }

  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-700/50 bg-amber-950/30 p-4 text-sm">
      <div>
        <p className="font-semibold text-amber-200">
          Automatic {name} export · {month} · {info.orders} order(s)
        </p>
        <p className="text-amber-100/70">
          {association === "stress"
            ? `Created ${ids.length} Congressus invoice(s)${ids.length ? `: ${ids.map((i) => `#${i}`).join(", ")}` : ""}.`
            : `Sheet ${info.sheets.join(", ")}${info.specifications.length ? ` · specification ${info.specifications.map((s) => s.number).join(", ")}` : ""}.`}{" "}
          Undo puts these orders back to pending so the next export bills them again.
        </p>
      </div>
      <button
        onClick={undo}
        disabled={busy || info.specifications.some((s) => s.sent)}
        className="rounded-lg bg-amber-600 px-4 py-2 font-semibold text-white hover:bg-amber-500 disabled:opacity-40"
      >
        {busy ? "Undoing…" : "Undo this export"}
      </button>
    </div>
  );
}
