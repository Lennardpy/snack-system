"use client";

import { useCallback, useEffect, useState } from "react";
import { PRICE_LEVELS, type PriceLevel } from "@/lib/price-level";
import { formatMilestones, parseMilestones, type Milestone } from "@/lib/charity-milestones";

// Price level + charity mode for this borrel. The price level scales what members
// pay (role discounts off above Internal and in charity mode). Charity mode counts what's paid above
// the internal price as a donation, plus "Donation" products and the SumUp card
// markup. The public screen is at /charity.

interface Settings {
  associationId: string;
  priceLevel: PriceLevel;
  charityActive: boolean;
  charityName: string | null;
  charityGoalCents: number | null;
  charityLogoAt: string | null;
  charityEventLogoAt: string | null;
  charityExtraLogoAt: string | null;
  charityTheme: string | null;
  charityMilestones: Milestone[];
}
interface Totals {
  totalCents: number;
  membersCents: number;
  donationProductCents: number;
  donationProductCount: number;
  manualCents: number;
  cardCents: number;
  cardMarkupCents: number;
  cardDonationCents: number;
  cardAvailable: boolean;
  cardUnmatched: string[];
}

const euro = (c: number) => `€${(c / 100).toFixed(2)}`;
type LogoKind = "charity" | "event" | "extra";
const LOGO_SLOTS: { kind: LogoKind; label: string }[] = [
  { kind: "event", label: "Event logo (e.g. Top 2000):" },
  { kind: "extra", label: "Second event logo (e.g. Serious Request):" },
  { kind: "charity", label: "Charity logo:" },
];
const THEMES: { value: string | null; label: string }[] = [
  { value: null, label: "Dark" },
  { value: "top2000", label: "Top 2000 & Christmas" },
];
const euroShort = (c: number) => (c % 100 === 0 ? `€${c / 100}` : euro(c));

// Phone photos are several MB (and iPhones may hand over HEIC): shrink in the
// browser to at most 1200 px as PNG (keeps transparency) or, if that's still
// big, JPEG — well under the server's 1 MB limit.
// Before uploading: cut off empty white or transparent borders (many logos come
// with wide margins, which make them tiny on the screen), and make big images
// smaller so they stay under the 1 MB limit.
async function shrinkImage(file: File): Promise<Blob> {
  const MAX = 1200;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return file; // can't decode here: let the server judge it
  }
  const src = document.createElement("canvas");
  src.width = bitmap.width;
  src.height = bitmap.height;
  const sctx = src.getContext("2d", { willReadFrequently: true })!;
  sctx.drawImage(bitmap, 0, 0);
  const { data, width, height } = sctx.getImageData(0, 0, src.width, src.height);
  // The box around every pixel that isn't (nearly) white or transparent.
  let top = height, left = width, right = -1, bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const blank = data[i + 3] < 16 || (data[i] > 240 && data[i + 1] > 240 && data[i + 2] > 240);
      if (blank) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  if (right < 0) {
    left = 0; top = 0; right = width - 1; bottom = height - 1; // all blank: keep as is
  }
  const pad = Math.round(Math.max(right - left, bottom - top) * 0.03);
  left = Math.max(0, left - pad);
  top = Math.max(0, top - pad);
  const w = Math.min(width, right + pad + 1) - left;
  const h = Math.min(height, bottom + pad + 1) - top;
  const scale = Math.min(1, MAX / Math.max(w, h));
  const trimmed = w < width || h < height;
  if (!trimmed && scale === 1 && file.size <= 900_000 && /^image\/(png|jpeg|webp)$/.test(file.type)) return file;
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  canvas.getContext("2d")!.drawImage(src, left, top, w, h, 0, 0, canvas.width, canvas.height);
  const toBlob = (type: string, q?: number) => new Promise<Blob | null>((r) => canvas.toBlob(r, type, q));
  const png = await toBlob("image/png");
  if (png && png.size <= 900_000) return png;
  return (await toBlob("image/jpeg", 0.85)) ?? file;
}

