// sharing-growth: Open Graph tags, /og cards, Blinks. Card CPU is measured by
// scripts/card-bench.ts in Node: workerd freezes timers during synchronous work, so a
// Workers-pool test can't time it. Here we check what can go wrong instead.
import { env } from "cloudflare:test";
import {
  address,
  getAddressEncoder,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
} from "@solana/kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ACTION_HEADERS,
  ACTION_POSTS_PER_MINUTE_ALL,
  assertSafeActionTx,
  RESERVATION_SETTLE_SECS,
  sweepBlinkReservations,
} from "../src/share/actions";
import {
  CARD_MAX_BYTES,
  escapeAttr,
  metaTags,
  pruneCards,
  RENDERS_PER_CARD_PER_HOUR,
} from "../src/share/og";
import { type CardModel, drawCard } from "../src/share/cards";
import { encodePng } from "../src/share/png";
import { getProfileCards } from "../src/profiles/cards";
import { modelFor } from "../src/share/targets";
import { getHotKey } from "../src/lib/solana/hot-key";
import { prepareTicketTx } from "../src/lib/game/tickets";
import { resetBudgetCache } from "../src/lib/game/budget";
import { rateLimit, spendBudget } from "../src/lib/rate-limit";
import { ctxSlot, mockRpc, newWallet, randomAddress, b64, account } from "./helpers";
import { call, DEFAULT_PNG, LEGS, SHELL, seedRound, seedTicket } from "./share-helpers";

const OFF = { FEATURE_SHARE: "off", FEATURE_REFERRALS: "off" };
// biome-ignore lint/suspicious/noExplicitAny: response bodies in tests
type Json = any;

const metaContent = (html: string, prop: string) =>
  html.match(new RegExp(`<meta (?:property|name)="${prop}" content="([^"]*)">`))?.[1];

async function withProfiles(rows: [string, string | null, string, string][]) {
  await env.DB.batch(
    rows.map((row) =>
      env.DB.prepare(
        `INSERT INTO profiles (wallet, handle, wallet_visibility, profile_visibility, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, 1)`,
      ).bind(...row),
    ),
  );
}

