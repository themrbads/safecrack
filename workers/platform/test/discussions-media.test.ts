// Discussions: post images. The Worker trusts only the bytes: size, magic bytes, per-wallet and
// global caps. R2 missing or the flag off must leave text posting working.
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";

import { exports } from "cloudflare:workers";
import { MEDIA_LIMITS } from "@safecrack/shared/discussions";
import { describe, expect, it } from "vitest";
import { runMediaCleanup, sniffImage } from "../src/discussions/media";
import type { DiscussionEnv } from "../src/discussions/rows";
import worker from "../src/index";
import { type Player, player, post } from "./discussions-helpers";
import { BASE } from "./helpers";

const WEBP = new Uint8Array([
  ...new TextEncoder().encode("RIFF"),
  0x24,
  0,
  0,
  0,
  ...new TextEncoder().encode("WEBPVP8 "),
  ...new Array(40).fill(7),
]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>');

function upload(who: Player | null, bytes: Uint8Array, type = "image/webp") {
  return exports.default.fetch(`${BASE}/api/v1/media`, {
    method: "POST",
    headers: { "content-type": type, ...(who ? { cookie: who.cookie } : {}) },
    body: bytes,
  });
}

async function uploadWith(over: Partial<DiscussionEnv>, who: Player, bytes: Uint8Array) {
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new Request(`${BASE}/api/v1/media`, {
      method: "POST",
      headers: { "content-type": "image/webp", cookie: who.cookie },
      body: bytes,
    }) as Parameters<typeof worker.fetch>[0],
    { ...env, ...over } as typeof env,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}

const files = () => (env as DiscussionEnv).FILES as R2Bucket;
const idOf = async (res: Response) => ((await res.json()) as { id: string }).id;

describe("sniffImage", () => {
  it("knows WebP, PNG and JPEG by their bytes, and nothing else", () => {
    expect(sniffImage(WEBP)).toBe("image/webp");
    expect(sniffImage(PNG)).toBe("image/png");
    expect(sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffImage(SVG)).toBeNull();
    expect(sniffImage(new TextEncoder().encode("GIF89a......"))).toBeNull();
    expect(sniffImage(new Uint8Array())).toBeNull();
  });
});

describe("upload", () => {
  it("stores a real image, serves it with safe headers, and a post can carry it", async () => {
    const a = await player();
    const res = await upload(a, WEBP);
    expect(res.status).toBe(201);
    const id = await idOf(res);
    const img = await exports.default.fetch(`${BASE}/api/v1/media/${id}`, {
      headers: { cookie: a.cookie },
    });
    expect(img.status).toBe(200);
    expect(img.headers.get("content-type")).toBe("image/webp");
    expect(img.headers.get("cache-control")).toBe("private, no-store"); // not on a post yet
    expect(img.headers.get("x-content-type-options")).toBe("nosniff");
    expect(img.headers.get("content-security-policy")).toContain("sandbox");
    expect(new Uint8Array(await img.arrayBuffer())).toEqual(WEBP);

    // Not attached yet: only the uploader can fetch it.
    expect((await exports.default.fetch(`${BASE}/api/v1/media/${id}`)).status).toBe(404);
    const p = await post(a, { media: [id] });
    expect(p.status).toBe(201);
    expect(p.post.media).toEqual([id]);
    // On a public post: anyone, cached for an hour at most so a takedown reaches browsers.
    const shown = await exports.default.fetch(`${BASE}/api/v1/media/${id}`);
    expect(shown.headers.get("cache-control")).toBe("public, max-age=3600");
    // Someone else can't reuse it, and it can't go on a second post.
    expect((await post(await player(), { media: [id] })).status).toBe(400);
    expect((await post(a, { media: [id] })).status).toBe(400);
  });

  it("refuses SVG and wrong bytes whatever the content-type says", async () => {
    const a = await player();
    expect((await upload(a, SVG, "image/svg+xml")).status).toBe(400);
    expect((await upload(a, SVG, "image/png")).status).toBe(400);
    expect((await upload(a, new TextEncoder().encode("hello world, not an image"))).status).toBe(
      400,
    );
    expect((await upload(a, new Uint8Array())).status).toBe(400);
  });

  it("refuses files over 600 KB", async () => {
    const a = await player();
    const big = new Uint8Array(MEDIA_LIMITS.maxBytes + 1);
    big.set(WEBP);
    expect((await upload(a, big)).status).toBe(400);
  });

  it("caps uploads at 10 a day per wallet", async () => {
    const a = await player();
    for (let i = 0; i < MEDIA_LIMITS.perDay; i++) expect((await upload(a, PNG)).status).toBe(201);
    expect((await upload(a, PNG)).status).toBe(429);
    // Someone else is unaffected.
    expect((await upload(await player(), PNG)).status).toBe(201);
  });

  it("needs a session", async () => {
    expect((await upload(null, WEBP)).status).toBe(401);
  });

  it("without R2 (or with images off) answers a clean 503 and text posts still work", async () => {
    const a = await player();
    const noBucket = await uploadWith({ FILES: undefined }, a, WEBP);
    expect(noBucket.status).toBe(503);
    const off = await uploadWith({ FEATURE_DISCUSSION_IMAGES: undefined }, a, WEBP);
    expect(off.status).toBe(503);
    expect((await post(a)).status).toBe(201);
  });
});

describe("cleanup job", () => {
  it("deletes unattached images after an hour and keeps attached ones", async () => {
    const a = await player();
    const orphan = await idOf(await upload(a, WEBP));
    const kept = await idOf(await upload(a, PNG));
    await post(a, { media: [kept] });
    const before = await env.DB.prepare("SELECT bytes FROM media_usage WHERE id = 1").first<{
      bytes: number;
    }>();

    expect(await runMediaCleanup(env as DiscussionEnv, Date.now() + 30 * 60_000)).toBe(0);
    const later = Date.now() + (MEDIA_LIMITS.orphanSecs + 60) * 1000;
    expect(await runMediaCleanup(env as DiscussionEnv, later)).toBeGreaterThanOrEqual(1);

    expect(await files().get(`media/${orphan}`)).toBeNull();
    expect(await files().get(`media/${kept}`)).not.toBeNull();
    const row = await env.DB.prepare("SELECT id FROM media WHERE id = ?").bind(orphan).first();
    expect(row).toBeNull();
    const after = await env.DB.prepare("SELECT bytes FROM media_usage WHERE id = 1").first<{
      bytes: number;
    }>();
    expect(after?.bytes ?? 0).toBeLessThan(before?.bytes ?? 0);
  });

  it("a deleted post's images stop serving at once and go after the retention window", async () => {
    const a = await player();
    const id = await idOf(await upload(a, WEBP));
    const p = (await post(a, { media: [id] })).post;
    await exports.default.fetch(`${BASE}/api/v1/posts/${p.id}`, {
      method: "DELETE",
      headers: { cookie: a.cookie },
    });
    expect((await exports.default.fetch(`${BASE}/api/v1/media/${id}`)).status).toBe(404);
    const later = Date.now() + (MEDIA_LIMITS.removedRetentionSecs + 60) * 1000;
    await runMediaCleanup(env as DiscussionEnv, later);
    expect(await files().get(`media/${id}`)).toBeNull();
  });
});
