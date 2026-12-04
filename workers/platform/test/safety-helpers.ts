// Test helpers for safety: a signed-in session without the SIWS round trip, and players.
import { env } from "cloudflare:test";
import { hashToken, SESSION_COOKIE } from "../src/auth/session";
import { acceptGuidelines } from "../src/safety/accounts";
import { randomAddress } from "./helpers";

const nowSecs = () => Math.floor(Date.now() / 1000);

/** A player row. `ageSecs` back-dates created_at (an hour or more = established account). */
export async function addPlayer(wallet: string, ageSecs = 7200): Promise<void> {
  const t = nowSecs() - ageSecs;
  await env.DB.prepare(
    "INSERT OR REPLACE INTO players (wallet, created_at, last_seen) VALUES (?1, ?2, ?2)",
  )
    .bind(wallet, t)
    .run();
}

/** A fresh established player with an accepted guidelines version and a session cookie. */
export async function player(
  opts: { ageSecs?: number; acceptGuidelines?: boolean } = {},
): Promise<{ wallet: string; cookie: string }> {
  const wallet = randomAddress();
  await addPlayer(wallet, opts.ageSecs ?? 7200);
  if (opts.acceptGuidelines !== false) await acceptGuidelines(env, wallet);
  const token = crypto.randomUUID();
  const now = nowSecs();
  await env.DB.prepare(
    "INSERT INTO sessions (id, wallet, created_at, expires_at, last_seen) VALUES (?1, ?2, ?3, ?4, ?3)",
  )
    .bind(await hashToken(token), wallet, now, now + 3600)
    .run();
  return { wallet, cookie: `${SESSION_COOKIE}=${token}` };
}

export async function sanction(
  wallet: string,
  scope: string,
  kind: "warn" | "mute" | "ban",
  expiresAt: number | null = null,
): Promise<number> {
  const r = await env.DB.prepare(
    `INSERT INTO sanctions (wallet, scope, kind, reason, issued_by, created_at, expires_at)
     VALUES (?1, ?2, ?3, 'spam', 'test-mod', ?4, ?5) RETURNING id`,
  )
    .bind(wallet, scope, kind, nowSecs(), expiresAt)
    .first<{ id: number }>();
  return r?.id ?? 0;
}
