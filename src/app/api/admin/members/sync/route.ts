import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { fetchAllMembers, fetchBankDetails, congressusConfig, congressusConfigured, type MemberBankDetails } from "@/lib/congressus";
import { secretBoxConfigured } from "@/lib/secret-box";
import { isAssociationId, type AssociationId } from "@/lib/associations";
import { upsertMember, removeMembers } from "@/lib/member-sync";
import { requireMemberAdmin } from "@/lib/auth";
import { inScope } from "@/lib/scope";

// Sync ONE association's members from its own Congressus. Body: { association }
// ("stress" | "dimensie", default "stress"). Everything — matching, the email
// clash check and the clean-up of members no longer in Congressus — stays within
// that association, so syncing Stress never touches Dimensie members and vice versa.
export async function POST(req: NextRequest) {
  const ctx = await requireMemberAdmin();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const association: unknown = body?.association ?? "stress";
  if (!isAssociationId(association) || !inScope(ctx.scope, association)) {
    return NextResponse.json({ error: "Unknown association" }, { status: 400 });
  }
  if (!congressusConfigured(association)) {
    return NextResponse.json({ error: `No Congressus API key configured for ${association}.` }, { status: 400 });
  }

  // Throws if any Congressus page fails, so a partial list never reaches the prune.
  let members: Awaited<ReturnType<typeof fetchAllMembers>>;
  try {
    members = await fetchAllMembers(association);
  } catch (err) {
    console.error(`Member sync (${association}): Congressus fetch failed`, err);
    return NextResponse.json({ error: "Could not fetch members from Congressus — nothing was changed." }, { status: 502 });
  }

  // Associations that bill from a sheet (Dimensie) also need each member's IBAN,
  // BIC and student number. Bank details are stored encrypted — without
  // MEMBER_DATA_KEY they're left as they are (and the sync says so).
  let bank: Map<number, MemberBankDetails> | null = null;
  let bankWarning: string | null = null;
  if (congressusConfig(association).billsFromSheet) {
    try {
      bank = await fetchBankDetails(association, members);
    } catch (err) {
      console.error(`Member sync (${association}): fetching bank details failed`, err);
      return NextResponse.json({ error: "Could not fetch members' bank details from Congressus — nothing was changed." }, { status: 502 });
    }
    if (!secretBoxConfigured()) bankWarning = "Bank details not stored: MEMBER_DATA_KEY is not set on the server.";
  }
  // ── Remove members that are no longer in Congressus ─────────────────────────
  // (removed there, or no longer an allowed member status). Otherwise they could
  // keep buying with no way to invoice them. Done before the upsert so a stale
  // record doesn't block a new member re-using its email.
  const prune = await pruneMissingMembers(association, new Set(members.map((m) => m.id)));

  let created = 0;
  let updated = 0;
  let skipped = 0;
  let cardsMoved = prune.cardsMoved;

  for (const m of members) {
    try {
      const r = await upsertMember(association, m, bank?.get(m.id));
      cardsMoved += r.cardsMoved;
      if (r.result === "created") created++;
      else if (r.result === "updated") updated++;
      else skipped++;
    } catch (err) {
      console.error(`Failed to sync member ${m.id}:`, err);
      skipped++;
    }
  }

  const withoutIban = bank ? [...bank.values()].filter((b) => !b.iban).length : null;
  return NextResponse.json({
    ok: true,
    association,
    created,
    updated,
    skipped,
    total: members.length,
    ...prune,
    cardsMoved,
    withoutIban,
    bankWarning,
  });
}

// Members in our DB but not in the Congressus list: deleted when they have no
// history, otherwise deactivated (see removeMembers).
// Skipped when the list looks implausibly small, so an API hiccup can't wipe everyone.
async function pruneMissingMembers(association: AssociationId, congressusIds: Set<number>) {
  const activeCount = await prisma.member.count({ where: { associationId: association, active: true } });
  if (congressusIds.size === 0 || congressusIds.size < activeCount / 2) {
    return {
      deleted: 0,
      deactivated: 0,
      openInvoices: [] as { name: string; openCents: number }[],
      cardsMoved: 0,
      pruneSkipped: `Congressus returned ${congressusIds.size} members vs ${activeCount} active here — clean-up skipped as a safety measure.`,
    };
  }

  const { gone, toDeactivate, deleted, deactivated, cardsMoved } = await removeMembers(association, {
    congressusId: { notIn: [...congressusIds] },
  });
  // Deactivated members who still owe money that hasn't been exported yet.
  const [sss, ppp] = await Promise.all([
    prisma.saleInvoice.groupBy({
      by: ["memberId"],
      where: { memberId: { in: toDeactivate }, status: { in: ["CONFIRMED", "EXPORTING"] } },
      _sum: { totalCents: true },
    }),
    prisma.pppInvoice.groupBy({
      by: ["memberId"],
      where: { memberId: { in: toDeactivate }, status: { in: ["CONFIRMED", "EXPORTING"] } },
      _sum: { totalCents: true },
    }),
  ]);
  const open = new Map<string, number>();
  for (const r of [...sss, ...ppp]) open.set(r.memberId, (open.get(r.memberId) ?? 0) + (r._sum.totalCents ?? 0));
  const openInvoices = gone
    .filter((m) => (open.get(m.id) ?? 0) > 0)
    .map((m) => ({ name: `${m.firstName} ${m.lastName}`.trim(), openCents: open.get(m.id) ?? 0 }));

  return { deleted, deactivated, openInvoices, cardsMoved, pruneSkipped: null as string | null };
}
