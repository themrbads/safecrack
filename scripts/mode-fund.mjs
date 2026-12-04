// fund_pot from the ops (platform) wallet: mint play-USDC to it, then add it to a pool's pot.
// Used by create-mode-pool.mjs --fund (weekend mega seeding). Needs the chain-v2 IDL.
import { createRequire } from "node:module";
import { BN, USDC, log, send, vaultPda } from "../ops/lib.mjs";

const opsRequire = createRequire(new URL("../ops/package.json", import.meta.url));
const {
  createAssociatedTokenAccountIdempotentInstruction,
  createMintToInstruction,
  getAssociatedTokenAddressSync,
} = opsRequire("@solana/spl-token");

export async function fundPot({ program, provider, ops, pool, mint, amount }) {
  if (!(amount > 0)) throw new Error("--fund needs a play-USDC amount above 0");
  const units = BigInt(Math.round(amount * USDC));
  const token = getAssociatedTokenAddressSync(mint, ops.publicKey, true);
  const fund = await program.methods
    .fundPot(new BN(units.toString()))
    .accountsPartial({ pool, funder: ops.publicKey, funderToken: token, vault: vaultPda(pool), mint })
    .instruction();
  const sig = await send(provider, [
    createAssociatedTokenAccountIdempotentInstruction(ops.publicKey, token, ops.publicKey, mint),
    createMintToInstruction(mint, token, ops.publicKey, units),
    fund,
  ]);
  log(`funded the pot with ${amount} play-USDC`, sig);
  return sig;
}
