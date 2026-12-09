// Read-only sync with Alexia (Inter-Actief's drink-scheduling system at
// alex.ia.utwente.nl). The bar committee books borrels there; we surface the
// upcoming ones in the PPP activity selector so a bartender can open them with
// one tap instead of typing the name.
//
// The `event.upcoming_list` JSON-RPC method is PUBLIC (no auth), so we just POST
// to it server-side. Everything here fails soft: any error → no Alexia events,
// PPP keeps working.

import type { AssociationId } from "./associations";

const ALEXIA_URL = process.env.ALEXIA_API_URL ?? "https://alex.ia.utwente.nl/api/1/";
// Only borrels organised by Stress or Dimensie are imported; the organiser decides
// which association hosts (and pays for) the borrel. Override if a label changes.
const ORGANIZERS: Record<string, AssociationId> = {
  [process.env.ALEXIA_ORGANIZER ?? "Stress"]: "stress",
  [process.env.ALEXIA_ORGANIZER_DIMENSIE ?? "Dimensie"]: "dimensie",
};

// Joint drinks (Stress hosts and pays; members of both associations can pay): a
// Stress "Weekly Drink" or "ThuAD" (also spelled "TruAD") on a Thursday (Amsterdam time).
export function isJointBorrel(associationId: AssociationId, name: string, startsAt: Date): boolean {
  if (associationId !== "stress" || !/weekly|thuad|truad/i.test(name)) return false;
  const weekday = new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone: "Europe/Amsterdam" }).format(startsAt);
  return weekday === "Thu";
}

interface AlexiaRawEvent {
  name: string;
  organizer: string;
  locations: string[];
  starts_at: string;
  ends_at: string;
}

export interface AlexiaEvent {
  associationId: AssociationId; // the organiser
  name: string;
  startsAt: string; // ISO
  endsAt: string; // ISO
  locations: string[];
}

// Fetch upcoming (+ ongoing) borrels of Stress and Dimensie, soonest first.
// Fail-soft for the caller (PPP keeps working), but the reason is logged and
// returned so the admin can see why nothing came in.
export async function fetchAlexiaEventsResult(): Promise<{ events: AlexiaEvent[]; error?: string }> {
  try {
    const res = await fetch(ALEXIA_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "PPP (Stress bar system)" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "event.upcoming_list",
        params: [true], // include_ongoing
        id: 1,
      }),
      // Don't let a slow third party hang the page.
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      const text = res.headers.get("content-type")?.includes("html") ? "" : (await res.text().catch(() => "")).trim().slice(0, 200);
      const error = `Alexia answered HTTP ${res.status}${text ? `: ${text}` : ""}`;
      console.error(`[alexia] ${error}`);
      return { events: [], error };
    }
    const body = (await res.json()) as { result?: AlexiaRawEvent[]; error?: { message?: string } };
    if (!Array.isArray(body.result)) {
      const error = `Alexia returned no event list${body.error?.message ? `: ${body.error.message}` : ""}`;
      console.error(`[alexia] ${error}`);
      return { events: [], error };
    }
    const events = body.result
      .filter((e) => e.organizer in ORGANIZERS)
      .map((e) => ({
        associationId: ORGANIZERS[e.organizer],
        name: e.name,
        startsAt: e.starts_at,
        endsAt: e.ends_at,
        locations: e.locations ?? [],
      }))
      .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
    return { events };
  } catch (err) {
    const e = err as Error & { cause?: { code?: string; message?: string } };
    const error = `Can't reach Alexia (${ALEXIA_URL}): ${e.name === "TimeoutError" ? "timed out after 8 s" : e.cause?.code ?? e.cause?.message ?? e.message}`;
    console.error(`[alexia] ${error}`);
    return { events: [], error };
  }
}

export async function fetchAlexiaEvents(): Promise<AlexiaEvent[]> {
  return (await fetchAlexiaEventsResult()).events;
}

// Alexia events have no stable id, so an imported borrel is matched to a PPP
// activity by name + calendar day.
export function alexiaMatchKey(name: string, isoDate: string): string {
  return `${name.trim().toLowerCase()}|${isoDate.slice(0, 10)}`;
}
