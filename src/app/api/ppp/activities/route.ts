import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireBartender } from "@/lib/auth";
import { activityVisibleWhere, posScope } from "@/lib/scope";

// List activities for the bartender selector. OPEN first, and since auto-imported
// Alexia borrels are all upcoming, OPEN ones are sorted SOONEST first (so today's
// borrel sits at the top); CLOSED ones most-recent first.
//
// The selector shows only TODAY's borrels — plus any still-OPEN borrel that
// started before today, so a borrel running past midnight stays accessible while
// it's open. Everything else (future/old borrels) is hidden from bartenders;
// admins still see every activity on the admin Activities page.
export async function GET() {
  const user = await requireBartender();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const startOfTomorrow = new Date(startOfToday);
  startOfTomorrow.setDate(startOfTomorrow.getDate() + 1);
  const carryoverFloor = new Date(startOfToday);
  carryoverFloor.setDate(carryoverFloor.getDate() - 1); // yesterday 00:00

  const activities = await prisma.pppActivity.findMany({
    where: {
      AND: [
        activityVisibleWhere(posScope(user)),
        {
          OR: [
            // Today's borrels (any status).
            { date: { gte: startOfToday, lt: startOfTomorrow } },
            // A borrel that started before today but is still open (ran past midnight).
            { status: "OPEN", date: { gte: carryoverFloor, lt: startOfToday } },
          ],
        },
      ],
    },
    include: { _count: { select: { invoices: true } } },
  });

  activities.sort((a, b) => {
    if (a.status !== b.status) return a.status === "OPEN" ? -1 : 1;
    const da = a.date.getTime();
    const db = b.date.getTime();
    return a.status === "OPEN" ? da - db : db - da; // OPEN asc, CLOSED desc
  });

  return NextResponse.json({ activities });
}

// Create an activity. Body: { name }
export async function POST(req: NextRequest) {
  const user = await requireBartender();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { name, date } = await req.json();
  const trimmed = (name ?? "").trim();
  if (!trimmed) {
    return NextResponse.json({ error: "Name is required" }, { status: 400 });
  }
  // Optional day (YYYY-MM-DD) to prepare a borrel ahead (not in Alexia, e.g. a
  // charity borrel); default now. Stored mid-afternoon so it's that day in NL.
  let when: Date | undefined;
  if (date !== undefined && date !== null && date !== "") {
    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return NextResponse.json({ error: "date must be YYYY-MM-DD" }, { status: 400 });
    }
    when = new Date(`${date}T15:00:00Z`);
    const days = (when.getTime() - Date.now()) / 86_400_000;
    if (!Number.isFinite(days) || days < -7 || days > 366) {
      return NextResponse.json({ error: "Pick a date within the next year" }, { status: 400 });
    }
  }

  // Hosted by the bartender's association (Stress for unscoped admins).
  const activity = await prisma.pppActivity.create({
    data: { name: trimmed, associationId: posScope(user) ?? "stress", ...(when ? { date: when } : {}) },
  });
  return NextResponse.json({ activity });
}
