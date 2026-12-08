// Owned by workstream: sdk-webhooks. The webhook contract: which events can be subscribed to, the
// body of each delivery (public data only), the signature scheme, the limits, and the request and
// response shapes of /api/v1/developer/webhooks/*. Shared by the Worker, the developer portal
// (embed-portal) and the SDK's tests. Additive changes only: a field is added, never changed.
//
// Signature (ADR 0028), the same idea as Stripe's:
//   Safecrack-Signature: t=<unix seconds>,v1=<hex>[,v1=<hex>]
//   v1 = HMAC-SHA256(secret, "<t>.<raw body>"), lowercase hex, one entry per active secret.
import { z } from "zod";

// ---------------------------------------------------------------------------------------------
// Events

/** The eleven events of roadmap rows F9.3.01 to 11, named like the shared event envelope types. */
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
/** What the test button sends. Not subscribable: it only goes where the developer clicks. */
export const WEBHOOK_PING = "Ping" as const;
export const zWebhookEventType = z.enum(WEBHOOK_EVENT_TYPES);

/** Events that no code in this repo emits yet (their owner ships later). The mapping is ready. */
export const WIRED_WHEN_OWNERS_SHIP: readonly WebhookEventType[] = [
  "TournamentStarted",
  "TournamentCompleted",
];

// ---------------------------------------------------------------------------------------------
// Limits (ADR 0028). One place, so the Worker, the portal and the docs quote the same numbers.

export const WEBHOOK_LIMITS = {
  endpointsPerDeveloper: 5,
  /** First deliveries a single developer can cause in a day. */
  deliveriesPerDeveloperPerDay: 500,
  /**
   * Cloudflare Queues operations a day the webhooks may spend, out of the free plan's 10,000. A
   * delivery costs 3 (write, read, delete) and each retry 1 more. See docs/research/webhook-delivery.md.
   */
  queueOpsPerDay: 6_000,
  /** Operations one delivery costs when it is queued. */
  opsPerDelivery: 3,
  /** Operations one retry costs (the extra read). */
  opsPerRetry: 1,
  /** Seconds to wait before retry 1 to 5 (so 6 attempts in all). */
  retryDelaysSecs: [10, 60, 600, 3_600, 21_600] as readonly number[],
  maxAttempts: 6,
  requestTimeoutMs: 5_000,
  replaysPerDeveloperPerDay: 20,
  testsPerDeveloperPerMinute: 6,
  keepDeliveriesPerEndpoint: 100,
  disableAfterConsecutiveFailures: 20,
  disableAfterFailingSecs: 3 * 86_400,
  /** Rotation: the old secret keeps signing and verifying this long. */
  rotationGraceSecs: 24 * 3_600,
  toleranceSecs: 300,
  /** A coalesced PrizePoolUpdated is sent at most once per pool in this many seconds. */
  prizePoolCoalesceSecs: 30,
  maxUrlLength: 512,
  maxDescriptionLength: 80,
} as const;

// ---------------------------------------------------------------------------------------------
// Delivery bodies. Public data only. A wallet never appears unless the player allows it.

const pubkey = z.string().min(32).max(44);
const u64 = z.string().regex(/^\d+$/);

/**
 * A person in a webhook. A player who hid their wallet is `{ hidden: true, displayName: "Hidden
 * player", handle: null, wallet: null }`: nothing in it identifies them (research note, "Privacy").
 */
export const zWebhookPlayer = z.object({
  hidden: z.boolean(),
  displayName: z.string().nullable(),
  handle: z.string().nullable(),
  avatar: z.string(),
  wallet: pubkey.nullable(),
});
export type WebhookPlayer = z.infer<typeof zWebhookPlayer>;
export const HIDDEN_PLAYER_NAME = "Hidden player";

const roundRef = z.object({ pool: pubkey, roundId: u64, round: pubkey.optional() });
const picks = z.number().int().min(0).max(31);

export const webhookData = {
  VaultCreated: z.object({ pool: pubkey, poolId: z.number().int() }),
  VaultOpened: roundRef.extend({ lockTs: z.number().int(), endTs: z.number().int() }),
  VaultLocked: roundRef,
  TicketSubmitted: roundRef.extend({
    picks,
    player: zWebhookPlayer,
    /** The ticket account. Null when the player hid their wallet (an address would let anyone test a guess). */
    ticket: pubkey.nullable(),
  }),
  TicketConfirmed: roundRef.extend({
    picks: picks.optional(),
    player: zWebhookPlayer,
    ticket: pubkey.nullable(),
  }),
  VaultSettled: roundRef.extend({
    resultMask: z.number().int().min(0).max(31),
    paidScore: z.number().int(),
    winners: z.number().int().min(0),
    share: u64,
    pot: u64,
  }),
  WinnerIdentified: roundRef.extend({
    score: z.number().int(),
    player: zWebhookPlayer,
    ticket: pubkey.nullable(),
  }),
  PrizePoolUpdated: z.object({ pool: pubkey, carry: u64 }),
  TournamentStarted: z.object({ tournamentId: z.string() }),
  TournamentCompleted: z.object({ tournamentId: z.string() }),
  AchievementUnlocked: z.object({ achievementId: z.string(), player: zWebhookPlayer }),
} satisfies Record<WebhookEventType, z.ZodType>;

