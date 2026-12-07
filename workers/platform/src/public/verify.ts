// Owned by workstream: public-api. GET /api/v1/public/rounds/:roundId/verify, the settlement proof.
// It returns the facts a settlement came from (the pool's five calls, the two Pyth prices of each
// feed, tickets per pick pattern) next to what the program wrote (result, winners, share), and
// runs `recompute` from packages/shared on the facts, so a caller can re-run it themselves and
// does not have to trust this answer. Nothing here is per player: picks are counts per pattern.
import { VERIFY_HOW, picksPattern, recompute, zVerify } from "@safecrack/shared/public-verify";
import { sandboxVerify, SANDBOX_VAULTS } from "@safecrack/shared/public-fixtures";
import { LEGS } from "@safecrack/shared";
import { Hono } from "hono";
import { z } from "zod";
import { feedAsset, parseLegs } from "../insights/crowd";
import { findRound } from "../insights/history";
import { ApiException } from "../lib/errors";
import { queryParams, zAddress } from "../lib/validate";
import { publicRoute } from "./auth";
import { describePublic } from "./describe";
import { sendJson } from "./respond";
import type { PublicBindings } from "./types";

export const verify = new Hono<PublicBindings>();

const ROUTE = { scope: "verify:read", group: "verify", anonymous: true } as const;
const Q = z.object({
  pool: zAddress.optional().meta({
    description: "Needed only when a numeric round id exists in more than one pool.",
  }),
});

interface PriceRow {
  phase: number;
  feed: number;
  price: string;
  expo: number;
  publish_ts: number;
  signature: string | null;
  slot: number | null;
}
interface ClosedRow {
  closed_sig: string | null;
  closed_slot: number | null;
  pick_counts: string;
}

const countsOf = (json: string): number[] => {
  try {
    const raw = JSON.parse(json) as unknown;
    if (Array.isArray(raw)) return Array.from({ length: 32 }, (_, i) => Number(raw[i] ?? 0));
  } catch {}
  return Array.from({ length: 32 }, () => 0);
};

const same = (a: unknown, b: unknown) => (a ?? null) === (b ?? null);

