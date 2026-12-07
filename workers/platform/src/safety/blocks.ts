// Owned by workstream: moderation. Blocks (docs/adr/0013-safety-model.md, decision 1).
// A block works both ways: neither side can follow, DM, reply to, mention, react to or invite
// the other, and each is hidden from the other's lists. blockedSet() is the one read every
// list and write path uses; it is cached for 30 s per isolate and dropped on a new block.
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { log } from "../lib/log";

export const BLOCK_CACHE_MS = 30_000;
/** Most blocks one wallet can make (keeps blockedSet small enough to filter lists with). */
export const MAX_BLOCKS = 1_000;
const CACHE_MAX_KEYS = 5_000;
export const isBlockRef = (value: string): boolean => /^b_[a-f0-9]{32}$/.test(value);

interface BlockView {
  wallet: string | null;
  ref: string;
  createdAt: number;
}

// Read wallet visibility with the block in one query. A cached public profile must not
// reveal a wallet that has since been hidden.
const VIEW = `CASE WHEN p.wallet_visibility = 'hidden' THEN NULL ELSE b.blocked END AS wallet,
  b.block_ref AS ref, b.created_at AS createdAt
  FROM blocks b LEFT JOIN profiles p ON p.wallet = b.blocked`;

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
    `INSERT OR IGNORE INTO blocks (blocker, blocked, created_at, block_ref)
     SELECT ?1, ?2, ?3, 'b_' || lower(hex(randomblob(16)))
      WHERE (SELECT COUNT(*) FROM blocks WHERE blocker = ?1) < ?4`,
  )
    .bind(blocker, blocked, now, MAX_BLOCKS)
    .run();
  const created = (r.meta.changes ?? 0) > 0;
  if (!created && !(await hasBlocked(env, blocker, blocked))) {
    throw new ApiException("conflict", `You can block up to ${MAX_BLOCKS} wallets`);
  }
  forgetBlocks(blocker, blocked);
  const results = await Promise.allSettled(hooks.map((hook) => hook(env, blocker, blocked)));
  for (const res of results) {
    if (res.status === "rejected") {
      log("error", "safety.block_hook_failed", { err: String(res.reason) });
    }
  }
  return created;
}

/** Has `blocker` already blocked `blocked`? */
export async function hasBlocked(env: Env, blocker: string, blocked: string): Promise<boolean> {
  const row = await env.DB.prepare("SELECT 1 AS ok FROM blocks WHERE blocker = ?1 AND blocked = ?2")
    .bind(blocker, blocked)
    .first();
  return row !== null;
}

/**
 * Raw address calls (POST and DELETE /blocks/:wallet) work only for a known account whose wallet
 * is not hidden. An unknown address and a hidden one both answer "not available", so the route
 * can't be used to test which addresses are hidden accounts. A hidden player is blocked from
 * chat (by message) and unblocked by reference.
 */
export async function blockableWallet(env: Env, wallet: string): Promise<boolean> {
  const row = await env.DB.prepare(
    `SELECT 1 FROM players WHERE wallet = ?1
       AND NOT EXISTS (SELECT 1 FROM profiles WHERE wallet = ?1 AND wallet_visibility = 'hidden')`,
  )
    .bind(wallet)
    .first();
  return row !== null;
}

export async function removeBlock(env: Env, blocker: string, blocked: string): Promise<boolean> {
  const r = await env.DB.prepare(
    `DELETE FROM blocks WHERE blocker = ?1 AND blocked = ?2
     AND NOT EXISTS (SELECT 1 FROM profiles WHERE wallet = ?2 AND wallet_visibility = 'hidden')`,
  )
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

/** A ref for a block just created by chat. No wallet or profile data goes back to chat. */
export async function blockRefFor(env: Env, blocker: string, blocked: string): Promise<string> {
  const ref = await env.DB.prepare(
    "SELECT block_ref FROM blocks WHERE blocker = ?1 AND blocked = ?2",
  )
    .bind(blocker, blocked)
    .first<string>("block_ref");
  if (!ref) throw new ApiException("not_found", "Block not available");
  return ref;
}

/** Refs address the block relation, scoped to its creator, never the blocked wallet. */
export async function removeBlockByRef(env: Env, blocker: string, ref: string): Promise<void> {
  const wallet = await env.DB.prepare(
    "DELETE FROM blocks WHERE blocker = ?1 AND block_ref = ?2 RETURNING blocked",
  )
    .bind(blocker, ref)
    .first<string>("blocked");
  if (wallet) forgetBlocks(blocker, wallet);
}

/** The accounts the caller blocked, newest first. */
export async function listBlocks(env: Env, blocker: string, limit: number): Promise<BlockView[]> {
  const { results } = await env.DB.prepare(
    `SELECT ${VIEW} WHERE b.blocker = ?1 ORDER BY b.created_at DESC LIMIT ?2`,
  )
    .bind(blocker, limit)
    .all<BlockView>();
  return results;
}

/** Keyset by the random block ref so the export cursor never carries a wallet. */
export async function exportBlocks(env: Env, blocker: string, after: string | null, limit: number) {
  if (after !== null && !isBlockRef(after)) throw new ApiException("bad_request", "Bad cursor");
  const { results } = await env.DB.prepare(
    `SELECT ${VIEW} WHERE b.blocker = ?1 AND b.block_ref > ?2 ORDER BY b.block_ref LIMIT ?3`,
  )
    .bind(blocker, after ?? "", limit + 1)
    .all<BlockView>();
  const rows = results.slice(0, limit);
  const last = rows[rows.length - 1];
  return { rows, next: results.length > limit && last ? last.ref : null };
}