export const zPingData = z.object({ message: z.string() });

function body<T extends WebhookEventType | typeof WEBHOOK_PING>(type: T, data: z.ZodType) {
  return z.object({
    id: z.string().min(1),
    type: z.literal(type),
    version: z.literal(1),
    occurredAt: z.iso.datetime(),
    source: z.enum(["chain", "app"]),
    data,
  });
}

/** The JSON body of every delivery: the shared event envelope with a privacy-checked `data`. */
export const webhookBodySchemas = {
  ...Object.fromEntries(WEBHOOK_EVENT_TYPES.map((t) => [t, body(t, webhookData[t])])),
  Ping: body(WEBHOOK_PING, zPingData),
} as {
  [T in WebhookEventType]: ReturnType<typeof body<T>>;
} & { Ping: ReturnType<typeof body<"Ping">> };

export type WebhookData<T extends WebhookEventType> = z.infer<(typeof webhookData)[T]>;
export type WebhookEnvelope<T extends WebhookEventType | "Ping" = WebhookEventType | "Ping"> =
  T extends WebhookEventType
    ? {
        id: string;
        type: T;
        version: 1;
        occurredAt: string;
        source: "chain" | "app";
        data: WebhookData<T>;
      }
    : {
        id: string;
        type: "Ping";
        version: 1;
        occurredAt: string;
        source: "app";
        data: z.infer<typeof zPingData>;
      };
export type WebhookEvent = { [T in WebhookEventType | "Ping"]: WebhookEnvelope<T> }[
  | WebhookEventType
  | "Ping"];

// ---------------------------------------------------------------------------------------------
// Headers

export const HEADER_SIGNATURE = "safecrack-signature";
export const HEADER_EVENT_ID = "safecrack-event-id";
export const HEADER_EVENT_TYPE = "safecrack-event-type";
export const HEADER_ATTEMPT = "safecrack-delivery-attempt";

// ---------------------------------------------------------------------------------------------
// Secrets and signatures (WebCrypto only: Workers, Node 20+, browsers, Deno and Bun all have it)

// This package compiles with the ES2022 lib only (no DOM, no Workers types), so the few platform
// globals used here are declared by shape. The runtime ones are the real WebCrypto objects.
type CryptoKey = object;
declare const crypto: {
  subtle: {
    importKey(
      format: "raw",
      key: Uint8Array<ArrayBuffer>,
      algorithm: { name: "HMAC"; hash: "SHA-256" },
      extractable: boolean,
      usages: ("sign" | "verify")[],
    ): Promise<CryptoKey>;
    sign(algorithm: "HMAC", key: CryptoKey, data: Uint8Array<ArrayBuffer>): Promise<ArrayBuffer>;
    verify(
      algorithm: "HMAC",
      key: CryptoKey,
      signature: Uint8Array<ArrayBuffer>,
      data: Uint8Array<ArrayBuffer>,
    ): Promise<boolean>;
  };
};
declare const TextEncoder: new () => { encode(input: string): Uint8Array<ArrayBuffer> };
declare function btoa(data: string): string;

const enc = new TextEncoder();

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const hex = (bytes: ArrayBuffer): string =>
  [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

async function hmacKey(secret: string, usage: "sign" | "verify"): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    [usage],
  );
}

/** `HMAC-SHA256(master, "<endpointId>:<version>")` as `whsec_<base64url>`. Nothing secret is stored. */
export async function deriveWebhookSecret(
  master: string,
  endpointId: string,
  version: number,
): Promise<string> {
  const mac = await crypto.subtle.sign(
    "HMAC",
    await hmacKey(master, "sign"),
    enc.encode(`${endpointId}:${version}`),
  );
  return `whsec_${b64url(new Uint8Array(mac))}`;
}

/** The hex v1 signature of one secret over `"<t>.<body>"`. */
export async function signatureFor(secret: string, t: number, rawBody: string): Promise<string> {
  return hex(
    await crypto.subtle.sign("HMAC", await hmacKey(secret, "sign"), enc.encode(`${t}.${rawBody}`)),
  );
}

/** `t=...,v1=...[,v1=...]`: one v1 per secret that is currently valid (two during a rotation). */
export async function signatureHeader(
  secrets: readonly string[],
  t: number,
  rawBody: string,
): Promise<string> {
  const sigs = await Promise.all(secrets.map((s) => signatureFor(s, t, rawBody)));
  return `t=${t},${sigs.map((s) => `v1=${s}`).join(",")}`;
}

export type VerifyResult =
  | { ok: true; timestamp: number }
  | { ok: false; reason: "malformed" | "stale" | "mismatch" };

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
    // Anything else (v0, unknown keys) is ignored on purpose, like Stripe's header.
  }
  return t === null || v1.length === 0 ? null : { t, v1 };
}

