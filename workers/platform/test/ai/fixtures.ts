// Fixture players for the assistant tests: real indexer rows (pool, rounds, tickets) rolled up by
// the real insights job, so the tools read exactly what production reads. Every expected number
// in the evals is computed here by plain loops, independently of the tool code.
import { env } from "cloudflare:test";
import { LEGS } from "@safecrack/shared";
import { runCrowdRollup } from "../../src/insights/rollup";
import { randomAddress, randomSignature } from "../helpers";
import {
  insertPool,
  insertRounds,
  makeRounds,
  POOL,
  resetAll,
  ROUND_SECS,
  setProfile,
  T0,
} from "../insights-helpers";

export { POOL, ROUND_SECS, T0 };

/** The legs of the classic pool: SOL, BTC, pair, SOL, BTC. */
export const LEG_ASSET = ["SOL", "BTC", "pair", "SOL", "BTC"] as const;
export const bit = (m: number, i: number) => ((m >> i) & 1) === 1;

export interface Player {
  name: string;
  wallet: string;
  /** Rounds this player has a ticket in, oldest first. */
  rounds: { roundId: number; address: string; lockTs: number; result: number; picks: number }[];
}

/** NOW is 20 rounds after the last seeded round, so "7d" and "30d" both cover everything. */
export const ROUNDS = 24;
export const NOW = T0 + (ROUNDS + 20) * ROUND_SECS;

/**
 * `alice` plays every round. Her picks follow a fixed cycle so her stats are easy to check:
 *   r % 4 == 0  perfect (5 right)         r % 4 == 1  3 right (calls 1 and 3 wrong)
 *   r % 4 == 2  0 right (every call wrong) r % 4 == 3  3 right (calls 1 and 4 wrong)
 * so over 24 vaults BTC is 75%, the pair call 50% and SOL 37.5%: one strongest, one weakest.
 * `bob` has no tickets at all. `carol` tails `dave` (a hidden wallet) once.
 */
export async function seed(): Promise<{
  alice: Player;
  bob: Player;
  carol: Player;
  dave: string;
  crowd: string[];
}> {
  await resetAll();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM player_progress"),
    env.DB.prepare("DELETE FROM ai_budget"),
    env.DB.prepare("DELETE FROM ai_usage_user"),
    env.DB.prepare("DELETE FROM ai_cache"),
  ]);
  await insertPool();
  const alice = randomAddress();
  const bob = randomAddress();
  const carol = randomAddress();
  const dave = randomAddress();
  const crowd = Array.from({ length: 4 }, () => randomAddress());
  const rounds = makeRounds(ROUNDS, { seed: 7, wallets: crowd, maxTickets: 6 });
  // Every round settles (the last one too) so the history is the whole list.
  const settled = rounds.map((r, k) => {
    const result = (k * 11 + 5) % 32;
    const cycle = k % 4;
    const picks =
      cycle === 0
        ? result
        : cycle === 1
          ? result ^ 0b00101
          : cycle === 2
            ? result ^ 0b11111
            : result ^ 0b01001;
    r.state = 1;
    r.result = result;
    r.tickets.push({ address: randomAddress(), owner: alice, picks, entryAt: r.lockTs - 100 });
    return { r, result, picks };
  });
  // carol tails dave in round 3.
  const tailRound = settled[3];
  if (!tailRound) throw new Error("fixture rounds");
  const tailTicket = randomAddress();
  tailRound.r.tickets.push({
    address: tailTicket,
    owner: carol,
    picks: tailRound.result,
    entryAt: tailRound.r.lockTs - 50,
  });
  await insertRounds(rounds);
  await env.DB.prepare("UPDATE tickets SET poster = ? WHERE address = ?")
    .bind(dave, tailTicket)
    .run();
  await setProfile(dave, { wallet: "hidden" });
  for (let i = 0; i < 500; i++) {
    const r = await runCrowdRollup(env.DB, NOW, { sweep: true });
    if (r.rounds === 0 && r.backfillDone && r.daysLeft === 0) break;
  }
  const mine = (pick: (s: (typeof settled)[number]) => number | null) =>
    settled.flatMap((s) => {
      const p = pick(s);
      return p === null
        ? []
        : [
            {
              roundId: s.r.roundId,
              address: s.r.address,
              lockTs: s.r.lockTs,
              result: s.result,
              picks: p,
            },
          ];
    });
  return {
    alice: { name: "alice", wallet: alice, rounds: mine((s) => s.picks) },
    bob: { name: "bob", wallet: bob, rounds: [] },
    carol: {
      name: "carol",
      wallet: carol,
      rounds: [
        {
          roundId: tailRound.r.roundId,
          address: tailRound.r.address,
          lockTs: tailRound.r.lockTs,
          result: tailRound.result,
          picks: tailRound.result,
        },
      ],
    },
    dave,
    crowd,
  };
}
/** Facts about a player computed with plain loops (not the tool code). */
export function facts(p: Player) {
  const asset = (a: string) => {
    let correct = 0;
    let total = 0;
    for (const r of p.rounds)
      for (let i = 0; i < LEGS; i++) {
        if (LEG_ASSET[i] !== a) continue;
        total++;
        if (bit(r.picks, i) === bit(r.result, i)) correct++;
      }
    return { correct, total, pct: total ? Math.round((correct / total) * 1000) / 10 : null };
  };
  let correct = 0;
  let total = 0;
  let perfect = 0;
  let best = 0;
  let run = 0;
  let current = 0;
  for (const r of p.rounds) {
    let right = 0;
    for (let i = 0; i < LEGS; i++) if (bit(r.picks, i) === bit(r.result, i)) right++;
    correct += right;
    total += LEGS;
    if (right === LEGS) perfect++;
    if (right >= 3) {
      run++;
      current = run;
      best = Math.max(best, run);
    } else {
      run = 0;
      current = 0;
    }
  }
  const sol = asset("SOL");
  const btc = asset("BTC");
  const pair = asset("pair");
  const ranked = [
    ["SOL", sol.pct ?? 0],
    ["BTC", btc.pct ?? 0],
    ["pair", pair.pct ?? 0],
  ] as const;
  const byPct = [...ranked].sort((a, b) => b[1] - a[1]);
  return {
    wallet: p.wallet,
    strongest: byPct[0]?.[0],
    weakest: byPct[2]?.[0],
    tickets: p.rounds.length,
    all: { correct, total, pct: total ? Math.round((correct / total) * 1000) / 10 : null },
    perfect,
    bestStreak: best,
    currentStreak: current,
    sol,
    btc,
    pair,
    latestRoundId: p.rounds[p.rounds.length - 1]?.roundId,
    firstRoundId: p.rounds[0]?.roundId,
  };
}

export const sig = randomSignature;
