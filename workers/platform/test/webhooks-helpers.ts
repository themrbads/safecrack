// Helpers for the webhook tests: a developer with a session, a fake queue, a fake message batch and
// a stubbed `fetch`, so no test touches the network.
import { env, runInDurableObject } from "cloudflare:test";
import type { SafecrackEvent } from "@safecrack/shared";
import { vi } from "vitest";
import type { Env } from "../src/lib/env";
import { clearCardCache } from "../src/profiles/cards";
import {
  QUEUE_BUDGET_KEY,
  resetFanOutState,
  type WebhookQueueMessage,
} from "../src/webhooks/fanout";
import { clearEndpointCache } from "../src/webhooks/store";
import { api, randomAddress } from "./helpers";
import { user } from "./chat-helpers";

// biome-ignore lint/suspicious/noExplicitAny: response bodies in tests
export type Json = any;

export const POOL = "11111111111111111111111111111112";
export const HOOK = "https://hooks.example.com/safecrack";

export async function developer(): Promise<{ wallet: string; cookie: string }> {
  const u = await user();
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare(
    "INSERT INTO developers (wallet, name, accepted_terms_at, status, created_at) VALUES (?, 'Dev', ?, 'active', ?)",
  )
    .bind(u.wallet, now, now)
    .run();
  return u;
}

export async function addEndpoint(
  cookie: string,
  body: { url?: string; events?: string[]; description?: string } = {},
): Promise<{ id: string; secret: string; endpoint: Json }> {
  const res = await api("/api/v1/developer/webhooks", {
    body: { url: HOOK, ...body },
    cookie,
  });
  if (res.status !== 201) throw new Error(`create endpoint: ${res.status} ${await res.text()}`);
  const j = (await res.json()) as { endpoint: Json; secret: string };
  return { id: j.endpoint.id, secret: j.secret, endpoint: j.endpoint };
}

export async function resetWebhooks() {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM webhook_deliveries"),
    env.DB.prepare("DELETE FROM webhook_endpoints"),
    env.DB.prepare("DELETE FROM chain_events"),
    env.DB.prepare("DELETE FROM profiles"),
  ]);
  clearEndpointCache();
  clearCardCache();
  resetFanOutState();
}

/** Forget the shared daily queue budget. */
export async function resetQueueBudget() {
  await runInDurableObject(
    env.RATE_LIMITER.get(env.RATE_LIMITER.idFromName(QUEUE_BUDGET_KEY)),
    async (_o, state) => {
      await state.storage.deleteAll();
    },
  );
}

export function fakeQueue<T = WebhookQueueMessage>() {
  const sent: T[] = [];
  return {
    sent,
    failNext: false,
    async send(body: T) {
      if (this.failNext) throw new Error("queue down");
      sent.push(body);
    },
    async sendBatch(msgs: { body: T }[]) {
      if (this.failNext) throw new Error("queue down");
      for (const m of msgs) sent.push(m.body);
    },
  };
}

export type FakeQueue<T = WebhookQueueMessage> = ReturnType<typeof fakeQueue<T>>;

/** The env with the webhook queues swapped for fakes. */
export function envWith(
  q: FakeQueue,
  dlq: FakeQueue<{ d: string; endpoint: string; reason: string }> = fakeQueue(),
  extra: Partial<Env> = {},
): Env {
  return { ...env, WEBHOOKS: q, WEBHOOKS_DLQ: dlq, ...extra } as unknown as Env;
}

export interface FakeMessage {
  body: { d: string };
  acked: boolean;
  /** Delay passed to retry(), undefined while not retried. */
  retried?: number;
  ack(): void;
  retry(o?: { delaySeconds?: number }): void;
}

export function message(d: string): FakeMessage {
  return {
    body: { d },
    acked: false,
    retried: undefined,
    ack() {
      this.acked = true;
    },
    retry(o) {
      this.retried = o?.delaySeconds ?? 0;
    },
  };
}

export const batchOf = (...ms: FakeMessage[]) =>
  ({ queue: "safecrack-webhooks", messages: ms }) as unknown as MessageBatch<{ d: string }>;

export interface FetchCall {
  url: string;
  init: RequestInit & { headers: Record<string, string> };
}

/** Stub fetch for the webhook receiver. `answer` returns a Response, or throws. */
export function stubFetch(answer: (call: FetchCall) => Response | Promise<Response>) {
  const calls: FetchCall[] = [];
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation((async (
    url: string | URL | Request,
    init: RequestInit = {},
  ) => {
    const call = { url: String(url), init } as FetchCall;
    calls.push(call);
    return answer(call);
  }) as typeof fetch);
  return { calls, spy };
}

let n = 0;
export function chainEvent<T extends SafecrackEvent["type"]>(
  type: T,
  data: Extract<SafecrackEvent, { type: T }>["data"],
  id = `sig${++n}:0:${type}`,
): SafecrackEvent {
  return {
    id,
    type,
    version: 1,
    occurredAt: "2026-12-06T12:00:00.000Z",
    source: "chain",
    data,
  } as SafecrackEvent;
}

export const round = (extra: Record<string, unknown> = {}) => ({
  pool: POOL,
  roundId: "5",
  round: randomAddress(),
  ...extra,
});

export async function setProfile(
  wallet: string,
  p: { handle?: string; name?: string; hidden?: boolean; private?: boolean },
) {
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare(
    `INSERT OR REPLACE INTO profiles (wallet, handle, handle_key, display_name, wallet_visibility,
       profile_visibility, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      wallet,
      p.handle ?? null,
      p.handle ?? null,
      p.name ?? null,
      p.hidden ? "hidden" : "public",
      p.private ? "private" : "public",
      now,
      now,
    )
    .run();
  clearCardCache();
}

export async function deliveries(endpointId?: string) {
  const r = await env.DB.prepare(
    `SELECT * FROM webhook_deliveries ${endpointId ? "WHERE endpoint_id = ?" : ""} ORDER BY created_at, id`,
  )
    .bind(...(endpointId ? [endpointId] : []))
    .all<Json>();
  return r.results;
}
