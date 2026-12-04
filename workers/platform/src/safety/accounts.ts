// Owned by workstream: moderation. "Is this a new account?" and "did they accept the guidelines?",
// cached per isolate. Both answers only ever flip one way (new → established, not accepted →
// accepted), so a "yes" is cached for good and a "no" for a minute.
import { GUIDELINES_VERSION } from "@safecrack/shared/safety";
import type { Env } from "../lib/env";

/** An account younger than this, with no indexed ticket, gets the new-account rules. */
export const NEW_ACCOUNT_SECS = 3600;
const NEGATIVE_CACHE_MS = 60_000;
const CACHE_MAX_KEYS = 5_000;

const established = new Map<string, number>(); // wallet -> cachedAt (ms); permanent once true
const fresh = new Map<string, number>();
const accepted = new Map<string, number>(); // `${wallet}:${version}` -> cachedAt
const notAccepted = new Map<string, number>();

const put = (m: Map<string, number>, k: string) => {
  if (m.size >= CACHE_MAX_KEYS) m.clear();
  m.set(k, Date.now());
};

/** True for a wallet first seen under 1 hour ago (or never) that has no indexed ticket. */
export async function isNewAccount(env: Env, wallet: string): Promise<boolean> {
  if (established.has(wallet)) return false;
  const seen = fresh.get(wallet);
  if (seen !== undefined && Date.now() - seen < NEGATIVE_CACHE_MS) return true;
  const row = await env.DB.prepare(
    `SELECT (SELECT created_at FROM players WHERE wallet = ?1) AS createdAt,
            EXISTS (SELECT 1 FROM tickets WHERE owner = ?1) AS hasTicket`,
  )
    .bind(wallet)
    .first<{ createdAt: number | null; hasTicket: number }>();
  const now = Math.floor(Date.now() / 1000);
  const old = row?.createdAt != null && now - row.createdAt >= NEW_ACCOUNT_SECS;
  if (old || row?.hasTicket) {
    put(established, wallet);
    fresh.delete(wallet);
    return false;
  }
  put(fresh, wallet);
  return true;
}

export async function hasAcceptedGuidelines(
  env: Env,
  wallet: string,
  version = GUIDELINES_VERSION,
): Promise<boolean> {
  const key = `${wallet}:${version}`;
  if (accepted.has(key)) return true;
  const no = notAccepted.get(key);
  if (no !== undefined && Date.now() - no < NEGATIVE_CACHE_MS) return false;
  const row = await env.DB.prepare(
    "SELECT 1 AS ok FROM safety_acceptances WHERE wallet = ?1 AND version = ?2",
  )
    .bind(wallet, version)
    .first<{ ok: number }>();
  put(row ? accepted : notAccepted, key);
  return Boolean(row);
}

/** Record acceptance of the current guidelines (idempotent). Tests of other workstreams use it too. */
export async function acceptGuidelines(
  env: Env,
  wallet: string,
  version = GUIDELINES_VERSION,
): Promise<void> {
  await env.DB.prepare(
    "INSERT OR IGNORE INTO safety_acceptances (wallet, version, accepted_at) VALUES (?1, ?2, ?3)",
  )
    .bind(wallet, version, Math.floor(Date.now() / 1000))
    .run();
  notAccepted.delete(`${wallet}:${version}`);
  put(accepted, `${wallet}:${version}`);
}

export function clearAccountCaches(): void {
  established.clear();
  fresh.clear();
  accepted.clear();
  notAccepted.clear();
}
