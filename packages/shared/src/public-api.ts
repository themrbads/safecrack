// Owned by workstream: public-api. The public REST API's contract: key format, scopes, tiers,
// paging and the zod schemas of every response. Shared with the SDK (sdk-webhooks) and the
// developer portal (embed-portal), so a field is only ever added, never changed or removed.
//
// A key looks like  sk_live_<43 base64url chars><6 base62 chars>
//                   |kind  | 32 random bytes     | CRC32 of the 43 chars
// The checksum lets a client, a log scrubber or a secret scanner tell a real-looking key from
// noise without asking the server (GitHub's token format works the same way).
import { z } from "zod";

// ---------------------------------------------------------------------------------------------
// Key format

export const KEY_KINDS = ["live", "test"] as const;
export type KeyKind = (typeof KEY_KINDS)[number];
export const KEY_PREFIX: Record<KeyKind, string> = { live: "sk_live_", test: "sk_test_" };
const BODY_LEN = 43; // 32 bytes as base64url, no padding
const CHECK_LEN = 6; // a 32-bit CRC needs at most 6 base62 digits
const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
/** Characters of the random part shown in the portal and logs ("sk_live_AbCd1234…"). */
export const DISPLAY_PREFIX_LEN = 8;

let crcTable: Uint32Array | undefined;
function crc32(s: string): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < s.length; i++) {
    crc = (crcTable[(crc ^ s.charCodeAt(i)) & 0xff] as number) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function base62(n: number): string {
  let out = "";
  let v = n;
  for (let i = 0; i < CHECK_LEN; i++) {
    out = BASE62[v % 62] + out;
    v = Math.floor(v / 62);
  }
  return out;
}

/** Build a key from 32 random bytes. The caller supplies the bytes (crypto.getRandomValues). */
export function formatApiKey(kind: KeyKind, bytes: Uint8Array): string {
  if (bytes.length !== 32) throw new Error("a key needs 32 random bytes");
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let body = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const n = ((bytes[i] as number) << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    body +=
      A.charAt((n >> 18) & 63) +
      A.charAt((n >> 12) & 63) +
      A.charAt((n >> 6) & 63) +
      A.charAt(n & 63);
  }
  body = body.slice(0, BODY_LEN); // 32 bytes = 42 full characters plus 2 bits, no padding
  return `${KEY_PREFIX[kind]}${body}${base62(crc32(body))}`;
}

/** Shape and checksum only; says nothing about whether the key exists. */
export function parseApiKey(key: string): { kind: KeyKind; display: string } | null {
  for (const kind of KEY_KINDS) {
    const p = KEY_PREFIX[kind];
    if (!key.startsWith(p) || key.length !== p.length + BODY_LEN + CHECK_LEN) continue;
    const body = key.slice(p.length, p.length + BODY_LEN);
    if (!/^[A-Za-z0-9_-]+$/.test(body)) return null;
    if (key.slice(p.length + BODY_LEN) !== base62(crc32(body))) return null;
    return { kind, display: `${p}${body.slice(0, DISPLAY_PREFIX_LEN)}` };
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Scopes and tiers

/** One scope per family of routes. A new key gets every scope unless the developer narrows it. */
export const PUBLIC_SCOPES = [
  "vaults:read",
  "profiles:read",
  "stats:read",
  "leaderboards:read",
  "tournaments:read",
  "communities:read",
  "verify:read",
  "datasets:read",
] as const;
export type PublicScope = (typeof PUBLIC_SCOPES)[number];
export const zScope = z.enum(PUBLIC_SCOPES);

/** Route groups, for usage counters (`api_usage_daily.route_group`). */
export const ROUTE_GROUPS = [
  "meta",
  "vaults",
  "profiles",
  "leaderboards",
  "tournaments",
  "communities",
  "verify",
  "datasets",
] as const;
export type RouteGroup = (typeof ROUTE_GROUPS)[number];

export const TIERS = ["sandbox", "free", "partner"] as const;
export type Tier = (typeof TIERS)[number];
export interface TierLimits {
  perMinute: number;
  perDay: number;
}
/** Calls per key. `sandbox` is what every sk_test_ key gets. `anonymous` is per IP, no key. */
export const TIER_LIMITS: Record<Tier | "anonymous", TierLimits> = {
  anonymous: { perMinute: 20, perDay: 0 }, // no daily counter without a key
  sandbox: { perMinute: 30, perDay: 1_000 },
  free: { perMinute: 60, perDay: 5_000 },
  partner: { perMinute: 600, perDay: 100_000 },
};

/** Most active keys of each kind one developer holds, and live keys in all (free-limit guard). */
export const MAX_KEYS_PER_DEVELOPER = 3;
export const MAX_LIVE_KEYS_TOTAL = 200;

// ---------------------------------------------------------------------------------------------
// Paging

export const PAGE_MAX = 100;
export const zPageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(PAGE_MAX).default(20),
  cursor: z.string().max(200).optional(),
});
/** Every list answers `{ data, next }`: `next` is the cursor of the following page, or null. */
export const pageOf = <T extends z.ZodType>(item: T) =>
  z.object({ data: z.array(item), next: z.string().nullable() });

// ---------------------------------------------------------------------------------------------
// Responses

export const zPublicError = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
    requestId: z.string().optional(),
  }),
});

