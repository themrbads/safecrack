// Owned by workstream: indexer. Hands new chain events to the rest of the platform.
//
// 1. Queue `EVENTS`: one message per batch of up to 100 envelopes, `{ events: SafecrackEvent[] }`.
//    Free Queues allow 10k operations a day and a message costs about 3 (write, read, delete),
//    so batching keeps a busy day in the low hundreds. Consumers register in `consumers` below.
// 2. VaultRoom Durable Object (workstream: realtime), for instant fan-out to sockets:
//      env.VAULT_ROOM.get(env.VAULT_ROOM.idFromName(<pool address>))
//        .fetch("https://vault-room/event", { method: "POST", body: JSON.stringify({ events }) })
//    Events are grouped by pool; every event of the call is for that pool. Only pools that have
//    a live room (`isLivePool`: the deployed pools + REALTIME_POOLS) are sent, so old test pools
//    don't wake rooms. The room dedupes on `id` and answers 200 `{ ok, messages, rejected }`
//    (rejected = events that failed its validation), 400 if the pool doesn't match the room.
// Only events that were new in D1 reach this file, so a replayed transaction sends nothing.
import { type SafecrackEvent, safecrackEventSchema } from "@safecrack/shared";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import { notificationsConsumer } from "../notifications/events";
import { deadLetterIfSpent } from "../observability/job-runs";
import { reportError } from "../observability/report";
import { isLivePool } from "../realtime";
import { webhooksConsumer } from "../webhooks/fanout";
import { referralConsumer } from "../share/referrals";
import { socialConsumer } from "../social/consumer";

const QUEUE_CHUNK = 100;

export async function publish(env: Env, events: SafecrackEvent[]): Promise<void> {
  if (!events.length) return;
  for (let i = 0; i < events.length; i += QUEUE_CHUNK) {
    try {
      await env.EVENTS.send({ events: events.slice(i, i + QUEUE_CHUNK) });
    } catch (err) {
      // The events stay in chain_events; a consumer can catch up from there.
      log("error", "indexer.queue_send_failed", { err: String(err), count: events.length });
    }
  }
  const byPool = new Map<string, SafecrackEvent[]>();
  for (const e of events) {
    const pool = (e.data as { pool?: string }).pool;
    if (!pool || !isLivePool(env, pool)) continue;
    byPool.set(pool, [...(byPool.get(pool) ?? []), e]);
  }
  await Promise.all(
    [...byPool].map(async ([pool, list]) => {
      try {
        const stub = env.VAULT_ROOM.get(env.VAULT_ROOM.idFromName(pool));
        const res = await stub.fetch("https://vault-room/event", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ events: list }),
        });
        const body = (await res.json().catch(() => ({}))) as { rejected?: number };
        if (!res.ok || body.rejected)
          log("warn", "indexer.vault_room_rejected", {
            pool,
            status: res.status,
            rejected: body.rejected,
          });
      } catch (err) {
        log("warn", "indexer.vault_room_failed", { pool, err: String(err) });
      }
    }),
  );
}

/**
 * VaultLocked has no transaction: a vault locks when its lock time passes. The cron emits it
 * once per round, id `<round address>:lock:VaultLocked` (deterministic, deduped in D1). Rounds
 * that locked more than an hour ago (e.g. found by a backfill) are marked without an event.
 */
export async function lockDueRounds(db: D1Database, now: number): Promise<SafecrackEvent[]> {
  const due = await db
    .prepare(
      `SELECT address, pool, round_id, lock_ts FROM rounds
       WHERE locked_emitted = 0 AND state = 0 AND lock_ts IS NOT NULL AND round_id IS NOT NULL
         AND lock_ts <= ? LIMIT 50`,
    )
    .bind(now)
    .all<{ address: string; pool: string; round_id: number; lock_ts: number }>();
  if (!due.results.length) return [];
  const events: SafecrackEvent[] = [];
  const stmts: D1PreparedStatement[] = [];
  for (const r of due.results) {
    stmts.push(
      db.prepare("UPDATE rounds SET locked_emitted = 1 WHERE address = ?").bind(r.address),
    );
    if (r.lock_ts < now - 3600) continue;
    const event: SafecrackEvent = {
      id: `${r.address}:lock:VaultLocked`,
      type: "VaultLocked",
      version: 1,
      occurredAt: new Date(r.lock_ts * 1000).toISOString(),
      source: "chain",
      data: { pool: r.pool, roundId: String(r.round_id), round: r.address },
    };
    events.push(event);
    stmts.push(
      db
        .prepare(
          `INSERT INTO chain_events (id, type, occurred_at, pool, round, envelope)
           VALUES (?, 'VaultLocked', ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
        )
        .bind(event.id, event.occurredAt, r.pool, r.address, JSON.stringify(event)),
    );
  }
  await db.batch(stmts);
  return events;
}

/**
 * Downstream consumers of the events queue (stats, notifications, webhooks, ...). Each one
 * gets every valid event and MUST be idempotent on `event.id`: Queues deliver at least once.
 */
export type EventConsumer = (events: SafecrackEvent[], env: Env) => Promise<void>;
export const consumers: EventConsumer[] = [
  notificationsConsumer,
  socialConsumer,
  referralConsumer,
  webhooksConsumer,
];

export async function handleQueue(
  batch: MessageBatch<{ events: unknown[] }>,
  env: Env,
): Promise<void> {
  for (const msg of batch.messages) {
    const events: SafecrackEvent[] = [];
    for (const raw of msg.body?.events ?? []) {
      const parsed = safecrackEventSchema.safeParse(raw);
      if (parsed.success) events.push(parsed.data as SafecrackEvent);
      else log("warn", "indexer.queue_bad_event", { id: (raw as { id?: string })?.id });
    }
    try {
      for (const consume of consumers) await consume(events, env);
      msg.ack();
    } catch (err) {
      log("error", "indexer.consumer_failed", { err: String(err), attempts: msg.attempts });
      if (env.FEATURE_ERROR_REPORTING === "on")
        void reportError(env, undefined, err, { job: "queue" });
      // With FEATURE_STATUS on, after the last retry write a dead letter and ack: the events
      // stay in chain_events. With it off this is the old behaviour: always retry.
      const ids = (msg.body?.events ?? []).map((e) => String((e as { id?: unknown })?.id ?? ""));
      if (
        env.FEATURE_STATUS === "on" &&
        (await deadLetterIfSpent(env, "events", msg.attempts, ids, err))
      ) {
        msg.ack();
      } else {
        msg.retry();
      }
    }
  }
}
