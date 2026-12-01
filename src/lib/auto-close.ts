import { prisma } from "./prisma";

// Borrels close automatically 2 days after they ended (endsAt, or the start `date`
// when there's no end time), so a borrel nobody closed is still billed by the
// month-end export (which only bills closed borrels). Closing is the same as a
// bartender pressing "close": the borrel leaves the POS and only an admin can
// reopen it. Runs hourly (src/instrumentation.ts), before the month-end export,
// and when the activity lists load.
export const AUTO_CLOSE_AFTER_MS = 2 * 24 * 3600 * 1000;

let last = 0;

export async function closeFinishedBorrels(now = new Date(), { force = false } = {}) {
  // The lists call this on every load: at most once a minute is plenty.
  if (!force && now.getTime() - last < 60_000) return 0;
  last = now.getTime();
  const before = new Date(now.getTime() - AUTO_CLOSE_AFTER_MS);
  const { count } = await prisma.pppActivity.updateMany({
    where: {
      status: "OPEN",
      OR: [{ endsAt: { lt: before } }, { endsAt: null, date: { lt: before } }],
    },
    data: { status: "CLOSED" },
  });
  if (count) console.log(`[auto-close] closed ${count} borrel(s) that ended over 2 days ago`);
  return count;
}
