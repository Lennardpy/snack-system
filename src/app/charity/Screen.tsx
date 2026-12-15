"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { crossed, lastReachedCents, reached, upcoming, type Milestone, type Occurrence } from "@/lib/charity-milestones";

// The live charity borrel screen for a TV at the bar (styles in ./charity.css).
// Polls /api/charity every 10 s. The main bar always runs from the last action
// reached to the NEXT action a PilsCie member has to do; the road under it shows
// every milestone of the night. Reaching one takes over the screen; a new
// donation runs as a bulletin along the bottom (first name, or "Card" when the
// SumUp card total went up — SumUp doesn't say who paid).

interface Donation {
  id: string;
  at: string;
  name: string;
  cents: number;
}

interface State {
  active: boolean;
  open?: boolean;
  borrel?: string;
  date?: string;
  host?: string;
  charityName?: string | null;
  logoUrl?: string | null;
  goalCents?: number | null;
  milestones?: Milestone[];
  totalCents?: number;
  membersCents?: number;
  donationProductCents?: number;
  cardCents?: number;
  recent?: Donation[];
}

const POLL_MS = 10_000;
const BULLETIN_MS = 5_000;
const TAKEOVER_MS = 12_000;

const euro = (c: number, decimals = 2) =>
  `€${(c / 100).toLocaleString("nl-NL", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
const euroRound = (c: number) => euro(c, c % 100 === 0 ? 0 : 2);
const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString("nl-NL", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Amsterdam" });
const dateline = (iso?: string) =>
  iso ? new Date(iso).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "Europe/Amsterdam" }) : "";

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
    async function poll() {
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

      // The wire: server donations plus card rises seen while this screen is open.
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
    poll();
    const t = setInterval(poll, POLL_MS);
    return () => {
      stop = true;
      clearInterval(t);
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

  if (!state) return <main className="night" />;

  if (!state.active) {
    return (
      <main className="night">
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
  // The bar follows the shown (tweening) total, so it fills along with the number.
  const nextUp = upcoming(list, shown, 4);
  const next = nextUp[0] ?? null;
  // No milestones left (or none set): the bar heads for the goal, if there is one.
  const barTo = next?.cents ?? (goal && goal > shown ? goal : null);
  const barFrom = next ? lastReachedCents(list, shown) : 0;
  const barPct = barTo ? Math.max(0, Math.min(100, ((shown - barFrom) / (barTo - barFrom)) * 100)) : 100;
  const done = reached(list, shown);

  return (
    <main className="night">
      <div className="night__page">
        <header className="mast">
          <h1 className="mast__borrel">{state.borrel}</h1>
          <p className="mast__meta">
            {state.host ?? "Stress"} charity borrel
            <span className="mast__date">{dateline(state.date)}</span>
          </p>
        </header>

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
            <figure className="cause">
              <div className="cause__frame">
                {state.logoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={state.logoUrl} alt={cause} />
                ) : (
                  <span className="cause__name">{cause}</span>
                )}
              </div>
              <figcaption>Tonight&apos;s donations go to {cause}</figcaption>
            </figure>

            {nextUp.length > 1 && (
              <section className="list">
                <h3 className="list__head">After that</h3>
                <ol>
                  {nextUp.slice(1).map((o) => (
                    <li key={o.key}>
                      <span className="list__amount">{euroRound(o.cents)}</span>
                      <span className="list__what">{o.label}</span>
                    </li>
                  ))}
                </ol>
              </section>
            )}

            {(done.once.length > 0 || done.repeats.length > 0) && (
              <section className="list list--done">
                <h3 className="list__head">Done tonight</h3>
                <ol>
                  {done.repeats.map((r) => (
                    <li key={`r${r.cents}${r.label}`}>
                      <span className="list__amount">{r.times}×</span>
                      <span className="list__what">{r.label}</span>
                    </li>
                  ))}
                  {[...done.once].reverse().slice(0, Math.max(1, 3 - done.repeats.length)).map((o) => (
                    <li key={o.key}>
                      <span className="list__amount">{euroRound(o.cents)}</span>
                      <span className="list__what">{o.label}</span>
                    </li>
                  ))}
                </ol>
              </section>
            )}

            <section className="list list--wire">
              <h3 className="list__head">Latest donations</h3>
              {wire.length === 0 ? (
                <p className="list__empty">The first one is yours</p>
              ) : (
                <ol>
                  {wire.map((w) => (
                    <li key={w.id} className={w.fresh ? "is-new" : undefined}>
                      <span className="list__what">{w.name}</span>
                      <span className="list__when">{clock(w.at)}</span>
                      <span className="list__amount">{euro(w.cents)}</span>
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
            Order a <b>€1 Donation</b> at the bar, as many as you like
          </p>
          <p className="foot__split">
            <span>Drinks {euro(state.membersCents ?? 0)}</span>
            <span>Donations {euro(state.donationProductCents ?? 0)}</span>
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

// The whole night as one chart: the total as a fill, every one-off milestone as
// a pin (labels staggered on two rows), repeating ones as ticks under the track.
function Road({ list, goal, shown, nextKey }: { list: Milestone[]; goal: number | null; shown: number; nextKey: string | null }) {
  const once = list.filter((m) => !m.every);
  const repeats = list.filter((m) => m.every);
  const nextCents = upcoming(list, shown, 1)[0]?.cents ?? 0;
  const top = Math.max(goal ?? 0, ...once.map((m) => m.cents), nextCents, shown, 1);
  const max = Math.ceil((top * 1.06) / 500) * 500; // round up to €5
  const at = (c: number) => `${Math.min(100, (c / max) * 100)}%`;
  const ticks = repeats.flatMap((m) => {
    const n = Math.floor(max / m.cents);
    return n > 60 ? [] : Array.from({ length: n }, (_, i) => ({ key: `${m.label}${i}`, cents: m.cents * (i + 1) }));
  });

  return (
    <section className="road" aria-label="Milestones tonight">
      <div className="road__chart">
        {once.map((m, i) => {
          const key = `${m.cents}:${m.label}`;
          const state = m.cents <= shown ? "is-done" : key === nextKey ? "is-next" : "";
          // Near an edge the label grows inward instead of off the screen.
          const pos = m.cents / max;
          const edge = pos < 0.08 ? " pin--start" : pos > 0.92 ? " pin--end" : "";
          return (
            <div key={key} className={`pin${i % 2 ? " pin--high" : ""}${edge}${state ? ` ${state}` : ""}`} style={{ left: at(m.cents) }}>
              <span className="pin__amount">{euroRound(m.cents)}</span>
              <span className="pin__label">{m.label}</span>
            </div>
          );
        })}
        <div className="road__track">
          <div className="road__fill" style={{ transform: `scaleX(${Math.min(1, shown / max)})` }} />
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
