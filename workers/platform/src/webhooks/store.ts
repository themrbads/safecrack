// Owned by workstream: sdk-webhooks. D1 reads and writes for webhook endpoints and deliveries,
// and the secrets an endpoint signs with.
import {
  DEAD_REASONS,
  type DeadReason,
  type DeliveryStatus,
  type DeliveryView,
  deriveWebhookSecret,
  type EndpointView,
  WEBHOOK_EVENT_TYPES,
  WEBHOOK_LIMITS,
  type WebhookEventType,
} from "@safecrack/shared/webhooks";
import type { Env } from "../lib/env";

export interface EndpointRow {
  id: string;
  developer: string;
  url: string;
  events: string;
  description: string | null;
  secret_version: number;
  previous_secret_until: number | null;
  active: number;
  consecutive_failures: number;
  first_failure_at: number | null;
  disabled_at: number | null;
  disabled_reason: string | null;
  created_at: number;
}

const ENDPOINT_COLUMNS =
  "id, developer, url, events, description, secret_version, previous_secret_until, active, consecutive_failures, first_failure_at, disabled_at, disabled_reason, created_at";

export const randomId = (prefix: string): string => {
  const b = crypto.getRandomValues(new Uint8Array(8));
  return `${prefix}${[...b].map((x) => x.toString(16).padStart(2, "0")).join("")}`;
};

export function parseEvents(json: string): WebhookEventType[] {
  try {
    const list = JSON.parse(json) as string[];
    return list.filter((e): e is WebhookEventType =>
      (WEBHOOK_EVENT_TYPES as readonly string[]).includes(e),
    );
  } catch {
    return [];
  }
}

export function endpointView(r: EndpointRow): EndpointView {
  return {
    id: r.id,
    url: r.url,
    events: parseEvents(r.events),
    description: r.description,
    active: r.active === 1,
    secretVersion: r.secret_version,
    previousSecretUntil: r.previous_secret_until,
    consecutiveFailures: r.consecutive_failures,
    disabledAt: r.disabled_at,
    disabledReason: r.disabled_reason,
    createdAt: r.created_at,
  };
}

/** The secrets that sign a delivery now: the current one, and the old one during a rotation. */
export async function activeSecrets(
  master: string,
  row: Pick<EndpointRow, "id" | "secret_version" | "previous_secret_until">,
  now: number,
): Promise<string[]> {
  const out = [await deriveWebhookSecret(master, row.id, row.secret_version)];
  if (
    row.previous_secret_until !== null &&
    row.previous_secret_until > now &&
    row.secret_version > 1
  ) {
    out.push(await deriveWebhookSecret(master, row.id, row.secret_version - 1));
  }
  return out;
}

export const listEndpoints = (env: Env, developer: string) =>
  env.DB.prepare(
    `SELECT ${ENDPOINT_COLUMNS} FROM webhook_endpoints WHERE developer = ? ORDER BY created_at`,
  )
    .bind(developer)
    .all<EndpointRow>()
    .then((r) => r.results);

export const getEndpoint = (env: Env, developer: string, id: string) =>
  env.DB.prepare(`SELECT ${ENDPOINT_COLUMNS} FROM webhook_endpoints WHERE id = ? AND developer = ?`)
    .bind(id, developer)
    .first<EndpointRow>();

export const getEndpointById = (env: Env, id: string) =>
  env.DB.prepare(`SELECT ${ENDPOINT_COLUMNS} FROM webhook_endpoints WHERE id = ?`)
    .bind(id)
    .first<EndpointRow>();

/** Insert unless the developer already holds the maximum; the count and the insert are one statement. */
export async function createEndpoint(
  env: Env,
  developer: string,
  v: { url: string; events: WebhookEventType[]; description: string | null },
  now: number,
): Promise<EndpointRow | null> {
  const id = randomId("we_");
  const res = await env.DB.prepare(
    `INSERT INTO webhook_endpoints (id, developer, url, events, description, created_at)
     SELECT ?, ?, ?, ?, ?, ?
     WHERE (SELECT COUNT(*) FROM webhook_endpoints WHERE developer = ?) < ?`,
  )
    .bind(
      id,
      developer,
      v.url,
      JSON.stringify(v.events),
      v.description,
      now,
      developer,
      WEBHOOK_LIMITS.endpointsPerDeveloper,
    )
    .run();
  if ((res.meta.changes ?? 0) === 0) return null;
  clearEndpointCache();
  return (await getEndpoint(env, developer, id)) as EndpointRow;
}

