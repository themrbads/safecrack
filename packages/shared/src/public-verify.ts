// Owned by workstream: public-api. Re-run a settlement from the facts a round exposes: the pool's
// five calls, the two Pyth prices of each feed and the picks of every ticket. The public API's
// /rounds/:roundId/verify returns those facts next to the numbers the program wrote; this function
// is how anyone (or the SDK) checks the two agree without trusting Safecrack's word. It uses the
// same leg math the on-chain program is ported from (legs.ts, programs/safecrack/src/math.rs).
import { z } from "zod";
import { LEGS, MAX_FEEDS, NO_SCORE, type PricePoint } from "./domain";
import { bestScore, resultMask, split } from "./legs";
import { zVaultStatus } from "./public-api";

export interface VerifyLeg {
  kind: number;
  a: number;
  b: number;
  bps: number;
}

export interface VerifyPrice {
  feed: number;
  phase: "start" | "end";
  /** Pyth price, a whole number as text (it may not fit a double). */
  price: string;
  expo: number;
  publishTs: number;
}

export interface VerifyInput {
  legs: readonly VerifyLeg[];
  prices: readonly VerifyPrice[];
  /** Tickets per pick pattern: index is the 5-bit pick mask (bit i = yes on call i). */
  pickCounts: readonly number[];
  pot: bigint | null;
  /** The pool had its safety valve open, so a round with no perfect ticket pays the best score. */
  valveOpen?: boolean;
}

export interface Recomputed {
  /** "YNYYN", call 1 first. Null when a price is missing. */
  result: string | null;
  resultMask: number | null;
  /** Perfect tickets: they split the pot. */
  fullHouseWinners: number | null;
  /** 255 when nobody is paid and the pot rolls over. */
  paidScore: number | null;
  winners: number | null;
  /** Each winner's share, in the smallest unit (text). */
  share: string | null;
}

const point = (prices: readonly VerifyPrice[], feed: number, phase: "start" | "end") => {
  const p = prices.find((x) => x.feed === feed && x.phase === phase);
  return p && p.publishTs > 0
    ? ({ price: BigInt(p.price), expo: p.expo, publishTs: BigInt(p.publishTs) } as PricePoint)
    : null;
};

/** Pick mask to "YNYYN" (call 1 first). */
export const picksPattern = (mask: number): string =>
  Array.from({ length: LEGS }, (_, i) => ((mask >> i) & 1 ? "Y" : "N")).join("");

export function recompute(input: VerifyInput): Recomputed {
  const none: Recomputed = {
    result: null,
    resultMask: null,
    fullHouseWinners: null,
    paidScore: null,
    winners: null,
    share: null,
  };
  const start: PricePoint[] = [];
  const end: PricePoint[] = [];
  // Only feeds a call reads must be present; a pool that uses one feed has one.
  const used = new Set(
    input.legs.flatMap((l) => (l.kind === 4 ? [] : [l.a, ...(l.kind === 1 ? [l.b] : [])])),
  );
  for (let f = 0; f < MAX_FEEDS; f++) {
    const s = point(input.prices, f, "start");
    const e = point(input.prices, f, "end");
    if (used.has(f) && (!s || !e)) return none;
    const zero = { price: 0n, expo: 0, publishTs: 0n };
    start.push(s ?? zero);
    end.push(e ?? zero);
  }
  let mask: number;
  try {
    mask = resultMask(input.legs, start, end);
  } catch {
    return none;
  }
  const full = input.pickCounts[mask] ?? 0;
  let paidScore = NO_SCORE;
  let winners = full;
  if (full > 0) paidScore = LEGS;
  else if (input.valveOpen) {
    [paidScore, winners] = bestScore(input.pickCounts, mask);
  }
  return {
    result: picksPattern(mask),
    resultMask: mask,
    fullHouseWinners: full,
    paidScore,
    winners,
    share: input.pot === null ? null : String(split(input.pot, winners)[0]),
  };
}

// ---------------------------------------------------------------------------------------------
// Response schemas of /rounds/:roundId/verify and /datasets

const zVerifyFacts = z.object({
  result: z.string().nullable(),
  winners: z.number().int().nullable(),
  /** 0 to 5; 255 means nobody was paid and the pot rolled over. */
  paidScore: z.number().int().nullable(),
  /** Paid to each winner, smallest unit (text). */
  share: z.string().nullable(),
});

export const zVerify = z.object({
  address: z.string(),
  roundId: z.string().nullable(),
  status: zVaultStatus,
  /** The Safecrack program that owns the round. Read the round account from it to check this page. */
  program: z.string(),
  pool: z.string(),
  settleSignature: z.string().nullable(),
  settleSlot: z.number().int().nullable(),
  closedAt: z.number().int().nullable(),
  /** The five calls as the pool defines them: kind 0 up, 1 beats, 2 moves, 4 switched off. */
  legs: z.array(
    z.object({
      n: z.number().int(),
      label: z.string(),
      kind: z.number().int(),
      feedA: z.number().int(),
      feedB: z.number().int(),
      bps: z.number().int(),
    }),
  ),
  /** The two Pyth prices of each feed, as the program recorded them. */
  prices: z.array(
    z.object({
      feed: z.number().int(),
      asset: z.string(),
      phase: z.enum(["start", "end"]),
      price: z.string(),
      expo: z.number().int(),
      publishTs: z.number().int(),
      /** Pyth's confidence is checked on chain (the program rejects wide readings) but not stored. */
      confidenceBps: z.number().int().nullable(),
      signature: z.string().nullable(),
      slot: z.number().int().nullable(),
    }),
  ),
  /** Tickets per pick pattern ("YNYYN": count). Counts only: no ticket is tied to a player. */
  picks: z.array(z.object({ picks: z.string(), count: z.number().int() })),
  onChain: zVerifyFacts.extend({ pot: z.string().nullable() }),
  /** What `recompute` (packages/shared/src/public-verify.ts) gets from the legs, prices and picks above. */
  recomputed: zVerifyFacts.nullable(),
  /** True when every recomputed number equals the one on chain. Null until settled. */
  verified: z.boolean().nullable(),
  mismatches: z.array(z.string()),
  how: z.string(),
});
export type PublicVerify = z.infer<typeof zVerify>;

export const VERIFY_HOW =
  "Read the round account from the program and compare its result, winners, paid score and share with `onChain`. Then run recompute() from @safecrack/shared/public-verify on `legs`, `prices` and `picks`: it must give the same numbers.";

export const zDatasetName = z.enum(["rounds", "crowd", "prices"]);
export const zDatasetFormat = z.enum(["csv", "jsonl"]);
/** Widest window and most rows one dataset request returns; more come with `cursor`. */
export const DATASET_MAX_DAYS = 30;
export const DATASET_MAX_ROWS = 2_000;
export const zDatasetQuery = z.object({
  from: z.string().min(8).max(20).meta({ description: "YYYY-MM-DD (UTC) or unix seconds" }),
  to: z.string().min(8).max(20).meta({ description: "Exclusive. At most 30 days after `from`." }),
  limit: z.coerce.number().int().min(1).max(DATASET_MAX_ROWS).default(500),
  cursor: z.string().max(80).optional(),
});
export const zDatasetList = z.object({
  license: z.string(),
  maxDays: z.number().int(),
  maxRows: z.number().int(),
  datasets: z.array(
    z.object({
      name: zDatasetName,
      description: z.string(),
      path: z.string(),
      columns: z.array(z.object({ name: z.string(), type: z.string(), description: z.string() })),
    }),
  ),
});
