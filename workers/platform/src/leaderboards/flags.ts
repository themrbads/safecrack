// Wash-tail checks (ADR 0011). A tailer is "linked" to the poster it tails when:
//   faucet_network  both claimed the faucet from the same network within 7 days of each other, or
//   single_poster   the tailer has 5+ tails of this poster and at least 80% of all its tickets
//                   are tails of it.
// A linked pair gets a board_flags row: the tailer's tails of that poster stop counting for
// rank (they stay in stats), and the pair waits on the admin review list. Nothing is banned.
// (A signed "burner link" between two of your own wallets would be a third, certain rule; it
// needs a server endpoint to store it, which doesn't exist yet, so there is no rule for it.)
import { dayOf } from "./periods";
import { enabledFor } from "./switch";
import { log } from "../lib/log";

/** Tails of one poster a wallet needs before `single_poster` applies. */
export const SINGLE_POSTER_MIN = 5;
/** ...and the share of its tickets those tails must be (so one original ticket doesn't evade). */
export const SINGLE_POSTER_SHARE = 0.8;
/** Two wallets claiming from one network this many days apart still count as together. */
export const FAUCET_WINDOW_DAYS = 7;
/** faucet_buckets rows older than this are deleted (the job prunes hourly). */
export const FAUCET_KEEP_DAYS = 14;

export type FlagReason = "faucet_network" | "single_poster";

export interface TailPair {
  owner: string;
  poster: string;
}

export interface NewFlag extends TailPair {
  reason: FlagReason;
  evidence: Record<string, unknown>;
}

const enc = new TextEncoder();

/** /24 for IPv4, /48 for IPv6; null when the address is unknown. */
export function networkPrefix(ip: string): string | null {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return ip.split(".").slice(0, 3).join(".");
  if (ip.includes(":")) {
    const [head = "", tail = ""] = ip.toLowerCase().split("::");
    const left = head ? head.split(":") : [];
    const right = tail ? tail.split(":") : [];
    const full = ip.includes("::")
      ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right]
      : left;
    if (full.length < 3) return null;
    return full
      .slice(0, 3)
      .map((h) => h.replace(/^0+(?=.)/, ""))
      .join(":");
  }
  return null;
}

