// Owned by workstream: public-api. D1 reads and writes for developers and their keys.
import {
  type ApiKeyView,
  KEY_KINDS,
  type KeyKind,
  MAX_KEYS_PER_DEVELOPER,
  MAX_LIVE_KEYS_TOTAL,
  PUBLIC_SCOPES,
  type PublicScope,
  type Tier,
} from "@safecrack/shared/public-api";
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { clearKeyCache, generateKey } from "./keys";

export interface DeveloperRow {
  wallet: string;
  name: string;
  contact: string | null;
  accepted_terms_at: number;
  status: "active" | "suspended";
}

export async function getDeveloper(env: Env, wallet: string): Promise<DeveloperRow | null> {
  return env.DB.prepare(
    "SELECT wallet, name, contact, accepted_terms_at, status FROM developers WHERE wallet = ?",
  )
    .bind(wallet)
    .first<DeveloperRow>();
}

/** Register once; a second call returns the existing account unchanged. */
export async function registerDeveloper(
  env: Env,
  wallet: string,
  body: { name: string; contact?: string },
  now: number,
): Promise<{ developer: DeveloperRow; created: boolean }> {
  const res = await env.DB.prepare(
    `INSERT INTO developers (wallet, name, contact, accepted_terms_at, status, created_at)
     VALUES (?, ?, ?, ?, 'active', ?) ON CONFLICT (wallet) DO NOTHING`,
  )
    .bind(wallet, body.name, body.contact ?? null, now, now)
    .run();
  const developer = (await getDeveloper(env, wallet)) as DeveloperRow;
  return { developer, created: (res.meta.changes ?? 0) > 0 };
}

interface KeyRow {
  id: string;
  name: string;
  kind: KeyKind;
  prefix: string;
  scopes: string;
  tier: Tier;
  created_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
}

const KEY_COLUMNS = "id, name, kind, prefix, scopes, tier, created_at, last_used_at, revoked_at";

export function keyView(r: KeyRow): ApiKeyView {
  let scopes: PublicScope[] = [];
  try {
    scopes = (JSON.parse(r.scopes) as PublicScope[]).filter((s) => PUBLIC_SCOPES.includes(s));
  } catch {}
  return {
    id: r.id,
    name: r.name,
    kind: r.kind,
    prefix: r.prefix,
    scopes,
    tier: r.tier,
    createdAt: r.created_at,
    lastUsedAt: r.last_used_at,
    revokedAt: r.revoked_at,
  };
}

export async function listKeys(env: Env, wallet: string): Promise<ApiKeyView[]> {
  const rows = await env.DB.prepare(
    `SELECT ${KEY_COLUMNS} FROM api_keys WHERE developer = ? ORDER BY created_at DESC, id LIMIT 50`,
  )
    .bind(wallet)
    .all<KeyRow>();
  return rows.results.map(keyView);
}

