// Test helpers for discussions: signed-in players without the SIWS dance, and short API calls.
import { env } from "cloudflare:test";
import type { PostView } from "@safecrack/shared/discussions";
import { hashToken, SESSION_COOKIE } from "../src/auth/session";
import { acceptGuidelines } from "../src/safety";
import { api, randomAddress } from "./helpers";

export interface Player {
  wallet: string;
  cookie: string;
}

/** A player with a session who has accepted the guidelines; `ageSecs` backdates the account (new accounts get lower limits). */
export async function player(ageSecs = 86_400): Promise<Player> {
  const wallet = randomAddress();
  const token = crypto.randomUUID();
  const now = Math.floor(Date.now() / 1000);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO players (wallet, created_at, last_seen) VALUES (?, ?, ?)").bind(
      wallet,
      now - ageSecs,
      now,
    ),
    env.DB.prepare(
      "INSERT INTO sessions (id, wallet, created_at, expires_at, last_seen) VALUES (?, ?, ?, ?, ?)",
    ).bind(await hashToken(token), wallet, now, now + 3600, now),
  ]);
  await acceptGuidelines(env, wallet); // canPostIn refuses until the guidelines are accepted
  return { wallet, cookie: `${SESSION_COOKIE}=${token}` };
}

let n = 0;
export const uniq = (s = "post") => `${s} ${++n} ${crypto.randomUUID().slice(0, 6)}`;
export const cid = () => crypto.randomUUID().replace(/-/g, "").slice(0, 20);

export async function post(
  who: Player,
  body: Record<string, unknown> = {},
): Promise<{ status: number; post: PostView; error?: { code: string; message: string } }> {
  const res = await api("/api/v1/posts", {
    cookie: who.cookie,
    body: { clientId: cid(), body: uniq(), ...body },
  });
  const j = (await res.json()) as { post: PostView; error?: { code: string; message: string } };
  return { status: res.status, post: j.post, error: j.error };
}

export async function get<T>(path: string, who?: Player): Promise<{ status: number; body: T }> {
  const res = await api(path, { cookie: who?.cookie });
  return { status: res.status, body: (await res.json()) as T };
}

export async function call(
  method: string,
  path: string,
  who: Player,
  body?: unknown,
): Promise<Response> {
  return api(path, { method, cookie: who.cookie, body });
}

/** Counters recomputed from the rows: what the stored counters must equal. */
export async function recount(id: string) {
  const r = await env.DB.prepare(
    `SELECT
       (SELECT COUNT(*) FROM posts c WHERE c.parent_id = p.id AND c.held = 0) AS reply_count,
       (SELECT COUNT(*) FROM posts c WHERE c.root_id = p.id AND c.id != p.id AND c.held = 0)
         AS comment_count,
       (SELECT COUNT(*) FROM reactions r WHERE r.post_id = p.id) AS reaction_count,
       (SELECT COUNT(*) FROM reposts r WHERE r.post_id = p.id)
         + (SELECT COUNT(*) FROM posts q WHERE q.quote_id = p.id AND q.held = 0) AS repost_count,
       (SELECT COUNT(*) FROM bookmarks b WHERE b.post_id = p.id) AS bookmark_count,
       reply_count AS s_reply, comment_count AS s_comment, reaction_count AS s_reaction,
       repost_count AS s_repost, bookmark_count AS s_bookmark
     FROM posts p WHERE p.id = ?`,
  )
    .bind(id)
    .first<Record<string, number>>();
  if (!r) throw new Error(`no post ${id}`);
  return {
    want: {
      reply: r.reply_count,
      comment: r.comment_count,
      reaction: r.reaction_count,
      repost: r.repost_count,
      bookmark: r.bookmark_count,
    },
    got: {
      reply: r.s_reply,
      comment: r.s_comment,
      reaction: r.s_reaction,
      repost: r.s_repost,
      bookmark: r.s_bookmark,
    },
  };
}

/** A community with `owner` as an active owner; `members` join as active members. */
export async function community(
  id: string,
  owner: string,
  visibility: "public" | "private",
  members: { wallet: string; notify?: "all" | "announcements" | "none" }[] = [],
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare(
    `INSERT INTO communities (id, slug, name, visibility, owner, created_at, updated_at, last_active_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(id, id, id, visibility, owner, now, now, now)
    .run();
  for (const m of [{ wallet: owner, role: "owner" }, ...members]) {
    await env.DB.prepare(
      `INSERT INTO community_members (community_id, wallet, role, status, joined_at, updated_at, notify_pref)
       VALUES (?, ?, ?, 'active', ?, ?, ?)`,
    )
      .bind(
        id,
        m.wallet,
        "role" in m ? m.role : "member",
        now,
        now,
        ("notify" in m && m.notify) || "announcements",
      )
      .run();
  }
  return `community:${id}`;
}
