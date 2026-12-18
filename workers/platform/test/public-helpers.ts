// Helpers for the public API tests: sign in, register a developer, make keys, call the API.
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { expect } from "vitest";
import worker from "../src/index";
import { clearKeyCache } from "../src/public/keys";
import { meter } from "../src/public/meter";
import { resetPublicReaders } from "../src/public/vaults";
import { resetLocalLimits } from "../src/lib/rate-limit";
import { api, BASE, newWallet, signText } from "./helpers";

// biome-ignore lint/suspicious/noExplicitAny: response bodies in tests
export type Json = any;

let ip = 0;
export async function signIn(): Promise<{ wallet: string; cookie: string }> {
  const w = await newWallet();
  const n = (await (await api("/api/v1/auth/nonce", { body: { address: w.address } })).json()) as {
    message: string;
  };
  const res = await api("/api/v1/auth/verify", {
    body: { address: w.address, message: n.message, signature: await signText(w, n.message) },
    headers: { "cf-connecting-ip": `10.9.0.${++ip}` },
  });
  expect(res.status).toBe(200);
  return { wallet: w.address, cookie: (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "" };
}

export async function developerWith(): Promise<{ wallet: string; cookie: string }> {
  const me = await signIn();
  const res = await api("/api/v1/developer/register", {
    body: { name: "Test Dev", acceptTerms: true },
    cookie: me.cookie,
    headers: { "cf-connecting-ip": `10.8.0.${++ip}` },
  });
  expect(res.status).toBe(201);
  return me;
}

export async function makeKey(
  cookie: string,
  body: { name?: string; kind?: "live" | "test"; scopes?: string[] } = {},
): Promise<{ key: string; apiKey: Json }> {
  const res = await api("/api/v1/developer/keys", { body: { name: "k", ...body }, cookie });
  expect(res.status).toBe(201);
  return (await res.json()) as { key: string; apiKey: Json };
}

/** GET a public route with a key (Authorization: Bearer), or none. */
export const pubGet = (path: string, key?: string, headers: Record<string, string> = {}) =>
  api(`/api/v1/public${path}`, {
    headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...headers },
  });

/** Call the Worker with a changed env (e.g. the flag off). */
export async function withEnv(
  path: string,
  overrides: Record<string, string>,
  init: RequestInit = {},
) {
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new Request(`${BASE}${path}`, init) as Parameters<typeof worker.fetch>[0],
    { ...env, ...overrides },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}

export async function resetPublicApi() {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM api_usage_daily"),
    env.DB.prepare("DELETE FROM api_keys"),
    env.DB.prepare("DELETE FROM developers"),
  ]);
  clearKeyCache();
  meter.reset();
  resetLocalLimits();
  resetPublicReaders();
}
