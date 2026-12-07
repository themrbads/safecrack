// The prize list (F3.2.11). The ops script computes the tree from its own recomputation and
// uploads it here; the Worker checks that the leaves rebuild the root and that every proof leads
// to it, then stores one row per prize. It never builds a tree and never decides an amount.
// Public views carry cards, amounts and leaf hashes; a wallet stays server side, so a hidden
// player's prize can't be tied to an address (docs/research/tournament-prize-distribution.md).
import {
  entryGateForPrizes,
  type PrizeRow,
  type PrizesView,
  TOURNAMENT_LIMITS,
} from "@safecrack/shared";
import { z } from "zod";
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { getProfileCards } from "../profiles/cards";
import { leafOf, rootOf, verifyProof } from "./merkle";
import { personOf } from "./standings";
import { entryOf, type TournamentRow } from "./store";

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

const U64 = 2n ** 64n;
const MAX_SAFE_TOTAL = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * Validate and store a published result. Throws 400 on a mismatch, 409 when the result can no
 * longer change; stores nothing then (one D1 batch, all or nothing).
 *
 * The list is bound three ways: every leaf is rebuilt here from (this tournament's escrow
 * address, the wallet, the amount) and must equal the uploaded leaf; the leaves must rebuild the
 * root and every proof must reach it; and every wallet must be a ranked entrant whose rank is
 * the rank the Worker's own standings gave it. The Worker still never decides an amount.
 *
 * It can be replaced only while it is a draft: once the organizer's root is on chain, or any
 * prize is claimed, it is frozen (the same root again is accepted as a no-op). The one thing
 * still allowed after the root is posted is storing the rows of the list that rebuilds exactly
 * that root, while nothing is claimed. An upload never changes the prize total: the amounts must
 * fit inside it (and inside what the escrow holds, when known).
 */
export async function acceptResult(
  env: Pick<Env, "DB">,
  t: TournamentRow,
  body: ResultBody,
  now: number,
): Promise<void> {
  if (body.root === t.published_root && (t.root !== null || t.claims > 0)) return;
  if (t.final_step < 1) {
    throw new ApiException("conflict", "The tournament isn't ranked yet; publish after it closes");
  }
  const frozen = t.root !== null || t.claims > 0 || t.status === "paid";
  const matchesPosted = t.root !== null && t.claims === 0 && body.root === t.root;
  if (frozen && !matchesPosted) {
    throw new ApiException("conflict", "The root is already posted on chain; the list is final");
  }
  if (!entryGateForPrizes(entryOf(t))) {
    throw new ApiException(
      "bad_request",
      "Cash prizes need invite-only, community or level 3 and 20 tickets entry rules",
    );
  }
  const escrow = t.chain_address ?? body.chain?.address;
  if (!escrow) throw new ApiException("bad_request", "The tournament has no escrow address");
  if (t.chain_address && body.chain && body.chain.address !== t.chain_address) {
    throw new ApiException("bad_request", "That is not this tournament's escrow");
  }
  const wallets = new Set(body.prizes.map((p) => p.wallet));
  if (wallets.size !== body.prizes.length) {
    throw new ApiException("bad_request", "A wallet is listed twice");
  }
  let sum = 0n;
  const amounts: bigint[] = [];
  for (const p of body.prizes) {
    const amount = BigInt(p.amount);
    if (amount <= 0n || amount >= U64)
      throw new ApiException("bad_request", "A prize is outside u64");
    amounts.push(amount);
    sum += amount;
  }
  if (sum !== BigInt(body.total)) {
    throw new ApiException("bad_request", `Prizes add up to ${sum}, not ${body.total}`);
  }
  if (sum > MAX_SAFE_TOTAL) throw new ApiException("bad_request", "Total too large");
  if (sum > BigInt(t.prize_total)) {
    throw new ApiException("bad_request", `Prizes add up to ${sum}, over the prize total`);
  }
  if (t.funded > 0 && sum > BigInt(t.funded)) {
    throw new ApiException("bad_request", `Prizes add up to ${sum}, more than the escrow holds`);
  }
  for (const [i, p] of body.prizes.entries()) {
    let leaf: string;
    try {
      leaf = await leafOf(escrow, p.wallet, amounts[i] as bigint);
    } catch {
      throw new ApiException("bad_request", `Prize ${i} has a malformed wallet or amount`);
    }
    if (leaf !== p.leaf) {
      throw new ApiException("bad_request", `Leaf ${i} is not this tournament, wallet and amount`);
    }
  }
  const root = await rootOf(body.prizes.map((p) => p.leaf));
  if (root !== body.root)
    throw new ApiException("bad_request", "The leaves do not rebuild the root");
  for (const [i, p] of body.prizes.entries()) {
    if (!(await verifyProof(p.proof, body.root, p.leaf))) {
      throw new ApiException("bad_request", `Proof ${i} does not reach the root`);
    }
  }
  const { results: ranked } = await env.DB.prepare(
    `SELECT wallet, rank FROM tournament_scores
      WHERE tournament_id = ?1 AND qualified = 1 AND rank BETWEEN 1 AND ?2`,
  )
    .bind(t.id, TOURNAMENT_LIMITS.maxPrizes)
    .all<{ wallet: string; rank: number }>();
  const rankOf = new Map(ranked.map((r) => [r.wallet, r.rank]));
  for (const p of body.prizes) {
    if (rankOf.get(p.wallet) !== p.rank) {
      throw new ApiException("bad_request", "A prize is for a wallet that isn't at that rank");
    }
  }

  const stmts: D1PreparedStatement[] = [
    // Guarded twice: nothing is replaced once a different root is on chain or a prize was claimed.
    // If a guard blocks the delete, the inserts below hit the primary key and the whole batch
    // rolls back.
    env.DB.prepare(
      `DELETE FROM tournament_prizes WHERE tournament_id = ?1
          AND EXISTS (SELECT 1 FROM tournaments WHERE id = ?1 AND (root IS NULL OR root = ?2) AND claims = 0)
          AND NOT EXISTS (SELECT 1 FROM tournament_prizes WHERE tournament_id = ?1 AND claimed = 1)`,
    ).bind(t.id, body.root),
  ];
  for (const [i, p] of body.prizes.entries()) {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO tournament_prizes (tournament_id, wallet, idx, rank, amount, leaf, proof)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
      ).bind(t.id, p.wallet, i, p.rank, p.amount, p.leaf, JSON.stringify(p.proof)),
    );
  }
  stmts.push(
    env.DB.prepare(
      `UPDATE tournaments SET published_root = ?2,
              rules_hash = COALESCE(?3, rules_hash), chain_address = COALESCE(?4, chain_address),
              chain_id = COALESCE(?5, chain_id), claim_deadline = COALESCE(?6, claim_deadline),
              root_sig = COALESCE(?7, root_sig), updated_at = ?8
        WHERE id = ?1 AND (root IS NULL OR root = ?2) AND claims = 0`,
    ).bind(
      t.id,
      body.root,
      body.rulesHash ?? null,
      body.chain?.address ?? null,
      body.chain?.id ?? null,
      body.chain?.claimDeadline ?? null,
      body.rootSig ?? null,
      now,
    ),
  );
  try {
    await env.DB.batch(stmts);
  } catch {
    throw new ApiException("conflict", "The list changed under you; the root is final");
  }
}

