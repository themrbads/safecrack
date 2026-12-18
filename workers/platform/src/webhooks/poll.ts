// Owned by workstream: sdk-webhooks. The read side of the same events: the SDK's `events.poll`.
// Reads `chain_events` after a cursor (its rowid, which only grows), and answers with the same
// privacy-checked bodies a webhook carries. App-only events (achievements, tournaments) are not
// stored there, so they are webhook-only for now.
import { WEBHOOK_EVENT_TYPES, type WebhookEvent } from "@safecrack/shared/webhooks";
import type { SafecrackEvent } from "@safecrack/shared";
import type { Env } from "../lib/env";
import { formatEvents } from "./format";

/** Fixed sample events for sk_test_ keys: no D1, same shape. */
const SANDBOX: WebhookEvent[] = [
  {
    id: "sandbox:0:VaultLocked",
    type: "VaultLocked",
    version: 1,
    occurredAt: "2026-01-01T00:00:00.000Z",
    source: "chain",
    data: {
      pool: "11111111111111111111111111111111",
      roundId: "1",
    },
  },
  {
    id: "sandbox:1:VaultSettled",
    type: "VaultSettled",
    version: 1,
    occurredAt: "2026-01-01T00:15:00.000Z",
    source: "chain",
    data: {
      pool: "11111111111111111111111111111111",
      roundId: "1",
      resultMask: 21,
      paidScore: 5,
      winners: 0,
      share: "0",
      pot: "25000000",
    },
  },
];

export function sandboxPage(after: string | undefined, limit: number) {
  const start = after ? Number(after) : 0;
  const data = SANDBOX.slice(start, start + limit);
  return { data, next: String(Math.min(SANDBOX.length, start + data.length)) };
}

export async function pollEvents(
  env: Env,
  q: { after?: string; types?: string; limit: number },
): Promise<{ data: WebhookEvent[]; next: string }> {
  const requested = q.types
    ? q.types
        .split(",")
        .map((t) => t.trim())
        .filter((t) => (WEBHOOK_EVENT_TYPES as readonly string[]).includes(t))
    : [...WEBHOOK_EVENT_TYPES];
  if (q.after === undefined) {
    // No cursor: start from now, so a new poller does not replay history.
    const r = await env.DB.prepare("SELECT COALESCE(MAX(rowid), 0) AS m FROM chain_events").first<{
      m: number;
    }>();
    return { data: [], next: String(r?.m ?? 0) };
  }
  if (!requested.length) return { data: [], next: q.after };
  // The cursor moves over every row it scans, wanted or not, so a rare type never makes a poll
  // re-scan the same stretch. A page can come back short; keep going until `next` stops moving.
  const rows = await env.DB.prepare(
    "SELECT rowid AS r, envelope FROM chain_events WHERE rowid > ? ORDER BY rowid LIMIT ?",
  )
    .bind(Number(q.after), q.limit)
    .all<{ r: number; envelope: string }>();
  const events: SafecrackEvent[] = [];
  for (const row of rows.results) {
    try {
      events.push(JSON.parse(row.envelope) as SafecrackEvent);
    } catch {}
  }
  const data = await formatEvents(env, events, new Set(requested));
  const last = rows.results[rows.results.length - 1];
  return { data, next: last ? String(last.r) : q.after };
}