/** Build the proof of one round from D1. Exported for the privacy and verify tests. */
export async function verifyRound(
  db: D1Database,
  program: string,
  id: string,
  poolHint: string | undefined,
) {
  if (!/^\d{1,19}$/.test(id) && !zAddress.safeParse(id).success) {
    throw new ApiException("bad_request", "Use a round address or a numeric round id");
  }
  const r = await findRound(db, id, poolHint);
  if (r === "conflict") throw new ApiException("conflict", "Several pools have this round id");
  if (!r) throw new ApiException("not_found", "Vault not found");
  const [poolRes, priceRes, closedRes] = await db.batch([
    db.prepare("SELECT legs FROM pools WHERE address = ?").bind(r.pool),
    db
      .prepare(
        `SELECT phase, feed, price, expo, publish_ts, signature, slot FROM price_snapshots
         WHERE round = ? ORDER BY phase, feed`,
      )
      .bind(r.address),
    db
      .prepare("SELECT closed_sig, closed_slot, pick_counts FROM rounds WHERE address = ?")
      .bind(r.address),
  ]);
  const legs = parseLegs(((poolRes?.results ?? [])[0] as { legs: string } | undefined)?.legs);
  const prices = (priceRes?.results ?? []) as unknown as PriceRow[];
  const closed = ((closedRes?.results ?? [])[0] ?? {
    closed_sig: null,
    closed_slot: null,
    pick_counts: "[]",
  }) as unknown as ClosedRow;
  const counts = countsOf(closed.pick_counts);
  const settled = r.state === 1;
  const hasResult = settled && r.has_result === 1 && r.result_mask !== null;
  const onChain = {
    result: hasResult ? picksPattern(r.result_mask as number) : null,
    winners: hasResult ? r.winners : null,
    paidScore: hasResult ? r.paid_score : null,
    share: hasResult && r.share !== null ? String(r.share) : null,
    pot: r.pot === null ? null : String(r.pot),
  };
  const facts = prices.map((p) => ({
    feed: p.feed,
    phase: p.phase === 0 ? ("start" as const) : ("end" as const),
    price: p.price,
    expo: p.expo,
    publishTs: p.publish_ts,
  }));
  // The valve pays the best score below a perfect one; whether it was open is the pool's state
  // at settle time, so it is read from what the program paid: below a full house means open.
  const valveOpen = hasResult && r.paid_score !== null && r.paid_score < LEGS;
  const re = hasResult
    ? recompute({
        legs,
        prices: facts,
        pickCounts: counts,
        pot: r.pot === null ? null : BigInt(r.pot),
        valveOpen,
      })
    : null;
  const mismatches: string[] = [];
  if (re) {
    if (re.result === null) mismatches.push("a recorded price is missing");
    else if (!same(re.result, onChain.result)) mismatches.push("result");
    if (re.result !== null) {
      if (!same(re.winners, onChain.winners)) mismatches.push("winners");
      if (!same(re.paidScore, onChain.paidScore)) mismatches.push("paidScore");
      if (!same(re.share, onChain.share)) mismatches.push("share");
    }
  }
  return zVerify.parse({
    address: r.address,
    roundId: r.round_id === null ? null : String(r.round_id),
    status: settled ? "settled" : r.state === 2 ? "void" : "active",
    program,
    pool: r.pool,
    settleSignature: settled ? closed.closed_sig : null,
    settleSlot: settled ? closed.closed_slot : null,
    closedAt: r.closed_at,
    legs: legs.map((l, i) => ({
      n: i + 1,
      label: l.label,
      kind: l.kind,
      feedA: l.a,
      feedB: l.b,
      bps: l.bps,
    })),
    prices: prices.map((p) => ({
      feed: p.feed,
      asset: feedAsset(p.feed),
      phase: p.phase === 0 ? "start" : "end",
      price: p.price,
      expo: p.expo,
      publishTs: p.publish_ts,
      confidenceBps: null,
      signature: p.signature,
      slot: p.slot,
    })),
    picks: counts.flatMap((count, mask) => (count ? [{ picks: picksPattern(mask), count }] : [])),
    onChain,
    recomputed: re && {
      result: re.result,
      winners: re.winners,
      paidScore: re.paidScore,
      share: re.share,
    },
    verified: re ? re.result !== null && mismatches.length === 0 : null,
    mismatches,
    how: VERIFY_HOW,
  });
}

const example = sandboxVerify(SANDBOX_VAULTS[1] as (typeof SANDBOX_VAULTS)[number]);

describePublic({
  path: "/rounds/:roundId/verify",
  summary: "The settlement proof: prices, picks per pattern, the program's numbers and ours",
  description:
    "Returns the five calls, the two Pyth prices of each feed, how many tickets picked each pattern and what the program paid, plus the same numbers recomputed with the shared leg math. `verified` is true when they agree. Check it yourself with `recompute()` from @safecrack/shared/public-verify and by reading the round account on chain. A round that is not settled has no proof yet.",
  ...ROUTE,
  query: Q,
  response: zVerify,
  example,
});
verify.get("/public/rounds/:roundId/verify", publicRoute(ROUTE), queryParams(Q), async (c) => {
  const { pool } = c.req.valid("query");
  const id = c.req.param("roundId");
  if (c.get("sandbox")) {
    if (!/^\d{1,19}$/.test(id) && !zAddress.safeParse(id).success) {
      throw new ApiException("bad_request", "Use a round address or a numeric round id");
    }
    const v = SANDBOX_VAULTS.find((s) => s.address === id || s.roundId === id);
    if (!v || (pool && v.pool !== pool)) throw new ApiException("not_found", "Vault not found");
    return sendJson(c, sandboxVerify(v), "warm");
  }
  const body = await verifyRound(c.env.DB, c.env.PROGRAM_ID, id, pool);
  return sendJson(c, body, body.status === "active" ? "live" : "final");
});
