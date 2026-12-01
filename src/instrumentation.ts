// Runs once when the server starts. Closes finished borrels every hour
// (src/lib/auto-close.ts) — the activity lists and the month-end export also do it.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { closeFinishedBorrels } = await import("./lib/auto-close");
  const run = () => closeFinishedBorrels(new Date(), { force: true }).catch((err) => console.error("[auto-close] failed", err));
  setTimeout(run, 30_000); // after start-up (migrations are done by then)
  setInterval(run, 60 * 60 * 1000).unref?.();
}