export async function updateEndpoint(
  env: Env,
  developer: string,
  id: string,
  patch: {
    url?: string;
    events?: WebhookEventType[];
    description?: string | null;
    active?: boolean;
  },
): Promise<boolean> {
  const sets: string[] = [];
  const binds: unknown[] = [];
  if (patch.url !== undefined) {
    sets.push("url = ?");
    binds.push(patch.url);
  }
  if (patch.events !== undefined) {
    sets.push("events = ?");
    binds.push(JSON.stringify(patch.events));
  }
  if (patch.description !== undefined) {
    sets.push("description = ?");
    binds.push(patch.description);
  }
  if (patch.active === true)
    sets.push(
      "active = 1, consecutive_failures = 0, first_failure_at = NULL, disabled_at = NULL, disabled_reason = NULL",
    );
  if (patch.active === false) {
    sets.push("active = 0, disabled_at = ?, disabled_reason = 'developer'");
    binds.push(Math.floor(Date.now() / 1000));
  }
  if (!sets.length) return true;
  const res = await env.DB.prepare(
    `UPDATE webhook_endpoints SET ${sets.join(", ")} WHERE id = ? AND developer = ?`,
  )
    .bind(...binds, id, developer)
    .run();
  clearEndpointCache();
  return (res.meta.changes ?? 0) > 0;
}

export async function deleteEndpoint(env: Env, developer: string, id: string): Promise<boolean> {
  const res = await env.DB.prepare("DELETE FROM webhook_endpoints WHERE id = ? AND developer = ?")
    .bind(id, developer)
    .run();
  if ((res.meta.changes ?? 0) === 0) return false;
  await env.DB.prepare("DELETE FROM webhook_deliveries WHERE endpoint_id = ?").bind(id).run();
  clearEndpointCache();
  return true;
}

/** Bump the secret version; the previous one keeps working for the grace period. */
export async function rotateSecret(
  env: Env,
  developer: string,
  id: string,
  now: number,
): Promise<EndpointRow | null> {
  const res = await env.DB.prepare(
    `UPDATE webhook_endpoints SET secret_version = secret_version + 1, previous_secret_until = ?
     WHERE id = ? AND developer = ?`,
  )
    .bind(now + WEBHOOK_LIMITS.rotationGraceSecs, id, developer)
    .run();
  if ((res.meta.changes ?? 0) === 0) return null;
  return getEndpoint(env, developer, id);
}

// ---------------------------------------------------------------------------------------------
// The subscription list fan-out reads. One D1 read per 30 s per isolate, and none at all while no
// endpoint exists in this isolate's last look (the common case: the next read is 30 s away).

export interface Subscription {
  id: string;
  developer: string;
  events: Set<WebhookEventType>;
}
const CACHE_MS = 30_000;
let cache: { at: number; list: Subscription[] } | undefined;
export const clearEndpointCache = () => {
  cache = undefined;
};

export async function activeSubscriptions(env: Env, nowMs = Date.now()): Promise<Subscription[]> {
  if (cache && nowMs - cache.at < CACHE_MS) return cache.list;
  const rows = await env.DB.prepare(
    "SELECT id, developer, events FROM webhook_endpoints WHERE active = 1 LIMIT 500",
  ).all<{ id: string; developer: string; events: string }>();
  const list = rows.results.map((r) => ({
    id: r.id,
    developer: r.developer,
    events: new Set(parseEvents(r.events)),
  }));
  cache = { at: nowMs, list };
  return list;
}

// ---------------------------------------------------------------------------------------------
// Deliveries

export interface DeliveryRow {
  id: string;
  endpoint_id: string;
  event_id: string;
  event_type: string;
  status: DeliveryStatus;
  attempts: number;
  last_status: number | null;
  last_error: string | null;
  reason: DeadReason | null;
  next_at: number | null;
  body: string;
  created_at: number;
  updated_at: number;
}

const DELIVERY_COLUMNS =
  "id, endpoint_id, event_id, event_type, status, attempts, last_status, last_error, reason, next_at, created_at, updated_at";