/** HMAC of the network prefix: the same network gives the same bucket, and never the IP. */
export async function faucetBucket(secret: string, ip: string): Promise<string | null> {
  const prefix = networkPrefix(ip);
  if (!prefix) return null;
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(`faucet-bucket:${secret}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(prefix)));
  return [...mac.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Called after a faucet transfer is sent (src/lib/game/faucet.ts). Does nothing unless boards are
 * on, and never throws. Keeps each wallet's latest claim day per network.
 */
export async function recordFaucetClaim(
  env: { DB: D1Database; NONCE_SECRET?: string; FEATURE_LEADERBOARDS?: string },
  wallet: string,
  ip: string,
  now = Math.floor(Date.now() / 1000),
): Promise<void> {
  try {
    if (!enabledFor(env) || !env.NONCE_SECRET) return;
    const bucket = await faucetBucket(env.NONCE_SECRET, ip);
    if (!bucket) return;
    await env.DB.prepare(
      `INSERT INTO faucet_buckets (bucket, wallet, day) VALUES (?, ?, ?)
       ON CONFLICT (bucket, wallet) DO UPDATE SET day = excluded.day`,
    )
      .bind(bucket, wallet, dayOf(now))
      .run();
  } catch (err) {
    log("warn", "leaderboards.faucet_bucket_failed", { err: String(err) });
  }
}

/** Delete network buckets nobody can match any more. One cheap statement (indexed on day). */
export function pruneFaucetStatement(db: D1Database, now: number): D1PreparedStatement {
  return db
    .prepare("DELETE FROM faucet_buckets WHERE day < ?")
    .bind(dayOf(now - FAUCET_KEEP_DAYS * 86_400));
}

const pairsJson = (pairs: readonly TailPair[]) =>
  JSON.stringify(pairs.map((p) => [p.owner, p.poster]));

/** Check new tail pairs (from the change feed) for links. Two reads in one batch. */
export async function findLinks(db: D1Database, pairs: readonly TailPair[]): Promise<NewFlag[]> {
  if (pairs.length === 0) return [];
  const json = pairsJson(pairs);
  const owners = JSON.stringify([...new Set(pairs.map((p) => p.owner))]);
  const PAIRS = `(SELECT json_extract(value, '$[0]') AS owner, json_extract(value, '$[1]') AS poster
                  FROM json_each(?1))`;
  const [buckets, single] = await db.batch([
    db
      .prepare(
        `SELECT p.owner, p.poster, a.day AS owner_day, b.day AS poster_day FROM ${PAIRS} p
           JOIN faucet_buckets a ON a.wallet = p.owner
           JOIN faucet_buckets b ON b.bucket = a.bucket AND b.wallet = p.poster
         WHERE ABS(julianday(a.day) - julianday(b.day)) <= ?2`,
      )
      .bind(json, FAUCET_WINDOW_DAYS),
    db
      .prepare(
        `SELECT t.owner, t.poster, COUNT(*) AS n, tot.total AS total
         FROM tickets t
         JOIN (SELECT owner, COUNT(*) AS total FROM tickets
               WHERE owner IN (SELECT value FROM json_each(?1)) AND picks IS NOT NULL
               GROUP BY owner) tot ON tot.owner = t.owner
         WHERE t.owner IN (SELECT value FROM json_each(?1)) AND t.poster IS NOT NULL
           AND t.poster <> t.owner AND t.picks IS NOT NULL
         GROUP BY t.owner, t.poster
         HAVING COUNT(*) >= ?2 AND COUNT(*) >= ?3 * tot.total`,
      )
      .bind(owners, SINGLE_POSTER_MIN, SINGLE_POSTER_SHARE),
  ]);
  const wanted = new Set(pairs.map((p) => `${p.owner}|${p.poster}`));
  const out = new Map<string, NewFlag>();
  const add = (f: NewFlag) => out.set(`${f.owner}|${f.poster}|${f.reason}`, f);
  for (const r of (buckets?.results ?? []) as (TailPair & {
    owner_day: string;
    poster_day: string;
  })[]) {
    add({
      owner: r.owner,
      poster: r.poster,
      reason: "faucet_network",
      evidence: { days: [r.owner_day, r.poster_day] },
    });
  }
  for (const r of (single?.results ?? []) as {
    owner: string;
    poster: string;
    n: number;
    total: number;
  }[]) {
    if (!wanted.has(`${r.owner}|${r.poster}`)) continue;
    add({
      owner: r.owner,
      poster: r.poster,
      reason: "single_poster",
      evidence: { tails: r.n, tickets: r.total },
    });
  }
  return [...out.values()];
}

/**
 * Settled days (unix seconds at 00:00 UTC) in which `pairs` have tickets: the days whose
 * board_daily rows change when a flag on one of the pairs is added, confirmed or cleared.
 */
export async function daysOfPairs(db: D1Database, pairs: readonly TailPair[]): Promise<number[]> {
  if (pairs.length === 0) return [];
  const { results } = await db
    .prepare(
      `SELECT DISTINCT strftime('%Y-%m-%d', r.closed_at, 'unixepoch') AS d
       FROM (SELECT json_extract(value, '$[0]') AS owner, json_extract(value, '$[1]') AS poster
             FROM json_each(?1)) p
       JOIN tickets t ON t.owner = p.owner AND t.poster = p.poster
       JOIN rounds r ON r.address = t.round
       WHERE r.state = 1 AND r.closed_at IS NOT NULL`,
    )
    .bind(pairsJson(pairs))
    .all<{ d: string }>();
  return results.map((r) => Date.parse(`${r.d}T00:00:00Z`) / 1000);
}

/** INSERT OR IGNORE: a pair already on the list (even cleared) is never added twice. */
export function flagStatements(db: D1Database, flags: readonly NewFlag[], now: number) {
  return flags.map((f) =>
    db
      .prepare(
        `INSERT OR IGNORE INTO board_flags (wallet, related, reason, evidence, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .bind(f.owner, f.poster, f.reason, JSON.stringify(f.evidence), now),
  );
}

/**
 * Is `owner`'s tail of `poster` a linked (wash) tail? True while an open or confirmed flag
 * exists for the pair. For other workstreams (progression's XP) so the rule lives in one place.
 */
export async function isLinkedTail(
  db: D1Database,
  owner: string,
  poster: string | null,
): Promise<boolean> {
  if (!poster || poster === owner) return false;
  const row = await db
    .prepare(
      "SELECT 1 AS hit FROM board_flags WHERE wallet = ? AND related = ? AND status <> 'cleared' LIMIT 1",
    )
    .bind(owner, poster)
    .first<{ hit: number }>();
  return !!row;
}
