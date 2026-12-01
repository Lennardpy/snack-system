"use client";

import { useEffect, useState } from "react";
import AssociationOverview from "@/components/AssociationOverview";
import { usePppMe } from "@/lib/usePppMe";

interface Borrel { id: string; name: string; revenueCents: number; drinks: number; orders: number }
interface Drinker { id: string; name: string; drinks: number; revenueCents: number }
interface Drink { name: string; quantity: number; revenueCents: number }
interface Stats {
  range: string;
  lastExportAt: string | null;
  revenueCents: number;
  drinksSold: number;
  orderCount: number;
  borrelCount: number;
  activeDrinkers: number;
  avgOrderCents: number;
  bartenderCostCents: number;
  bartenderDrinks: number;
  cogsInclCents: number;
  abProfitCents?: number;
  pl: { activityCount: number; pppIncomeCents: number; externalIncomeCents?: number; cogsInclCents: number };
  roleCosts: { name: string; costCents: number; drinks: number }[];
  topBorrels: Borrel[];
  topDrinkers: Drinker[];
  topDrinks: Drink[];
}

const RANGES = [
  { key: "since_export", label: "Since export" },
  { key: "30d", label: "30 days" },
  { key: "90d", label: "90 days" },
  { key: "365d", label: "1 year" },
  { key: "all", label: "All time" },
];

const euro = (c: number) => `€${(c / 100).toFixed(2)}`;
const fmtDate = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

