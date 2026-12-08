// Shared by the partners tests: sign in, call the Worker with env overrides, make partners.
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { expect } from "vitest";
import worker from "../src/index";
import type { Env } from "../src/lib/env";
import { acceptGuidelines } from "../src/safety";
import { resetCounters } from "../src/partners/analytics";
import { BASE, api, newWallet, randomAddress, randomSignature, signText } from "./helpers";

// biome-ignore lint/suspicious/noExplicitAny: response bodies in tests
export type Json = any;

export const ON = { FEATURE_PARTNERS: "on" } as Partial<Env>;
const nowSecs = () => Math.floor(Date.now() / 1000);
let ip = 0;

export async function signIn() {
  const w = await newWallet();
  const n = (await (await api("/api/v1/auth/nonce", { body: { address: w.address } })).json()) as {
    message: string;
  };
  const res = await api("/api/v1/auth/verify", {
    body: { address: w.address, message: n.message, signature: await signText(w, n.message) },
    headers: { "cf-connecting-ip": `10.8.0.${++ip}` },
  });
  expect(res.status).toBe(200);
  await acceptGuidelines(env, w.address);
  return { wallet: w.address, cookie: (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "" };
}
export type User = Awaited<ReturnType<typeof signIn>>;

export async function call(
  user: User | null,
  method: string,
  path: string,
  body?: unknown,
  overrides: Partial<Env> = ON,
): Promise<Response> {
  const headers: Record<string, string> = {
    "cf-connecting-ip": `10.6.${(Math.random() * 250) | 0}.${(Math.random() * 250) | 0}`,
  };
  let payload: BodyInit | undefined;
  if (body instanceof ReadableStream) {
    headers["content-type"] = "application/octet-stream";
    payload = body;
  } else if (body instanceof Uint8Array) {
    headers["content-type"] = "application/octet-stream";
    payload = body.slice().buffer as ArrayBuffer;
  } else if (body !== undefined) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  if (user) headers.cookie = user.cookie;
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new Request(`${BASE}/api/v1${path}`, {
      method,
      headers,
      body: payload,
      ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
    } as RequestInit) as Parameters<typeof worker.fetch>[0],
    { ...env, ...overrides },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}

/** A call as a site admin (the wallet is listed in ADMIN_WALLETS for this call only). */
export const asAdmin = (admin: User, method: string, path: string, body?: unknown) =>
  call(admin, method, path, body, { ...ON, ADMIN_WALLETS: admin.wallet });

let seq = 0;
export const uniq = (p = "pt") =>
  `${p}${(++seq).toString(36)}${Math.random().toString(36).slice(2, 6)}`.replace(
    /[0-9]/g,
    (d) => "abcdefghij"[Number(d)] as string,
  );

export const PNG = () =>
  Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(40).fill(7)]);

export async function apply(owner: User, extra: Json = {}) {
  const slug = uniq();
  const res = await call(owner, "POST", "/partners", {
    name: `Team ${slug}`,
    slug,
    kind: "defi",
    brand: {
      tagline: "We build swaps",
      description: "A swap app.",
      accent: "#3b82f6",
      links: ["https://example.com/swap"],
    },
    ...extra,
  });
  expect(res.status, JSON.stringify(await res.clone().json())).toBe(201);
  return { slug: ((await res.json()) as Json).partner.slug as string };
}

/** Applies and gets approved by `admin`. */
export async function approvedPartner(owner: User, admin: User, extra: Json = {}) {
  const { slug } = await apply(owner, extra);
  const r = await asAdmin(admin, "POST", `/admin/partners/${slug}/decision`, {
    decision: "approve",
  });
  expect(r.status).toBe(200);
  return { slug };
}

export async function idOf(slug: string): Promise<string> {
  return (
    await env.DB.prepare("SELECT id FROM partners WHERE slug = ?")
      .bind(slug)
      .first<{ id: string }>()
  )?.id as string;
}

/** A pool in the indexer read model, so an admin may point a campaign at it. */
export async function addPool(pool = randomAddress()): Promise<string> {
  await env.DB.prepare(
    `INSERT INTO pools (address, pool_id, creator, kind, mint, vault, stake, poster_cut_bps, round_secs,
       price_window_secs, valve_rounds, n_feeds, resolver, first_lock_ts, legs, created_sig, created_slot)
     VALUES (?1, 1, ?2, 0, ?2, ?2, 5000000, 0, 900, 0, 0, 2, ?2, 0, '[]', ?3, 1)`,
  )
    .bind(pool, randomAddress(), randomSignature())
    .run();
  return pool;
}

/** A PotFunded row exactly as the indexer stores it (the event envelope). */
export async function addFunding(pool: string, funder: string, amount: number, at = new Date()) {
  const sig = randomSignature();
  await env.DB.prepare(
    `INSERT INTO chain_events (id, type, signature, ix_index, slot, occurred_at, pool, envelope)
     VALUES (?1, 'PotFunded', ?2, 1, ?3, ?4, ?5, ?6)`,
  )
    .bind(
      `${sig}:1:PotFunded`,
      sig,
      100,
      at.toISOString(),
      pool,
      JSON.stringify({ type: "PotFunded", data: { pool, funder, amount: String(amount) } }),
    )
    .run();
  return sig;
}

export async function addTickets(
  pool: string,
  owners: string[],
  opts: { won?: boolean; at?: number } = {},
) {
  const at = opts.at ?? nowSecs();
  await env.DB.batch(
    owners.map((o) =>
      env.DB.prepare(
        "INSERT INTO tickets (address, round, pool, owner, entry_at, outcome) VALUES (?1, 'r', ?2, ?3, ?4, ?5)",
      ).bind(randomAddress(), pool, o, at, opts.won ? "won" : null),
    ),
  );
}

/** Makes an approved partner with an active campaign on a fresh pool. */
export async function activeCampaign(owner: User, admin: User) {
  const { slug } = await approvedPartner(owner, admin);
  const now = nowSecs();
  const req = await call(owner, "POST", `/partners/${slug}/campaigns`, {
    title: `Launch week ${slug}`,
    theme: "themed",
    startsAt: now - 3600,
    days: 7,
    fundingPlan: `We add 500 play-USDC to ${slug}.`,
  });
  expect(req.status).toBe(201);
  const id = ((await req.json()) as Json).campaign.id as string;
  const pool = await addPool();
  const act = await asAdmin(admin, "POST", `/admin/partners/campaigns/${id}/decision`, {
    decision: "activate",
    pool,
  });
  expect(act.status, JSON.stringify(await act.clone().json())).toBe(200);
  return { slug, id, pool };
}

export function reset() {
  resetCounters();
}
