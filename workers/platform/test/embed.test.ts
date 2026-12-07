// embed-portal: the widget's loader, frame page, frame rules and public data.
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { EMBED_DEFAULTS } from "@safecrack/shared/embed";
import { zEmbedPayload } from "@safecrack/shared/embed-schema";
import { beforeEach, describe, expect, it } from "vitest";
import { EMBED_CACHE_SECS, resetEmbedCache, toEmbedVault } from "../src/embed/vault";
import { LOADER_JS } from "../src/embed/loader";
import { CRYPTO_POOL } from "../src/lib/game/deployment";
import { CLASSIC_LEGS } from "../src/insights/crowd";
import worker from "../src/index";
import { localLimit, resetLocalLimits } from "../src/lib/rate-limit";
import { EMBED_PER_HOST_PER_MINUTE } from "../src/routes/embed";
import { api, BASE, errorOf, randomAddress, randomSignature } from "./helpers";

const LOCK = Math.floor(Date.now() / 1000) + 600;
const HIDDEN = randomAddress();
const PLAYER = randomAddress();

async function seed() {
  await env.DB.batch(
    ["tickets", "rounds", "pools", "profiles"].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  );
  resetEmbedCache();
  resetLocalLimits();
  await env.DB.prepare(
    `INSERT INTO pools (address, pool_id, creator, kind, mint, vault, stake, poster_cut_bps,
       round_secs, price_window_secs, valve_rounds, n_feeds, resolver, first_lock_ts, legs, carry,
       created_sig, created_slot)
     VALUES (?, 1, ?, 0, ?, ?, 5000000, 500, 900, 180, 8, 2, ?, ?, ?, 20000000, ?, 1)`,
  )
    .bind(
      CRYPTO_POOL,
      randomAddress(),
      randomAddress(),
      randomAddress(),
      randomAddress(),
      LOCK,
      JSON.stringify(CLASSIC_LEGS),
      randomSignature(),
    )
    .run();
}

async function round(
  id: number,
  o: {
    state?: number;
    lock?: number;
    tickets?: number;
    yesAll?: boolean;
    result?: number | null;
    pot?: number | null;
    winners?: number;
  },
) {
  const counts = new Array<number>(32).fill(0);
  // Every ticket calls YES on all five (pick 31), or NO on all five (0).
  counts[o.yesAll ? 31 : 0] = o.tickets ?? 0;
  const lock = o.lock ?? LOCK;
  const address = randomAddress();
  await env.DB.prepare(
    `INSERT INTO rounds (address, pool, round_id, lock_ts, end_ts, state, has_result, result_mask, pot,
       paid_score, winners, tickets, pick_counts)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 255, ?, ?, ?)`,
  )
    .bind(
      address,
      CRYPTO_POOL,
      id,
      lock,
      lock + 900,
      o.state ?? 0,
      o.result == null ? 0 : 1,
      o.result ?? null,
      o.pot ?? null,
      o.winners ?? 0,
      o.tickets ?? 0,
      JSON.stringify(counts),
    )
    .run();
  return address;
}

beforeEach(seed);

