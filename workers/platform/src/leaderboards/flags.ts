// Wash-tail checks (ADR 0011). A tailer is "linked" to the poster it tails when:
//   burner_link     the two wallets are a verified burner link (wallet_links), or
//   faucet_network  both claimed the faucet from the same network bucket on the same day, or
//   single_poster   the tailer has 5+ tickets and every one of them tails this one poster.
// A linked pair gets a board_flags row: the tailer's tails of that poster stop counting for
// rank (they stay in stats), and the pair waits on the admin review list. Nothing is banned.
import { log } from "../lib/log";

/** Tickets a wallet needs, all tailing one poster, before `single_poster` applies. */
export const SINGLE_POSTER_MIN = 5;

export type FlagReason = "burner_link" | "faucet_network" | "single_poster";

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

/** HMAC of the network prefix and the day: the same network on the same day, never the IP. */
export async function faucetBucket(
  secret: string,
  ip: string,
  day: string,
): Promise<string | null> {
  const prefix = networkPrefix(ip);
  if (!prefix) return null;
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(`faucet-bucket:${secret}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${prefix}|${day}`)));
  return [...mac.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Called after a faucet transfer is sent (src/lib/game/faucet.ts). Never throws. */
export async function recordFaucetClaim(
  env: { DB: D1Database; NONCE_SECRET?: string },
  wallet: string,
  ip: string,
  now = Math.floor(Date.now() / 1000),
): Promise<void> {
  try {
    if (!env.NONCE_SECRET) return;
    const day = new Date(now * 1000).toISOString().slice(0, 10);
    const bucket = await faucetBucket(env.NONCE_SECRET, ip, day);
    if (!bucket) return;
    await env.DB.prepare(
      "INSERT OR IGNORE INTO faucet_buckets (bucket, wallet, day) VALUES (?, ?, ?)",
    )
      .bind(bucket, wallet, day)
      .run();
  } catch (err) {
    log("warn", "leaderboards.faucet_bucket_failed", { err: String(err) });
  }
}

const pairsJson = (pairs: readonly TailPair[]) =>
  JSON.stringify(pairs.map((p) => [p.owner, p.poster]));

/** Check new tail pairs (from the change feed) for links. Three reads in one batch. */
export async function findLinks(db: D1Database, pairs: readonly TailPair[]): Promise<NewFlag[]> {
  if (pairs.length === 0) return [];
  const json = pairsJson(pairs);
  const owners = JSON.stringify([...new Set(pairs.map((p) => p.owner))]);
  const PAIRS = `(SELECT json_extract(value, '$[0]') AS owner, json_extract(value, '$[1]') AS poster
                  FROM json_each(?1))`;
  const [links, buckets, single] = await db.batch([
    db
      .prepare(
        `SELECT p.owner, p.poster FROM ${PAIRS} p JOIN wallet_links l
           ON (l.a = p.owner AND l.b = p.poster) OR (l.a = p.poster AND l.b = p.owner)`,
      )
      .bind(json),
    db
      .prepare(
        `SELECT p.owner, p.poster, a.day FROM ${PAIRS} p
           JOIN faucet_buckets a ON a.wallet = p.owner
           JOIN faucet_buckets b ON b.bucket = a.bucket AND b.wallet = p.poster`,
      )
      .bind(json),
    db
      .prepare(
        `SELECT owner, COUNT(*) AS n, MIN(poster) AS poster FROM tickets
         WHERE owner IN (SELECT value FROM json_each(?1)) AND picks IS NOT NULL
         GROUP BY owner
         HAVING n >= ?2 AND COUNT(poster) = n AND MIN(poster) = MAX(poster) AND MIN(poster) <> owner`,
      )
      .bind(owners, SINGLE_POSTER_MIN),
  ]);
  const out = new Map<string, NewFlag>();
  const add = (f: NewFlag) => out.set(`${f.owner}|${f.poster}|${f.reason}`, f);
  for (const r of (links?.results ?? []) as TailPair[]) {
    add({ ...r, reason: "burner_link", evidence: {} });
  }
  for (const r of (buckets?.results ?? []) as (TailPair & { day: string })[]) {
    add({ owner: r.owner, poster: r.poster, reason: "faucet_network", evidence: { day: r.day } });
  }
  for (const r of (single?.results ?? []) as { owner: string; n: number; poster: string }[]) {
    add({ owner: r.owner, poster: r.poster, reason: "single_poster", evidence: { tickets: r.n } });
  }
  return [...out.values()];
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
