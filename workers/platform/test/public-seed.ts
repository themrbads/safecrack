// Seed for the public API data tests: one pool, settled rounds with tickets, a player whose
// wallet is hidden and a player whose profile is private. The privacy test greps every response
// for these two wallets, so they are in tickets, results and (later) boards and profiles.
import { env } from "cloudflare:test";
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
  await rollAll();
  return { rounds, hiddenWallet, privateWallet, publicWallet };
}