interface PrizeDbRow {
  wallet: string;
  idx: number;
  rank: number;
  amount: string;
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
  // A leaf is sha256(tournament | wallet | amount): with the amount in view, anyone could test a
  // guessed wallet against the list. So a player who isn't shown by name (hidden or private
  // profile) gets neither an amount nor a leaf in the public view, only their own row has them.
  const person = new Map(
    results.map((r) => [r.wallet, personOf(cards.get(r.wallet), r.wallet === viewer)]),
  );
  const veiled = (r: PrizeDbRow) => r.wallet !== viewer && person.get(r.wallet)?.handle == null;
  const rows: PrizeRow[] = [...results]
    .sort((a, b) => a.rank - b.rank || compareAmount(b.amount, a.amount) || a.idx - b.idx)
    .map((r) => {
      const you = r.wallet === viewer;
      return {
        rank: r.rank,
        person: person.get(r.wallet) as PrizeRow["person"],
        amount: veiled(r) ? null : r.amount,
        claimed: r.claimed === 1,
        you,
      };
    });
  const mine = viewer ? results.find((r) => r.wallet === viewer) : undefined;
  const shown = results.filter((r) => !veiled(r));
  return {
    tournamentId: t.id,
    status: t.status,
    root: t.root,
    rootSig: t.root_sig,
    claimDeadline: t.claim_deadline,
    total: String(t.prize_total),
    rows,
    leaves: shown.map((r) => r.leaf),
    leavesComplete: shown.length === results.length,
    rootMatches: t.root && t.published_root ? t.root === t.published_root : null,
    mine: mine
      ? {
          amount: mine.amount,
          proof: JSON.parse(mine.proof) as string[],
          index: mine.idx,
          claimed: mine.claimed === 1,
        }
      : null,
  };
}

/** Compare two decimal strings as numbers without losing digits. */
function compareAmount(a: string, b: string): number {
  const x = BigInt(a);
  const y = BigInt(b);
  return x < y ? -1 : x > y ? 1 : 0;
}
