// Owned by workstream: sdk-webhooks. The consumer of Queue `safecrack-webhooks`: one HTTP POST per
// message, a 5 s abort, and the retry schedule. Queues deliver at least once, so a message can
// arrive twice: a delivery that already finished is acknowledged without sending again.
import {
  HEADER_ATTEMPT,
  HEADER_EVENT_ID,
  HEADER_EVENT_TYPE,
  HEADER_SIGNATURE,
  signatureHeader,
  WEBHOOK_LIMITS,
} from "@safecrack/shared/webhooks";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import { takeLimit } from "../lib/rate-limit";
import { fanOutBodies, QUEUE_BUDGET_KEY, webhooksOn, type WebhookQueueMessage } from "./fanout";
import { checkWebhookUrl } from "./ssrf";
import {
  activeSecrets,
  activeSubscriptions,
  type DeliveryRow,
  type EndpointRow,
  loadForSend,
} from "./store";

export interface SendResult {
  /** HTTP status, null when no response came back. */
  status: number | null;
  ok: boolean;
  /** A short class, never a response body: "timeout", "connection", "http 503", "redirect 302". */
  error: string | null;
  ms: number;
  /** The URL failed the safety rules (so nothing was sent). */
  blocked?: boolean;
  /** No WEBHOOK_MASTER_SECRET (so nothing was sent). */
  noSecret?: boolean;
}

/** One signed POST. Used by the queue consumer and by the portal's test button. */
export async function sendOnce(
  env: Env,
  endpoint: Pick<EndpointRow, "id" | "url" | "secret_version" | "previous_secret_until">,
  msg: { eventId: string; eventType: string; body: string; attempt: number },
  nowSecs = Math.floor(Date.now() / 1000),
): Promise<SendResult> {
  const started = Date.now();
  const checked = checkWebhookUrl(endpoint.url);
  if (!checked.ok) return { status: null, ok: false, error: "blocked url", ms: 0, blocked: true };
  if (!env.WEBHOOK_MASTER_SECRET)
    return { status: null, ok: false, error: "not configured", ms: 0, noSecret: true };
  const secrets = await activeSecrets(env.WEBHOOK_MASTER_SECRET, endpoint, nowSecs);
  const signature = await signatureHeader(secrets, nowSecs, msg.body);
  try {
    const res = await fetch(checked.url, {
      method: "POST",
      redirect: "manual", // a redirect is a failure: it could point somewhere we would refuse
      signal: AbortSignal.timeout(WEBHOOK_LIMITS.requestTimeoutMs),
      headers: {
        "content-type": "application/json; charset=utf-8",
        "user-agent": "Safecrack-Webhooks/1",
        [HEADER_SIGNATURE]: signature,
        [HEADER_EVENT_ID]: msg.eventId,
        [HEADER_EVENT_TYPE]: msg.eventType,
        [HEADER_ATTEMPT]: String(msg.attempt),
      },
      body: msg.body,
    });
    await res.body?.cancel().catch(() => {}); // never read what the other side sends back
    const ms = Date.now() - started;
    if (res.status >= 200 && res.status < 300)
      return { status: res.status, ok: true, error: null, ms };
    const error =
      res.status >= 300 && res.status < 400 ? `redirect ${res.status}` : `http ${res.status}`;
    return { status: res.status, ok: false, error, ms };
  } catch (err) {
    const name = (err as { name?: string })?.name;
    return {
      status: null,
      ok: false,
      error: name === "TimeoutError" || name === "AbortError" ? "timeout" : "connection",
      ms: Date.now() - started,
    };
  }
}

type Settle = () => void;
interface Outcome {
  stmts: D1PreparedStatement[];
  settle: Settle;
}

export async function deliverBatch(
  batch: MessageBatch<WebhookQueueMessage>,
  env: Env,
  nowMs = Date.now(),
): Promise<void> {
  const now = Math.floor(nowMs / 1000);
  // `{ fan }`: the rest of a fan-out that did not fit in the consumer that began it.
  const fans = batch.messages.filter((m) => m.body?.fan);
  for (const m of fans.slice(0, 1)) await runDeferred(env, m, nowMs);
  for (const m of fans.slice(1)) m.retry({ delaySeconds: 5 }); // one per invocation: its own budget
  const msgs = batch.messages.filter((m) => !m.body?.fan) as Message<{ d: string }>[];
  const loaded = await loadForSend(env, [...new Set(msgs.map((m) => m.body?.d).filter(Boolean))]);
  const outcomes = await Promise.all(msgs.map((m) => handle(env, m, loaded.get(m.body?.d), now)));
  const stmts = outcomes.flatMap((o) => o.stmts);
  if (stmts.length) {
    try {
      await env.DB.batch(stmts);
    } catch (err) {
      // Nothing is recorded, so leave every message for the platform to bring back.
      log("error", "webhooks.d1_batch_failed", { err: String(err) });
      for (const m of msgs) m.retry({ delaySeconds: 30 });
      return;
    }
  }
  for (const o of outcomes) o.settle();
}

