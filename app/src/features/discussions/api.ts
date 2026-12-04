// Discussions API client: the Worker's /api/v1 posts, feeds, reactions, bookmarks and search.
// Same-origin cookie session (see lib/auth.ts), so it only works where the Worker serves the app.

import type { FeedTab, PostPage, PostView, ReactionKind } from "@safecrack/shared/discussions";
import { API, errorText } from "../../lib/api";
import { accountBase } from "../../lib/auth";

export const base = () => accountBase(API);

/** A refused call. `status` 401 means sign in; 404 on a post means it isn't available. */
export class DiscussError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly reason?: string,
  ) {
    super(message);
  }
}

async function send<T>(method: string, path: string, body?: unknown): Promise<T> {
  const b = base();
  if (!b) throw new DiscussError("Discussions need the Safecrack server, which this build doesn't use", 0);
  const r = await fetch(b + path, {
    method,
    credentials: "include",
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j: unknown = await r.json().catch(() => ({}));
  if (!r.ok) {
    const reason = (j as { error?: { reason?: string } } | null)?.error?.reason;
    throw new DiscussError(errorText(j, r.status), r.status, reason);
  }
  return j as T;
}

const qs = (o: Record<string, string | undefined>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : "";
};

export interface Thread {
  post: PostView;
  ancestors: PostView[];
  items: PostView[];
  nextCursor: string | null;
}

export const discuss = {
  feed: (tab: FeedTab, cursor?: string) => send<PostPage>("GET", `/feed/public${qs({ tab, cursor })}`),
  thread: (id: string) => send<Thread>("GET", `/posts/${id}/thread`),
  replies: (id: string, cursor?: string) => send<PostPage>("GET", `/posts/${id}/replies${qs({ cursor })}`),
  search: (q: string, cursor?: string) => send<PostPage>("GET", `/search/posts${qs({ q, cursor })}`),
  bookmarks: (cursor?: string) => send<PostPage>("GET", `/bookmarks${qs({ cursor })}`),
  create: (input: { body: string; parentId?: string; media?: string[] }) =>
    send<{ post: PostView }>("POST", "/posts", { clientId: crypto.randomUUID().replace(/-/g, "").slice(0, 20), ...input }),
  remove: (id: string) => send<{ post: PostView }>("DELETE", `/posts/${id}`),
  react: (id: string, kind: ReactionKind) => send<{ post: PostView }>("PUT", `/posts/${id}/reaction`, { kind }),
  unreact: (id: string) => send<{ post: PostView }>("DELETE", `/posts/${id}/reaction`),
  repost: (id: string) => send<{ post: PostView }>("POST", `/posts/${id}/repost`, {}),
  unrepost: (id: string) => send<{ post: PostView }>("DELETE", `/posts/${id}/repost`),
  bookmark: (id: string) => send<{ post: PostView }>("PUT", `/bookmarks/${id}`),
  unbookmark: (id: string) => send<{ post: PostView }>("DELETE", `/bookmarks/${id}`),
  report: (id: string, reason: string) => send<unknown>("POST", "/reports", { targetKind: "post", targetId: id, reason }),
  mediaConfig: () => send<{ enabled: boolean }>("GET", "/media/config"),
  upload: async (blob: Blob): Promise<string> => {
    const b = base();
    if (!b) throw new DiscussError("No server", 0);
    const r = await fetch(`${b}/media`, { method: "POST", credentials: "include", headers: { "content-type": blob.type }, body: blob });
    const j: unknown = await r.json().catch(() => ({}));
    if (!r.ok) throw new DiscussError(errorText(j, r.status), r.status);
    return (j as { id: string }).id;
  },
};

export const mediaUrl = (id: string) => `${base() ?? ""}/media/${id}`;