/** Create a key. The whole key is in the result once and is never read from the database. */
export async function createKey(
  env: Env,
  wallet: string,
  input: {
    name: string;
    kind: KeyKind;
    scopes?: PublicScope[];
    /** A rotation keeps the old key's tier (a partner stays a partner). Test keys are always sandbox. */
    tier?: Tier;
    /** The key being rotated: it is in its grace period, so it is not counted against the caps. */
    replaces?: string;
  },
  now: number,
  /** Runs after the caps pass and before the insert, e.g. to spend the daily sign-up budget. */
  beforeInsert?: () => Promise<void>,
): Promise<{ key: string; apiKey: ApiKeyView }> {
  if (!KEY_KINDS.includes(input.kind)) throw new ApiException("bad_request", "Unknown key kind");
  // A key in its rotation grace period still works, so it still counts toward the caps (otherwise
  // rotating again and again would pile up valid keys). Only the key being rotated is left out.
  const replaces = input.replaces ?? "";
  const mine = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM api_keys
     WHERE developer = ? AND kind = ? AND id != ? AND (revoked_at IS NULL OR revoked_at > ?)`,
  )
    .bind(wallet, input.kind, replaces, now)
    .first<{ n: number }>();
  if ((mine?.n ?? 0) >= MAX_KEYS_PER_DEVELOPER) {
    throw new ApiException(
      "conflict",
      `At most ${MAX_KEYS_PER_DEVELOPER} active ${input.kind} keys: revoke one first`,
    );
  }
  if (input.kind === "live") {
    const all = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM api_keys
       WHERE kind = 'live' AND id != ? AND (revoked_at IS NULL OR revoked_at > ?)`,
    )
      .bind(replaces, now)
      .first<{ n: number }>();
    if ((all?.n ?? 0) >= MAX_LIVE_KEYS_TOTAL) {
      throw new ApiException(
        "upstream_unavailable",
        "API keys are full for now, try again later",
        undefined,
        {
          "retry-after": "86400",
        },
      );
    }
  }
  const fresh = await generateKey(input.kind);
  const scopes = input.scopes ? [...new Set(input.scopes)] : [...PUBLIC_SCOPES];
  const tier: Tier = input.kind === "test" ? "sandbox" : (input.tier ?? "free");
  await beforeInsert?.();
  await env.DB.prepare(
    `INSERT INTO api_keys (id, developer, name, kind, prefix, key_hash, scopes, tier, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      fresh.id,
      wallet,
      input.name,
      input.kind,
      fresh.prefix,
      fresh.hash,
      JSON.stringify(scopes),
      tier,
      now,
    )
    .run();
  return {
    key: fresh.key,
    apiKey: {
      id: fresh.id,
      name: input.name,
      kind: input.kind,
      prefix: fresh.prefix,
      scopes,
      tier,
      createdAt: now,
      lastUsedAt: null,
      revokedAt: null,
    },
  };
}

/** Revoke now (or at `at`, for a rotation grace period). Only the owner's keys; false if none. */
export async function revokeKey(
  env: Env,
  wallet: string,
  id: string,
  at: number,
): Promise<boolean> {
  const res = await env.DB.prepare(
    "UPDATE api_keys SET revoked_at = ? WHERE id = ? AND developer = ? AND (revoked_at IS NULL OR revoked_at > ?)",
  )
    .bind(at, id, wallet, at)
    .run();
  clearKeyCache(); // this isolate forgets now; others within KEY_CACHE_MS
  return (res.meta.changes ?? 0) > 0;
}

export async function getKey(env: Env, wallet: string, id: string): Promise<ApiKeyView | null> {
  const r = await env.DB.prepare(
    `SELECT ${KEY_COLUMNS} FROM api_keys WHERE id = ? AND developer = ?`,
  )
    .bind(id, wallet)
    .first<KeyRow>();
  return r ? keyView(r) : null;
}

/** An admin sets a key's tier (partner programme). */
export async function setTier(env: Env, id: string, tier: Tier): Promise<boolean> {
  const res = await env.DB.prepare("UPDATE api_keys SET tier = ? WHERE id = ? AND kind = 'live'")
    .bind(tier, id)
    .run();
  clearKeyCache();
  return (res.meta.changes ?? 0) > 0;
}

export async function usageFor(env: Env, wallet: string, fromDay: string) {
  const rows = await env.DB.prepare(
    `SELECT u.key_id, u.day, u.route_group, u.calls, u.errors, u.throttled
     FROM api_usage_daily u JOIN api_keys k ON k.id = u.key_id
     WHERE k.developer = ? AND u.day >= ? ORDER BY u.day DESC, u.key_id, u.route_group LIMIT 2000`,
  )
    .bind(wallet, fromDay)
    .all<{
      key_id: string;
      day: string;
      route_group: string;
      calls: number;
      errors: number;
      throttled: number;
    }>();
  return rows.results.map((r) => ({
    keyId: r.key_id,
    day: r.day,
    routeGroup: r.route_group,
    calls: r.calls,
    errors: r.errors,
    throttled: r.throttled,
  }));
}
