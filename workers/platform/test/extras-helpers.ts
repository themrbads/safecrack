// Solana extras (workstream: solana-extras): shared test helpers.
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import worker from "../src/index";
import type { Env } from "../src/lib/env";
import { ORACLE_FEEDS } from "../src/oracle/feeds";
import { BASE } from "./helpers";

/** A Pyth `PriceUpdateV2` account like the one on devnet (134 bytes, verification level Full). */
export function priceAccount(
  feedIndex: number,
  opts: { price?: bigint; conf?: bigint; expo?: number; publishTs?: number; level?: number } = {},
): Uint8Array {
  const data = new Uint8Array(134);
  data.set([0x22, 0xf1, 0x23, 0x63, 0x9d, 0x7e, 0xf4, 0xcd], 0);
  data[40] = opts.level ?? 1;
  const id = ORACLE_FEEDS[feedIndex]?.feedId ?? "00".repeat(32);
  for (let i = 0; i < 32; i++) data[41 + i] = Number.parseInt(id.slice(i * 2, i * 2 + 2), 16);
  const view = new DataView(data.buffer);
  view.setBigInt64(73, opts.price ?? 6_189_022_400n, true);
  view.setBigUint64(81, opts.conf ?? 1_600_183n, true);
  view.setInt32(89, opts.expo ?? -8, true);
  view.setBigInt64(93, BigInt(opts.publishTs ?? 1_000), true);
  return data;
}

/** GET (or any request) with env overrides, like the app would see with a flag turned on or off. */
export async function apiWith(
  path: string,
  overrides: Partial<Env>,
  init: { method?: string; headers?: Record<string, string>; body?: BodyInit } = {},
): Promise<Response> {
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new Request(`${BASE}${path}`, init) as Parameters<typeof worker.fetch>[0],
    { ...env, ...overrides },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}
