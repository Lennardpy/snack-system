"use client";

import { useEffect, useRef, useState } from "react";

// The live donation total of the current charity borrel, big enough for a TV.
// Polls /api/charity; the number counts up when it changes.

interface State {
  active: boolean;
  open?: boolean;
  borrel?: string;
  charityName?: string | null;
  goalCents?: number | null;
  totalCents?: number;
  membersCents?: number;
  donationProductCents?: number;
  cardCents?: number;
}

const euro = (c: number, decimals = 2) =>
  `€${(c / 100).toLocaleString("nl-NL", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;

export default function Screen() {
  const [state, setState] = useState<State | null>(null);
  const [shown, setShown] = useState(0); // the animated total
  const [bump, setBump] = useState(false);
  const target = useRef(0);

  useEffect(() => {
    let stop = false;
    async function poll() {
      const res = await fetch("/api/charity").catch(() => null);
      if (stop || !res?.ok) return;
      const d: State = await res.json();
      setState(d);
      const next = d.totalCents ?? 0;
      if (next > target.current && target.current > 0) {
        setBump(true);
        setTimeout(() => setBump(false), 1200);
      }
      target.current = next;
    }
    poll();
    const t = setInterval(poll, 10_000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, []);

  // Count up towards the latest total.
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

  if (!state) return <main className="min-h-screen bg-gray-950" />;
  if (!state.active) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-gray-950 p-8 text-center text-gray-400">
        <p className="text-2xl">No charity borrel right now.</p>
      </main>
    );
  }

  const goal = state.goalCents ?? null;
  const pct = goal ? Math.min(100, ((state.totalCents ?? 0) / goal) * 100) : null;

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-gradient-to-b from-gray-950 via-gray-950 to-pink-950/40 p-8 text-center text-white">
      <p className="text-xl uppercase tracking-widest text-pink-300/80 sm:text-2xl">{state.borrel}</p>
      <h1 className="mt-2 text-4xl font-extrabold sm:text-6xl">
        For {state.charityName || "charity"} <span className="text-pink-500">♥</span>
      </h1>

      <div
        className={`mt-10 text-7xl font-black tabular-nums transition-transform duration-500 sm:text-9xl ${
          bump ? "scale-110 text-pink-300" : "scale-100"
        }`}
      >
        {euro(shown)}
      </div>
      <p className="mt-3 text-xl text-gray-400 sm:text-2xl">raised{state.open ? " so far" : ""}</p>

      {pct != null && goal && (
        <div className="mt-10 w-full max-w-3xl">
          <div className="h-8 overflow-hidden rounded-full bg-gray-800">
            <div className="h-full rounded-full bg-pink-600 transition-all duration-1000" style={{ width: `${pct}%` }} />
          </div>
          <p className="mt-3 text-lg text-gray-400">
            {Math.floor(pct)}% of our goal of {euro(goal, 0)}
          </p>
        </div>
      )}

      <div className="mt-12 grid w-full max-w-3xl grid-cols-3 gap-4 text-gray-300">
        <Part label="Drinks at charity prices" cents={state.membersCents ?? 0} />
        <Part label="Donations" cents={state.donationProductCents ?? 0} />
        <Part label="Card payments" cents={state.cardCents ?? 0} />
      </div>
      <p className="mt-10 text-lg text-gray-500">Order a €1 Donation at the bar — as many as you like.</p>
    </main>
  );
}

function Part({ label, cents }: { label: string; cents: number }) {
  return (
    <div className="rounded-2xl bg-white/5 p-4">
      <div className="text-2xl font-bold tabular-nums sm:text-3xl">{euro(cents)}</div>
      <div className="mt-1 text-sm text-gray-400">{label}</div>
    </div>
  );
}
