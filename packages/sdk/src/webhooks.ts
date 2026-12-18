// Webhook bodies and the signature check. Same scheme as Stripe's:
//   Safecrack-Signature: t=<unix seconds>,v1=<hex>[,v1=<hex>]
//   v1 = HMAC-SHA256(secret, "<t>.<raw body>")
// Uses WebCrypto only (Node 18+, Deno, Bun, Workers, browsers). Keep the secret on your server.
import { WebhookSignatureError } from "./errors.js";

export const WEBHOOK_EVENT_TYPES = [
  "VaultCreated",
  "VaultOpened",
  "VaultLocked",
  "TicketSubmitted",
  "TicketConfirmed",
  "VaultSettled",
  "WinnerIdentified",
  "PrizePoolUpdated",
  "TournamentStarted",
  "TournamentCompleted",
  "AchievementUnlocked",
] as const;
export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number];

/** A player inside a webhook. A player who hid their wallet is `hidden: true` with nothing else. */
export interface WebhookPlayer {
  hidden: boolean;
  displayName: string | null;
  handle: string | null;
  avatar: string;
  wallet: string | null;
}

interface RoundRef {
  pool: string;
  /** u64 as text. */
  roundId: string;
  round?: string;
}

export interface WebhookDataMap {
  VaultCreated: { pool: string; poolId: number };
  VaultOpened: RoundRef & { lockTs: number; endTs: number };
  VaultLocked: RoundRef;
  TicketSubmitted: RoundRef & { picks: number; player: WebhookPlayer; ticket: string | null };
  TicketConfirmed: RoundRef & { picks?: number; player: WebhookPlayer; ticket: string | null };
  VaultSettled: RoundRef & {
    resultMask: number;
    paidScore: number;
    winners: number;
    share: string;
    pot: string;
  };
  WinnerIdentified: RoundRef & { score: number; player: WebhookPlayer; ticket: string | null };
  PrizePoolUpdated: { pool: string; carry: string };
  TournamentStarted: { tournamentId: string };
  TournamentCompleted: { tournamentId: string };
  AchievementUnlocked: { achievementId: string; player: WebhookPlayer };
  Ping: { message: string };
}

export type WebhookEnvelope<T extends keyof WebhookDataMap = keyof WebhookDataMap> = {
  [K in T]: {
    id: string;
    type: K;
    version: 1;
    occurredAt: string;
    source: "chain" | "app";
    data: WebhookDataMap[K];
  };
}[T];
/** What `verifyWebhook` and `events.poll` give you: switch on `type` to narrow `data`. */
export type WebhookEvent = WebhookEnvelope;

export const HEADERS = {
  signature: "safecrack-signature",
  eventId: "safecrack-event-id",
  eventType: "safecrack-event-type",
  attempt: "safecrack-delivery-attempt",
} as const;

export interface VerifyOptions {
  /** Seconds a signature stays valid. Default 300. */
  toleranceSecs?: number;
  /** Unix seconds; for tests. */
  now?: number;
}

const enc = new TextEncoder();

function parseHeader(header: string): { t: number; v1: string[] } | null {
  let t: number | null = null;
  const v1: string[] = [];
  for (const part of header.split(",")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k === "t" && /^\d{1,12}$/.test(v)) t = Number(v);
    else if (k === "v1" && /^[0-9a-f]{64}$/.test(v)) v1.push(v);
  }
  return t === null || v1.length === 0 ? null : { t, v1 };
}

function fromHex(h: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/**
 * Check a delivery and return its parsed body. Pass the **raw** request body (before any JSON
 * parsing), the `Safecrack-Signature` header and your endpoint's secret. `secret` may be a list:
 * during a rotation, give the new and the old one. The compare is constant time
 * (`crypto.subtle.verify`). Throws `WebhookSignatureError` when anything is off.
 */
export async function verifyWebhook(
  rawBody: string,
  header: string | null | undefined,
  secret: string | readonly string[],
  opts: VerifyOptions = {},
): Promise<WebhookEvent> {
  const parsed = header ? parseHeader(header) : null;
  if (!parsed) throw new WebhookSignatureError("malformed");
  const signed = enc.encode(`${parsed.t}.${rawBody}`);
  let matched = false;
  for (const s of typeof secret === "string" ? [secret] : secret) {
    const key = await crypto.subtle.importKey(
      "raw",
      enc.encode(s),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"],
    );
    for (const sig of parsed.v1) {
      if (await crypto.subtle.verify("HMAC", key, fromHex(sig), signed)) matched = true;
    }
  }
  if (!matched) throw new WebhookSignatureError("mismatch");
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - parsed.t) > (opts.toleranceSecs ?? 300)) {
    throw new WebhookSignatureError("stale");
  }
  let event: unknown;
  try {
    event = JSON.parse(rawBody);
  } catch {
    throw new WebhookSignatureError("bad_body");
  }
  if (
    typeof event !== "object" ||
    event === null ||
    typeof (event as { id?: unknown }).id !== "string" ||
    typeof (event as { type?: unknown }).type !== "string"
  ) {
    throw new WebhookSignatureError("bad_body");
  }
  return event as WebhookEvent;
}

/** Sign a body the way Safecrack does. For your own tests of your handler. */
export async function signWebhook(
  rawBody: string,
  secret: string,
  t: number = Math.floor(Date.now() / 1000),
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${rawBody}`)));
  return `t=${t},v1=${[...mac].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}