describe("loader", () => {
  it("is served as a cacheable script that any site may load", async () => {
    const res = await api("/embed.js");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/javascript");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(await res.text()).toBe(LOADER_JS);
  });

  it("is under 3 KB gzipped", async () => {
    const gz = new Blob([LOADER_JS]).stream().pipeThrough(new CompressionStream("gzip"));
    const size = (await new Response(gz).arrayBuffer()).byteLength;
    expect(size).toBeLessThan(3 * 1024);
  });

  it("never touches storage, cookies, eval or innerHTML", () => {
    for (const bad of [
      "cookie",
      "localStorage",
      "sessionStorage",
      "indexedDB",
      "eval(",
      "innerHTML",
      "document.write",
      "fetch(",
    ]) {
      expect(LOADER_JS).not.toContain(bad);
    }
  });

  it("checks the origin and the window of every message", () => {
    expect(LOADER_JS).toContain("e.origin !== ORIGIN");
    expect(LOADER_JS).toContain("contentWindow === e.source");
  });

  it("does not swap a working frame for a link on a page with no usable origin", () => {
    // file:// and sandboxed pages have no origin to post a height to, so silence proves nothing there.
    expect(LOADER_JS).toContain('location.origin === "null"');
    expect(LOADER_JS).toMatch(/if \(!opaque\) q\.push\("parent="/);
    expect(LOADER_JS).toMatch(/if \(!opaque\) setTimeout\(/);
  });
});

describe("frame page and frame rules", () => {
  it("/embed/vault may be framed by anyone and sets no cookie", async () => {
    const res = await api("/embed/vault");
    expect(res.status).toBe(200);
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("frame-ancestors *");
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(res.headers.get("x-frame-options")).toBeNull();
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("everything else may only be framed by Safecrack", async () => {
    for (const path of ["/play/", "/api/v1/health", "/api/v1/embed/vault", "/", "/play/tail"]) {
      const res = await api(path);
      expect(res.headers.get("content-security-policy"), path).toContain("frame-ancestors 'self'");
      expect(res.headers.get("x-frame-options"), path).toBe("SAMEORIGIN");
    }
  });

  it("keeps an existing policy and adds frame-ancestors to it", async () => {
    const { withStrictFraming } = await import("../src/embed/frame");
    const res = withStrictFraming(
      new Response("x", { headers: { "content-security-policy": "img-src 'self'" } }),
    );
    expect(res.headers.get("content-security-policy")).toBe(
      "img-src 'self'; frame-ancestors 'self'",
    );
  });

  it("escapes and drops hostile settings", async () => {
    const bad = new URLSearchParams({
      accent: "red;}</style><script>alert(1)</script>",
      brand: "<img src=x onerror=alert(1)>",
      logo: "javascript:alert(1)",
      vault: "1;DROP TABLE rounds",
      theme: '"><script>',
      lang: "xx",
      layout: "huge",
      ref: "../../etc",
      host: "evil.com/<x>",
      parent: "javascript:alert(1)",
    });
    const html = await (await api(`/embed/vault?${bad}`)).text();
    expect(html).not.toContain("alert(1)");
    expect(html).not.toContain("DROP TABLE");
    expect(html).not.toContain("<img");
    const json = JSON.parse(/id="sc-config">(.*?)<\/script>/s.exec(html)?.[1] ?? "{}");
    expect(json).toEqual(EMBED_DEFAULTS);
  });

  it("drops a data: logo, an http logo and a huge logo", async () => {
    for (const logo of [
      "data:image/png;base64,AAAA",
      "http://example.com/a.png",
      `https://example.com/${"a".repeat(400)}.png`,
    ]) {
      const html = await (await api(`/embed/vault?${new URLSearchParams({ logo })}`)).text();
      expect(JSON.parse(/id="sc-config">(.*?)<\/script>/s.exec(html)?.[1] ?? "{}").logo).toBeNull();
    }
  });

  it("keeps good settings", async () => {
    const q = new URLSearchParams({
      theme: "dark",
      accent: "#E0B04A",
      brand: "Acme Picks",
      logo: "https://acme.test/l.png",
      layout: "full",
      lang: "fr",
      vault: "42",
      ref: "abc-123",
      host: "acme.test",
      parent: "https://acme.test",
    });
    const html = await (await api(`/embed/vault?${q}`)).text();
    const cfg = JSON.parse(/id="sc-config">(.*?)<\/script>/s.exec(html)?.[1] ?? "{}");
    expect(cfg).toMatchObject({
      theme: "dark",
      accent: "#e0b04a",
      brand: "Acme Picks",
      logo: "https://acme.test/l.png",
      layout: "full",
      lang: "fr",
      vault: "42",
      ref: "abc-123",
      host: "acme.test",
      parent: "https://acme.test",
    });
    expect(html).toContain('data-theme="dark"');
    expect(html).toContain('lang="fr"');
  });

  it("answers 404 to anything else under /embed/", async () => {
    expect((await api("/embed/nothing")).status).toBe(404);
    expect((await api("/embed/vault", { method: "POST", body: {} })).status).toBe(405);
  });
});

describe("flag off", () => {
  it("every embed route is a 404", async () => {
    for (const path of ["/embed.js", "/embed/vault", "/api/v1/embed/vault"]) {
      const ctx = createExecutionContext();
      const res = await worker.fetch(
        new Request(`${BASE}${path}`) as Parameters<typeof worker.fetch>[0],
        { ...env, FEATURE_EMBED: "off" },
        ctx,
      );
      await waitOnExecutionContext(ctx);
      expect(res.status, path).toBe(404);
    }
  });

  it("anything but 'on' is off", async () => {
    for (const v of [undefined, "", "true", "ON", "1"]) {
      const res = await worker.fetch(
        new Request(`${BASE}/embed.js`) as Parameters<typeof worker.fetch>[0],
        { ...env, FEATURE_EMBED: v },
        createExecutionContext(),
      );
      expect(res.status, String(v)).toBe(404);
    }
  });

  it("the developer portal's routes are a 404 when its switch is off", async () => {
    const off = await worker.fetch(
      new Request(`${BASE}/play/developers/keys`) as Parameters<typeof worker.fetch>[0],
      { ...env, FEATURE_DEVELOPER_PORTAL: "off" },
      createExecutionContext(),
    );
    expect(off.status).toBe(404);
  });
});

describe("GET /api/v1/embed/vault", () => {
  it("shows the vault open for calls, its pot and its crowd", async () => {
    await round(7, {
      state: 1,
      lock: LOCK - 3000,
      tickets: 2,
      result: 31,
      pot: 30_000_000,
      winners: 1,
    });
    await round(8, { state: 0, tickets: 6, yesAll: true });
    const res = await api("/api/v1/embed/vault");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe(
      `public, max-age=${EMBED_CACHE_SECS}, s-maxage=${EMBED_CACHE_SECS}`,
    );
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    const body = zEmbedPayload.parse(await res.json());
    expect(body.vault).toMatchObject({ id: 8, state: "open", tickets: 6, ticketPrice: 5 });
    // 6 tickets at 5 play-USDC plus 20 carried over.
    expect(body.vault?.pot).toBe(50);
    expect(body.vault?.calls).toHaveLength(5);
    expect(body.vault?.calls.every((c) => c.yesPct === 100 && c.hit === null)).toBe(true);
    expect(body.tournament).toBeNull();
  });

  it("falls back to the newest vault when none is open, and shows how a settled one ended", async () => {
    await round(9, {
      state: 1,
      lock: LOCK - 3000,
      tickets: 5,
      yesAll: false,
      result: 0,
      pot: 45_000_000,
      winners: 3,
    });
    const body = zEmbedPayload.parse(await (await api("/api/v1/embed/vault?vault=current")).json());
    expect(body.vault).toMatchObject({ id: 9, state: "settled", pot: 45, winners: 3 });
    expect(body.vault?.calls.every((c) => c.hit === false && c.yesPct === 0)).toBe(true);
  });

  it("hides the crowd until there are enough tickets to blend in", async () => {
    await round(10, { tickets: 4, yesAll: true });
    const body = zEmbedPayload.parse(await (await api("/api/v1/embed/vault")).json());
    expect(body.vault?.tickets).toBe(4);
    expect(body.vault?.calls.every((c) => c.yesPct === null)).toBe(true);
  });

  it("reads a vault by id, 404s an unknown id, 400s a bad one", async () => {
    await round(11, { tickets: 1 });
    expect(
      zEmbedPayload.parse(await (await api("/api/v1/embed/vault?vault=11")).json()).vault?.id,
    ).toBe(11);
    const missing = await api("/api/v1/embed/vault?vault=999");
    expect(missing.status).toBe(404);
    expect((await errorOf(missing)).code).toBe("not_found");
    expect((await api("/api/v1/embed/vault?vault=1;DROP")).status).toBe(400);
  });

  it("answers an empty body before the first vault is indexed", async () => {
    const body = zEmbedPayload.parse(await (await api("/api/v1/embed/vault")).json());
    expect(body.vault).toBeNull();
  });

  it("carries no wallet, hidden or not, and no ticket data", async () => {
    const addr = await round(12, { tickets: 6, yesAll: true });
    await env.DB.prepare(
      `INSERT INTO profiles (wallet, wallet_visibility, profile_visibility, created_at, updated_at)
       VALUES (?, 'hidden', 'private', 1, 1)`,
    )
      .bind(HIDDEN)
      .run();
    for (const [w, owner] of [
      [PLAYER, PLAYER],
      [HIDDEN, HIDDEN],
    ] as const) {
      await env.DB.prepare(
        `INSERT INTO tickets (address, round, pool, owner, picks, payer, entry_sig, entry_slot, entry_at)
         VALUES (?, ?, ?, ?, 31, ?, ?, 1, 1)`,
      )
        .bind(randomAddress(), addr, CRYPTO_POOL, owner, w, randomSignature())
        .run();
    }
    const res = await api("/api/v1/embed/vault?vault=12");
    const text = JSON.stringify([...res.headers]) + (await res.text());
    for (const secret of [HIDDEN, PLAYER, CRYPTO_POOL, addr]) expect(text).not.toContain(secret);
    expect(text).not.toMatch(/[1-9A-HJ-NP-Za-km-z]{32,44}/);
  });

  it("the payload is copied field by field", () => {
    const v = toEmbedVault(
      {
        round_id: 1,
        lock_ts: 10,
        end_ts: 20,
        state: 1,
        has_result: 1,
        result_mask: 5,
        pot: 10_000_000,
        winners: 2,
        tickets: 5,
        pick_counts: "[5]",
        ...({ owner: HIDDEN } as object),
      } as never,
      {
        stake: 5_000_000,
        carry: 0,
        legs: JSON.stringify(CLASSIC_LEGS),
        ...({ creator: HIDDEN } as object),
      } as never,
      30,
    );
    expect(JSON.stringify(v)).not.toContain(HIDDEN);
    expect(v.calls.map((c) => c.hit)).toEqual([true, false, true, false, false]);
  });

  it("limits one IP", async () => {
    await round(13, { tickets: 1 });
    let last = 200;
    for (let i = 0; i < 32; i++)
      last = (await api("/api/v1/embed/vault", { headers: { "cf-connecting-ip": "203.0.113.9" } }))
        .status;
    expect(last).toBe(429);
    // Someone else is not affected.
    expect(
      (await api("/api/v1/embed/vault", { headers: { "cf-connecting-ip": "203.0.113.10" } }))
        .status,
    ).toBe(200);
  });

  it("limits one site across many IPs", async () => {
    await round(14, { tickets: 1 });
    // Fill the site's minute from other IPs without 900 requests.
    for (let i = 0; i < EMBED_PER_HOST_PER_MINUTE - 1; i++)
      localLimit("embed:site:busy.example", EMBED_PER_HOST_PER_MINUTE, 60);
    const at = (ip: string) =>
      api("/api/v1/embed/vault?host=busy.example", { headers: { "cf-connecting-ip": ip } });
    expect((await at("198.51.100.1")).status).toBe(200);
    expect((await at("198.51.100.2")).status).toBe(429);
    // A real Origin header counts as the site, whatever the host parameter says.
    const viaOrigin = await api("/api/v1/embed/vault?host=other.example", {
      headers: { origin: "https://busy.example" },
    });
    expect(viaOrigin.status).toBe(429);
  });

  it("reuses one read for everyone inside the cache window", async () => {
    await round(15, { tickets: 1 });
    await api("/api/v1/embed/vault");
    await env.DB.prepare("DELETE FROM rounds").run();
    // Still answers from the isolate cache, not D1.
    expect(zEmbedPayload.parse(await (await api("/api/v1/embed/vault")).json()).vault?.id).toBe(15);
  });

  it("a failed read is not remembered", async () => {
    const broken = {
      ...env,
      DB: {
        prepare: () => {
          throw new Error("d1 down");
        },
      } as unknown as D1Database,
    };
    const ctx = createExecutionContext();
    const res = await worker.fetch(
      new Request(`${BASE}/api/v1/embed/vault`) as Parameters<typeof worker.fetch>[0],
      broken,
      ctx,
    );
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(500);
    await round(16, { tickets: 1 });
    expect((await api("/api/v1/embed/vault")).status).toBe(200);
  });
});
