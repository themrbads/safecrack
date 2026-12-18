// Owned by workstream: ai-assistant. cachedSummary(): one AI summary shared by every reader.
// The summaries (market brief, discussion digest) are the same for everyone, so they are made at
// most once per `ttl` and read from D1 afterwards (one indexed read). Rows live in ai_cache;
// concurrent callers in one isolate share one in-flight `make()`.
import type { Env } from "../lib/env";
import { log } from "../lib/log";

const MAX_VALUE_CHARS = 8_000;
const inflight = new Map<string, Promise<unknown>>();

export interface CachedSummary<T> {
  value: T;
  /** False when `make` ran for this call. */
  cached: boolean;
  /** True when the row had expired and `make` failed, so the old value was served. */
  stale: boolean;
  /** Unix seconds the value was made. */
  createdAt: number;
}

const nowS = () => Math.floor(Date.now() / 1000);

async function read(env: Pick<Env, "DB">, key: string, allowStale: boolean) {
  const t = nowS();
  try {
    const row = await env.DB.prepare(
      `SELECT value, created_at, expires_at FROM ai_cache WHERE key = ?1`,
    )
      .bind(key)
      .first<{ value: string; created_at: number; expires_at: number }>();
    if (!row) return null;
    const fresh = row.expires_at > t;
    if (!fresh && !allowStale) return null;
    return { value: row.value, createdAt: row.created_at, stale: !fresh };
  } catch {
    return null;
  }
}

/**
 * Return the cached value for `key`, or run `make()` once, store its answer for `ttlSecs` and
 * return it. `make` returns null when it can't produce a summary (budget empty, model down): then
 * the last stored value is served as `stale`, or null comes back and nothing is stored. Never
 * throws. `make()` must itself go through runAi, so the budget is charged once per fill.
 */
export async function cachedSummary<T>(
  env: Pick<Env, "DB">,
  key: string,
  make: () => Promise<T | null>,
  ttlSecs: number,
): Promise<CachedSummary<T> | null> {
  const fresh = await read(env, key, false);
  if (fresh)
    return {
      value: JSON.parse(fresh.value) as T,
      cached: true,
      stale: false,
      createdAt: fresh.createdAt,
    };

  let pending = inflight.get(key) as Promise<CachedSummary<T> | null> | undefined;
  if (!pending) {
    pending = (async () => {
      let made: T | null = null;
      try {
        made = await make();
      } catch (e) {
        log("warn", "ai summary make failed", { key, error: String(e) });
      }
      if (made === null || made === undefined) {
        const old = await read(env, key, true);
        return old
          ? {
              value: JSON.parse(old.value) as T,
              cached: true,
              stale: true,
              createdAt: old.createdAt,
            }
          : null;
      }
      const json = JSON.stringify(made);
      const t = nowS();
      if (json.length <= MAX_VALUE_CHARS) {
        try {
          await env.DB.prepare(
            `INSERT INTO ai_cache (key, value, created_at, expires_at) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT (key) DO UPDATE SET value = ?2, created_at = ?3, expires_at = ?4`,
          )
            .bind(key, json, t, t + Math.max(1, Math.floor(ttlSecs)))
            .run();
        } catch (e) {
          log("warn", "ai summary store failed", { key, error: String(e) });
        }
      }
      return { value: made, cached: false, stale: false, createdAt: t };
    })().finally(() => inflight.delete(key));
    inflight.set(key, pending);
  }
  return pending;
}

/** Drop expired rows (called from a daily job; also safe to call from tests). */
export async function pruneAiCache(env: Pick<Env, "DB">, limit = 200): Promise<number> {
  const r = await env.DB.prepare(
    `DELETE FROM ai_cache WHERE key IN (SELECT key FROM ai_cache WHERE expires_at < ?1 LIMIT ?2)`,
  )
    .bind(nowS() - 86_400, limit)
    .run();
  return r.meta.changes ?? 0;
}

export function resetAiCacheForTests(): void {
  inflight.clear();
}
