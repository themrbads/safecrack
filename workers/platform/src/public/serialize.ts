// Owned by workstream: public-api. The only way data leaves the public API.
//
// Every public response is built here from a reader's row, then parsed through the shared zod
// schema, which drops any field the schema does not name. Nothing outside this file (and the
// routes that call it) may put a database row in a response. Rules this file keeps:
//   - a person is only ever a ProfileCard from getProfileCards(env, wallets, undefined), the
//     anonymous viewer, and the card goes out alone: never the Map key (the wallet);
//   - ticket data is aggregate (counts, splits), never a pick list tied to a wallet;
//   - no field echoes the caller's query.
import {
  type PublicVault,
  type PublicVaultDetail,
  zVault,
  zVaultCrowd,
  zVaultDetail,
  zVaultResult,
} from "@safecrack/shared/public-api";
import { legAsset } from "@safecrack/shared";
import type { z } from "zod";
import { CLASSIC_LEGS, parseLegs } from "../insights/crowd";
import type { roundDetail } from "../insights/history";

export type PoolInfo = {
  address: string;
  kind: number;
  legs: string;
  stake: number;
  round_secs: number;
};

/** A round row as the vault list reads it (round_crowd joined to rounds). */
export interface VaultRow {
  round: string;
  pool: string;
  round_id: number | null;
  mode: string;
  state: number;
  lock_ts: number | null;
  end_ts: number | null;
  tickets: number;
}

type Detail = Awaited<ReturnType<typeof roundDetail>>;

const statusOf = (state: number): PublicVault["status"] =>
  state === 1 ? "settled" : state === 2 ? "void" : "active";
/** roundDetail names the state; the public API calls an open vault "active". */
const statusOfName = (name: Detail["state"]): PublicVault["status"] =>
  name === "settled" ? "settled" : name === "void" ? "void" : "active";

function questionsOf(pool: PoolInfo | undefined) {
  const legs = pool ? parseLegs(pool.legs) : CLASSIC_LEGS;
  return legs.map((l, i) => ({ n: i + 1, label: l.label, asset: legAsset(l, pool?.kind ?? 0) }));
}

const stakeOf = (pool: PoolInfo | undefined) => String(pool?.stake ?? 0);

export function vaultOf(r: VaultRow, pool: PoolInfo | undefined): PublicVault {
  return zVault.parse({
    address: r.round,
    pool: r.pool,
    roundId: r.round_id === null ? null : String(r.round_id),
    mode: r.mode,
    status: statusOf(r.state),
    lockTs: r.lock_ts,
    endTs: r.end_ts,
    stake: stakeOf(pool),
    tickets: r.tickets,
    questions: questionsOf(pool),
  });
}

/** A vault that is scheduled but has not opened: no account yet, only the slot. */
export function upcomingOf(
  pool: PoolInfo,
  mode: string,
  lockTs: number,
  roundSecs: number,
): PublicVault {
  return zVault.parse({
    address: null,
    pool: pool.address,
    roundId: null,
    mode,
    status: "upcoming",
    lockTs,
    endTs: lockTs + roundSecs,
    stake: stakeOf(pool),
    tickets: 0,
    questions: questionsOf(pool),
  });
}

function pricesOf(d: Detail) {
  return d.prices.map((p) => ({
    asset: p.asset,
    start: p.start,
    end: p.end,
    moveBps: p.moveBps,
  }));
}

export function detailOf(d: Detail, mode: string, pool: PoolInfo | undefined): PublicVaultDetail {
  return zVaultDetail.parse({
    address: d.address,
    pool: d.pool,
    roundId: d.roundId,
    mode,
    status: statusOfName(d.state),
    lockTs: d.lockTs,
    endTs: d.endTs,
    stake: stakeOf(pool),
    tickets: d.crowd.tickets,
    questions: questionsOf(pool),
    closedAt: d.closedAt,
    result: d.outcome.result,
    pot: d.outcome.pot,
    winners: d.outcome.winners,
    prices: pricesOf(d),
  });
}

export function resultOf(d: Detail): z.infer<typeof zVaultResult> {
  return zVaultResult.parse({
    address: d.address,
    roundId: d.roundId,
    status: statusOfName(d.state),
    result: d.outcome.result,
    answers: d.questions.map((q) => ({ n: q.n, label: q.label, answer: q.result })),
    pot: d.outcome.pot,
    winners: d.outcome.winners,
    share: d.outcome.share,
    paidScore: d.outcome.paidScore,
    closedAt: d.closedAt,
    prices: pricesOf(d),
  });
}

export function crowdOf(d: Detail): z.infer<typeof zVaultCrowd> {
  return zVaultCrowd.parse({
    address: d.address,
    roundId: d.roundId,
    status: statusOfName(d.state),
    tickets: d.crowd.tickets,
    legs: d.crowd.legs.map((l, i) => ({ n: i + 1, ...l })),
    majorityRight: d.crowd.majorityRight,
    calls: d.crowd.calls,
    crowdWrong: d.crowd.crowdWrong,
    curve: d.crowd.curve,
  });
}