const fromHex = (h: string): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
};

/**
 * Check a delivery. `secrets` is one string or several (while you rotate). The compare uses
 * `crypto.subtle.verify`, which is constant time. `now` is injectable for tests.
 */
export async function verifyWebhookSignature(
  rawBody: string,
  header: string,
  secrets: string | readonly string[],
  opts: { toleranceSecs?: number; now?: number } = {},
): Promise<VerifyResult> {
  const parsed = parseHeader(header);
  if (!parsed) return { ok: false, reason: "malformed" };
  const list = typeof secrets === "string" ? [secrets] : secrets;
  const signed = enc.encode(`${parsed.t}.${rawBody}`);
  let matched = false;
  for (const secret of list) {
    const key = await hmacKey(secret, "verify");
    for (const sig of parsed.v1) {
      if (await crypto.subtle.verify("HMAC", key, fromHex(sig), signed)) matched = true;
    }
  }
  if (!matched) return { ok: false, reason: "mismatch" };
  const tolerance = opts.toleranceSecs ?? WEBHOOK_LIMITS.toleranceSecs;
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - parsed.t) > tolerance) return { ok: false, reason: "stale" };
  return { ok: true, timestamp: parsed.t };
}

// ---------------------------------------------------------------------------------------------
// Developer routes: /api/v1/developer/webhooks/* (the session cookie, same origin as /developer/keys)

export const DELIVERY_STATUSES = ["pending", "ok", "retrying", "dead"] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];
/** Why a delivery is `dead`. `budget`: the daily queue allowance was spent. */
export const DEAD_REASONS = [
  "retries",
  "budget",
  "gone",
  "disabled",
  "blocked_url",
  "queue",
  "stale",
  "config",
] as const;
export type DeadReason = (typeof DEAD_REASONS)[number];

const zEventList = z
  .array(zWebhookEventType)
  .min(1)
  .max(WEBHOOK_EVENT_TYPES.length)
  .transform((l) => [...new Set(l)]);

export const zCreateEndpoint = z.object({
  url: z.string().trim().min(8).max(WEBHOOK_LIMITS.maxUrlLength),
  /** Omit for every event. */
  events: zEventList.optional(),
  description: z.string().trim().max(WEBHOOK_LIMITS.maxDescriptionLength).optional(),
});

export const zUpdateEndpoint = z
  .object({
    url: z.string().trim().min(8).max(WEBHOOK_LIMITS.maxUrlLength),
    events: zEventList,
    description: z.string().trim().max(WEBHOOK_LIMITS.maxDescriptionLength).nullable(),
    /** `true` turns a disabled endpoint back on and clears its failure count. */
    active: z.boolean(),
  })
  .partial()
  .refine((o) => Object.keys(o).length > 0, "nothing to change");

export const zEndpointView = z.object({
  id: z.string(),
  url: z.string(),
  events: z.array(zWebhookEventType),
  description: z.string().nullable(),
  active: z.boolean(),
  secretVersion: z.number().int(),
  /** Unix seconds until which the previous secret still signs, or null. */
  previousSecretUntil: z.number().int().nullable(),
  consecutiveFailures: z.number().int(),
  disabledAt: z.number().int().nullable(),
  disabledReason: z.string().nullable(),
  createdAt: z.number().int(),
});
export type EndpointView = z.infer<typeof zEndpointView>;

/** The only responses that carry a secret: creating an endpoint and rotating it. */
export const zCreatedEndpoint = z.object({ endpoint: zEndpointView, secret: z.string() });

export const zDeliveryView = z.object({
  id: z.string(),
  endpointId: z.string(),
  eventId: z.string(),
  eventType: z.string(),
  status: z.enum(DELIVERY_STATUSES),
  attempts: z.number().int(),
  lastStatus: z.number().int().nullable(),
  lastError: z.string().nullable(),
  reason: z.enum(DEAD_REASONS).nullable(),
  nextAt: z.number().int().nullable(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});
export type DeliveryView = z.infer<typeof zDeliveryView>;

export const zDeliveriesQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().max(100).optional(),
  status: z.enum(DELIVERY_STATUSES).optional(),
});

export const zTestResult = z.object({
  ok: z.boolean(),
  /** HTTP status the endpoint answered, null when it could not be reached. */
  status: z.number().int().nullable(),
  ms: z.number().int(),
  error: z.string().nullable(),
});
export type TestResult = z.infer<typeof zTestResult>;

// ---------------------------------------------------------------------------------------------
// Event poll (the SDK's `events.poll`): GET /api/v1/public/events?after=<cursor>&types=A,B&limit=50

export const zEventsQuery = z.object({
  after: z
    .string()
    .regex(/^\d{1,15}$/)
    .optional(),
  types: z.string().max(400).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export const zEventsPage = z.object({
  data: z.array(z.custom<WebhookEvent>()),
  /** Send this as `after` next time. Same as the request's when nothing is new. */
  next: z.string(),
});