export const zPublicHealth = z.object({
  ok: z.literal(true),
  version: z.string(),
  /** `anonymous`, `sandbox`, `free` or `partner`: what limits this call ran under. */
  tier: z.enum(["anonymous", ...TIERS]),
  /** Echoes the display prefix of the key, never the key. Null for an anonymous call. */
  key: z.string().nullable(),
});
export type PublicHealth = z.infer<typeof zPublicHealth>;

// Developer account and keys (session cookie, same origin; the portal calls these).

export const zRegisterDeveloper = z.object({
  name: z.string().trim().min(2).max(60),
  /** Optional contact the team may use for abuse or outage notices. Never shown publicly. */
  contact: z.string().trim().max(120).optional(),
  acceptTerms: z.literal(true),
  turnstileToken: z.string().max(2048).optional(),
});

export const zDeveloper = z.object({
  name: z.string(),
  contact: z.string().nullable(),
  status: z.enum(["active", "suspended"]),
  acceptedTermsAt: z.number().int(),
});

export const zCreateKey = z.object({
  name: z.string().trim().min(1).max(40),
  kind: z.enum(KEY_KINDS).default("live"),
  scopes: z.array(zScope).min(1).max(PUBLIC_SCOPES.length).optional(),
});

export const zApiKey = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(KEY_KINDS),
  /** "sk_live_AbCd1234": enough to recognise a key, useless to use one. */
  prefix: z.string(),
  scopes: z.array(zScope),
  tier: z.enum(TIERS),
  createdAt: z.number().int(),
  lastUsedAt: z.number().int().nullable(),
  /** Set once revoked, or in the future while a rotated key is in its grace period. */
  revokedAt: z.number().int().nullable(),
});
export type ApiKeyView = z.infer<typeof zApiKey>;

/** The only response that ever carries a whole key. It is never stored and cannot be read again. */
export const zCreatedKey = z.object({ key: z.string(), apiKey: zApiKey });

export const zRotateKey = z.object({
  /** Hours the old key keeps working so a deploy can switch over. 0 revokes it at once. */
  graceHours: z.number().int().min(0).max(72).default(24),
});

export const zUsageQuery = z.object({ days: z.coerce.number().int().min(1).max(90).default(30) });
export const zUsage = z.object({
  days: z.number().int(),
  rows: z.array(
    z.object({
      keyId: z.string(),
      day: z.string(),
      routeGroup: z.enum(ROUTE_GROUPS),
      calls: z.number().int(),
      errors: z.number().int(),
      throttled: z.number().int(),
    }),
  ),
});

// ---------------------------------------------------------------------------------------------
// Vaults (scope vaults:read). A vault is one round of a pool: five calls, a lock time, a result.

export const zVaultStatus = z.enum(["upcoming", "active", "settled", "void"]);
export type VaultStatus = z.infer<typeof zVaultStatus>;

