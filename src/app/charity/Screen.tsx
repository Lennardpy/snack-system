"use client";

import { useEffect, useRef, useState } from "react";

// The live donation total of the current charity borrel, set as a newspaper
// front page for a TV at the bar (styles in ./charity.css). Polls /api/charity
// every 10 s. A new donation slides into "Latest donations" and runs as a
// bulletin along the bottom: the member's first name, or "Card" when the SumUp
// card total went up (SumUp doesn't say who paid).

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
  totalCents?: number;
  membersCents?: number;
  donationProductCents?: number;
  cardCents?: number;
  recent?: Donation[];
}

const POLL_MS = 10_000;
const BULLETIN_MS = 5_000;

const euro = (c: number, decimals = 2) =>
  `€${(c / 100).toLocaleString("nl-NL", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString("nl-NL", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Amsterdam" });
const dateline = (iso?: string) =>
  iso
    ? new Date(iso).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Amsterdam" })
    : "";

const reducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export default function Screen() {
  const [state, setState] = useState<State | null>(null);
  const [shown, setShown] = useState(0); // the total as displayed (tweens up)
  const [nudge, setNudge] = useState(0); // bumps to replay the headline nudge
  const [wire, setWire] = useState<(Donation & { fresh?: boolean })[]>([]);
  const [bulletin, setBulletin] = useState<{ key: string; text: string } | null>(null);
  const [up, setUp] = useState(false);

  const target = useRef(0);
  const seen = useRef<Set<string> | null>(null); // donation ids already on screen
  const lastCard = useRef<number | null>(null);
  const queue = useRef<{ key: string; text: string }[]>([]);
  const running = useRef(false);

  // Bulletins, one at a time.
  function runQueue() {
    if (running.current) return;
    const next = queue.current.shift();
    if (!next) return;
    running.current = true;
    setBulletin(next);
    requestAnimationFrame(() => requestAnimationFrame(() => setUp(true)));
    setTimeout(() => {
      setUp(false);
      setTimeout(() => {
        running.current = false;
        runQueue();
      }, reducedMotion() ? 0 : 700);
    }, BULLETIN_MS);
  }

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
      }
      seen.current = new Set(recent.map((r) => r.id));
      lastCard.current = card;

      // The wire: server donations plus card rises seen while this screen is open.
      setWire((prev) => {
        const cards = [...extra, ...prev.filter((w) => w.id.startsWith("card-"))].map((w) => ({ ...w, fresh: extra.includes(w) }));
        const merged = [
          ...recent.map((r) => ({ ...r, fresh: !first && announce.some((a) => a.key === r.id) })),
          ...cards,
        ].sort((a, b) => +new Date(b.at) - +new Date(a.at));
        return merged.slice(0, 6);
      });

      const next = d.totalCents ?? 0;
      if (!first && next > target.current) setNudge((n) => n + 1);
      target.current = next;
      if (first || reducedMotion()) setShown(next);

      if (announce.length) {
        queue.current.push(...announce.slice(-4)); // a burst shows its latest few
        runQueue();
      }
    }
    poll();
    const t = setInterval(poll, POLL_MS);
    return () => {
      stop = true;
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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

  if (!state) return <main className="gazette" />;

  if (!state.active) {
    return (
      <main className="gazette">
        <div className="gazette__quiet">
          <h1>No charity borrel tonight.</h1>
          <p>This screen fills in when a borrel turns on charity mode.</p>
        </div>
      </main>
    );
  }

  const goal = state.goalCents ?? null;
  const total = state.totalCents ?? 0;
  const pct = goal ? Math.min(100, (total / goal) * 100) : null;
  const cause = state.charityName || "charity";

  return (
    <main className="gazette">
      <div className="gazette__page">
        <header className="gazette__mast">
          <p className="gazette__title">{state.host ?? "Stress"} charity borrel</p>
          <p className="gazette__dateline">{dateline(state.date)}</p>
          <p className="gazette__borrel">{state.borrel}</p>
        </header>
        <hr className="rule-double" />

        <div className="gazette__front">
          <section className="gazette__lead" aria-live="polite">
            <p className="gazette__kicker">{state.open ? "Raised so far" : "Raised in total"}</p>
            <h1 key={nudge} className={`gazette__total${nudge ? " is-new" : ""}`}>
              {euro(shown)}
            </h1>
            <p className="gazette__deck">
              Every euro paid above the internal price tonight goes to <strong>{cause}</strong>.
            </p>

            {pct != null && goal && (
              <div className="goal">
                <div className="goal__track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(pct)}>
                  <div className="goal__fill" style={{ transform: `scaleX(${pct / 100})` }} />
                </div>
                <div className="goal__legend">
                  <span>
                    <span className="agate">{Math.floor(pct)}%</span> of the goal
                  </span>
                  <span>
                    Goal <span className="agate">{euro(goal, 0)}</span>
                  </span>
                </div>
              </div>
            )}

            <div className="score">
              <hr className="rule-double" />
              <div className="score__row">
                <Figure cents={state.membersCents ?? 0} label="Drinks at charity prices" />
                <Figure cents={state.donationProductCents ?? 0} label="€1 donations at the bar" />
                <Figure cents={state.cardCents ?? 0} label="Card payments" />
              </div>
              <hr className="rule-double" />
            </div>
          </section>

          <aside className="gazette__side">
            <figure className="cause">
              <div className="cause__frame">
                {state.logoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={state.logoUrl} alt={cause} />
                ) : (
                  <span className="cause__name">{cause}</span>
                )}
              </div>
              <figcaption>Tonight&apos;s donations go to {cause}.</figcaption>
            </figure>

            <section className="wire">
              <h2 className="wire__head">Latest donations</h2>
              {wire.length === 0 ? (
                <p className="wire__empty">The first one is yours.</p>
              ) : (
                <ol className="wire__list">
                  {wire.map((w) => (
                    <li key={w.id} className={`wire__item${w.fresh ? " is-new" : ""}`}>
                      <span className="wire__who">{w.name}</span>
                      <span className="wire__when">{clock(w.at)}</span>
                      <span className="wire__amount agate">{euro(w.cents)}</span>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          </aside>
        </div>

        <footer className="gazette__foot">
          <p>
            Order a <b>€1 Donation</b> at the bar, as many as you like.
          </p>
          <span>Drinks are at charity prices tonight</span>
        </footer>
      </div>

      <div className={`bulletin${up ? " is-up" : ""}`} aria-hidden={!up} role="status">
        {bulletin && (
          <div className="bulletin__inner" key={bulletin.key}>
            <span className="bulletin__label">Just in</span>
            <span className="bulletin__text">{bulletin.text}</span>
          </div>
        )}
      </div>
    </main>
  );
}

function Figure({ cents, label }: { cents: number; label: string }) {
  return (
    <div className="score__cell">
      <div className="score__figure">{euro(cents)}</div>
      <div className="score__label">{label}</div>
    </div>
  );
}
