// Admin writes need a recent sign-in and leave a trail (ADR 0036 E). Off unless
// FEATURE_ADMIN_FRESH_SIGNIN is "on". Mounted once on /api/v1/admin/*, so every present and
// future admin route is covered without editing it.
//   - Only writes (POST/PUT/PATCH/DELETE). Reads of admin lists stay on the normal session.
//   - "Signed in under 10 minutes ago" is the age of the session row: a session is only created
//     by a verified SIWS signature, so its created_at is the time the wallet last signed.
//   - After a write that succeeded (status under 400) one admin_audit row is added: wallet,
//     method, path, status. Never the body.
import { getCookie } from "hono/cookie";
import type { MiddlewareHandler } from "hono";
import { hashToken, SESSION_COOKIE } from "../auth/session";
import type { AppBindings } from "../lib/env";
import { ApiException } from "../lib/errors";
import { log } from "../lib/log";
import { flagOn } from "./flags";

export const ADMIN_FRESH_SECS = 10 * 60;
const WRITES = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export const adminFreshGuard: MiddlewareHandler<AppBindings> = async (c, next) => {
  if (!flagOn(c.env, "FEATURE_ADMIN_FRESH_SIGNIN") || !WRITES.has(c.req.method)) return next();
  const token = getCookie(c, SESSION_COOKIE);
  // No session: the route's own requireSession answers 401 as before.
  if (!token) return next();
  const now = Math.floor(Date.now() / 1000);
  const row = await c.env.DB.prepare(
    "SELECT wallet, created_at AS createdAt FROM sessions WHERE id = ?1 AND expires_at > ?2",
  )
    .bind(await hashToken(token), now)
    .first<{ wallet: string; createdAt: number }>();
  if (!row) return next();
  if (now - row.createdAt > ADMIN_FRESH_SECS) {
    throw new ApiException("unauthorized", "Sign in again to confirm this admin action", {
      reason: "fresh_signin",
    });
  }
  await next();
  const status = c.res.status;
  if (status < 400) {
    c.executionCtx.waitUntil(
      c.env.DB.prepare(
        "INSERT INTO admin_audit (wallet, method, path, status, at) VALUES (?1, ?2, ?3, ?4, ?5)",
      )
        .bind(row.wallet, c.req.method, c.req.path, status, now)
        .run()
        .catch((err) => log("error", "admin_audit.failed", { err: String(err) })),
    );
  }
};
