// Owned by workstream: progression. The one door for events from later waves: communities
// (challenge completed), tournaments (completed), the social graph (friend and followed-player
// activity) and notifications. They show in GET /feed/me, and "community challenge" and
// "complete a tournament" quests will count them once those quests get a `since` date.
// Callers: call ingestExternalEvent() directly from the Worker, or POST
// /api/v1/internal/progression/events with the admin token. Safe to call twice with the same id.
import { EXTERNAL_EVENT_TYPES, type ExternalEventType } from "@safecrack/shared";
import { nowSecs } from "../lib/db";
import { ApiException } from "../lib/errors";

export interface ExternalEvent {
  /** The sender's own deterministic event id (dedupe key). */
  id: string;
  wallet: string;
  type: string;
  /** Unix seconds. */
  occurredAt: number;
  data?: Record<string, unknown>;
}

export const isExternalType = (t: string): t is ExternalEventType =>
  (EXTERNAL_EVENT_TYPES as readonly string[]).includes(t);

/** The insert for one external event, to batch with others (same dedupe as `ingestExternalEvent`). */
export function externalEventStatement(db: D1Database, e: ExternalEvent): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO progression_events (id, wallet, type, occurred_at, data, created_at)
       VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
    )
    .bind(e.id, e.wallet, e.type, e.occurredAt, JSON.stringify(e.data ?? {}), nowSecs());
}

export async function ingestExternalEvent(
  db: D1Database,
  e: ExternalEvent,
): Promise<{ stored: boolean }> {
  if (!isExternalType(e.type))
    throw new ApiException("bad_request", `Unknown event type ${e.type}`);
  const data = JSON.stringify(e.data ?? {});
  if (data.length > 4000) throw new ApiException("bad_request", "Event data too large");
  const res = await db
    .prepare(
      `INSERT INTO progression_events (id, wallet, type, occurred_at, data, created_at)
       VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
    )
    .bind(e.id, e.wallet, e.type, e.occurredAt, data, nowSecs())
    .run();
  return { stored: res.meta.changes > 0 };
}
