// Turns the Worker's env into the pieces the crank logic takes (chain, signer, exec deps), so loop.ts and
// lifecycle.ts stay thin and tests can build the same pieces from fakes.
import { parseRpcUrls, RpcUnavailable } from "@safecrack/shared/rpc-failover";
import { RpcChain } from "./chain/rpc";
import type { ChainPort } from "./chain/ports";
import { ConfigError } from "./chain/errors";
import { opsSigner } from "./chain/tx";
import { MINT, OPS_ADDRESS, type PoolConfig, POOLS } from "./deployment";
import { type CrankMode, type Env, type LifecycleParams, resolveMode } from "./env";
import { type ExecDeps, makeGuard } from "./exec";
import { log } from "./log";

const nowSecs = () => Math.floor(Date.now() / 1000);
export const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** RPC_URLS first (preferred first), else the platform's RPC_URL. Throws RpcUnavailable when neither is set. */
export function chainFor(env: Env, fetchFn?: typeof fetch): ChainPort {
  const urls = parseRpcUrls(env.RPC_URLS ?? env.RPC_URL);
  if (urls.length === 0)
    throw new RpcUnavailable("no RPC endpoint configured (RPC_URLS or RPC_URL)");
  return new RpcChain(urls, {
    log: (m) => log("warn", m),
    fetch: fetchFn as never,
  });
}

/** Mode is read from env on every pass: flipping a flag takes effect on the next one. */
/** The pools this pass may act on: all of them, unless live mode is limited to a canary list. */
export function poolsFor(
  env: Pick<Env, "CRANK_LIVE_POOLS">,
  mode: CrankMode,
  all: PoolConfig[] = POOLS,
): PoolConfig[] {
  const only = (env.CRANK_LIVE_POOLS ?? "")
    .split(",")
    .map((a) => a.trim())
    .filter(Boolean);
  if (mode !== "live" || only.length === 0) return all;
  return all.filter((p) => only.includes(p.address));
}

export async function execDepsFor(
  env: Env,
  source: ExecDeps["source"],
  chain: ChainPort = chainFor(env),
  epoch?: number,
): Promise<ExecDeps> {
  const { mode } = resolveMode(env);
  const signer = mode === "live" ? await opsSigner(env.OPS_KEY) : null;
  if (signer && signer.address !== OPS_ADDRESS)
    throw new ConfigError("OPS_KEY is not the ops wallet");
  return {
    db: env.DB,
    chain,
    signer,
    pools: poolsFor(env, mode),
    opsAddress: OPS_ADDRESS,
    mint: MINT,
    source,
    epoch,
    now: nowSecs,
    sleep: realSleep,
    guard: makeGuard(chain, env.DB, OPS_ADDRESS, nowSecs),
  };
}

export const lifecycleId = (p: Pick<LifecycleParams, "pool" | "roundId">) =>
  `${p.pool}_${p.roundId}`;

/** Start a round's Workflow. A second start for the same round is not an error. */
export async function startLifecycle(env: Env, p: LifecycleParams): Promise<"created" | "exists"> {
  try {
    await env.ROUND_LIFECYCLE.create({ id: lifecycleId(p), params: p });
    return "created";
  } catch (e) {
    if (/already[_ ]exist/i.test(`${(e as Error)?.message}`)) return "exists";
    throw e;
  }
}
