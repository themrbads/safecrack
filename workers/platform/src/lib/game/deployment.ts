// Owned by workstream: platform-core. Devnet addresses from deployments/devnet.json (written by ops/setup.mjs).
import { MAX_LIVE_POOLS } from "@safecrack/shared";
import { type Address, address } from "@solana/kit";
import deployment from "../../../../../deployments/devnet.json";

export { deployment };
export const PROGRAM_ID: Address = address(deployment.programId);
export const MINT: Address = address(deployment.mint);
export const CRYPTO_POOL: Address = address(deployment.cryptoPool.address);
export const CRYPTO_VAULT: Address = address(deployment.cryptoPool.vault);
/** Live vault-mode pools from deployments/devnet.json `modePools` (vault-modes, ADR 0012). Draft
 *  pools belong to the canary script and ended pools take no new tickets, so only "live" ones. */
export interface ModePoolEntry {
  mode: string;
  address: string;
  vault: string;
  status: string;
}

/**
 * The usable live entries of `modePools`. This runs when the module loads, so one malformed entry
 * must never throw: it would take down every Worker route. Bad, duplicate and surplus entries are
 * skipped and reported to `warn`; test/deployments.test.ts fails CI on any of them.
 */
export function liveModePools(
  entries: unknown,
  taken: readonly string[],
  warn: (msg: string) => void = (m) => console.warn(m),
): ModePoolEntry[] {
  const seen = new Set(taken);
  const out: ModePoolEntry[] = [];
  for (const [i, e] of (Array.isArray(entries) ? entries : []).entries()) {
    const p = e as Partial<ModePoolEntry> | null;
    try {
      if (!p || typeof p.address !== "string" || typeof p.vault !== "string")
        throw new Error("no address or vault");
      address(p.address);
      address(p.vault);
      if (seen.has(p.address)) throw new Error("address listed twice");
      seen.add(p.address);
    } catch (err) {
      warn(`deployments/devnet.json modePools[${i}] skipped: ${(err as Error).message}`);
      continue;
    }
    if (p.status !== "live") continue;
    if (out.length >= MAX_LIVE_POOLS) {
      warn(`deployments/devnet.json modePools[${i}] skipped: more than ${MAX_LIVE_POOLS} live`);
      continue;
    }
    out.push(p as ModePoolEntry);
  }
  return out;
}
export const MODE_POOLS: readonly ModePoolEntry[] = liveModePools(
  (deployment as { modePools?: unknown }).modePools,
  [deployment.cryptoPool.address, deployment.sportsPool.address],
);
/** Pools the game API reads and prepares tickets for, with their vaults: main pool first. */
export const GAME_POOLS: ReadonlyMap<string, Address> = new Map([
  [CRYPTO_POOL as string, CRYPTO_VAULT],
  ...MODE_POOLS.map((p) => [p.address, address(p.vault)] as const),
]);
/** Pools the relayer pays tickets for (same set as ops/server.mjs, plus live mode pools). */
export const RELAY_POOLS: ReadonlySet<string> = new Set([
  deployment.cryptoPool.address,
  deployment.sportsPool.address,
  ...MODE_POOLS.map((p) => p.address),
]);
/** Vault modes are served only while FEATURE_MODES is "on". */
export const modesOn = (env: { FEATURE_MODES?: string }): boolean => env.FEATURE_MODES === "on";
/** The main pool is always served; mode pools only while FEATURE_MODES is "on" (ADR 0012 H). */
export const poolServed = (pool: string, modesOn: boolean): boolean =>
  pool === (CRYPTO_POOL as string) || (modesOn && GAME_POOLS.has(pool));

/** Pyth push-feed price accounts on devnet (ops/lib.mjs PYTH). */
export const PYTH = {
  SOL: address("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE"),
  BTC: address("4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo"),
} as const;

/** play-USDC has 6 decimals, like USDC. */
export const USDC_DECIMALS = 6;
export const USDC = 1_000_000;
/** Ticket `enter` instruction discriminator (idl/safecrack.json; test/game.test.ts checks it). */
export const ENTER_DISCRIMINATOR = Uint8Array.of(139, 49, 209, 114, 88, 91, 77, 134);
/** Account order of `enter` in the IDL. */
export const ENTER_ACCOUNTS = [
  "pool",
  "round",
  "ticket",
  "owner",
  "payer",
  "owner_token",
  "vault",
  "mint",
  "token_program",
  "system_program",
] as const;
export const IDX = Object.fromEntries(ENTER_ACCOUNTS.map((n, i) => [n, i])) as Record<
  (typeof ENTER_ACCOUNTS)[number],
  number
>;
/** u64::MAX, the program's "none" marker for round ids. */
export const NONE = 0xffff_ffff_ffff_ffffn;
