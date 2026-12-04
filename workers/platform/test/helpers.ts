// Test helpers: call the Worker, sign like a wallet, and fake the Solana JSON-RPC.
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import {
  generateKeyPairSigner,
  getBase58Decoder,
  getBase64Decoder,
  type KeyPairSigner,
  signBytes,
} from "@solana/kit";
import { vi } from "vitest";
import worker from "../src/index";
import type { Env } from "../src/lib/env";

export const BASE = "https://safecrack.test";

export async function api(
  path: string,
  init: { body?: unknown; cookie?: string; headers?: Record<string, string>; method?: string } = {},
): Promise<Response> {
  const headers: Record<string, string> = { ...init.headers };
  if (init.body !== undefined) headers["content-type"] = "application/json";
  if (init.cookie) headers.cookie = init.cookie;
  return exports.default.fetch(`${BASE}${path}`, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

/** Call the Worker with a modified env (e.g. Turnstile turned on). */
export async function apiWithEnv(
  path: string,
  overrides: Partial<Env>,
  body: unknown,
): Promise<Response> {
  const ctx = createExecutionContext();
  const req = new Request(`${BASE}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const res = await worker.fetch(
    req as Parameters<typeof worker.fetch>[0],
    { ...env, ...overrides },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}

export async function errorOf(
  res: Response,
): Promise<{ code: string; message: string; requestId?: string }> {
  return ((await res.json()) as { error: { code: string; message: string; requestId?: string } })
    .error;
}

/** A wallet with a key pair that tests can sign raw bytes with. */
export const newWallet = (): Promise<KeyPairSigner> => generateKeyPairSigner();

export async function signText(wallet: KeyPairSigner, text: string): Promise<string> {
  const sig = await signBytes(wallet.keyPair.privateKey, new TextEncoder().encode(text));
  return getBase64Decoder().decode(sig);
}

export const randomSignature = () =>
  getBase58Decoder().decode(crypto.getRandomValues(new Uint8Array(64)));
export const randomAddress = () =>
  getBase58Decoder().decode(crypto.getRandomValues(new Uint8Array(32)));

export const b64 = (bytes: Uint8Array) => getBase64Decoder().decode(bytes);

export const account = (data: Uint8Array, owner = "11111111111111111111111111111111") => ({
  data: [b64(data), "base64"],
  executable: false,
  lamports: 2_000_000,
  owner,
  rentEpoch: 0,
  space: data.length,
});

type Handler = (params: unknown[]) => unknown;

/**
 * Fake Solana JSON-RPC at env.RPC_URL (http://rpc.test). Unknown methods fail the test loudly.
 * A `turnstile` handler, if given, answers Turnstile siteverify calls.
 * Returns the list of calls so tests can assert what was sent.
 */
export function mockRpc(handlers: Record<string, Handler>) {
  const calls: { method: string; params: unknown[] }[] = [];
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith("https://challenges.cloudflare.com/") && handlers.turnstile) {
      return Response.json(await handlers.turnstile([JSON.parse(String(init?.body))]));
    }
    if (!url.startsWith("http://rpc.test")) return real(input as RequestInfo, init);
    const text = input instanceof Request ? await input.text() : String(init?.body);
    const { id, method, params } = JSON.parse(text) as {
      id: number;
      method: string;
      params: unknown[];
    };
    calls.push({ method, params });
    const handler = handlers[method];
    if (!handler) throw new Error(`unexpected RPC ${method}`);
    let result: unknown;
    try {
      result = await handler(params);
    } catch (e) {
      const err = e as { code?: number; message: string; data?: unknown };
      return Response.json({
        jsonrpc: "2.0",
        id,
        error: { code: err.code ?? -32000, message: err.message, data: err.data },
      });
    }
    return Response.json({ jsonrpc: "2.0", id, result });
  });
  return calls;
}

export const ctxSlot = { context: { slot: 1 } };
