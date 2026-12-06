// The pools the crank drives: the same list as the Railway crank, from deployments/devnet.json.
import { type ModePoolEntry, modePoolsOf } from "@safecrack/shared/crank-plan";
import deployment from "../../../deployments/devnet.json";
import { log } from "./log";

export interface PoolConfig {
  address: string;
  vault: string;
  name: string;
  /** Old pools only finish the rounds they already opened. */
  retired: boolean;
  mode?: ModePoolEntry;
}

export const PROGRAM_ID: string = deployment.programId;
export const MINT: string = deployment.mint;
/** The ops wallet's public address (a shadow run has no key but still reads its balance). */
export const OPS_ADDRESS: string = deployment.ops;

interface PoolEntry {
  address?: string;
  vault?: string;
  poolId?: number;
}

const valid = (
  p: PoolEntry | undefined,
): p is Required<Pick<PoolEntry, "address" | "vault">> & PoolEntry =>
  !!p && typeof p.address === "string" && typeof p.vault === "string";

/** Builds the pool list. A bad entry is logged and skipped, never a crash: the classic game must keep running. */
export function poolsFrom(d: {
  cryptoPool?: PoolEntry;
  sportsPool?: PoolEntry;
  retiredPools?: PoolEntry[];
  modePools?: unknown;
}): PoolConfig[] {
  const out: PoolConfig[] = [];
  const seen = new Set<string>();
  const add = (p: PoolEntry | undefined, name: string, retired: boolean, mode?: ModePoolEntry) => {
    if (!valid(p) || seen.has(p.address)) {
      if (p) log("warn", "pool entry skipped", { name });
      return;
    }
    seen.add(p.address);
    out.push({ address: p.address, vault: p.vault, name, retired, ...(mode ? { mode } : {}) });
  };
  add(d.cryptoPool, "crypto", false);
  add(d.sportsPool, "sports", false);
  for (const p of d.retiredPools ?? []) add(p, `old pool ${p.poolId}`, true);
  for (const m of modePoolsOf(d, (msg) => log("warn", "devnet.json", { msg })))
    add(m, `${m.mode} pool ${m.poolId}`, false, m);
  return out;
}

export const POOLS: PoolConfig[] = poolsFrom(deployment as never);