export default function PppDashboardPage() {
  const [range, setRange] = useState("90d");
  const [stats, setStats] = useState<Stats | null>(null);
  const [loading, setLoading] = useState(true);
  // Dimensie doesn't use SumUp or external cards: those parts are Stress's.
  const me = usePppMe();
  const stressSide = me != null && me.associationId !== "dimensie";
  // SumUp card income for the range — loaded separately (external call).
  const [sumup, setSumup] = useState<
    { state: "loading" | "unavailable" } | { state: "ok"; revenueCents: number; live: number; missing: number }
  >({ state: "loading" });

  useEffect(() => {
    setLoading(true);
    fetch(`/api/admin/ppp/stats?range=${range}`)
      .then((r) => r.json())
      .then(setStats)
      .finally(() => setLoading(false));
    setSumup({ state: "loading" });
    fetch(`/api/admin/ppp/stats/sumup?range=${range}`)
      .then((r) => (r.ok ? r.json() : { available: false }))
      .then((d) =>
        setSumup(
          d.available
            ? { state: "ok", revenueCents: d.revenueCents, live: d.live ?? 0, missing: d.missing ?? 0 }
            : { state: "unavailable" }
        )
      )
      .catch(() => setSumup({ state: "unavailable" }));
  }, [range]);

  const plCount = stats?.pl.activityCount ?? 0;
  const pppIncomeCents = stats?.pl.pppIncomeCents ?? 0;
  const externalIncomeCents = stats?.pl.externalIncomeCents ?? 0;
  const cardIncomeCents = stressSide && sumup.state === "ok" ? sumup.revenueCents : 0;
  const cogsCents = stats?.pl.cogsInclCents ?? 0;
  const netPlCents = pppIncomeCents + externalIncomeCents + cardIncomeCents - cogsCents;

  const maxBorrel = Math.max(1, ...(stats?.topBorrels.map((b) => b.revenueCents) ?? [1]));
  const maxDrinker = Math.max(1, ...(stats?.topDrinkers.map((d) => d.drinks) ?? [1]));
  const maxDrink = Math.max(1, ...(stats?.topDrinks.map((d) => d.quantity) ?? [1]));
  const maxRoleCost = Math.max(1, ...(stats?.roleCosts.map((r) => r.costCents) ?? [1]));

  return (
    <div className="p-4 sm:p-6 lg:p-8">
      <AssociationOverview />

      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold sm:text-3xl">PPP dashboard</h1>
          {range === "since_export" ? (
            <p className="text-amber-400/90">
              Unbilled bar orders — money still to come.{" "}
              {stats?.lastExportAt
                ? `Since last export on ${fmtDate(stats.lastExportAt)}.`
                : "No export yet — all confirmed orders."}
            </p>
          ) : (
            <p className="text-gray-500">Bar overview — borrels, drinkers & financials</p>
          )}
        </div>
        <div className="flex rounded-xl bg-gray-800 p-1">
          {RANGES.map((r) => (
            <button
              key={r.key}
              onClick={() => setRange(r.key)}
              className={`rounded-lg px-4 py-1.5 text-sm font-medium transition-colors ${
                range === r.key ? "bg-amber-600 text-white" : "text-gray-300 hover:text-white"
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      {/* Profit / loss — income (PPP + SumUp) minus cost of goods */}
      <section className="mb-6 rounded-2xl border border-gray-800 bg-gray-900 p-6">
        <h2 className="text-lg font-semibold">Profit / loss</h2>
        <p className="mb-4 text-sm text-gray-500">
          {stats
            ? plCount === 0
              ? "No borrels with cost of goods uploaded in this period — upload usage on a borrel's Details page."
              : `Only the ${plCount} borrel${plCount === 1 ? "" : "s"} with cost of goods uploaded — member and SumUp income from those borrels vs. their costs.`
            : "\u00a0"}
          {sumup.state === "ok" && sumup.missing > 0 && (
            <span className="text-amber-400"> SumUp unavailable for {sumup.missing} borrel(s).</span>
          )}
        </p>
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          <Kpi
            label="Income — PPP (member)"
            value={stats ? euro(pppIncomeCents + externalIncomeCents) : "—"}
            sub={externalIncomeCents > 0 ? `incl. ${euro(externalIncomeCents)} external cards (internal prices)` : undefined}
          />
          {stressSide && (
            <Kpi
              label="Income — SumUp (card)"
              value={sumup.state === "ok" ? euro(sumup.revenueCents) : sumup.state === "loading" ? "…" : "n/a"}
              sub={sumup.state === "ok" && sumup.live > 0 ? `${sumup.live} live (today) · rest saved` : undefined}
            />
          )}
          <Kpi label="Cost of goods" value={stats ? `− ${euro(cogsCents)}` : "—"} />
          <Kpi
            label="Net profit / loss"
            value={stats ? `${netPlCents < 0 ? "−" : ""}${euro(Math.abs(netPlCents))}` : "—"}
            accent={netPlCents >= 0 ? "green" : "red"}
          />
        </div>
      </section>

      {/* AB profit — the markup on external cards, deliberately outside the P/L */}
      {stressSide && (
        <section className="mb-6 grid grid-cols-2 gap-4 md:grid-cols-4">
          <Kpi
            label="AB Profit (via PPP)"
            value={stats ? euro(stats.abProfitCents ?? 0) : "—"}
            accent={(stats?.abProfitCents ?? 0) > 0 ? "green" : undefined}
            sub="External-card markup above internal prices · not in the P/L"
          />
        </section>
      )}

      {/* Financials KPIs */}
      <div className="mb-8 grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-7">
        <Kpi label="Revenue" value={stats ? euro(stats.revenueCents) : "—"} accent />
        <Kpi label="Drinks sold" value={stats ? String(stats.drinksSold) : "—"} />
        <Kpi label="Orders" value={stats ? String(stats.orderCount) : "—"} />
        <Kpi label="Borrels" value={stats ? String(stats.borrelCount) : "—"} />
        <Kpi label="Drinkers" value={stats ? String(stats.activeDrinkers) : "—"} />
        <Kpi label="Avg. order" value={stats ? euro(stats.avgOrderCents) : "—"} />
        <Kpi
          label="Bartender drinks"
          value={stats ? euro(stats.bartenderCostCents) : "—"}
          sub={stats ? `${stats.bartenderDrinks} free · assoc. cost` : undefined}
        />
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        {/* Top borrels */}
        <Section title="Top borrels (by revenue)">
          {!stats || stats.topBorrels.length === 0 ? (
            <Empty />
          ) : (
            <ul className="space-y-3">
              {stats.topBorrels.map((b, i) => (
                <Bar
                  key={b.id}
                  rank={i + 1}
                  name={b.name}
                  right={`${b.drinks} drinks · ${euro(b.revenueCents)}`}
                  pct={(b.revenueCents / maxBorrel) * 100}
                  color="bg-amber-500"
                />
              ))}
            </ul>
          )}
        </Section>

        {/* Top drinkers */}
        <Section title="Top drinkers (by drinks)">
          {!stats || stats.topDrinkers.length === 0 ? (
            <Empty />
          ) : (
            <ul className="space-y-3">
              {stats.topDrinkers.map((d, i) => (
                <Bar
                  key={d.id}
                  rank={i + 1}
                  name={d.name}
                  href={`/ppp/admin/members/${d.id}`}
                  right={`${d.drinks} drink${d.drinks === 1 ? "" : "s"} · ${euro(d.revenueCents)}`}
                  pct={(d.drinks / maxDrinker) * 100}
                  color="bg-blue-500"
                />
              ))}
            </ul>
          )}
        </Section>

        {/* Top drinks */}
        <Section title="Most popular drinks">
          {!stats || stats.topDrinks.length === 0 ? (
            <Empty />
          ) : (
            <ul className="space-y-3">
              {stats.topDrinks.map((d, i) => (
                <Bar
                  key={d.name}
                  rank={i + 1}
                  name={d.name}
                  right={`${d.quantity}× · ${euro(d.revenueCents)}`}
                  pct={(d.quantity / maxDrink) * 100}
                  color="bg-green-500"
                />
              ))}
            </ul>
          )}
        </Section>

        {/* Free / discounted drinks by role — the association's cost per role */}
        <Section title="Free drinks by role (association cost)">
          {!stats || stats.roleCosts.length === 0 ? (
            <Empty />
          ) : (
            <ul className="space-y-3">
              {stats.roleCosts.map((r, i) => (
                <Bar
                  key={r.name}
                  rank={i + 1}
                  name={r.name}
                  right={`${r.drinks} drink${r.drinks === 1 ? "" : "s"} · ${euro(r.costCents)}`}
                  pct={(r.costCents / maxRoleCost) * 100}
                  color="bg-red-500"
                />
              ))}
            </ul>
          )}
        </Section>
      </div>

      {loading && <p className="mt-6 text-sm text-gray-600">Loading…</p>}
    </div>
  );
}

function Kpi({ label, value, accent, sub }: { label: string; value: string; accent?: boolean | "green" | "red"; sub?: string }) {
  const border =
    accent === "red"
      ? "border-red-700/50 bg-red-900/20"
      : accent // true or "green"
      ? "border-green-700/50 bg-green-900/20"
      : "border-gray-800 bg-gray-900";
  return (
    <div className={`rounded-2xl border p-5 ${border}`}>
      <p className="mb-1 text-sm text-gray-400">{label}</p>
      <p className="text-2xl font-bold sm:text-3xl tabular-nums">{value}</p>
      {sub && <p className="mt-1 text-xs text-gray-500">{sub}</p>}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-gray-800 bg-gray-900 p-6">
      <h2 className="mb-5 text-lg font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Empty() {
  return <p className="text-gray-500">No bar sales in this period.</p>;
}

function Bar({
  rank,
  name,
  href,
  right,
  pct,
  color,
}: {
  rank: number;
  name: string;
  href?: string;
  right: string;
  pct: number;
  color: string;
}) {
  return (
    <li className="flex items-center gap-3">
      <span className="w-5 text-right text-sm font-bold text-gray-500">{rank}</span>
      <div className="min-w-0 flex-1">
        <div className="mb-1 flex justify-between gap-2">
          {href ? (
            <a href={href} className="truncate font-medium hover:text-blue-400 hover:underline">
              {name}
            </a>
          ) : (
            <span className="truncate font-medium">{name}</span>
          )}
          <span className="flex-shrink-0 text-sm text-gray-400">{right}</span>
        </div>
        <div className="h-2 overflow-hidden rounded-full bg-gray-800">
          <div className={`h-full rounded-full ${color}`} style={{ width: `${pct}%` }} />
        </div>
      </div>
    </li>
  );
}
