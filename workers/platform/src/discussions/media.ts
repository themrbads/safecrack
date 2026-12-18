// Owned by workstream: discussions. Post images in R2, behind FEATURE_DISCUSSION_IMAGES.
// ADR 0016 and docs/research/r2-media-safety.md.
//
// The app resizes to 1280 px and re-encodes to WebP in a canvas (which also drops EXIF and GPS)
// before upload. The Worker trusts none of that: it checks size, then the magic bytes (WebP, PNG
// or JPEG; never SVG, whatever the content-type says), then per-wallet and global caps, and only
// then writes to R2. Images are served by id through the API, never from a public bucket URL.
import { MEDIA_LIMITS as M } from "@safecrack/shared/discussions";
import type { Job } from "../jobs";
import { nowSecs } from "../lib/db";
import { ApiException } from "../lib/errors";
import { log } from "../lib/log";
import { rateLimit, refundLimit } from "../lib/rate-limit";
import { deps } from "./deps";
import { imagesOn, ulid } from "./posts";
import type { DiscussionEnv } from "./rows";

export type ImageMime = "image/webp" | "image/png" | "image/jpeg";

/** The image type the bytes really are, or null. */
export function sniffImage(b: Uint8Array): ImageMime | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (b.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (b.length >= 8 && png.every((x, i) => b[i] === x)) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  return null;
}

const key = (id: string) => `media/${id}`;

function unavailable(): never {
  throw new ApiException("upstream_unavailable", "Images are off for now. You can still post text");
}

/** Read at most `max` bytes of a request body; null when it is larger. */
async function readCapped(req: Request, max: number): Promise<Uint8Array | null> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > max) return null;
  if (!req.body) return new Uint8Array();
  const reader = req.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

export async function uploadMedia(
  env: DiscussionEnv,
  wallet: string,
  req: Request,
): Promise<{ id: string; bytes: number; mime: ImageMime }> {
  if (!imagesOn(env) || !env.FILES) unavailable();
  const bytes = await readCapped(req, M.maxBytes);
  if (!bytes)
    throw new ApiException("bad_request", `Images can be at most ${M.maxBytes / 1024} KB`);
  if (!bytes.length) throw new ApiException("bad_request", "No image in the request");
  const mime = sniffImage(bytes);
  if (!mime) throw new ApiException("bad_request", "Only WebP, PNG or JPEG images");

  const now = nowSecs();
  const [today, total] = await env.DB.batch([
    env.DB.prepare(
      "SELECT COALESCE(SUM(bytes), 0) AS b FROM media WHERE owner = ? AND created_at > ?",
    ).bind(wallet, now - 86_400),
    env.DB.prepare("SELECT bytes AS b FROM media_usage WHERE id = 1"),
  ]);
  const used = (today?.results[0] as { b: number } | undefined)?.b ?? 0;
  if (used + bytes.length > M.bytesPerDay) {
    throw new ApiException("rate_limited", "That's enough images for today");
  }
  const stored = (total?.results[0] as { b: number } | undefined)?.b ?? 0;
  if (stored + bytes.length > M.globalStopBytes) {
    log("warn", "discussions.media_global_stop", { stored });
    unavailable();
  }
  const limitKey = `disc:media:${wallet}`;
  await rateLimit(env, limitKey, M.perDay, 86_400, "That's enough images for today");

  const id = ulid();
  try {
    await env.FILES.put(key(id), bytes, {
      httpMetadata: { contentType: mime },
      customMetadata: { owner: wallet },
    });
  } catch (err) {
    log("error", "discussions.media_put_failed", { err: String(err) });
    await refundLimit(env, limitKey);
    unavailable();
  }
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO media (id, owner, mime, bytes, created_at) VALUES (?, ?, ?, ?, ?)",
    ).bind(id, wallet, mime, bytes.length, now),
    env.DB.prepare("UPDATE media_usage SET bytes = bytes + ? WHERE id = 1").bind(bytes.length),
  ]);
  return { id, bytes: bytes.length, mime };
}

