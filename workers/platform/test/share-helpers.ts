// Test helpers for sharing-growth: call the Worker with the share flags on, a fake static-assets
// binding, seeded vaults and tickets, and signed-in wallets.
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { expect, vi } from "vitest";
import worker from "../src/index";
import { CRYPTO_POOL } from "../src/lib/game/deployment";
import type { Env } from "../src/lib/env";
import { BASE, newWallet, randomAddress, signText } from "./helpers";

export const SHELL = `<!doctype html><html><head><meta charset="utf-8"><title>Safecrack</title>
<meta name="description" content="old"><meta property="og:title" content="old"><meta property="og:image" content="https://old.example/og.png">
<meta name="twitter:card" content="summary"></head><body><div id="root"></div></body></html>`;
export const DEFAULT_PNG = Uint8Array.of(137, 80, 78, 71, 1, 2, 3);

export const fakeAssets = {
  fetch: async (input: RequestInfo | URL) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
    if (path === "/play/")
      return new Response(SHELL, { headers: { "content-type": "text/html", etag: '"shell"' } });
    if (path === "/og.png")
      return new Response(DEFAULT_PNG, { headers: { "content-type": "image/png" } });
    return new Response("not found", { status: 404 });
  },
} as unknown as Fetcher;

export const FLAGS_ON: Partial<Env> = {
  FEATURE_SHARE: "on",
  FEATURE_REFERRALS: "on",
  ASSETS: fakeAssets,
};

let ipCounter = 0;
/** A fresh network address, so per-IP limits don't leak between tests. */
export const freshIp = () => `10.${(++ipCounter >> 8) & 255}.${ipCounter & 255}.7`;

export async function call(
  path: string,
  init: {
    env?: Partial<Env>;
    method?: string;
    body?: unknown;
    cookie?: string;
    ip?: string;
    headers?: Record<string, string>;
  } = {},
): Promise<Response> {
  const headers: Record<string, string> = {
    "cf-connecting-ip": init.ip ?? freshIp(),
    ...init.headers,
  };
  if (init.body !== undefined) headers["content-type"] = "application/json";
  if (init.cookie) headers.cookie = init.cookie;
  const req = new Request(`${BASE}${path}`, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers,
    body:
      init.body === undefined
        ? undefined
        : typeof init.body === "string"
          ? init.body
          : JSON.stringify(init.body),
  });
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    req as Parameters<typeof worker.fetch>[0],
    { ...env, ...FLAGS_ON, ...init.env },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}

/** Sign in a new wallet; returns its address and the session cookie ("name=value"). */
export async function signIn(ip = freshIp()) {
  const wallet = await newWallet();
  const nonce = await call("/api/v1/auth/nonce", { body: { address: wallet.address }, ip });
  const { message } = (await nonce.json()) as { message: string };
  const res = await call("/api/v1/auth/verify", {
    body: { address: wallet.address, message, signature: await signText(wallet, message) },
    ip,
  });
  expect(res.status).toBe(200);
  return {
    wallet,
    address: wallet.address,
    cookie: (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "",
  };
}

export const LEGS = ["SOL up 15m", "BTC up 15m", "SOL > BTC", "SOL up 0.2%", "BTC up 0.2%"];
const now = () => Math.floor(Date.now() / 1000);

export async function seedPool(): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO pools (address, pool_id, creator, kind, mint, vault, stake, poster_cut_bps, round_secs,
       price_window_secs, valve_rounds, n_feeds, resolver, first_lock_ts, legs, carry, created_sig, created_slot)
     VALUES (?, 1, ?, 0, ?, ?, 5000000, 0, 900, 60, 0, 2, ?, 0, ?, 0, 'sig', 1) ON CONFLICT DO NOTHING`,
  )
    .bind(
      CRYPTO_POOL,
      randomAddress(),
      randomAddress(),
      randomAddress(),
      randomAddress(),
      JSON.stringify(LEGS.map((label) => ({ kind: 0, a: 0, b: 0, bps: 0, label }))),
    )
    .run();
}

let roundCounter = 1000;
export async function seedRound(
  opts: {
    state?: number;
    lockTs?: number;
    resultMask?: number | null;
    winners?: number | null;
    pot?: number | null;
    tickets?: number;
  } = {},
): Promise<{ roundId: number; address: string }> {
  await seedPool();
  const roundId = ++roundCounter;
  const address = randomAddress();
  await env.DB.prepare(
    `INSERT INTO rounds (address, pool, round_id, lock_ts, state, result_mask, pot, winners, tickets)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      address,
      CRYPTO_POOL,
      roundId,
      opts.lockTs ?? now() + 600,
      opts.state ?? 0,
      opts.resultMask ?? null,
      opts.pot ?? null,
      opts.winners ?? null,
      opts.tickets ?? 3,
    )
    .run();
  return { roundId, address };
}

export async function seedTicket(
  round: string,
  owner: string,
  opts: {
    picks?: number;
    outcome?: string | null;
    payer?: string;
    entryAt?: number;
    payout?: number | null;
  } = {},
): Promise<string> {
  const address = randomAddress();
  await env.DB.prepare(
    `INSERT INTO tickets (address, round, pool, owner, picks, payer, entry_sig, entry_slot, entry_at, outcome, payout_owner)
     VALUES (?, ?, ?, ?, ?, ?, 'sig', ?, ?, ?, ?)`,
  )
    .bind(
      address,
      round,
      CRYPTO_POOL,
      owner,
      opts.picks ?? 0b10110,
      opts.payer ?? owner,
      Math.floor(Math.random() * 1e9),
      opts.entryAt ?? now(),
      opts.outcome ?? null,
      opts.payout ?? null,
    )
    .run();
  return address;
}

/** An EVENTS binding that records what was sent. */
export function fakeQueue() {
  const sent: { events: { id: string; type: string; data: unknown }[] }[] = [];
  const queue = { send: vi.fn(async (body: (typeof sent)[number]) => void sent.push(body)) };
  return { queue: queue as unknown as Env["EVENTS"], sent };
}