export default function Charity({ activityId }: { activityId: string }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [totals, setTotals] = useState<Totals | null>(null);
  const [donationProduct, setDonationProduct] = useState<{ published: boolean } | null>(null);
  const [form, setForm] = useState({ name: "", goal: "", milestones: "" });
  const [logoMessage, setLogoMessage] = useState<{ kind: LogoKind; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [open, setOpen] = useState(false);

  const load = useCallback(
    async (resetForm = false) => {
      const res = await fetch(`/api/admin/ppp/activities/${activityId}/charity`);
      if (!res.ok) return;
      const d = await res.json();
      setSettings(d.settings);
      setTotals(d.totals);
      setDonationProduct(d.donationProduct);
      if (resetForm) {
        setForm({
          name: d.settings.charityName ?? "",
          goal: d.settings.charityGoalCents ? String(d.settings.charityGoalCents / 100) : "",
          milestones: formatMilestones(d.settings.charityMilestones ?? []),
        });
        if (d.settings.charityActive || d.settings.priceLevel !== "INTERNAL") setOpen(true);
      }
    },
    [activityId]
  );
  useEffect(() => {
    load(true);
  }, [load]);
  // Live totals while charity mode is on.
  useEffect(() => {
    if (!settings?.charityActive) return;
    const t = setInterval(() => load(), 30_000);
    return () => clearInterval(t);
  }, [settings?.charityActive, load]);

  async function patch(body: Record<string, unknown>) {
    setBusy(true);
    setMessage("");
    const res = await fetch(`/api/admin/ppp/activities/${activityId}/charity`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => null);
    const d = res ? await res.json().catch(() => ({})) : {};
    if (!res?.ok) setMessage(d.error ?? "Saving failed");
    else if (d.warning) setMessage(d.warning);
    await load();
    setBusy(false);
  }

  const logoPath = (kind: LogoKind) => `/api/admin/ppp/activities/${activityId}/charity/logo${kind === "charity" ? "" : `?kind=${kind}`}`;

  async function uploadLogo(kind: LogoKind, file: File) {
    setBusy(true);
    setLogoMessage({ kind, text: "Uploading…" });
    const body = new FormData();
    body.append("logo", await shrinkImage(file), file.name);
    const res = await fetch(logoPath(kind), { method: "POST", body }).catch(() => null);
    const d = res ? await res.json().catch(() => ({})) : {};
    setLogoMessage(res?.ok ? null : { kind, text: d.error ?? "Upload failed — check your connection and try again" });
    await load();
    setBusy(false);
  }

  async function removeLogo(kind: LogoKind) {
    if (!confirm("Remove this logo from the charity screen?")) return;
    setBusy(true);
    await fetch(logoPath(kind), { method: "DELETE" }).catch(() => null);
    await load();
    setBusy(false);
  }

  const parsed = parseMilestones(form.milestones);
  const details = () => ({
    charityName: form.name,
    charityGoalCents: form.goal.trim() ? Math.round(Number(form.goal.replace(",", ".")) * 100) : null,
    charityMilestones: parsed.milestones,
  });

  if (!settings) return null;
  const on = settings.charityActive;
  const level = PRICE_LEVELS.find((l) => l.value === settings.priceLevel);

  return (
    <section
      className={`mb-6 max-w-5xl rounded-2xl border p-6 ${on ? "border-pink-700/60 bg-pink-950/20" : "border-gray-800 bg-gray-900"}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex cursor-pointer items-center gap-2 text-lg font-semibold" onClick={() => setOpen((o) => !o)}>
          Price level &amp; charity
          <span className="text-sm font-normal text-gray-500">{open ? "▴ hide" : "▾ show"}</span>
          <span className="rounded-full bg-sky-500/20 px-2.5 py-0.5 text-xs font-medium text-sky-300">{level?.label}</span>
          {on && (
            <span className="rounded-full bg-pink-500/20 px-2.5 py-0.5 text-xs font-semibold tabular-nums text-pink-300">
              ♥ {euro(totals?.totalCents ?? 0)} raised
            </span>
          )}
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <a href="/charity" target="_blank" className="rounded-lg bg-gray-800 px-3 py-2 text-sm text-gray-200 hover:bg-gray-700">
            Open screen ↗
          </a>
          {on ? (
            <button
              onClick={() => confirm("Stop charity mode? Orders from now on no longer count as donations.") && patch({ charityActive: false })}
              disabled={busy}
              className="rounded-lg bg-gray-800 px-4 py-2 text-sm font-semibold text-gray-200 hover:bg-gray-700 disabled:opacity-40"
            >
              ■ Stop charity
            </button>
          ) : (
            <button
              onClick={() =>
                patch({
                  ...details(),
                  charityActive: true,
                  // A charity borrel charges external prices unless another level is set.
                  ...(settings.priceLevel === "INTERNAL" ? { priceLevel: "EXTERNAL" } : {}),
                  createDonationProduct: true,
                })
              }
              disabled={busy}
              className="rounded-lg bg-pink-600 px-4 py-2 text-sm font-semibold text-white hover:bg-pink-500 disabled:opacity-40"
            >
              ♥ Start charity
            </button>
          )}
        </div>
      </div>

      {open && (
        <>
          <p className="mb-4 mt-1 text-sm text-gray-500">
            Members pay every drink (and special) × the price level. Above Internal, and always in charity mode, role
            discounts (Board, PilsCie, …) don&apos;t apply — everyone pays the level price. Wall Street drinks and the €1 <b>Donation</b> product keep
            their own price; external cards keep their own tab level. In charity mode what members pay above the
            internal price is donated, plus every Donation sold, plus card payments in SumUp: items named
            &quot;Donation&quot; and what card payers paid above the internal price (matched by drink name — set the
            charity prices in the SumUp app too). Show{" "}
            <a href="/charity" target="_blank" className="text-pink-400 hover:underline">ppp.51vo.nl/charity</a> on a screen.
          </p>

          <div className="mb-4 flex flex-wrap items-center gap-2">
            <span className="text-sm text-gray-400">Price level for members:</span>
            {PRICE_LEVELS.map((l) => (
              <button
                key={l.value}
                onClick={() =>
                  l.value !== settings.priceLevel &&
                  confirm(`Charge members ${l.label} prices at this borrel from now on?`) &&
                  patch({ priceLevel: l.value })
                }
                disabled={busy}
                className={`rounded-lg px-3 py-1.5 text-sm font-medium ${
                  l.value === settings.priceLevel ? "bg-sky-600 text-white" : "bg-gray-800 text-gray-300 hover:bg-gray-700"
                }`}
              >
                {l.label}
              </button>
            ))}
          </div>

          <div className="mb-4 flex flex-wrap items-end gap-3">
            <label className="text-sm text-gray-400">
              Charity
              <input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="e.g. KWF"
                maxLength={100}
                className="mt-1 block w-56 rounded-lg border border-gray-700 bg-gray-800 px-3 py-2 text-white"
              />
            </label>
            <label className="text-sm text-gray-400">
              Goal (€, optional)
              <input
                value={form.goal}
                onChange={(e) => setForm({ ...form, goal: e.target.value })}
                inputMode="decimal"
                placeholder="500"
                className="mt-1 block w-32 rounded-lg border border-gray-700 bg-gray-800 px-3 py-2 text-white"
              />
            </label>
            <button
              onClick={() => patch(details())}
              disabled={busy}
              className="rounded-lg bg-gray-800 px-3 py-2 text-sm text-gray-200 hover:bg-gray-700 disabled:opacity-40"
            >
              Save
            </button>
          </div>

          <div className="mb-4 grid gap-3 md:grid-cols-2">
            <label className="text-sm text-gray-400">
              Milestones — one per line: amount, then what a PilsCie member does
              <textarea
                value={form.milestones}
                onChange={(e) => setForm({ ...form, milestones: e.target.value })}
                rows={7}
                placeholder={"10€ Sanne and Britt duo adt\n80€ PilsCie says yes to rock paper scissors for 5 min\nevery 25€ Tinus does a beer chug"}
                className="mt-1 block w-full rounded-lg border border-gray-700 bg-gray-800 px-3 py-2 font-mono text-sm text-white"
              />
              <span className="mt-1 block text-xs text-gray-500">
                Start a line with <b>every</b> to repeat it (every 25€ → at €25, €50, €75 …). Saved with the Save button
                above; the screen shows the next one coming up and announces each one reached.
              </span>
            </label>
            <div className="text-sm">
              <div className="mb-1 text-gray-400">On the screen, in order</div>
              {parsed.milestones.length === 0 ? (
                <p className="text-gray-500">No milestones — the screen shows the goal only.</p>
              ) : (
                <ol className="space-y-1">
                  {parsed.milestones.map((m, i) => (
                    <li key={i} className="flex gap-3">
                      <span className="w-20 shrink-0 text-right tabular-nums text-pink-300">
                        {m.every ? `every ${euroShort(m.cents)}` : euroShort(m.cents)}
                      </span>
                      <span className="text-gray-200">{m.label}</span>
                    </li>
                  ))}
                </ol>
              )}
              {parsed.errors.length > 0 && (
                <p className="mt-2 text-xs text-amber-400">Not understood (start with an amount): {parsed.errors.join(" · ")}</p>
              )}
            </div>
          </div>

          <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
            <span className="text-gray-400">Screen look:</span>
            {THEMES.map((t) => (
              <button
                key={t.value ?? "dark"}
                onClick={() => (settings.charityTheme ?? null) !== t.value && patch({ charityTheme: t.value })}
                disabled={busy}
                className={`rounded-lg px-3 py-1.5 font-medium ${
                  (settings.charityTheme ?? null) === t.value ? "bg-pink-600 text-white" : "bg-gray-800 text-gray-300 hover:bg-gray-700"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <p className="mb-2 text-xs text-gray-500">
            All logos sit in the top banner, in this order, each on a white card. Any photo or image; big ones are made
            smaller.
          </p>
          {LOGO_SLOTS.map(({ kind, label }) => {
            const at = { event: settings.charityEventLogoAt, extra: settings.charityExtraLogoAt, charity: settings.charityLogoAt }[kind];
            return (
              <div key={kind} className="mb-4 flex flex-wrap items-center gap-3 text-sm">
                <span className="w-72 text-gray-400">{label}</span>
                {at && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={`/api/charity/logo?activityId=${activityId}${kind === "charity" ? "" : `&kind=${kind}`}&v=${new Date(at).getTime()}`}
                    alt={label.replace(/ \(.*|:$/g, "")}
                    className="h-12 max-w-40 rounded bg-white object-contain p-1"
                  />
                )}
                <label className="cursor-pointer rounded-lg bg-gray-800 px-3 py-1.5 text-gray-200 hover:bg-gray-700 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-pink-400">
                  {at ? "Replace" : "Upload"}
                  <input
                    type="file"
                    accept="image/*"
                    className="sr-only"
                    disabled={busy}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = "";
                      if (f) uploadLogo(kind, f);
                    }}
                  />
                </label>
                {at && (
                  <button onClick={() => removeLogo(kind)} disabled={busy} className="text-gray-500 underline hover:text-gray-300 disabled:opacity-40">
                    Remove
                  </button>
                )}
                {logoMessage?.kind === kind && <span className="w-full text-sm text-amber-400">{logoMessage.text}</span>}
              </div>
            );
          })}

          <div className="mb-2 text-sm">
            {donationProduct?.published ? (
              <span className="text-gray-400">✓ The €1 Donation product is on the POS.</span>
            ) : (
              <button
                onClick={() => patch({ createDonationProduct: true })}
                disabled={busy}
                className="rounded-lg bg-gray-800 px-3 py-1.5 text-gray-200 hover:bg-gray-700 disabled:opacity-40"
              >
                {donationProduct ? "Publish the Donation product" : "Add the €1 Donation product"}
              </button>
            )}
          </div>

          {totals && (on || totals.totalCents > 0) && (
            <div className="mt-4 grid gap-3 sm:grid-cols-5">
              <Stat label="Raised" value={euro(totals.totalCents)} strong />
              <Stat label="Members (above internal)" value={euro(totals.membersCents)} />
              <Stat label={`Donations (${totals.donationProductCount}×)`} value={euro(totals.donationProductCents)} />
              <Stat label="Added by hand" value={euro(totals.manualCents)} />
              <Stat
                label="Card (SumUp)"
                value={totals.cardAvailable ? euro(totals.cardCents) : "unavailable"}
                hint={totals.cardAvailable ? `${euro(totals.cardDonationCents)} donations + ${euro(totals.cardMarkupCents)} markup` : undefined}
              />
            </div>
          )}
          {totals && totals.cardUnmatched.length > 0 && (
            <p className="mt-2 text-xs text-amber-400">
              Not counted (no drink with that name here): {totals.cardUnmatched.join(", ")}
            </p>
          )}
          {message && <p className="mt-3 text-sm text-amber-400">{message}</p>}

          <ManualDonations activityId={activityId} onChange={() => load()} />
        </>
      )}
    </section>
  );
}

