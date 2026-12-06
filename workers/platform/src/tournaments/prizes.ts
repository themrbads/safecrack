// The prize list (F3.2.11). The ops script computes the tree from its own recomputation and
// uploads it here; the Worker checks that the leaves rebuild the root and that every proof leads
// to it, then stores one row per prize. It never builds a tree and never decides an amount.
// Public views carry cards, amounts and leaf hashes; a wallet stays server side, so a hidden
// player's prize can't be tied to an address (docs/research/tournament-prize-distribution.md).
import { type PrizeRow, type PrizesView, TOURNAMENT_LIMITS } from "@safecrack/shared";
import { z } from "zod";
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { getProfileCards } from "../profiles/cards";
import { rootOf, verifyProof } from "./merkle";
import { personOf } from "./standings";
import type { TournamentRow } from "./store";

const hex32 = z.string().regex(/^[0-9a-f]{64}$/);

/** The body of POST /internal/tournaments/:id/result (the ops script sends it). */
export const resultBodySchema = z.object({
  root: hex32,
  /** Sum of every amount, base units; must equal the on-chain prize_total. */
  total: z.string().regex(/^\d{1,19}$/),
  rulesHash: hex32.optional(),
  chain: z
    .object({
      address: z.string().min(32).max(44),
      id: z.number().int().positive(),
      claimDeadline: z.number().int().positive(),
    })
    .optional(),
  rootSig: z.string().min(64).max(100).optional(),
  prizes: z
    .array(
      z.object({
        wallet: z.string().min(32).max(44),
        rank: z.number().int().min(1),
        amount: z.string().regex(/^\d{1,19}$/),
        leaf: hex32,
        proof: z.array(hex32).max(32),
      }),
    )
    .min(1)
    .max(TOURNAMENT_LIMITS.maxPrizes),
});
export type ResultBody = z.infer<typeof resultBodySchema>;

/** Validate and store a published result. Throws 400 on any mismatch; stores nothing then. */
export async function acceptResult(
  env: Pick<Env, "DB">,
  t: TournamentRow,
  body: ResultBody,
  now: number,
): Promise<void> {
  const wallets = new Set(body.prizes.map((p) => p.wallet));
  if (wallets.size !== body.prizes.length) {
    throw new ApiException("bad_request", "A wallet is listed twice");
  }
  let sum = 0n;
  for (const p of body.prizes) sum += BigInt(p.amount);
  if (sum !== BigInt(body.total)) {
    throw new ApiException("bad_request", `Prizes add up to ${sum}, not ${body.total}`);
  }
  if (sum >= 2n ** 63n) throw new ApiException("bad_request", "Total too large");
  const root = await rootOf(body.prizes.map((p) => p.leaf));
  if (root !== body.root)
    throw new ApiException("bad_request", "The leaves do not rebuild the root");
  for (const [i, p] of body.prizes.entries()) {
    if (!(await verifyProof(p.proof, body.root, p.leaf))) {
      throw new ApiException("bad_request", `Proof ${i} does not reach the root`);
    }
  }
  const chunks: D1PreparedStatement[][] = [[]];
  const first = chunks[0] as D1PreparedStatement[];
  first.push(env.DB.prepare("DELETE FROM tournament_prizes WHERE tournament_id = ?1").bind(t.id));
  for (const [i, p] of body.prizes.entries()) {
    let chunk = chunks[chunks.length - 1] as D1PreparedStatement[];
    if (chunk.length >= 50) {
      chunk = [];
      chunks.push(chunk);
    }
    chunk.push(
      env.DB.prepare(
        `INSERT INTO tournament_prizes (tournament_id, wallet, idx, rank, amount, leaf, proof)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
      ).bind(t.id, p.wallet, i, p.rank, Number(p.amount), p.leaf, JSON.stringify(p.proof)),
    );
  }
  (chunks[chunks.length - 1] as D1PreparedStatement[]).push(
    env.DB.prepare(
      `UPDATE tournaments SET published_root = ?2, prize_total = MAX(prize_total, ?3),
              rules_hash = COALESCE(?4, rules_hash), chain_address = COALESCE(?5, chain_address),
              chain_id = COALESCE(?6, chain_id), claim_deadline = COALESCE(?7, claim_deadline),
              root_sig = COALESCE(?8, root_sig), updated_at = ?9
        WHERE id = ?1`,
    ).bind(
      t.id,
      body.root,
      Number(body.total),
      body.rulesHash ?? null,
      body.chain?.address ?? null,
      body.chain?.id ?? null,
      body.chain?.claimDeadline ?? null,
      body.rootSig ?? null,
      now,
    ),
  );
  for (const chunk of chunks) await env.DB.batch(chunk);
}

interface PrizeDbRow {
  wallet: string;
  idx: number;
  rank: number;
  amount: number;
  leaf: string;
  proof: string;
  claimed: number;
}

export async function prizesView(
  env: Env,
  t: TournamentRow,
  viewer: string | null,
): Promise<PrizesView> {
  const { results } = await env.DB.prepare(
    `SELECT wallet, idx, rank, amount, leaf, proof, claimed FROM tournament_prizes
      WHERE tournament_id = ?1 ORDER BY idx`,
  )
    .bind(t.id)
    .all<PrizeDbRow>();
  const cards = await getProfileCards(
    env,
    results.map((r) => r.wallet),
    viewer ?? undefined,
  );
  const rows: PrizeRow[] = [...results]
    .sort((a, b) => a.rank - b.rank || b.amount - a.amount || a.idx - b.idx)
    .map((r) => {
      const you = r.wallet === viewer;
      return {
        rank: r.rank,
        person: personOf(cards.get(r.wallet), you),
        amount: String(r.amount),
        claimed: r.claimed === 1,
        you,
      };
    });
  const mine = viewer ? results.find((r) => r.wallet === viewer) : undefined;
  return {
    tournamentId: t.id,
    status: t.status,
    root: t.root,
    rootSig: t.root_sig,
    claimDeadline: t.claim_deadline,
    total: String(t.prize_total),
    rows,
    leaves: results.map((r) => r.leaf),
    rootMatches: t.root && t.published_root ? t.root === t.published_root : null,
    mine: mine
      ? {
          amount: String(mine.amount),
          proof: JSON.parse(mine.proof) as string[],
          index: mine.idx,
          claimed: mine.claimed === 1,
        }
      : null,
  };
}