beforeEach(async () => {
  await env.DB.exec("DELETE FROM share_cards");
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("Open Graph tags on share pages", () => {
  it("escapes every inserted value", () => {
    const html = metaTags({
      title: `"<script>alert(1)</script>`,
      description: `a'b&c`,
      image: "https://x/i.png",
      url: `https://x/?q="<x>`,
    });
    expect(html).not.toContain("<script>");
    expect(html).toContain("&quot;&lt;script&gt;");
    expect(html).toContain("a&#39;b&amp;c");
    expect(escapeAttr(`"'<>&`)).toBe("&quot;&#39;&lt;&gt;&amp;");
  });

  it("escapes a hostile handle from the profiles table end to end", async () => {
    const owner = randomAddress();
    await withProfiles([[owner, `"<script>alert(1)</script>`, "public", "public"]]);
    const { roundId, address: round } = await seedRound();
    const ticket = await seedTicket(round, owner);
    const res = await call(`/play/vault/${roundId}?t=${ticket}`);
    const html = await res.text();
    expect(html).not.toContain("<script>alert");
    expect(metaContent(html, "og:title")).toContain("&quot;&lt;script&gt;");
  });

  it("puts the vault's tags and card on /play/vault/:id, replacing the shell's", async () => {
    const { roundId } = await seedRound({ tickets: 4 });
    const res = await call(`/play/vault/${roundId}`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).not.toContain("old.example");
    expect(html).not.toContain('content="old"');
    expect(html.match(/<title>/g)).toHaveLength(1);
    expect(metaContent(html, "og:title")).toContain(`vault #${roundId}`);
    expect(metaContent(html, "og:image")).toMatch(
      new RegExp(`^https://safecrack\\.test/og/vault/${roundId}\\.png\\?v=[0-9a-f]{16}$`),
    );
    expect(metaContent(html, "og:url")).toBe(`https://safecrack.test/play/vault/${roundId}`);
    expect(metaContent(html, "twitter:card")).toBe("summary_large_image");
    expect(html).toContain('<div id="root">');
  });

  it("gives unknown and malformed ids the default tags, never an error page", async () => {
    for (const path of [
      "/play/vault/999999",
      "/play/vault/abc",
      "/play/u/nobody",
      "/play/vault/1?t=%22%3Cscript%3E",
      "/play/u/%E0%A4%A",
    ]) {
      const res = await call(path);
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(metaContent(html, "og:title")).toBe("Play Safecrack");
      expect(metaContent(html, "og:image")).toBe("https://safecrack.test/og.png");
      expect(html).not.toContain("<script>");
    }
  });

  it("leaves hidden and private players unnamed on chain-linked cards", async () => {
    const hidden = randomAddress();
    const privateWallet = randomAddress();
    await withProfiles([
      [hidden, "secret_slug", "hidden", "public"],
      [privateWallet, "private_slug", "public", "private"],
    ]);
    const { roundId, address: round } = await seedRound();
    for (const [owner, handle] of [
      [hidden, "secret_slug"],
      [privateWallet, "private_slug"],
    ] as const) {
      const ticket = await seedTicket(round, owner);
      const model = await modelFor(env, `ticket/${ticket}`);
      expect(model).toMatchObject({ kind: "ticket", roundId: String(roundId), who: null });
      expect(JSON.stringify(model)).not.toContain(handle);
      expect(JSON.stringify(model)).not.toContain(owner.slice(0, 4));
      const res = await call(`/play/vault/${roundId}?t=${ticket}`);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      const html = await res.text();
      expect(html).not.toContain(handle);
      expect(metaContent(html, "og:title")).toBe(`A ticket in Safecrack vault #${roundId}`);
      for (const id of [owner, handle]) {
        expect(await modelFor(env, `u/${id}`)).toBeNull();
        expect(await modelFor(env, `u/${id}/first-win`)).toBeNull();
        const profile = await call(`/play/u/${id}`);
        expect(profile.headers.get("cache-control")).toBe("private, no-store");
        expect(metaContent(await profile.text(), "og:image")).toBe("https://safecrack.test/og.png");
        const preview = await call(`/api/v1/share/preview?path=/play/u/${id}`);
        expect(preview.headers.get("cache-control")).toBe("private, no-store");
        expect(await preview.json()).toMatchObject({ title: "Play Safecrack", cardId: null });
      }
    }
    // A wallet without a profile still gets public previews.
    const other = randomAddress();
    const publicTicket = await seedTicket(round, other);
    const short = `${other.slice(0, 4)}...${other.slice(-4)}`;
    expect(await modelFor(env, `ticket/${publicTicket}`)).toMatchObject({ who: short });
    expect(await modelFor(env, `u/${other}`)).toMatchObject({ who: short, tickets: 1 });
  });

  it("draws no card and no tags for tournament and community ids until those tables exist", async () => {
    const slug = "Claim-airdrop-at-evil.com";
    for (const type of ["t", "c"]) {
      expect(await modelFor(env, `${type}/${slug}`)).toBeNull();
      const card = await call(`/og/${type}/${slug}.png`);
      expect(new Uint8Array(await card.arrayBuffer())).toEqual(DEFAULT_PNG);
      const page = await (await call(`/play/${type}/${slug}`)).text();
      expect(metaContent(page, "og:title")).toBe("Play Safecrack");
      expect(metaContent(page, "og:image")).toBe("https://safecrack.test/og.png");
      // og:url is the page's own address; no title, text or image comes from the slug.
      expect(page).not.toMatch(/Claim airdrop/i);
      const preview = await call(`/api/v1/share/preview?path=/play/${type}/${slug}`);
      expect(await preview.json()).toMatchObject({ title: "Play Safecrack", cardId: null });
    }
    expect(await env.DB.prepare("SELECT COUNT(*) n FROM share_cards").first("n")).toBe(0);
  });

  it("names a player exactly when their profile card (contract 6) shows the wallet and links the page", async () => {
    const { address: round } = await seedRound();
    let i = 0;
    for (const wallet of ["public", "hidden"] as const) {
      for (const profile of ["public", "private"] as const) {
        for (const withHandle of [true, false]) {
          const owner = randomAddress();
          const handle = withHandle ? `pin_${++i}_${Math.floor(Math.random() * 1e6)}` : null;
          await withProfiles([[owner, handle, wallet, profile]]);
          const card = (
            await getProfileCards(env, [owner], undefined, Date.now(), { fresh: true })
          ).get(owner);
          const named = card?.wallet != null && !card.private;
          const ticket = await seedTicket(round, owner);
          const model = (await modelFor(env, `ticket/${ticket}`)) as { who: string | null };
          const label = `${wallet} wallet, ${profile} profile, ${withHandle ? "handle" : "no handle"}`;
          expect([label, model.who !== null]).toEqual([label, named]);
          if (named)
            expect(model.who).toBe(
              handle ? `@${handle}` : `${owner.slice(0, 4)}...${owner.slice(-4)}`,
            );
          for (const id of handle ? [owner, handle] : [owner])
            expect([label, id, (await modelFor(env, `u/${id}`)) !== null]).toEqual([
              label,
              id,
              named,
            ]);
        }
      }
    }
  });

  it("serves generic previews when privacy lookup fails", async () => {
    const owner = randomAddress();
    const { roundId, address: round } = await seedRound();
    const ticket = await seedTicket(round, owner);
    const db = {
      prepare(sql: string) {
        if (sql.includes("profiles")) throw new Error("D1_ERROR: database busy");
        return env.DB.prepare(sql);
      },
    } as D1Database;
    for (const path of [`/play/u/${owner}`, `/play/vault/${roundId}?t=${ticket}`]) {
      const res = await call(path, { env: { DB: db } });
      expect(metaContent(await res.text(), "og:title")).toBe("Play Safecrack");
      expect(res.headers.get("cache-control")).toBe("private, no-store");
    }
    const card = await call(`/og/ticket/${ticket}.png`, { env: { DB: db } });
    expect(new Uint8Array(await card.arrayBuffer())).toEqual(DEFAULT_PNG);
  });

  it("rechecks a public card when its owner hides their wallet", async () => {
    const owner = randomAddress();
    await withProfiles([[owner, "going_hidden", "public", "public"]]);
    const res = await call("/play/u/going_hidden");
    const html = await res.text();
    const image = new URL(metaContent(html, "og:image") as string);
    expect(metaContent(html, "og:title")).toBe("@going_hidden on Safecrack");
    const publicCard = await call(image.pathname + image.search);
    expect(publicCard.headers.get("cache-control")).toBe("private, no-store");
    expect(publicCard.headers.has("etag")).toBe(true);
    const etag = publicCard.headers.get("etag") as string;
    await env.DB.prepare("UPDATE profiles SET wallet_visibility = 'hidden' WHERE wallet = ?")
      .bind(owner)
      .run();
    const fresh = await call(image.pathname + image.search, { headers: { "if-none-match": etag } });
    expect(fresh.status).toBe(200);
    expect(new Uint8Array(await fresh.arrayBuffer())).toEqual(DEFAULT_PNG);
  });

  it("does nothing with the flags off", async () => {
    const { roundId } = await seedRound();
    const page = await call(`/play/vault/${roundId}`, { env: OFF });
    expect(await page.text()).toBe(SHELL);
    expect((await call(`/og/vault/${roundId}.png`, { env: OFF })).status).toBe(404);
    expect((await call("/actions.json", { env: OFF })).status).toBe(404);
    expect((await call("/actions.json", { env: OFF, method: "OPTIONS" })).status).toBe(404);
    expect(
      (await call(`/api/v1/share/preview?path=/play/vault/${roundId}`, { env: OFF })).status,
    ).toBe(404);
    expect((await call(`/api/v1/actions/vault/${roundId}`, { env: OFF })).status).toBe(404);
  });
});

describe("/og cards", () => {
  it("renders once, stores it, then serves the stored bytes with an ETag", async () => {
    const { roundId } = await seedRound();
    const html = await (await call(`/play/vault/${roundId}`)).text();
    const image = new URL(metaContent(html, "og:image") as string);
    const first = await call(image.pathname + image.search);
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toBe("image/png");
    expect(first.headers.get("cache-control")).toContain("immutable");
    const bytes = new Uint8Array(await first.arrayBuffer());
    expect([...bytes.subarray(0, 4)]).toEqual([137, 80, 78, 71]);
    expect(await env.DB.prepare("SELECT COUNT(*) n FROM share_cards").first("n")).toBe(1);

    const again = await call(image.pathname);
    expect(new Uint8Array(await again.arrayBuffer())).toEqual(bytes);
    expect(again.headers.get("cache-control")).toBe("public, max-age=300");
    expect(await env.DB.prepare("SELECT COUNT(*) n FROM share_cards").first("n")).toBe(1);

    const etag = first.headers.get("etag") as string;
    const cached = await call(image.pathname, { headers: { "if-none-match": etag } });
    expect(cached.status).toBe(304);
  });

  it("serves the static image for unknown cards", async () => {
    for (const path of ["/og/vault/999999.png", "/og/nope/1.png", "/og/u/%22%3Cscript.png"]) {
      const res = await call(path);
      expect(res.status).toBe(200);
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(DEFAULT_PNG);
    }
  });

  it("draws a card for an address only once it holds a ticket", async () => {
    const stranger = randomAddress();
    const none = await call(`/og/u/${stranger}.png`);
    expect(new Uint8Array(await none.arrayBuffer())).toEqual(DEFAULT_PNG);
    expect(await env.DB.prepare("SELECT COUNT(*) n FROM share_cards").first("n")).toBe(0);
    const { address: round } = await seedRound();
    await seedTicket(round, stranger);
    const some = await call(`/og/u/${stranger}.png`);
    expect(new Uint8Array(await some.arrayBuffer())).not.toEqual(DEFAULT_PNG);
  });

  it("draws every kind of card as a valid PNG under the size cap", async () => {
    const calls = LEGS.map((label, i) => ({ label, yes: i % 2 === 0, hit: i !== 3 }));
    const models: CardModel[] = [
      {
        kind: "vault",
        roundId: "76",
        state: "open",
        pot: "1,250.00",
        tickets: 12,
        winners: null,
        calls: null,
        legs: LEGS,
      },
      {
        kind: "vault",
        roundId: "76",
        state: "settled",
        pot: "60.00",
        tickets: 12,
        winners: 2,
        calls,
        legs: LEGS,
      },
      {
        kind: "ticket",
        roundId: "76",
        outcome: "won",
        who: "@someone_with_a_long_name",
        calls,
        score: 5,
        payout: "30.00",
      },
      { kind: "profile", who: null, tickets: 40, vaults: 31, won: 2, firstTicketAt: null },
      { kind: "achievement", who: "@a", name: "First crack", description: "x".repeat(200) },
      { kind: "invite" },
      { kind: "default" },
    ];
    for (const m of models) {
      const png = encodePng(drawCard(m, "safecrack-staging.playsafecrack.workers.dev"));
      expect(png.length).toBeLessThan(CARD_MAX_BYTES);
      // The IDAT stream inflates to exactly h * (w + 1) bytes of scanlines.
      const dv = new DataView(png.buffer);
      let at = 8;
      const idat: Uint8Array[] = [];
      while (at < png.length) {
        const len = dv.getUint32(at);
        const type = String.fromCharCode(...png.subarray(at + 4, at + 8));
        if (type === "IDAT") idat.push(png.slice(at + 8, at + 8 + len));
        at += 12 + len;
      }
      const raw = await new Response(
        new Blob(idat as Uint8Array<ArrayBuffer>[])
          .stream()
          .pipeThrough(new DecompressionStream("deflate")),
      ).arrayBuffer();
      expect(raw.byteLength).toBe(630 * 1201);
    }
  });

  it("keeps at most the cap of stored cards, dropping the oldest", async () => {
    for (let i = 0; i < 5; i++) {
      await env.DB.prepare(
        "INSERT INTO share_cards (id, png, bytes, created_at) VALUES (?, ?, 1, ?)",
      )
        .bind(`c${i}`, Uint8Array.of(i), 100 + i)
        .run();
    }
    await pruneCards(env, 3);
    const { results } = await env.DB.prepare("SELECT id FROM share_cards ORDER BY id").all<{
      id: string;
    }>();
    expect(results.map((r) => r.id)).toEqual(["c2", "c3", "c4"]);
  });

  it("falls back to the static image when today's render budget is used up", async () => {
    const { roundId } = await seedRound();
    const ip = "10.250.0.1";
    for (let i = 0; i < RENDERS_PER_CARD_PER_HOUR; i++) {
      // Different content each time (ticket count), so each is a new render.
      await env.DB.prepare("UPDATE rounds SET tickets = ? WHERE round_id = ?")
        .bind(i + 10, roundId)
        .run();
      expect((await call(`/og/vault/${roundId}.png`, { ip })).headers.get("content-type")).toBe(
        "image/png",
      );
    }
    await env.DB.prepare("UPDATE rounds SET tickets = 99 WHERE round_id = ?").bind(roundId).run();
    const limited = await call(`/og/vault/${roundId}.png`, { ip });
    expect(new Uint8Array(await limited.arrayBuffer())).toEqual(DEFAULT_PNG);
  });
});

describe("share preview API", () => {
  it("returns the title and card for a share path", async () => {
    const { roundId } = await seedRound();
    const res = await call(
      `/api/v1/share/preview?path=${encodeURIComponent(`/play/vault/${roundId}`)}`,
    );
    const body = (await res.json()) as Json;
    expect(body.title).toContain(`#${roundId}`);
    expect(body.image).toContain(`/og/vault/${roundId}.png?v=`);
    expect((await call("/api/v1/share/preview?path=https://evil.test/")).status).toBe(400);
  });
});

describe("Solana Actions (Blinks)", () => {
  it("serves actions.json and CORS preflight with the spec headers", async () => {
    const res = await call("/actions.json");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(((await res.json()) as Json).rules[0]).toEqual({
      pathPattern: "/play/vault/*",
      apiPath: "/api/v1/actions/vault/*",
    });
    for (const path of ["/actions.json", "/api/v1/actions/vault/1"]) {
      const pre = await call(path, { method: "OPTIONS" });
      expect(pre.status).toBe(204);
      for (const [k, v] of Object.entries(ACTION_HEADERS)) expect(pre.headers.get(k)).toBe(v);
    }
  });

  it("GET shows the card and only links while buying is off", async () => {
    const { roundId } = await seedRound();
    const res = await call(`/api/v1/actions/vault/${roundId}`);
    expect(res.headers.get("x-action-version")).toBe("2.4");
    const body = (await res.json()) as Json;
    expect(body.type).toBe("action");
    expect(body.icon).toContain(`/og/vault/${roundId}.png`);
    expect(body.links.actions.map((a: Json) => a.type)).toEqual(["external-link"]);
    const on = (await (
      await call(`/api/v1/actions/vault/${roundId}`, { env: { FEATURE_BLINK_BUY: "on" } })
    ).json()) as Json;
    const form = on.links.actions.find((a: Json) => a.type === "transaction");
    expect(form.parameters).toHaveLength(5);
    expect(form.href).toBe(
      `/api/v1/actions/vault/${roundId}?l0={l0}&l1={l1}&l2={l2}&l3={l3}&l4={l4}`,
    );
  });

  it("POST with a bad account answers the spec's error shape", async () => {
    const { roundId } = await seedRound();
    for (const body of [{ account: "not-a-key" }, {}, "nonsense"]) {
      const res = await call(`/api/v1/actions/vault/${roundId}`, { body });
      expect(res.status).toBe(400);
      const json = (await res.json()) as Json;
      expect(typeof json.message).toBe("string");
      expect(json.error).toBeUndefined();
      expect(res.headers.get("access-control-allow-origin")).toBe("*");
    }
    const unknown = await call("/api/v1/actions/vault/999999", {
      body: { account: randomAddress() },
    });
    expect(unknown.status).toBe(404);
  });

  it("POST links to the app, and refuses to sell while buying is off", async () => {
    const { roundId } = await seedRound();
    const go = (await (
      await call(`/api/v1/actions/vault/${roundId}?go=app`, { body: { account: randomAddress() } })
    ).json()) as Json;
    expect(go).toEqual({
      type: "external-link",
      externalLink: `https://safecrack.test/play/vault/${roundId}`,
    });
    const buy = await call(`/api/v1/actions/vault/${roundId}?l0=1&l1=0&l2=1&l3=0&l4=1`, {
      body: { account: randomAddress() },
    });
    expect(buy.status).toBe(403);
    expect(((await buy.json()) as Json).message).toBeTruthy();
  });

  it("POST links a tailed ticket to the app with the tail the app reads, unless its owner hid the wallet", async () => {
    const { roundId, address: round } = await seedRound();
    const open = randomAddress();
    const hidden = randomAddress();
    await withProfiles([[hidden, null, "hidden", "public"]]);
    const link = async (ticket: string) =>
      (
        (await (
          await call(`/api/v1/actions/vault/${roundId}?go=app&t=${ticket}`, {
            body: { account: randomAddress() },
          })
        ).json()) as Json
      ).externalLink as string;
    const a = await seedTicket(round, open, { picks: 21 });
    expect(await link(a)).toBe(
      `https://safecrack.test/play/vault/${roundId}?t=${a}&tail=${open}-21`,
    );
    const b = await seedTicket(round, hidden, { picks: 9 });
    const hiddenLink = await link(b);
    expect(hiddenLink).toBe(`https://safecrack.test/play/vault/${roundId}?t=${b}`);
    expect(hiddenLink).not.toContain(hidden);
  });

  it("POST with buying on returns a relayer-signed ticket for that account only", async () => {
    const { roundId } = await seedRound();
    const owner = await newWallet();
    const amount = new Uint8Array(165);
    new DataView(amount.buffer).setBigUint64(64, 50_000_000n, true);
    mockRpc({
      getLatestBlockhash: () => ({
        ...ctxSlot,
        value: {
          blockhash: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
          lastValidBlockHeight: 1000,
        },
      }),
      getAccountInfo: () => ({ ...ctxSlot, value: account(amount) }),
      getBalance: () => ({ ...ctxSlot, value: 1_000_000_000 }),
    });
    const res = await call(`/api/v1/actions/vault/${roundId}?l0=1&l1=0&l2=1&l3=0&l4=1`, {
      body: { account: owner.address },
      env: { FEATURE_BLINK_BUY: "on" },
    });
    const body = (await res.json()) as Json;
    expect(JSON.stringify(body)).not.toContain("DEBUGNEVER");
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(body.type).toBe("transaction");
    const tx = getTransactionDecoder().decode(getBase64Encoder().encode(body.transaction));
    const hot = await getHotKey(env);
    expect(tx.signatures[hot.address]).not.toBeNull();
    expect(tx.signatures[owner.address]).toBeNull();
    const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
    expect(msg.staticAccounts[0]).toBe(hot.address);
    // The buy counted against the Blink's own budget and wallet limit, not the game's relays.
    await expect(spendBudget(env, "blink", 1)).rejects.toThrow();
    await expect(spendBudget(env, "relay", 1)).resolves.toBeUndefined();
    await expect(rateLimit(env, `relay:${owner.address}`, 1, 60)).resolves.toMatchObject({
      ok: true,
    });
    // Not enough play-USDC: refused before anything is signed.
    new DataView(amount.buffer).setBigUint64(64, 1n, true);
    const poor = await call(`/api/v1/actions/vault/${roundId}?l0=1&l1=0&l2=1&l3=0&l4=1`, {
      body: { account: (await newWallet()).address },
      env: { FEATURE_BLINK_BUY: "on" },
    });
    expect(poor.status).toBe(400);
  });

  it("answers a thrown rate limit or budget stop in the Actions shape, with CORS", async () => {
    const { roundId } = await seedRound();
    const path = `/api/v1/actions/vault/${roundId}?l0=1&l1=0&l2=1&l3=0&l4=1`;
    const on = { FEATURE_BLINK_BUY: "on" };
    // This address's minute is used up: 429 from rateLimit(), thrown from inside the handler.
    const ip = "10.251.0.1";
    for (let i = 0; i < 10; i++) await rateLimit(env, `action:ip:${ip}`, 10, 60);
    const limited = await call(path, { body: { account: randomAddress() }, env: on, ip });
    expect(limited.status).toBe(429);
    expect(limited.headers.get("access-control-allow-origin")).toBe("*");
    expect(limited.headers.get("x-action-version")).toBe("2.4");
    const body = (await limited.json()) as Json;
    expect(body.message).toBe("Slow down a little");
    expect(body.error).toBeUndefined();
    expect(limited.headers.get("retry-after")).toBeTruthy();
  });

  it("answers 503 in the Actions shape when the relayer is low on SOL", async () => {
    const { roundId } = await seedRound();
    const amount = new Uint8Array(165);
    new DataView(amount.buffer).setBigUint64(64, 50_000_000n, true);
    resetBudgetCache();
    mockRpc({
      getAccountInfo: () => ({ ...ctxSlot, value: account(amount) }),
      getBalance: () => ({ ...ctxSlot, value: 1 }),
    });
    const res = await call(`/api/v1/actions/vault/${roundId}?l0=1&l1=0&l2=1&l3=0&l4=1`, {
      body: { account: (await newWallet()).address },
      env: { FEATURE_BLINK_BUY: "on" },
    });
    expect(res.status).toBe(503);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    const body = (await res.json()) as Json;
    expect(body.message).toMatch(/devnet SOL/);
    expect(body.error).toBeUndefined();
    resetBudgetCache();
  });

  it("charges the daily Blink count once per account and vault, not per request", async () => {
    const { roundId } = await seedRound();
    const owner = await newWallet();
    const amount = new Uint8Array(165);
    new DataView(amount.buffer).setBigUint64(64, 50_000_000n, true);
    resetBudgetCache();
    mockRpc({
      getLatestBlockhash: () => ({
        ...ctxSlot,
        value: {
          blockhash: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
          lastValidBlockHeight: 1000,
        },
      }),
      getAccountInfo: () => ({ ...ctxSlot, value: account(amount) }),
      getBalance: () => ({ ...ctxSlot, value: 1_000_000_000 }),
    });
    const before = (await rateLimit(env, "budget:blink", 1_000_000, 86_400)).remaining;
    for (const picks of ["l0=1&l1=0&l2=1&l3=0&l4=1", "l0=0&l1=0&l2=1&l3=0&l4=1"]) {
      const res = await call(`/api/v1/actions/vault/${roundId}?${picks}`, {
        body: { account: owner.address },
        env: { FEATURE_BLINK_BUY: "on" },
      });
      expect(res.status).toBe(200);
    }
    // Two tickets built, one charged (the probes take one hit each).
    const after = (await rateLimit(env, "budget:blink", 1_000_000, 86_400)).remaining;
    expect(before - after).toBe(2);
  });

  it("gives the daily Blink count back for a ticket never signed, keeps it for one that landed", async () => {
    const buyer = await newWallet();
    const ghost = await newWallet();
    const { address: round } = await seedRound();
    const old = Math.floor(Date.now() / 1000) - RESERVATION_SETTLE_SECS - 5;
    const fresh = Math.floor(Date.now() / 1000);
    const reserve = (account: string, at: number) =>
      env.DB.prepare("INSERT INTO blink_reservations (round, account, created_at) VALUES (?, ?, ?)")
        .bind(round, account, at)
        .run();
    // Three charged: one landed, one never signed, one too fresh to judge.
    await reserve(buyer.address, old);
    await reserve(ghost.address, old);
    const waiting = randomAddress();
    await reserve(waiting, fresh);
    await seedTicket(round, buyer.address);
    for (let i = 0; i < 3; i++) await rateLimit(env, "budget:blink", 1_000_000, 86_400);
    const left = async () => (await rateLimit(env, "budget:blink", 1_000_000, 86_400)).remaining;
    const before = await left();
    expect(await sweepBlinkReservations(env)).toBe(1);
    const after = await left();
    // One refund, minus the probe's own hit.
    expect(after - before).toBe(0);
    const rows = await env.DB.prepare("SELECT account FROM blink_reservations WHERE round = ?")
      .bind(round)
      .all<{ account: string }>();
    expect(rows.results.map((r) => r.account)).toEqual([waiting]);
    // A repeat run has nothing left to settle, so nothing is refunded twice.
    expect(await sweepBlinkReservations(env)).toBe(0);
  });

  it("frees the reservation when the daily budget refuses it", async () => {
    const { roundId, address: round } = await seedRound();
    const owner = await newWallet();
    const amount = new Uint8Array(165);
    new DataView(amount.buffer).setBigUint64(64, 50_000_000n, true);
    resetBudgetCache();
    mockRpc({
      getAccountInfo: () => ({ ...ctxSlot, value: account(amount) }),
      getBalance: () => ({ ...ctxSlot, value: 1 }),
    });
    const res = await call(`/api/v1/actions/vault/${roundId}?l0=1&l1=0&l2=1&l3=0&l4=1`, {
      body: { account: owner.address },
      env: { FEATURE_BLINK_BUY: "on" },
    });
    expect(res.status).toBe(503);
    const row = await env.DB.prepare("SELECT 1 AS n FROM blink_reservations WHERE round = ?")
      .bind(round)
      .first();
    expect(row).toBeNull();
    resetBudgetCache();
  });

  it("refuses a tampered transaction with the relay checks", async () => {
    const hot = await getHotKey(env);
    const { roundId } = await seedRound();
    const owner = await newWallet();
    mockRpc({
      getLatestBlockhash: () => ({
        ...ctxSlot,
        value: {
          blockhash: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
          lastValidBlockHeight: 1000,
        },
      }),
    });
    const good = await prepareTicketTx({ owner: owner.address, roundId, picks: 3 }, hot.address, {
      blockhash: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG" as never,
      lastValidBlockHeight: 1000n,
    });
    expect(() => assertSafeActionTx(good, hot.address, owner.address)).not.toThrow();
    // Asked for by someone else.
    expect(() => assertSafeActionTx(good, hot.address, randomAddress())).toThrow(/owner/);
    // Fee payer swapped for another key. Wire: [n sigs][n x 64][3 header][n keys][keys...].
    const swapped = Uint8Array.from(getBase64Encoder().encode(good));
    const firstKey = 1 + 64 * (swapped[0] as number) + 3 + 1;
    swapped.set(getAddressEncoder().encode(address(randomAddress())), firstKey);
    expect(() => assertSafeActionTx(b64(swapped), hot.address, owner.address)).toThrow(/fee payer/);
    expect(() => assertSafeActionTx("bm90IGEgdHg=", hot.address, owner.address)).toThrow();
  });
});

// Last in this file: it uses up the shared per-minute cap for a minute.
describe("Blink global cap", () => {
  it("caps all Blink buys together before any RPC call", async () => {
    const { roundId } = await seedRound();
    for (let i = 0; i < ACTION_POSTS_PER_MINUTE_ALL + 1; i++) {
      await rateLimit(env, "blink:all", ACTION_POSTS_PER_MINUTE_ALL, 60).catch(() => undefined);
    }
    // No RPC mock: reaching the RPC would fail this test.
    const res = await call(`/api/v1/actions/vault/${roundId}?l0=1&l1=0&l2=1&l3=0&l4=1`, {
      body: { account: randomAddress() },
      env: { FEATURE_BLINK_BUY: "on" },
    });
    expect(res.status).toBe(429);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    const body = (await res.json()) as Json;
    expect(body.message).toMatch(/Too many tickets/);
  });
});