// Donations entered by hand (cash, a bank transfer, a sponsor): they count in the
// total and appear on the screen within ~2 s, under the name entered here.
interface Manual {
  id: string;
  name: string;
  cents: number;
  createdAt: string;
  removedAt: string | null;
}
function ManualDonations({ activityId, onChange }: { activityId: string; onChange: () => void }) {
  const [list, setList] = useState<Manual[]>([]);
  const [name, setName] = useState("");
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const path = `/api/admin/ppp/activities/${activityId}/charity/donations`;

  const refresh = useCallback(async () => {
    const res = await fetch(path).catch(() => null);
    if (res?.ok) setList((await res.json()).donations);
  }, [path]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loads the list once on mount
    refresh();
  }, [refresh]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const cents = Math.round(Number(amount.replace(/\s|€/g, "").replace(",", ".")) * 100);
    if (!name.trim()) return setNote("Enter a name");
    if (!Number.isFinite(cents) || cents <= 0) return setNote("Enter an amount, e.g. 25 or 12,50");
    setBusy(true);
    setNote("");
    const res = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, cents }),
    }).catch(() => null);
    const d = res ? await res.json().catch(() => ({})) : {};
    if (res?.ok) {
      setName("");
      setAmount("");
      setNote(`Added: ${name.trim()}, ${euro(cents)}. It shows on the screen within a few seconds.`);
    } else setNote(d.error ?? "Adding failed, check your connection and try again");
    await Promise.all([refresh(), onChange()]);
    setBusy(false);
  }

  async function remove(m: Manual) {
    if (!confirm(`Take ${m.name}'s ${euro(m.cents)} off the total?`)) return;
    setBusy(true);
    await fetch(`${path}?donationId=${encodeURIComponent(m.id)}`, { method: "DELETE" }).catch(() => null);
    await Promise.all([refresh(), onChange()]);
    setBusy(false);
  }

  return (
    <div className="mt-6 border-t border-gray-800 pt-4">
      <h3 className="mb-1 font-semibold">Add a donation by hand</h3>
      <p className="mb-3 text-xs text-gray-500">
        Cash, a bank transfer or a sponsor. It counts in the total and appears on the screen under the name you enter.
      </p>
      <form onSubmit={add} className="flex flex-wrap items-center gap-2 text-sm">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Name on the screen"
          maxLength={40}
          aria-label="Name on the screen"
          className="w-56 rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-gray-100"
        />
        <span className="flex items-center gap-1">
          €
          <input
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="Amount"
            inputMode="decimal"
            aria-label="Amount in euro"
            className="w-28 rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 tabular-nums text-gray-100"
          />
        </span>
        <button
          type="submit"
          disabled={busy}
          className="rounded-lg bg-pink-600 px-4 py-1.5 font-medium text-white hover:bg-pink-500 disabled:opacity-40"
        >
          Add donation
        </button>
        {note && <span className="w-full text-sm text-gray-400">{note}</span>}
      </form>
      {list.length > 0 && (
        <ul className="mt-3 divide-y divide-gray-800 text-sm">
          {list.map((m) => (
            <li key={m.id} className={`flex items-center gap-3 py-1.5 ${m.removedAt ? "text-gray-600 line-through" : ""}`}>
              <span className="w-14 tabular-nums text-gray-500">
                {new Date(m.createdAt).toLocaleTimeString("nl-NL", { hour: "2-digit", minute: "2-digit" })}
              </span>
              <span className="flex-1">{m.name}</span>
              <span className="tabular-nums">{euro(m.cents)}</span>
              {m.removedAt ? (
                <span className="w-16 text-xs no-underline">removed</span>
              ) : (
                <button onClick={() => remove(m)} disabled={busy} className="w-16 text-left text-gray-500 underline hover:text-gray-300 disabled:opacity-40">
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Stat({ label, value, hint, strong }: { label: string; value: string; hint?: string; strong?: boolean }) {
  return (
    <div className="rounded-xl bg-gray-800/60 p-3">
      <div className="text-xs text-gray-400">{label}</div>
      <div className={`tabular-nums ${strong ? "text-2xl font-bold text-pink-300" : "text-lg font-semibold"}`}>{value}</div>
      {hint && <div className="text-xs text-gray-500">{hint}</div>}
    </div>
  );
}
