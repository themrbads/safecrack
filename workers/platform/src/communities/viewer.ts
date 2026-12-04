// Owned by workstream: communities. The signed-in wallet of a request, if any, without ever
// failing the request (public reads that behave differently for members use this).
import { and, eq, gt } from "drizzle-orm";
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { hashToken, SESSION_COOKIE } from "../auth/session";
import { getDb, schema } from "../lib/db";
import type { AppBindings } from "../lib/env";

export async function viewerOf(c: Context<AppBindings>): Promise<string | null> {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return null;
  const s = await getDb(c.env).query.sessions.findFirst({
    where: and(
      eq(schema.sessions.id, await hashToken(token)),
      gt(schema.sessions.expiresAt, Math.floor(Date.now() / 1000)),
    ),
  });
  return s?.wallet ?? null;
}