/** Serve the developers a fan-out left for later (it may hand the rest on again). */
async function runDeferred(env: Env, msg: Message<WebhookQueueMessage>, nowMs: number) {
  const fan = msg.body?.fan;
  try {
    if (fan && webhooksOn(env)) {
      const subs = await activeSubscriptions(env, nowMs);
      await fanOutBodies(env, fan.bodies, subs, nowMs, new Set(fan.devs));
    }
    msg.ack();
  } catch (err) {
    log("error", "webhooks.fanout_deferred_failed", { err: String(err) });
    msg.retry({ delaySeconds: 30 });
  }
}

async function handle(
  env: Env,
  msg: Message<{ d: string }>,
  row: { d: DeliveryRow; e: EndpointRow } | undefined,
  now: number,
): Promise<Outcome> {
  const ack: Settle = () => msg.ack();
  if (!row) return { stmts: [], settle: ack };
  const { d, e } = row;
  if (d.status === "ok" || d.status === "dead") return { stmts: [], settle: ack };
  if (!webhooksOn(env)) return { stmts: [], settle: ack };

  const dead = (reason: string, extra: D1PreparedStatement[] = []): Outcome => ({
    stmts: [
      env.DB.prepare(
        "UPDATE webhook_deliveries SET status = 'dead', reason = ?, updated_at = ? WHERE id = ?",
      ).bind(reason, now, d.id),
      ...extra,
    ],
    settle: ack,
  });
  if (e.active !== 1) return dead("disabled");

  const attempt = d.attempts + 1;
  const r = await sendOnce(
    env,
    e,
    { eventId: d.event_id, eventType: d.event_type, body: d.body, attempt },
    now,
  );
  log(r.ok ? "info" : "warn", "webhooks.attempt", {
    endpoint: e.id,
    delivery: d.id,
    attempt,
    status: r.status,
    error: r.error,
    ms: r.ms,
  });
  if (r.blocked) return dead("blocked_url");
  if (r.noSecret) return dead("config");

  const record = (status: string, extra = ""): D1PreparedStatement =>
    env.DB.prepare(
      `UPDATE webhook_deliveries SET status = ?, attempts = ?, last_status = ?, last_error = ?,
         next_at = ${extra || "NULL"}, updated_at = ? WHERE id = ?`,
    ).bind(status, attempt, r.status, r.error, now, d.id);

  if (r.ok) {
    const stmts = [
      record("ok"),
      env.DB.prepare(
        `UPDATE webhook_endpoints SET consecutive_failures = 0, first_failure_at = NULL
         WHERE id = ? AND (consecutive_failures > 0 OR first_failure_at IS NOT NULL)`,
      ).bind(e.id),
    ];
    return { stmts, settle: ack };
  }

  // 410 Gone: the receiver says the endpoint is permanently away. Stop at once.
  if (r.status === 410) {
    return {
      stmts: [
        record("dead"),
        env.DB.prepare("UPDATE webhook_deliveries SET reason = 'gone' WHERE id = ?").bind(d.id),
        env.DB.prepare(
          `UPDATE webhook_endpoints SET active = 0, disabled_at = ?, disabled_reason = 'gone' WHERE id = ?`,
        ).bind(now, e.id),
      ],
      settle: ack,
    };
  }

  const failed = env.DB.prepare(
    "UPDATE webhook_endpoints SET first_failure_at = COALESCE(first_failure_at, ?) WHERE id = ?",
  ).bind(now, e.id);

  if (attempt >= WEBHOOK_LIMITS.maxAttempts) {
    return {
      stmts: [
        record("dead"),
        env.DB.prepare("UPDATE webhook_deliveries SET reason = 'retries' WHERE id = ?").bind(d.id),
        failed,
        env.DB.prepare(
          "UPDATE webhook_endpoints SET consecutive_failures = consecutive_failures + 1 WHERE id = ?",
        ).bind(e.id),
      ],
      settle: () => {
        // Best effort: the delivery row already says dead; the DLQ is for inspection.
        env.WEBHOOKS_DLQ.send({ d: d.id, endpoint: e.id, reason: "retries" }).catch((err) =>
          log("warn", "webhooks.dlq_send_failed", { err: String(err) }),
        );
        msg.ack();
      },
    };
  }

  // A retry costs one more Queues read. Out of allowance: give up instead of overspending.
  const { granted } = await takeLimit(
    env,
    QUEUE_BUDGET_KEY,
    WEBHOOK_LIMITS.opsPerRetry,
    WEBHOOK_LIMITS.queueOpsPerDay,
    24 * 3600,
  );
  if (granted < WEBHOOK_LIMITS.opsPerRetry) {
    return {
      stmts: [
        record("dead"),
        env.DB.prepare("UPDATE webhook_deliveries SET reason = 'budget' WHERE id = ?").bind(d.id),
        failed,
      ],
      settle: ack,
    };
  }
  const delay = WEBHOOK_LIMITS.retryDelaysSecs[attempt - 1] as number;
  return {
    stmts: [record("retrying", String(now + delay)), failed],
    settle: () => msg.retry({ delaySeconds: delay }),
  };
}
