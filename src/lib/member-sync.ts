// Bringing members over from an association's Congressus — shared by the full
// sync (Sync button, src/app/api/admin/members/sync/route.ts) and the member
// webhook (src/app/api/webhooks/congressus/[association]/route.ts), so both apply
// exactly the same rules.
import { prisma } from "./prisma";
import { seal, secretBoxConfigured } from "./secret-box";
import { rehomeCards, moveCardsToStress } from "./memberships";
import type { AssociationId } from "./associations";
import type { CongressusMember, MemberBankDetails } from "./congressus";

export type UpsertResult = "created" | "updated" | "skipped";

// Bank details are stored encrypted; without MEMBER_DATA_KEY only the student
// number is kept (the full sync reports that).
function bankFields(bank: MemberBankDetails | undefined) {
  if (!bank) return {};
  return {
    studentNumber: bank.studentNumber,
    ...(secretBoxConfigured() ? { ibanEnc: bank.iban ? seal(bank.iban) : null, bicEnc: bank.bic ? seal(bank.bic) : null } : {}),
  };
}

// Create or update one member from their Congressus object. Members without an
// email, or whose email another member of this association already uses, are
// skipped. Returns how many cards moved between memberships.
export async function upsertMember(
  association: AssociationId,
  m: CongressusMember,
  bank?: MemberBankDetails
): Promise<{ result: UpsertResult; cardsMoved: number }> {
  // No email — can't uniquely identify them.
  if (!m.email) return { result: "skipped", cardsMoved: 0 };

  const active = !m.deleted && !m.locked && !m.status?.archived && !m.status?.deceased;
  const key = { associationId: association, congressusId: m.id };
  const existing = await prisma.member.findUnique({ where: { associationId_congressusId: key } });

  if (existing) {
    await prisma.member.update({
      where: { associationId_congressusId: key },
      // A member removed earlier and now back in Congressus is live again.
      data: { firstName: m.first_name, lastName: m.last_name, email: m.email, active, ...bankFields(bank) },
    });
    // No longer active (locked / archived…): their cards go to their other,
    // active membership if they have one.
    const cardsMoved = existing.active && !active ? await rehomeCards(existing.id) : 0;
    return { result: "updated", cardsMoved };
  }

  // Email already taken by another member (data quality issue in Congressus).
  // Within this association only — the same person may also be a member of the other one.
  const emailTaken = await prisma.member.findUnique({
    where: { associationId_email: { associationId: association, email: m.email } },
  });
  if (emailTaken) return { result: "skipped", cardsMoved: 0 };

  const created = await prisma.member.create({
    data: {
      associationId: association,
      congressusId: m.id,
      firstName: m.first_name,
      lastName: m.last_name,
      email: m.email,
      active,
      ...bankFields(bank),
    },
  });
  // A Dimensie member who now joins Stress: their card moves to the new Stress
  // membership (kiosk; same rule as linking at the bar). Orders stay put.
  const cardsMoved = association === "stress" && active ? await moveCardsToStress(created) : 0;
  return { result: "created", cardsMoved };
}

// Members who left Congressus (removed there, or no longer an allowed status):
// deleted when they have no history, otherwise deactivated (purchases blocked,
// history + open invoices kept). Their cards go to their other, active membership.
export async function removeMembers(association: AssociationId, where: { congressusId: { in: number[] } | { notIn: number[] } }) {
  const gone = await prisma.member.findMany({
    where: { associationId: association, ...where, deletedAt: null },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      active: true,
      user: { select: { id: true } },
      _count: { select: { invoices: true, pppInvoices: true } },
    },
  });

  let deleted = 0;
  let deactivated = 0;
  let cardsMoved = 0;
  const toDeactivate: string[] = [];
  for (const m of gone) {
    if (m._count.invoices === 0 && m._count.pppInvoices === 0 && !m.user) {
      // Someone still in the other association keeps their card there.
      cardsMoved += await rehomeCards(m.id);
      await prisma.$transaction([
        prisma.card.deleteMany({ where: { memberId: m.id } }),
        prisma.shopSession.deleteMany({ where: { memberId: m.id } }),
        prisma.member.delete({ where: { id: m.id } }),
      ]);
      deleted++;
    } else {
      toDeactivate.push(m.id);
      if (m.active) deactivated++;
    }
  }
  for (const id of toDeactivate) cardsMoved += await rehomeCards(id);
  if (toDeactivate.length > 0) {
    await prisma.$transaction([
      prisma.member.updateMany({ where: { id: { in: toDeactivate } }, data: { active: false } }),
      // End any open kiosk shop session right away.
      prisma.shopSession.deleteMany({ where: { memberId: { in: toDeactivate } } }),
    ]);
  }
  return { gone, toDeactivate, deleted, deactivated, cardsMoved };
}