export const zQuestion = z.object({
  /** 1 to 5. */
  n: z.number().int(),
  label: z.string(),
  /** SOL, BTC, pair or other. */
  asset: z.string(),
});

export const zVault = z.object({
  /** The round account on chain. Null for an upcoming vault that has not opened yet. */
  address: z.string().nullable(),
  pool: z.string(),
  /** u64 as text. */
  roundId: z.string().nullable(),
  /** classic, or the id of a special vault mode. */
  mode: z.string(),
  status: zVaultStatus,
  /** Unix seconds when tickets stop. */
  lockTs: z.number().int().nullable(),
  /** Unix seconds when the vault can settle. */
  endTs: z.number().int().nullable(),
  /** Price of one ticket, in the smallest unit of play-USDC (text). */
  stake: z.string(),
  tickets: z.number().int(),
  questions: z.array(zQuestion),
});
export type PublicVault = z.infer<typeof zVault>;

const zPricePoint = z.object({
  price: z.string(),
  expo: z.number().int(),
  value: z.number(),
  publishTs: z.number().int(),
});
export const zVaultPrice = z.object({
  asset: z.string(),
  start: zPricePoint.nullable(),
  end: zPricePoint.nullable(),
  moveBps: z.number().int().nullable(),
});

export const zVaultDetail = zVault.extend({
  closedAt: z.number().int().nullable(),
  /** "YNYNY", question 1 first. Null until settled. */
  result: z.string().nullable(),
  pot: z.string().nullable(),
  winners: z.number().int().nullable(),
  prices: z.array(zVaultPrice),
});
export type PublicVaultDetail = z.infer<typeof zVaultDetail>;

export const zVaultResult = z.object({
  address: z.string(),
  roundId: z.string().nullable(),
  status: zVaultStatus,
  result: z.string().nullable(),
  answers: z.array(
    z.object({ n: z.number().int(), label: z.string(), answer: z.enum(["yes", "no"]).nullable() }),
  ),
  /** What the perfect tickets split, in the smallest unit (text). */
  pot: z.string().nullable(),
  winners: z.number().int().nullable(),
  /** Paid to each winner (text). */
  share: z.string().nullable(),
  /** The best score paid (0 to 5); 255 means nobody was paid and the pot rolled over. */
  paidScore: z.number().int().nullable(),
  closedAt: z.number().int().nullable(),
  prices: z.array(zVaultPrice),
});

export const zVaultCrowd = z.object({
  address: z.string(),
  roundId: z.string().nullable(),
  status: zVaultStatus,
  tickets: z.number().int(),
  legs: z.array(
    z.object({
      n: z.number().int(),
      yes: z.number().int(),
      no: z.number().int(),
      yesPct: z.number().nullable(),
      majority: z.enum(["yes", "no", "tie"]).nullable(),
      /** At least 70% of tickets agreed. */
      consensus: z.boolean(),
      /** Whether the majority was right. Null until settled, or on a tie. */
      majorityRight: z.boolean().nullable(),
    }),
  ),
  majorityRight: z.number().int().nullable(),
  calls: z.number().int().nullable(),
  crowdWrong: z.boolean().nullable(),
  /** The yes share building up to lock (only where the insights rollup has run). */
  curve: z.array(
    z.object({
      minutesBefore: z.number().int(),
      tickets: z.number().int(),
      yesPct: z.array(z.number().nullable()),
    }),
  ),
});

// ---------------------------------------------------------------------------------------------
// People, stats, boards, communities, tournaments

/** A player as the public API shows them. `wallet` is null when the owner hid it or the profile is private. */
export const zPublicPerson = z.object({
  handle: z.string().nullable(),
  displayName: z.string().nullable(),
  avatar: z.string(),
  wallet: z.string().nullable(),
});
export type PublicPerson = z.infer<typeof zPublicPerson>;

export const zProfile = z.object({
  person: zPublicPerson,
  bio: z.string().nullable(),
  /** Unix seconds. */
  createdAt: z.number().int().nullable(),
});