/** Serve one image. Removed or unknown: 404. */
export async function serveMedia(
  env: DiscussionEnv,
  id: string,
  viewer?: string,
): Promise<Response> {
  if (!env.FILES) unavailable();
  const row = await env.DB.prepare(
    `SELECT m.mime, m.status, m.owner, p.scope_kind, p.scope_id, p.held FROM media m LEFT JOIN posts p ON p.id = m.post_id
     WHERE m.id = ?`,
  )
    .bind(id)
    .first<{
      mime: ImageMime;
      status: string;
      owner: string;
      scope_kind: string | null;
      scope_id: string | null;
      held: number | null;
    }>();
  if (row?.status !== "live") throw new ApiException("not_found", "Image not found");
  // Not attached yet: the uploader only. Community posts: whoever may read the community.
  if (row.scope_kind === null) {
    if (viewer !== row.owner) throw new ApiException("not_found", "Image not found");
  } else if (row.held === 1 && viewer !== row.owner) {
    // Waiting for a moderator: only the author sees it, images included.
    throw new ApiException("not_found", "Image not found");
  } else if (row.scope_kind !== "public") {
    const scope = { kind: row.scope_kind as "community", id: row.scope_id ?? undefined };
    if (!(await deps.canRead(env, viewer, scope))) {
      throw new ApiException("not_found", "Image not found");
    }
  }
  const obj = await env.FILES.get(key(id));
  if (!obj) throw new ApiException("not_found", "Image not found");
  return new Response(obj.body, {
    headers: {
      "content-type": row.mime,
      // An hour at most, so a takedown reaches browsers soon. Images of community posts (or not
      // yet attached) are never stored by shared caches.
      "cache-control":
        row.scope_kind === "public" && row.held !== 1
          ? "public, max-age=3600"
          : "private, no-store",
      "content-disposition": "inline",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      etag: obj.httpEtag,
    },
  });
}

/**
 * Deletes images never attached within an hour, and images of removed or deleted posts once
 * their retention window has passed. 50 per run, every 10 minutes.
 */
export async function runMediaCleanup(env: DiscussionEnv, nowMs = Date.now()): Promise<number> {
  const now = Math.floor(nowMs / 1000);
  const { results } = await env.DB.prepare(
    `SELECT id, bytes FROM media WHERE post_id IS NULL AND created_at < ?
     UNION ALL
     SELECT id, bytes FROM media WHERE status = 'removed' AND removed_at < ?
     LIMIT 50`,
  )
    .bind(now - M.orphanSecs, now - M.removedRetentionSecs)
    .all<{ id: string; bytes: number }>();
  if (!results.length) return 0;
  if (!env.FILES) {
    log("warn", "discussions.media_cleanup_no_bucket", { pending: results.length });
    return 0;
  }
  await env.FILES.delete(results.map((r) => key(r.id)));
  const ids = results.map((r) => r.id);
  const freed = results.reduce((s, r) => s + r.bytes, 0);
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM media WHERE id IN (${ids.map(() => "?").join(",")})`).bind(...ids),
    env.DB.prepare("UPDATE media_usage SET bytes = MAX(bytes - ?, 0) WHERE id = 1").bind(freed),
  ]);
  return results.length;
}

export const mediaCleanupJob: Job = {
  name: "discussions-media-cleanup",
  due: (minute) => minute % 10 === 3,
  catchUp: () => true,
  run: async (env, _ctx, scheduledTime, budget) => {
    if ((env as DiscussionEnv).FEATURE_DISCUSSIONS !== "on") return;
    if (Math.floor(scheduledTime / 60_000) % 10 !== 3) return;
    // Keep a write slot after removing objects from the bucket.
    budget?.d1.require(2);
    const n = await runMediaCleanup(env as DiscussionEnv, scheduledTime);
    if (n) log("info", "discussions.media_cleanup", { deleted: n });
  },
};
