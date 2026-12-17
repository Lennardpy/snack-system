"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { crossed, lastReachedCents, upcoming, type Milestone, type Occurrence } from "@/lib/charity-milestones";

// The live charity borrel screen for a big TV at the bar (styles in ./charity.css).
// Checks /api/charity/version every 2 s and reloads /api/charity as soon as
// something changed (and every 10 s anyway, for card payments). The main bar always runs from the last milestone
// reached to the NEXT action a PilsCie member has to do; the road under it shows
// every milestone of the night. Reaching one takes over the screen; a new
// donation runs as a bulletin along the bottom (first name, or "Card" when the
// SumUp card total went up — SumUp doesn't say who paid). Two looks: the dark
// default, and "top2000" (Top 2000 / Christmas: red, gold, a string of lights).

interface Donation {
  id: string;
  at: string;
  name: string;
  cents: number;
  items?: { name: string; quantity: number }[];
  manual?: boolean; // entered by hand in the admin
}

interface State {
  active: boolean;
  open?: boolean;
  borrel?: string;
  date?: string;
  host?: string;
  theme?: string | null;
  charityName?: string | null;
  logoUrl?: string | null;
  eventLogoUrl?: string | null;
  extraLogoUrl?: string | null;
  goalCents?: number | null;
  milestones?: Milestone[];
  totalCents?: number;
  membersCents?: number;
  donationProductCents?: number;
  manualCents?: number;
  cardCents?: number;
  recent?: Donation[];
  top?: { name: string; cents: number }[];
}

const POLL_MS = 10_000; // the full reload (also picks up card payments)
const VERSION_MS = 2_000; // the cheap "anything new?" check
const BULLETIN_MS = 5_000;
const TAKEOVER_MS = 12_000;
const LIGHTS = 34;

