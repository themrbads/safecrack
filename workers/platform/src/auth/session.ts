// Owned by workstream: platform-core. Cookie sessions stored in D1 (docs/adr/0002-platform-core.md).
// The cookie holds a random 256-bit token; D1 keeps only its SHA-256, so the table alone can't be
// turned back into working cookies. Logout and expiry are a single row delete or check.
import { and, eq, gt, lt } from "drizzle-orm";
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { getDb, nowSecs, schema } from "../lib/db";
import type { AppBindings } from "../lib/env";
import { ApiException } from "../lib/errors";

export const SESSION_COOKIE = "__Host-sc_session";
export const SESSION_TTL_SECS = 30 * 24 * 3600;
/** Write last_seen at most once an hour per session, to save D1 writes. */
const TOUCH_EVERY_SECS = 3600;

const hex = (b: ArrayBuffer) =>
  [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const base64url = (b: Uint8Array) =>
  btoa(String.fromCharCode(...b))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

export async function hashToken(token: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)));
}

export async function createSession(c: Context<AppBindings>, wallet: string): Promise<number> {
  const db = getDb(c.env);
  const now = nowSecs();
  const token = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const expiresAt = now + SESSION_TTL_SECS;
  await db.batch([
    db
      .insert(schema.players)
      .values({ wallet, createdAt: now, lastSeen: now })
      .onConflictDoUpdate({ target: schema.players.wallet, set: { lastSeen: now } }),
    db.insert(schema.sessions).values({
      id: await hashToken(token),
      wallet,
      createdAt: now,
      expiresAt,
      lastSeen: now,
    }),
  ]);
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    path: "/",
    maxAge: SESSION_TTL_SECS,
  });
  return expiresAt;
}

export async function endSession(c: Context<AppBindings>): Promise<void> {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) {
    await getDb(c.env)
      .delete(schema.sessions)
      .where(eq(schema.sessions.id, await hashToken(token)));
  }
  deleteCookie(c, SESSION_COOKIE, { path: "/", secure: true });
}

/** Sets c.var.wallet, or answers 401 in the shared error shape. */
export const requireSession: MiddlewareHandler<AppBindings> = async (c, next) => {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) throw new ApiException("unauthorized", "Sign in first");
  const db = getDb(c.env);
  const now = nowSecs();
  const id = await hashToken(token);
  const session = await db.query.sessions.findFirst({
    where: and(eq(schema.sessions.id, id), gt(schema.sessions.expiresAt, now)),
  });
  if (!session) throw new ApiException("unauthorized", "Session expired, sign in again");
  c.set("wallet", session.wallet);
  if (now - session.lastSeen >= TOUCH_EVERY_SECS) {
    c.executionCtx.waitUntil(
      db.batch([
        db.update(schema.sessions).set({ lastSeen: now }).where(eq(schema.sessions.id, id)),
        db
          .update(schema.players)
          .set({ lastSeen: now })
          .where(eq(schema.players.wallet, session.wallet)),
      ]),
    );
  }
  await next();
};

/** Opportunistic cleanup (no cron needed): drop expired nonces and sessions. */
export async function pruneExpired(env: AppBindings["Bindings"]): Promise<void> {
  const db = getDb(env);
  const now = nowSecs();
  await db.batch([
    db.delete(schema.authNonces).where(lt(schema.authNonces.expiresAt, now - 3600)),
    db.delete(schema.sessions).where(lt(schema.sessions.expiresAt, now)),
  ]);
}