export function deliveryView(r: Omit<DeliveryRow, "body">): DeliveryView {
  return {
    id: r.id,
    endpointId: r.endpoint_id,
    eventId: r.event_id,
    eventType: r.event_type,
    status: r.status,
    attempts: r.attempts,
    lastStatus: r.last_status,
    lastError: r.last_error,
    reason: r.reason && (DEAD_REASONS as readonly string[]).includes(r.reason) ? r.reason : null,
    nextAt: r.next_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export async function listDeliveries(
  env: Env,
  endpointId: string,
  opts: { limit: number; before?: number; status?: DeliveryStatus },
): Promise<{ rows: DeliveryView[]; next: string | null }> {
  // Cursor: created_at then id would be exact; created_at seconds plus rowid order is close enough
  // for a log, and `before` is the last row's `created_at` (rows of the same second can repeat once).
  const rows = await env.DB.prepare(
    `SELECT ${DELIVERY_COLUMNS} FROM webhook_deliveries
     WHERE endpoint_id = ?1 AND (?2 IS NULL OR created_at < ?2) AND (?3 IS NULL OR status = ?3)
     ORDER BY created_at DESC, id DESC LIMIT ?4`,
  )
    .bind(endpointId, opts.before ?? null, opts.status ?? null, opts.limit + 1)
    .all<Omit<DeliveryRow, "body">>();
  const page = rows.results.slice(0, opts.limit);
  const more = rows.results.length > opts.limit;
  return {
    rows: page.map(deliveryView),
    next:
      more && page.length
        ? String((page[page.length - 1] as { created_at: number }).created_at)
        : null,
  };
}

export async function getDeliveryOwned(
  env: Env,
  developer: string,
  id: string,
): Promise<(DeliveryRow & { developer: string }) | null> {
  return env.DB.prepare(
    `SELECT d.*, e.developer AS developer FROM webhook_deliveries d
     JOIN webhook_endpoints e ON e.id = d.endpoint_id WHERE d.id = ? AND e.developer = ?`,
  )
    .bind(id, developer)
    .first<DeliveryRow & { developer: string }>();
}

/** Deliveries with their endpoint, for the consumer: one D1 call for a whole batch. */
export async function loadForSend(
  env: Env,
  ids: string[],
): Promise<Map<string, { d: DeliveryRow; e: EndpointRow }>> {
  const out = new Map<string, { d: DeliveryRow; e: EndpointRow }>();
  if (!ids.length) return out;
  const marks = ids.map(() => "?").join(",");
  const rows = await env.DB.prepare(
    `SELECT d.id AS d_id, d.endpoint_id, d.event_id, d.event_type, d.status, d.attempts, d.last_status,
            d.last_error, d.reason, d.next_at, d.body, d.created_at AS d_created, d.updated_at,
            e.id AS e_id, e.developer, e.url, e.events, e.description, e.secret_version,
            e.previous_secret_until, e.active, e.consecutive_failures, e.first_failure_at,
            e.disabled_at, e.disabled_reason, e.created_at AS e_created
     FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id = d.endpoint_id
     WHERE d.id IN (${marks})`,
  )
    .bind(...ids)
    .all<Record<string, unknown>>();
  for (const r of rows.results) {
    const g = <T>(k: string): T => r[k] as T;
    out.set(g<string>("d_id"), {
      d: {
        id: g("d_id"),
        endpoint_id: g("endpoint_id"),
        event_id: g("event_id"),
        event_type: g("event_type"),
        status: g("status"),
        attempts: g("attempts"),
        last_status: g("last_status"),
        last_error: g("last_error"),
        reason: g("reason"),
        next_at: g("next_at"),
        body: g("body"),
        created_at: g("d_created"),
        updated_at: g("updated_at"),
      },
      e: {
        id: g("e_id"),
        developer: g("developer"),
        url: g("url"),
        events: g("events"),
        description: g("description"),
        secret_version: g("secret_version"),
        previous_secret_until: g("previous_secret_until"),
        active: g("active"),
        consecutive_failures: g("consecutive_failures"),
        first_failure_at: g("first_failure_at"),
        disabled_at: g("disabled_at"),
        disabled_reason: g("disabled_reason"),
        created_at: g("e_created"),
      },
    });
  }
  return out;
}
