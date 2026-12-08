// Owned by workstream: discussions. Public surface for other workstreams and the router.
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { hashToken, SESSION_COOKIE } from "../auth/session";
import { nowSecs } from "../lib/db";
import type { AppBindings } from "../lib/env";

export { postsByIds, scopedRecentPosts } from "./feed";
export { mediaCleanupJob } from "./media";
export { postAdapter } from "./posts";
export type { DiscussionEnv } from "./rows";
export { trendingJob } from "./trending";

/**
 * The signed-in wallet when there is a valid session cookie, else undefined. For public reads
 * that show a little more to the signed-in reader (their reactions, their held posts).
 */
export async function optionalWallet(c: Context<AppBindings>): Promise<string | undefined> {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return undefined;
  const row = await c.env.DB.prepare("SELECT wallet FROM sessions WHERE id = ? AND expires_at > ?")
    .bind(await hashToken(token), nowSecs())
    .first<{ wallet: string }>();
  return row?.wallet;
}