const zTally = z.object({
  correct: z.number().int(),
  total: z.number().int(),
  pct: z.number().nullable(),
});
export const zStats = z.object({
  /** Null when the player's wallet is hidden: chain-derived numbers could be traced back to it. */
  stats: z
    .object({
      totals: z.object({
        vaults: z.number().int(),
        tickets: z.number().int(),
        voided: z.number().int(),
        calls: z.number().int(),
        correct: z.number().int(),
        incorrect: z.number().int(),
        perfect: z.number().int(),
      }),
      accuracy: z.object({
        overall: zTally,
        /** Wilson lower bound (0 to 1), the number boards rank by. */
        wilson: z.number(),
        byAsset: z.record(z.string(), zTally),
        byMode: z.record(z.string(), zTally),
        byCondition: z.record(z.string(), zTally),
      }),
      tendencies: z.object({ yes: zTally, no: zTally, yesShare: z.number().nullable() }),
      streak: z.object({ current: z.number().int(), best: z.number().int() }),
      participation: z.object({
        firstPlayedAt: z.number().int().nullable(),
        lastPlayedAt: z.number().int().nullable(),
        activeWeeks: z.number().int(),
      }),
      weekly: z.array(zTally.extend({ week: z.string() })),
    })
    .nullable(),
  updatedAt: z.number().int().nullable(),
});

export const BOARD_METRICS = [
  "accuracy",
  "perfect",
  "correct",
  "tickets",
  "streak",
  "improved",
] as const;
export const zBoardQuery = zPageQuery.extend({
  period: z.string().max(20).default("weekly").meta({
    description:
      "daily, weekly, monthly, all, or a key: day:YYYY-MM-DD, week:<Monday>, month:YYYY-MM.",
  }),
  metric: z.enum(BOARD_METRICS).default("accuracy"),
});
export const zBoardRow = z.object({
  rank: z.number().int(),
  /** Null when the player's profile is private: only the numbers show. */
  person: zPublicPerson.nullable(),
  score: z.number(),
  calls: z.number().int(),
  correct: z.number().int(),
  accuracy: z.number().nullable(),
  tickets: z.number().int(),
  perfect: z.number().int(),
  streak: z.number().int(),
});
export const zBoard = z.object({
  /** global, or community:<id>. */
  board: z.string(),
  period: z.object({
    key: z.string(),
    kind: z.string(),
    start: z.number().int(),
    end: z.number().int(),
  }),
  metric: z.string(),
  minCalls: z.number().int(),
  computedAt: z.number().int().nullable(),
  stale: z.boolean(),
  totals: z.object({
    players: z.number().int(),
    eligible: z.number().int(),
    tickets: z.number().int(),
    calls: z.number().int(),
    correct: z.number().int(),
    accuracy: z.number().nullable(),
  }),
  data: z.array(zBoardRow),
  next: z.string().nullable(),
});

export const zCommunity = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  description: z.string(),
  image: z.string().nullable(),
  joinMode: z.enum(["open", "request", "invite"]),
  tags: z.array(z.string()),
  kind: z.enum(["starter", "player", "creator"]),
  verifiedCreator: z.boolean(),
  memberCount: z.number().int(),
});
export const zCommunityDetail = zCommunity.extend({
  rules: z.array(z.string()),
  createdAt: z.number().int(),
  lastActiveAt: z.number().int(),
  /** Null for starter communities (run by the Safecrack team). */
  owner: zPublicPerson.nullable(),
});
export const zCommunityQuery = z.object({
  mode: z.enum(["trending", "popular", "creators"]).default("popular"),
  q: z.string().trim().max(60).optional(),
  tag: z.string().max(30).optional(),
  limit: zPageQuery.shape.limit,
});

export const zTournament = z.object({
  id: z.string(),
  name: z.string(),
  status: z.enum(["upcoming", "live", "finished"]),
  startsAt: z.number().int(),
  endsAt: z.number().int(),
  entrants: z.number().int(),
});
export const zTournamentDetail = zTournament.extend({
  description: z.string(),
  /** The board scope to read standings from: /leaderboards/tournament:<id> once the public tournament routes are wired (they are a stub today). */
  board: z.string(),
});
export const zTournamentQuery = zPageQuery.extend({
  status: z.enum(["upcoming", "live", "finished"]).optional(),
});
