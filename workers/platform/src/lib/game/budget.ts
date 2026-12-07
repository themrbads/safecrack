// Owned by workstream: platform-core. Caps on what the platform hot key can be made to spend.
// Callers pick the ticket owner and faucet wallet, so per-wallet limits alone can't bound cost:
// every relayed ticket costs a fee plus ticket rent, every faucet claim a fee plus ATA rent.
// Two global brakes (docs/adr/0002-platform-core.md §4): a daily count per kind, and a floor on
// the hot key's SOL so it is never drained to zero.
import type { Address } from "@solana/kit";
import type { Env } from "../env";
import { ApiException } from "../errors";
import { log } from "../log";
import { spendBudget } from "../rate-limit";
import type { Rpc } from "../solana/rpc";

export const RELAYS_PER_DAY = 1_000;
export const FAUCET_CLAIMS_PER_DAY = 200;
/** Tickets bought from a Blink (sharing-growth). Its own count, so a link can't use up the game's relays. */
export const BLINK_BUYS_PER_DAY = 200;
/** Stop spending below 0.05 SOL; topping up is HUMAN-NEEDED H2/H4. */
export const HOT_KEY_MIN_LAMPORTS = 50_000_000n;
const BALANCE_TTL_MS = 60_000;

let balance: { address: string; at: number; lamports: Promise<bigint> } | undefined;

export function resetBudgetCache(): void {
  balance = undefined;
}

async function hotKeyLamports(rpc: Rpc, hot: Address): Promise<bigint> {
  if (!balance || balance.address !== hot || Date.now() - balance.at >= BALANCE_TTL_MS) {
    const lamports = rpc
      .getBalance(hot, { commitment: "confirmed" })
      .send()
      .then((r) => r.value);
    balance = { address: hot, at: Date.now(), lamports };
    lamports.catch(() => {
      if (balance?.lamports === lamports) balance = undefined;
    });
  }
  return balance.lamports;
}

/** Throws 503 when the hot key is low on SOL or today's budget for `kind` is used up. */
export async function guardSpend(
  env: Env,
  rpc: Rpc,
  hot: Address,
  kind: "relay" | "faucet" | "blink",
): Promise<void> {
  let lamports: bigint;
  try {
    lamports = await hotKeyLamports(rpc, hot);
  } catch {
    throw new ApiException("upstream_unavailable", "Could not reach Solana, try again");
  }
  if (lamports < HOT_KEY_MIN_LAMPORTS) {
    log("error", "hot key below its SOL floor", { hot, lamports: String(lamports) });
    throw new ApiException("upstream_unavailable", "The relayer is out of devnet SOL, try later");
  }
  const perDay = {
    relay: RELAYS_PER_DAY,
    faucet: FAUCET_CLAIMS_PER_DAY,
    blink: BLINK_BUYS_PER_DAY,
  };
  await spendBudget(env, kind, perDay[kind]);
}
