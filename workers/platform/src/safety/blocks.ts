// Owned by workstream: moderation. Blocks (docs/adr/0013-safety-model.md, decision 1).
// A block works both ways: neither side can follow, DM, reply to, mention, react to or invite
// the other, and each is hidden from the other's lists. blockedSet() is the one read every
// list and write path uses; it is cached for 30 s per isolate and dropped on a new block.
import type { Env } from "../lib/env";
import { log } from "../lib/log";

export const BLOCK_CACHE_MS = 30_000;
/** Most blocks one wallet can make (keeps blockedSet small enough to filter lists with). */
export const MAX_BLOCKS = 1_000;
const CACHE_MAX_KEYS = 5_000;

const cache = new Map<string, { set: Set<string>; at: number }>();

/**
 * Every wallet `wallet` blocked or was blocked by, in one indexed query. Use it to drop people
 * from lists, and canInteract() for writes.
 */
export async function blockedSet(env: Pick<Env, "DB">, wallet: string): Promise<Set<string>> {
  const now = Date.now();
  const hit = cache.get(wallet);
  // A copy, so a caller that edits the set can't change the cache.
  if (hit && now - hit.at < BLOCK_CACHE_MS) return new Set(hit.set);
  const { results } = await env.DB.prepare(
    "SELECT blocked AS w FROM blocks WHERE blocker = ?1 UNION SELECT blocker AS w FROM blocks WHERE blocked = ?1",
  )
    .bind(wallet)
    .all<{ w: string }>();
  const set = new Set(results.map((r) => r.w));
  if (cache.size >= CACHE_MAX_KEYS) cache.clear();
  cache.set(wallet, { set, at: now });
  return new Set(set);
}

/** Drop both sides from this isolate's cache. Other isolates catch up within 30 s. */
export function forgetBlocks(...wallets: string[]): void {
  for (const w of wallets) cache.delete(w);
}

export function clearBlockCache(): void {
  cache.clear();
}

/** Runs after a new block: social-graph removes follows both ways, chat closes DM requests. */
export type BlockHook = (env: Env, blocker: string, blocked: string) => Promise<void>;
const hooks: BlockHook[] = [];

/** Call once at module load. Hooks run on every block call, so they must be idempotent. */
export function registerBlockHook(hook: BlockHook): void {
  hooks.push(hook);
}

/**
 * Insert the block (idempotent) and run every hook, every time: a hook that failed on the first
 * block (follows left behind) gets another chance when the player blocks again. Hooks must be
 * idempotent. Returns false when the block already existed.
 */
export async function addBlock(
  env: Env,
  blocker: string,
  blocked: string,
  now: number,
): Promise<boolean> {
  const r = await env.DB.prepare(
    "INSERT OR IGNORE INTO blocks (blocker, blocked, created_at) VALUES (?1, ?2, ?3)",
  )
    .bind(blocker, blocked, now)
    .run();
  forgetBlocks(blocker, blocked);
  const results = await Promise.allSettled(hooks.map((hook) => hook(env, blocker, blocked)));
  for (const res of results) {
    if (res.status === "rejected") {
      log("error", "safety.block_hook_failed", { err: String(res.reason) });
    }
  }
  return (r.meta.changes ?? 0) > 0;
}

/** Has `blocker` already blocked `blocked`? */
export async function hasBlocked(env: Env, blocker: string, blocked: string): Promise<boolean> {
  const row = await env.DB.prepare("SELECT 1 AS ok FROM blocks WHERE blocker = ?1 AND blocked = ?2")
    .bind(blocker, blocked)
    .first();
  return row !== null;
}

export async function removeBlock(env: Env, blocker: string, blocked: string): Promise<boolean> {
  const r = await env.DB.prepare("DELETE FROM blocks WHERE blocker = ?1 AND blocked = ?2")
    .bind(blocker, blocked)
    .run();
  forgetBlocks(blocker, blocked);
  return (r.meta.changes ?? 0) > 0;
}

export async function countBlocks(env: Env, blocker: string): Promise<number> {
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM blocks WHERE blocker = ?1")
    .bind(blocker)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/** The people `blocker` blocked (only one direction: you never see who blocked you). */
export async function listBlocks(
  env: Env,
  blocker: string,
  limit: number,
  before?: number,
): Promise<{ wallet: string; createdAt: number }[]> {
  const { results } = await env.DB.prepare(
    `SELECT blocked AS wallet, created_at AS createdAt FROM blocks
     WHERE blocker = ?1 AND created_at < ?2 ORDER BY created_at DESC LIMIT ?3`,
  )
    .bind(blocker, before ?? Number.MAX_SAFE_INTEGER, limit)
    .all<{ wallet: string; createdAt: number }>();
  return results;
}