const euro = (c: number, decimals = 2) =>
  `€${(c / 100).toLocaleString("nl-NL", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
const euroRound = (c: number) => euro(c, c % 100 === 0 ? 0 : 2);
const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString("nl-NL", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Amsterdam" });
const ordered = (items?: { name: string; quantity: number }[]) =>
  (items ?? []).map((i) => `${i.quantity}× ${i.name}`).join(", ");

const reducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// A queue that shows one item at a time for `ms`, with an exit animation.
function useShowQueue<T extends { key: string }>(ms: number) {
  const [item, setItem] = useState<T | null>(null);
  const [up, setUp] = useState(false);
  const queue = useRef<T[]>([]);
  const running = useRef(false);
  const run = useRef<() => void>(() => {});
  useEffect(() => {
    run.current = () => {
      if (running.current) return;
      const next = queue.current.shift();
      if (!next) return;
      running.current = true;
      setItem(next);
      requestAnimationFrame(() => requestAnimationFrame(() => setUp(true)));
      setTimeout(() => {
        setUp(false);
        setTimeout(() => {
          running.current = false;
          run.current();
        }, reducedMotion() ? 0 : 700);
      }, ms);
    };
  }, [ms]);
  const push = useCallback((items: T[]) => {
    queue.current.push(...items);
    run.current();
  }, []);
  return { item, up, push };
}

export default function Screen() {
  const [state, setState] = useState<State | null>(null);
  const [shown, setShown] = useState(0); // the total as displayed (tweens up)
  const [nudge, setNudge] = useState(0);
  const [wire, setWire] = useState<(Donation & { fresh?: boolean })[]>([]);
  const bulletin = useShowQueue<{ key: string; text: string }>(BULLETIN_MS);
  const takeover = useShowQueue<Occurrence>(TAKEOVER_MS);
  const pushBulletin = bulletin.push;
  const pushTakeover = takeover.push;

  const target = useRef(0);
  const seen = useRef<Set<string> | null>(null); // donation ids already on screen
  const lastCard = useRef<number | null>(null);
  const lastTotal = useRef<number | null>(null);

  useEffect(() => {
    let stop = false;
    let busy = false;
    let again = false;
    let version: string | null = null;
    // One load at a time, in order: a request that comes in while one runs
    // waits for it and then loads once more.
    async function poll() {
      if (busy) {
        again = true;
        return;
      }
      busy = true;
      try {
        await load();
      } catch {
        // a network hiccup: the next check tries again
      }
      busy = false;
      if (again && !stop) {
        again = false;
        poll();
      }
    }
    async function load() {
      const res = await fetch("/api/charity", { cache: "no-store" }).catch(() => null);
      if (stop || !res?.ok) return;
      const d: State = await res.json();
      setState(d);
      if (!d.active) return;

      const recent = d.recent ?? [];
      const card = d.cardCents ?? 0;
      const total = d.totalCents ?? 0;
      const first = seen.current === null;
      const announce: { key: string; text: string }[] = [];
      const extra: Donation[] = [];

      if (!first) {
        // Oldest first, so the bulletins run in the order they happened.
        for (const r of [...recent].reverse()) {
          if (!seen.current!.has(r.id)) announce.push({ key: r.id, text: `${r.name} gave ${euro(r.cents)}` });
        }
        if (lastCard.current !== null && card > lastCard.current) {
          const c: Donation = { id: `card-${Date.now()}`, at: new Date().toISOString(), name: "Card", cents: card - lastCard.current };
          extra.push(c);
          announce.push({ key: c.id, text: `Card payment, ${euro(c.cents)}` });
        }
        // Milestones passed since the last poll take over the screen.
        if (lastTotal.current !== null) pushTakeover(crossed(d.milestones ?? [], lastTotal.current, total));
      }
      seen.current = new Set(recent.map((r) => r.id));
      lastCard.current = card;
      lastTotal.current = total;

      // The list: server donations plus card rises seen while this screen is open.
      setWire((prev) => {
        const cards = [...extra, ...prev.filter((w) => w.id.startsWith("card-"))].map((w) => ({ ...w, fresh: extra.includes(w) }));
        const merged = [...recent.map((r) => ({ ...r, fresh: !first && announce.some((a) => a.key === r.id) })), ...cards].sort(
          (a, b) => +new Date(b.at) - +new Date(a.at)
        );
        return merged.slice(0, 3);
      });

      if (!first && total > target.current) setNudge((n) => n + 1);
      target.current = total;
      if (first || reducedMotion()) setShown(total);

      if (announce.length) pushBulletin(announce.slice(-4)); // a burst shows its latest few
    }
    // Every 2 s: has anything changed (an order, a donation added by hand)?
    // Then reload right away instead of waiting for the 10 s poll.
    async function check() {
      const res = await fetch("/api/charity/version", { cache: "no-store" }).catch(() => null);
      if (stop || !res?.ok) return;
      const { v } = await res.json().catch(() => ({ v: null }));
      if (typeof v !== "string") return;
      if (version !== null && v !== version) poll();
      version = v;
    }
    const onVisible = () => {
      if (document.visibilityState === "visible") poll();
    };
    poll();
    check();
    const t = setInterval(poll, POLL_MS);
    const c = setInterval(check, VERSION_MS);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stop = true;
      clearInterval(t);
      clearInterval(c);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [pushBulletin, pushTakeover]);

  // Tween the shown total towards the latest one.
  useEffect(() => {
    const t = setInterval(() => {
      setShown((s) => {
        const goal = target.current;
        if (s === goal) return s;
        const step = Math.max(1, Math.round(Math.abs(goal - s) / 12));
        return s < goal ? Math.min(goal, s + step) : Math.max(goal, s - step);
      });
    }, 50);
    return () => clearInterval(t);
  }, []);

  const themeClass = state?.theme === "top2000" ? "night is-top2000" : "night";

  if (!state) return <main className={themeClass} />;

  if (!state.active) {
    return (
      <main className={themeClass}>
        <div className="night__quiet">
          <h1>No charity borrel tonight</h1>
          <p>This screen fills in when a borrel turns on charity mode.</p>
        </div>
      </main>
    );
  }

  const list = state.milestones ?? [];
  const goal = state.goalCents ?? null;
  const cause = state.charityName || "charity";
  const festive = state.theme === "top2000";
  // The bar follows the shown (tweening) total, so it fills along with the number.
  const next = upcoming(list, shown, 1)[0] ?? null;
  // No milestones left (or none set): the bar heads for the goal, if there is one.
  const barTo = next?.cents ?? (goal && goal > shown ? goal : null);
  const barFrom = next ? lastReachedCents(list, shown) : 0;
  const barPct = barTo ? Math.max(0, Math.min(100, ((shown - barFrom) / (barTo - barFrom)) * 100)) : 100;
  const top = state.top ?? [];

  return (
    <main className={themeClass}>
      <header className="mast">
        {festive && <Lights />}
        <div className="mast__inner">
          <h1 className="mast__borrel">{state.borrel}</h1>
          <div className="mast__right">
            {[
              { url: state.eventLogoUrl, alt: "" },
              { url: state.extraLogoUrl, alt: "" },
              { url: state.logoUrl, alt: cause },
            ]
              .filter((l) => l.url)
              .map((l) => (
                <span key={l.url} className="mast__logo">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={l.url!} alt={l.alt} />
                </span>
              ))}
          </div>
        </div>
      </header>

      <div className="night__page">
        <div className="stage">
          <section className="lead" aria-live="polite">
            <p className="lead__kicker">{state.open ? "Raised so far" : "Raised in total"}</p>
            <p key={nudge} className={`lead__total${nudge ? " is-new" : ""}`}>
              {euro(shown)}
            </p>

            {barTo != null && (
              <div className="next">
                <div className="next__head" key={next?.key ?? "goal"}>
                  <p className="next__kicker">{next ? "Up next" : "Tonight's goal"}</p>
                  <h2 className="next__label">{next ? next.label : `${euroRound(barTo)} for ${cause}`}</h2>
                  <p className="next__togo">
                    at <b>{euroRound(barTo)}</b>, <b>{euro(Math.max(0, barTo - shown))}</b> to go
                  </p>
                </div>
                <div
                  className="bar"
                  role="progressbar"
                  aria-valuemin={barFrom / 100}
                  aria-valuemax={barTo / 100}
                  aria-valuenow={shown / 100}
                  aria-label={next ? `Towards ${next.label}` : "Towards the goal"}
                >
                  <div className="bar__fill" style={{ transform: `scaleX(${barPct / 100})` }} />
                </div>
                <div className="bar__ends">
                  <span>{euroRound(barFrom)}</span>
                  <span>{euroRound(barTo)}</span>
                </div>
              </div>
            )}
            {barTo == null && list.length > 0 && (
              <div className="next">
                <h2 className="next__label">Every milestone reached</h2>
                <p className="next__togo">Thank you, everyone</p>
              </div>
            )}
          </section>

          <aside className="side">

            {top.length > 0 && (
              <section className="chart">
                <h3 className="side__head">Top donors tonight</h3>
                <ol>
                  {top.map((t, i) => (
                    <li key={`${i}${t.name}`} className={i === 0 ? "is-first" : undefined}>
                      <span className="chart__pos">{i + 1}</span>
                      <span className="chart__name">{t.name}</span>
                      <span className="chart__amount">{euro(t.cents)}</span>
                    </li>
                  ))}
                </ol>
              </section>
            )}

            <section className="wire">
              <h3 className="side__head">Latest donations</h3>
              {wire.length === 0 ? (
                <p className="wire__empty">The first one is yours</p>
              ) : (
                <ol>
                  {wire.map((w) => (
                    <li key={w.id} className={w.fresh ? "is-new" : undefined}>
                      <div className="wire__row">
                        <span className="wire__who">{w.name}</span>
                        <span className="wire__amount">{euro(w.cents)}</span>
                      </div>
                      <div className="wire__what">
                        <span>{w.id.startsWith("card-") ? "Card payment" : w.manual ? "Donation" : ordered(w.items)}</span>
                        <span className="wire__when">{clock(w.at)}</span>
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          </aside>
        </div>

        {(list.length > 0 || goal) && <Road list={list} goal={goal} shown={shown} nextKey={next?.key ?? null} />}

        <footer className="foot">
          <p>
            Order a <b>€1 Donation</b> at the bar, as many as you like. Everything goes to {cause}
          </p>
          <p className="foot__split">
            <span>Drinks {euro(state.membersCents ?? 0)}</span>
            <span>Donations {euro((state.donationProductCents ?? 0) + (state.manualCents ?? 0))}</span>
            <span>Card {euro(state.cardCents ?? 0)}</span>
          </p>
        </footer>
      </div>

      <div className={`bulletin${bulletin.up ? " is-up" : ""}`} aria-hidden={!bulletin.up} role="status">
        {bulletin.item && (
          <div className="bulletin__inner" key={bulletin.item.key}>
            <span className="bulletin__label">Just in</span>
            <span className="bulletin__text">{bulletin.item.text}</span>
          </div>
        )}
      </div>

      <div className={`takeover${takeover.up ? " is-up" : ""}`} aria-hidden={!takeover.up} role="alert">
        {takeover.item && (
          <div className="takeover__inner" key={takeover.item.key}>
            <p className="takeover__kicker">{euroRound(takeover.item.cents)} reached</p>
            <p className="takeover__label">{takeover.item.label}</p>
            <p className="takeover__call">
              {takeover.item.every && takeover.item.n > 1 ? `Round ${takeover.item.n}. ` : ""}PilsCie, you&apos;re up
            </p>
          </div>
        )}
      </div>
    </main>
  );
}

// A string of Christmas lights draped along the top in four swags (Top 2000 look).
function Lights() {
  return (
    <div className="lights" aria-hidden="true">
      {Array.from({ length: LIGHTS }, (_, i) => {
        const x = (i + 0.5) / LIGHTS;
        const sag = Math.abs(Math.sin(x * Math.PI * 4)); // 0 at the hooks, 1 mid-swag
        return <span key={i} className={`bulb bulb--${i % 4}`} style={{ left: `${x * 100}%`, top: `${sag * 100}%`, animationDelay: `${(i * 0.37) % 3}s` }} />;
      })}
    </div>
  );
}

// The whole night as one chart: the total as a fill, every one-off milestone as
// a pin, repeating ones as dots under the track. Not to scale: the one-off
// milestones stand evenly spaced in order, each with the same room for its
// label, and the fill runs from one to the next.
function Road({ list, goal, shown, nextKey }: { list: Milestone[]; goal: number | null; shown: number; nextKey: string | null }) {
  const once = list.filter((m) => !m.every);
  const repeats = list.filter((m) => m.every);
  const nextOnce = once.find((m) => m.cents > shown) ?? null;
  // Fixed points: €0, each one-off milestone (and the goal), then the end.
  const stops = [...new Set([...once.map((m) => m.cents), ...(goal ? [goal] : [])])].sort((a, b) => a - b);
  const last = stops[stops.length - 1] ?? 0;
  const smallestRepeat = Math.min(...repeats.map((m) => m.cents), Infinity);
  const max = Math.max(last + (Number.isFinite(smallestRepeat) ? smallestRepeat : Math.round(last * 0.1)), shown, 100);
  const slot = 1 / (stops.length + 0.6); // the room each pin gets
  const anchors: [number, number][] = [[0, 0], ...stops.map((c, i): [number, number] => [c, (i + 1) * slot]), [max, 1]];
  const pos = (c: number) => {
    if (c <= 0) return 0;
    for (let i = 1; i < anchors.length; i++) {
      const [c1, p1] = anchors[i];
      const [c0, p0] = anchors[i - 1];
      if (c <= c1) return c1 === c0 ? p1 : p0 + ((c - c0) / (c1 - c0)) * (p1 - p0);
    }
    return 1;
  };
  const at = (c: number) => `${pos(c) * 100}%`;
  // Repeats as dots; where the road is squeezed (a long stretch to a far-off
  // milestone), dots that would touch the one before are left out.
  const ticks = repeats.flatMap((m) => {
    const n = Math.min(200, Math.floor(max / m.cents));
    let prev = -1;
    return Array.from({ length: n }, (_, i) => ({ key: `${m.label}${i}`, cents: m.cents * (i + 1) })).filter((t) => {
      const p = pos(t.cents);
      if (p - prev < 0.015) return false;
      prev = p;
      return true;
    });
  });
  const placed = once.map((m) => ({ m, p: pos(m.cents) }));

  return (
    <section className="road" aria-label="Milestones tonight">
      <div className="road__chart">
        {placed.map(({ m }) => {
          const key = `${m.cents}:${m.label}`;
          // The next action, and the next one-off challenge (when a repeat comes first).
          const state = m.cents <= shown ? " is-done" : key === nextKey || m === nextOnce ? " is-next" : "";
          return (
            <div key={key} className={`pin${state}`} style={{ left: at(m.cents), width: `${slot * 96}%` }}>
              <span className="pin__amount">{euroRound(m.cents)}</span>
              <span className="pin__label">{m.label}</span>
            </div>
          );
        })}
        <div className="road__track">
          <div className="road__fill" style={{ transform: `scaleX(${pos(shown)})` }} />
          {goal ? <span className="road__goal" style={{ left: at(goal) }} /> : null}
        </div>
        <div className="road__ticks">
          {ticks.map((t) => (
            <span key={t.key} className={`tick${t.cents <= shown ? " is-done" : ""}`} style={{ left: at(t.cents) }} />
          ))}
        </div>
      </div>
      <div className="road__legend">
        <span>€0</span>
        {repeats.map((m) => (
          <span key={m.label}>
            <span className="road__key" /> every {euroRound(m.cents)}: {m.label}
          </span>
        ))}
        {goal ? (
          <span>
            <span className="road__key road__key--goal" /> goal {euroRound(goal)}
          </span>
        ) : null}
        <span>{euroRound(max)}</span>
      </div>
    </section>
  );
}
