// Seed for the public API data tests: one pool, settled rounds with tickets, a player whose
// wallet is hidden and a player whose profile is private. The privacy test greps every response
// for these two wallets, so they are in tickets, results and (later) boards and profiles.
import { env } from "cloudflare:test";
import { periodAt } from "../src/leaderboards/periods";
import { runCrowdRollup } from "../src/insights/rollup";
import { resetPublicReaders } from "../src/public/vaults";
import { randomAddress } from "./helpers";
import {
  insertPool,
  insertRounds,
  makeRounds,
  POOL,
  resetAll,
  type SeedRound,
  setProfile,
  T0,
} from "./insights-helpers";

export { POOL, T0 };
export const NOW = T0 + 40 * 86_400;

export interface PublicSeed {
  rounds: SeedRound[];
  /** Plays in every round; the owner hid the wallet. */
  hiddenWallet: string;
  /** Plays in every round; the profile is private. */
  privateWallet: string;
  publicWallet: string;
}

/** Run the crowd rollup until it has nothing left, so round_crowd mirrors rounds. */
export async function rollAll(now = NOW): Promise<void> {
  for (let i = 0; i < 500; i++) {
    const r = await runCrowdRollup(env.DB, now, { sweep: true });
    if (r.rounds === 0 && r.backfillDone && r.daysLeft === 0) return;
  }
  throw new Error("rollup never settled");
}

export async function seedVaults(n = 12): Promise<PublicSeed> {
  await resetAll();
  resetPublicReaders();
  const hiddenWallet = randomAddress();
  const privateWallet = randomAddress();
  const publicWallet = randomAddress();
  await insertPool();
  const rounds = makeRounds(n, { seed: 7, wallets: [hiddenWallet, privateWallet, publicWallet] });
  // The last round stays open; make sure the hidden players hold tickets in it too.
  for (const r of rounds) {
    r.tickets.push(
      { address: randomAddress(), owner: hiddenWallet, picks: 31, entryAt: r.lockTs - 100 },
      { address: randomAddress(), owner: privateWallet, picks: 0, entryAt: r.lockTs - 200 },
    );
  }
  await insertRounds(rounds);
  await setProfile(hiddenWallet, { wallet: "hidden" });
  await setProfile(privateWallet, { profile: "private" });
  await seedPeople(hiddenWallet, privateWallet, publicWallet);
  await rollAll();
  return { rounds, hiddenWallet, privateWallet, publicWallet };
}

/** Handles, board rows and a community for the three players, so every people route has data to leak. */
async function seedPeople(hidden: string, priv: string, pub: string): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  const week = periodAt("week", now);
  await setProfile(pub, {});
  await env.DB.batch([
    ...(
      [
        [hidden, "ghost_h"],
        [priv, "closed_h"],
        [pub, "plain_h"],
      ] as const
    ).flatMap(([wallet, handle]) => [
      env.DB.prepare("UPDATE profiles SET handle = ?1, handle_key = ?1, display_name = ?1 WHERE wallet = ?2").bind(
        handle,
        wallet,
      ),
      env.DB.prepare("DELETE FROM board_entries WHERE wallet = ?").bind(wallet),
      env.DB.prepare(
        `INSERT INTO board_entries (scope, period_key, metric, wallet, score, last_slot, calls, correct,
           tickets, perfect, streak, updated_at) VALUES ('global', ?1, 'accuracy', ?2, 0.5, 1, 50, 30, 10, 1, 2, ?3)`,
      ).bind(week.key, wallet, now),
    ]),
    env.DB.prepare("DELETE FROM board_meta"),
    env.DB.prepare(
      `INSERT INTO board_meta (scope, period_key, computed_at, row_count, players, eligible, tickets, calls, correct)
       VALUES ('global', ?1, ?2, 3, 3, 3, 30, 150, 90)`,
    ).bind(week.key, now),
    env.DB.prepare("DELETE FROM communities"),
    env.DB.prepare(
      `INSERT INTO communities (id, slug, slug_key, name, description, visibility, join_mode, tags, kind,
         owner, rules, member_count, created_at, updated_at, last_active_at)
       VALUES ('ghost-room', 'ghost-room', 'ghost-room', 'Ghost room', 'about', 'public', 'open', '[]',
         'player', ?1, '[]', 3, 10, 10, 20)`,
    ).bind(hidden),
  ]);
}
