import { createHmac, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { isAssociationId, type AssociationId } from "@/lib/associations";
import {
  bankDetailsOf,
  congressusConfig,
  fetchMember,
  hasSyncedStatus,
  memberStatusType,
  type CongressusMember,
} from "@/lib/congressus";
import { removeMembers, upsertMember } from "@/lib/member-sync";

// Congressus member webhook — Stress only (we have no webhook access in
// Dimensie's Congressus; its members come in through the Sync button):
//   https://ppp.51vo.nl/api/webhooks/congressus/stress
// Registered in Stress's Congressus for member_added, member_updated
// and member_deleted. Each call applies the same rules as the full member sync
// (src/lib/member-sync.ts) to just the member(s) in it, so the Sync button is
// only needed as an occasional check. See docs/CONGRESSUS.md → Webhooks.
//
// Every call must prove it comes from Congressus with the secret kept in
// CONGRESSUS_WEBHOOK_SECRET, either
//  - as a custom header set on the webhook: X-Webhook-Token: <secret>
//    (what the "New webhook" form in Congressus offers), or
//  - as Congressus's own signature, when the webhook has a signing secret:
//    X-Congressus-Signature = "sha256=" + hex HMAC-SHA256 of
//    "<X-Congressus-Timestamp>.<raw body>" (older than 5 minutes is refused), or
//  - as the password of its HTTP Basic auth.
// Anything but a 200 makes Congressus retry (up to 10 times).

// Associations with a member webhook, and the env var holding its secret.
const SECRET_ENV: Partial<Record<AssociationId, string>> = {
  stress: "CONGRESSUS_WEBHOOK_SECRET",
};
const MAX_AGE_S = 5 * 60;

interface WebhookCall {
  webhook_id?: number;
  webhook_event?: string;
  webhook_event_trigger?: string;
  created?: string;
  data?: unknown;
}

function signatureValid(secret: string, timestamp: string | null, signature: string | null, raw: string): boolean {
  if (!timestamp || !signature?.startsWith("sha256=")) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > MAX_AGE_S) return false;
  const expected = createHmac("sha256", secret).update(`${timestamp}.${raw}`).digest();
  const given = Buffer.from(signature.slice("sha256=".length), "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function sameSecret(given: string | null | undefined, secret: string): boolean {
  if (!given) return false;
  const a = createHmac("sha256", "cmp").update(given).digest();
  const b = createHmac("sha256", "cmp").update(secret).digest();
  return timingSafeEqual(a, b);
}

function basicPassword(header: string | null): string | null {
  if (!header?.toLowerCase().startsWith("basic ")) return null;
  const decoded = Buffer.from(header.slice(6).trim(), "base64").toString("utf8");
  const i = decoded.indexOf(":");
  return i >= 0 ? decoded.slice(i + 1) : decoded;
}

// Congressus checks the URL answers 200 when the webhook is registered.
export async function GET() {
  return NextResponse.json({ ok: true });
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ association: string }> }) {
  const { association } = await params;
  if (!isAssociationId(association) || !SECRET_ENV[association]) {
    return NextResponse.json({ error: "Unknown association" }, { status: 404 });
  }
  const secretEnv = SECRET_ENV[association];

  const raw = await req.text();
  let call: WebhookCall;
  try {
    call = JSON.parse(raw || "{}");
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  // Congressus sends data: { member: {…} } (seen live 2026-12-14); a list, or the
  // member itself, is accepted too.
  const unwrap = (d: unknown) => (d && typeof d === "object" && "member" in d ? (d as { member: unknown }).member : d);
  const items = (Array.isArray(call.data) ? call.data : call.data ? [call.data] : []).map(unwrap);

  const timestamp = req.headers.get("x-congressus-timestamp");
  const signature = req.headers.get("x-congressus-signature");
  const token = req.headers.get("x-webhook-token");
  const basic = basicPassword(req.headers.get("authorization"));
  // A call that carries nothing (the check when the webhook is registered)
  // changes nothing, so it just gets its 200.
  if (items.length === 0) return NextResponse.json({ ok: true });

  const secret = process.env[secretEnv];
  if (!secret) {
    console.error(`[webhook] ${association}: ${secretEnv} is not set — call refused`);
    return NextResponse.json({ error: "Webhook not configured" }, { status: 503 });
  }
  // Any one proof is enough: Congressus may send a signature made with its own
  // signing key next to our X-Webhook-Token header, so one that doesn't match our
  // secret mustn't overrule a matching token.
  const trusted =
    sameSecret(token, secret) || sameSecret(basic, secret) || signatureValid(secret, timestamp, signature, raw);
  if (!trusted) {
    console.warn(`[webhook] ${association}: missing, wrong or stale credentials — call refused`);
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  const trigger = call.webhook_event_trigger ?? "";
  if (!trigger.startsWith("member")) return NextResponse.json({ ok: true, ignored: trigger || "no trigger" });

  try {
    const results = [];
    for (const item of items) results.push(await applyMember(association, trigger, item as Partial<CongressusMember>));
    console.log(`[webhook] ${association} ${trigger}: ${results.join(", ") || "nothing"}`);
    return NextResponse.json({ ok: true, results });
  } catch (err) {
    // 500 → Congressus tries again later.
    console.error(`[webhook] ${association} ${trigger} failed`, err);
    return NextResponse.json({ error: "Could not apply the change" }, { status: 500 });
  }
}

async function applyMember(association: AssociationId, trigger: string, item: Partial<CongressusMember>): Promise<string> {
  const id = Number(item?.id);
  if (!Number.isInteger(id) || id <= 0) return "skipped (no member id)";
  const remove = async () => {
    const r = await removeMembers(association, { congressusId: { in: [id] } });
    return r.deleted ? `${id} deleted` : r.toDeactivate.length ? `${id} deactivated` : `${id} not here`;
  };

  if (trigger === "member_deleted") return remove();

  // Use the member from the call when it's complete; otherwise (or when the
  // bank details are needed and missing) read them once from Congressus.
  const needsBank = congressusConfig(association).billsFromSheet;
  let m = item as CongressusMember;
  const complete = m.email !== undefined && m.first_name !== undefined && memberStatusType(m) != null;
  if (!complete || (needsBank && m.bank_account === undefined)) {
    const full = await fetchMember(association, id);
    if (!full) return remove();
    m = full;
  }

  // Not (or no longer) a status this association syncs — same as leaving.
  if (m.deleted || !hasSyncedStatus(association, m)) return remove();

  const r = await upsertMember(association, m, needsBank ? bankDetailsOf(association, m) : undefined);
  return `${id} ${r.result}`;
}
