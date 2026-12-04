// Owned by workstream: platform-core. Devnet addresses from deployments/devnet.json (written by ops/setup.mjs).
import { type Address, address } from "@solana/kit";
import deployment from "../../../../../deployments/devnet.json";

export { deployment };
export const PROGRAM_ID: Address = address(deployment.programId);
export const MINT: Address = address(deployment.mint);
export const CRYPTO_POOL: Address = address(deployment.cryptoPool.address);
export const CRYPTO_VAULT: Address = address(deployment.cryptoPool.vault);
/** Pools the relayer pays tickets for (same set as ops/server.mjs). */
export const RELAY_POOLS: ReadonlySet<string> = new Set([
  deployment.cryptoPool.address,
  deployment.sportsPool.address,
]);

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
