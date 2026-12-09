import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireBartender } from "@/lib/auth";
import { fetchAlexiaEventsResult, alexiaMatchKey, isJointBorrel } from "@/lib/alexia";

// Import every upcoming Stress and Dimensie borrel from Alexia into PPP
// activities, hosted by the organiser (Stress's Thursday weekly drink is joint). Runs when a
// bartender (or admin) lands, so new borrels appear automatically and the admin
// can pre-set specials on the future ones. Idempotent + fail-soft: on failure it
// imports nothing and returns { error } (shown on the admin Activities page).
export async function POST() {
  const user = await requireBartender();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { events, error } = await fetchAlexiaEventsResult();
  if (events.length === 0) return NextResponse.json({ imported: 0, found: 0, ...(error ? { error } : {}) });

  // One sync at a time (the POS and the admin page both sync on load): without the
  // lock two concurrent syncs both see a borrel as new and both create it.
  const imported = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('ppp-alexia-sync'))`;
    // Existing activities, keyed by name + calendar day (Alexia events have no id),
    // plus events the admin deleted (external activities / free drinks) — never re-import.
    const [activities, dismissed] = await Promise.all([
      tx.pppActivity.findMany({ select: { name: true, date: true } }),
      tx.pppDismissedEvent.findMany({ select: { matchKey: true } }),
    ]);
    const known = new Set([
      ...activities.map((a) => alexiaMatchKey(a.name, a.date.toISOString())),
      ...dismissed.map((d) => d.matchKey),
    ]);
    const toCreate = events.filter((e) => !known.has(alexiaMatchKey(e.name, e.startsAt)));
    if (toCreate.length > 0) {
      await tx.pppActivity.createMany({
        data: toCreate.map((e) => ({
          associationId: e.associationId,
          joint: isJointBorrel(e.associationId, e.name, new Date(e.startsAt)),
          name: e.name,
          date: new Date(e.startsAt),
          startsAt: new Date(e.startsAt),
          endsAt: new Date(e.endsAt),
        })),
      });
    }
    return toCreate.length;
  });

  return NextResponse.json({ imported, found: events.length });
}
