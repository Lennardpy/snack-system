// Milestones of a charity borrel: at a total of €X a PilsCie member does an
// action ("€152 Jurre Taphangen"), or does it again every €X ("every €25 Tinus
// does a bier chug"). Stored on PppActivity.charityMilestones; shown on the
// public /charity screen, where the next action is always what the bar is
// heading for. Pure functions: used by the admin panel, the API and the screen.

export interface Milestone {
  cents: number;
  label: string;
  every?: boolean; // repeats each time the total grows by `cents`
}

export const MAX_MILESTONES = 30;
const MAX_LABEL = 80;

// One milestone per line, e.g.
//   152€ Jurre Taphangen
//   €80 PilsCie says yes for 5 min to steen papier schaar
//   every 25€ Tinus does a bier chug
// Returns the milestones and the lines it couldn't read.
export function parseMilestones(text: string): { milestones: Milestone[]; errors: string[] } {
  const milestones: Milestone[] = [];
  const errors: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/^(every|elke|iedere)?\s*€?\s*(\d+(?:[.,]\d{1,2})?)\s*(?:€|euro|eur)?\s*[-–:]?\s*(.+)$/i);
    const cents = m ? Math.round(Number(m[2].replace(",", ".")) * 100) : 0;
    const label = m?.[3].trim().slice(0, MAX_LABEL) ?? "";
    if (!m || cents <= 0 || !label) {
      errors.push(line);
      continue;
    }
    milestones.push({ cents, label, ...(m[1] ? { every: true } : {}) });
  }
  return { milestones: sortMilestones(milestones).slice(0, MAX_MILESTONES), errors };
}

export function formatMilestones(list: Milestone[]): string {
  return list.map((m) => `${m.every ? "every " : ""}${euroPlain(m.cents)}€ ${m.label}`).join("\n");
}

// Anything stored or posted → a clean list (or [] when it isn't one).
export function normalizeMilestones(value: unknown): Milestone[] {
  if (!Array.isArray(value)) return [];
  const out: Milestone[] = [];
  for (const v of value) {
    if (!v || typeof v !== "object") continue;
    const cents = Math.round(Number((v as Milestone).cents));
    const label = typeof (v as Milestone).label === "string" ? (v as Milestone).label.trim().slice(0, MAX_LABEL) : "";
    if (!Number.isFinite(cents) || cents <= 0 || cents > 100_000_000 || !label) continue;
    out.push({ cents, label, ...((v as Milestone).every === true ? { every: true } : {}) });
  }
  return sortMilestones(out).slice(0, MAX_MILESTONES);
}

const sortMilestones = (list: Milestone[]) => [...list].sort((a, b) => a.cents - b.cents || a.label.localeCompare(b.label));

const euroPlain = (c: number) => (c % 100 === 0 ? String(c / 100) : (c / 100).toFixed(2).replace(".", ","));

// One occurrence of an action: a one-off, or the n-th time of a repeating one.
export interface Occurrence {
  key: string; // stable id, e.g. "152:Jurre Taphangen" or "every25:Tinus…#3"
  cents: number;
  label: string;
  every: boolean;
  n: number; // 1 for one-offs; the round for repeating ones
}

function occurrence(m: Milestone, n: number): Occurrence {
  const cents = m.every ? m.cents * n : m.cents;
  return { key: `${m.every ? `every${m.cents}` : m.cents}:${m.label}${m.every ? `#${n}` : ""}`, cents, label: m.label, every: !!m.every, n };
}

// The next `count` actions above `totalCents`, in the order they will happen.
export function upcoming(list: Milestone[], totalCents: number, count = 4): Occurrence[] {
  const out: Occurrence[] = [];
  for (const m of list) {
    if (m.every) {
      const first = Math.floor(totalCents / m.cents) + 1;
      for (let n = first; n < first + count; n++) out.push(occurrence(m, n));
    } else if (m.cents > totalCents) out.push(occurrence(m, 1));
  }
  return out.sort((a, b) => a.cents - b.cents || a.label.localeCompare(b.label)).slice(0, count);
}

// Everything reached at `totalCents`: one-offs, and per repeating action how many
// times (newest last).
export function reached(list: Milestone[], totalCents: number): { once: Occurrence[]; repeats: { label: string; cents: number; times: number }[] } {
  const once = list.filter((m) => !m.every && m.cents <= totalCents).map((m) => occurrence(m, 1));
  const repeats = list
    .filter((m) => m.every && totalCents >= m.cents)
    .map((m) => ({ label: m.label, cents: m.cents, times: Math.floor(totalCents / m.cents) }));
  return { once, repeats };
}

// The actions passed going from `fromCents` to `toCents` (oldest first), capped so
// a big jump doesn't queue dozens of the same repeat.
export function crossed(list: Milestone[], fromCents: number, toCents: number, cap = 6): Occurrence[] {
  if (toCents <= fromCents) return [];
  const out: Occurrence[] = [];
  for (const m of list) {
    if (m.every) {
      const a = Math.floor(fromCents / m.cents);
      const b = Math.floor(toCents / m.cents);
      for (let n = Math.max(a + 1, b - 2); n <= b; n++) out.push(occurrence(m, n));
    } else if (m.cents > fromCents && m.cents <= toCents) out.push(occurrence(m, 1));
  }
  return out.sort((a, b) => a.cents - b.cents).slice(-cap);
}

// Where the current stretch starts: the last action reached (0 when none), so the
// main bar runs from there to the next action.
export function lastReachedCents(list: Milestone[], totalCents: number): number {
  let last = 0;
  for (const m of list) {
    const c = m.every ? Math.floor(totalCents / m.cents) * m.cents : m.cents <= totalCents ? m.cents : 0;
    if (c > last) last = c;
  }
  return last;
}
