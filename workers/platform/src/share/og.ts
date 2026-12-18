// Owned by workstream: sharing-growth. Root-level share handling, outside /api/v1:
//   GET /og/<card id>.png      branded card, rendered once per content and stored in D1
//   GET /play/{vault,u,t,c,r}/* the app shell with Open Graph tags for that page (HTMLRewriter)
//   GET /actions.json          Solana Actions rules (src/share/actions.ts)
// Everything here is off unless FEATURE_SHARE=on (and /play/r/* cookies need FEATURE_REFERRALS=on).
// Links are built from the request's origin, never a hard-coded host.
import { normalizeReferralCode, REFERRAL_COOKIE, REFERRAL_TTL_SECS } from "@safecrack/shared";
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { log } from "../lib/log";
import { localLimit, rateLimit, spendBudget } from "../lib/rate-limit";
import { actionPreflight, actionsJson } from "./actions";
import { CARD_H, CARD_W, type CardModel, cardHash, drawCard } from "./cards";
import { encodePng } from "./png";
import { metaForPath, modelFor, playerPreviewPath } from "./targets";

export const shareOn = (env: Pick<Env, "FEATURE_SHARE">) => env.FEATURE_SHARE === "on";
export const referralsOn = (env: Pick<Env, "FEATURE_REFERRALS">) => env.FEATURE_REFERRALS === "on";

/** Stored cards kept; older ones are deleted (2,000 x ~50 KB = ~100 MB of D1's 5 GB). */
export const CARD_CAP = 2_000;
/** A card bigger than this isn't stored (they measure 33-50 KB). */
export const CARD_MAX_BYTES = 60 * 1024;
/** New renders per IP per minute, and for everyone per day (each costs ~5-8 ms CPU and a write). The day cap is per kind of card, so
 * tickets can't use up the vault cards' share.. */
export const RENDERS_PER_IP_PER_MINUTE = 20;
export const RENDERS_PER_DAY = 1_000;
/** One IP's new renders a day, and one card's renders an hour (a card is stored, so repeats are waste). */
export const RENDERS_PER_IP_PER_DAY = 200;
export const RENDERS_PER_CARD_PER_HOUR = 4;
/** Static fallback image (app/public/og.png). */
export const DEFAULT_IMAGE = "/og.png";

const IMMUTABLE = "public, max-age=31536000, immutable";
const SHORT = "public, max-age=300";
const PRIVATE = "private, no-store";
const ip = (req: Request) => req.headers.get("cf-connecting-ip") ?? "local";

export interface CardRef {
  cardId: string;
  hash: string;
  /** Absolute URL for og:image and Blink icons. */
  url: string;
}

export async function cardRef(origin: string, cardId: string, model: CardModel): Promise<CardRef> {
  const hash = await cardHash(model, new URL(origin).host);
  return { cardId, hash, url: `${origin}/og/${cardId}.png?v=${hash}` };
}

/** Root-level routes this module answers, or null to let the Worker carry on as before. */
export function shareRoute(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> | null {
  const url = new URL(request.url);
  const p = url.pathname;
  if (p === "/actions.json" && request.method === "OPTIONS") {
    return shareOn(env) ? Promise.resolve(actionPreflight()) : null;
  }
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  if (p === "/actions.json") return shareOn(env) ? Promise.resolve(actionsJson()) : null;
  if (p.startsWith("/og/") && p.endsWith(".png")) {
    return shareOn(env) ? serveCard(request, env, ctx, url) : null;
  }
  if (/^\/play\/(vault|u|t|c|r)\/[^/]+\/?$/.test(p) && (shareOn(env) || referralsOn(env))) {
    return sharePage(request, env, url);
  }
  return null;
}

async function staticDefault(env: Env, url: URL, cacheControl = SHORT): Promise<Response> {
  const res = await env.ASSETS.fetch(new Request(new URL(DEFAULT_IMAGE, url)));
  const out = new Response(res.body, res);
  out.headers.set("cache-control", cacheControl);
  return out;
}

const blobBytes = (v: unknown): Uint8Array =>
  v instanceof Uint8Array ? v : new Uint8Array(v as ArrayBuffer | number[]);

async function serveCard(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  url: URL,
): Promise<Response> {
  try {
    localLimit(`og:ip:${ip(request)}`, 120, 60);
  } catch {
    return new Response("Slow down a little", { status: 429, headers: { "retry-after": "60" } });
  }
  const cardId = url.pathname.slice("/og/".length, -".png".length);
  const playerCard = cardId.startsWith("u/") || cardId.startsWith("ticket/");
  const model = await modelFor(env, cardId);
  if (!model) return staticDefault(env, url, playerCard ? PRIVATE : SHORT);
  const { hash } = await cardRef(url.origin, cardId, model);
  const etag = `"${hash}"`;
  const headers: Record<string, string> = {
    "content-type": "image/png",
    etag,
    // Player cards must always be rechecked against current privacy settings.
    "cache-control": playerCard ? PRIVATE : url.searchParams.get("v") === hash ? IMMUTABLE : SHORT,
    "x-content-type-options": "nosniff",
  };
  if (request.headers.get("if-none-match") === etag)
    return new Response(null, { status: 304, headers });
  const key = `${cardId}:${hash}`;
  const row = await env.DB.prepare("SELECT png FROM share_cards WHERE id = ?")
    .bind(key)
    .first<{ png: unknown }>();
  if (row) return new Response(request.method === "HEAD" ? null : blobBytes(row.png), { headers });

  try {
    await rateLimit(env, `og:render:${ip(request)}`, RENDERS_PER_IP_PER_MINUTE, 60);
    await rateLimit(env, `og:render:day:${ip(request)}`, RENDERS_PER_IP_PER_DAY, 86_400);
    await rateLimit(env, `og:render:card:${cardId}`, RENDERS_PER_CARD_PER_HOUR, 3600);
    await spendBudget(env, `card_render:${cardId.split("/")[0]}`, RENDERS_PER_DAY);
  } catch (err) {
    if (err instanceof ApiException) return staticDefault(env, url, playerCard ? PRIVATE : SHORT);
    throw err;
  }
  const png = encodePng(drawCard(model, url.host));
  if (png.length <= CARD_MAX_BYTES) {
    ctx.waitUntil(storeCard(env, key, png));
  } else {
    log("warn", "share card too big to store", { cardId, bytes: png.length });
  }
  return new Response(request.method === "HEAD" ? null : png, { headers });
}

async function storeCard(env: Env, key: string, png: Uint8Array): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare(
    "INSERT INTO share_cards (id, png, bytes, created_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING",
  )
    .bind(key, png, png.length, now)
    .run();
  // Trim now and then rather than counting on every insert (one write instead of a scan).
  if (Math.random() < 0.02) await pruneCards(env);
}

/** Delete the oldest stored cards beyond CARD_CAP. */
export async function pruneCards(env: Pick<Env, "DB">, cap = CARD_CAP): Promise<void> {
  await env.DB.prepare(
    `DELETE FROM share_cards WHERE id IN (
       SELECT id FROM share_cards ORDER BY created_at DESC, id DESC LIMIT -1 OFFSET ?)`,
  )
    .bind(cap)
    .run();
}

/** Escape for an HTML attribute value (HTMLRewriter's append with html: true writes it raw). */
export const escapeAttr = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/'/g, "&#39;");

export function metaTags(t: {
  title: string;
  description: string;
  image: string;
  url: string;
  width?: number;
  height?: number;
}): string {
  const tags: [string, string, string][] = [
    ["property", "og:type", "website"],
    ["property", "og:site_name", "Safecrack"],
    ["property", "og:title", t.title],
    ["property", "og:description", t.description],
    ["property", "og:url", t.url],
    ["property", "og:image", t.image],
    ["name", "twitter:card", "summary_large_image"],
    ["name", "twitter:title", t.title],
    ["name", "twitter:description", t.description],
    ["name", "twitter:image", t.image],
    ["name", "description", t.description],
  ];
  if (t.width && t.height) {
    tags.push(
      ["property", "og:image:width", String(t.width)],
      ["property", "og:image:height", String(t.height)],
    );
  }
  return [
    `<title>${escapeAttr(t.title)}</title>`,
    ...tags.map(([attr, name, value]) => `<meta ${attr}="${name}" content="${escapeAttr(value)}">`),
  ].join("");
}

function readCookie(header: string | null, name: string): string | null {
  for (const part of (header ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=") || null;
  }
  return null;
}

async function sharePage(request: Request, env: Env, url: URL): Promise<Response> {
  // A plain request: the caller's If-None-Match must not get a 304 for a shell whose tags differ.
  const shell = await env.ASSETS.fetch(new Request(new URL("/play/", url)));
  const extra = new Headers();
  let rewrite: HTMLRewriter | null = null;

  if (shareOn(env)) {
    const meta = await metaForPath(env, url.pathname, url.searchParams).catch((err) => {
      log("warn", "share meta failed", { err: String(err) });
      return null;
    });
    if (meta) {
      const card =
        meta.cardId && meta.model ? await cardRef(url.origin, meta.cardId, meta.model) : null;
      const tags = metaTags({
        title: meta.title,
        description: meta.description,
        url: url.toString(),
        image: card ? card.url : new URL(DEFAULT_IMAGE, url).toString(),
        width: card ? CARD_W : undefined,
        height: card ? CARD_H : undefined,
      });
      const drop = {
        element: (el: Element) => {
          el.remove();
        },
      };
      rewrite = new HTMLRewriter()
        .on("head > title", drop)
        .on('meta[name="description"]', drop)
        .on('meta[property^="og:"]', drop)
        .on('meta[name^="twitter:"]', drop)
        .on("head", {
          element: (el) => {
            el.append(tags, { html: true });
          },
        });
    }
  }

  // /play/r/<code>: first touch wins, so an existing cookie is never replaced.
  const ref = url.pathname.match(/^\/play\/r\/([^/]+)\/?$/);
  if (ref && referralsOn(env) && !readCookie(request.headers.get("cookie"), REFERRAL_COOKIE)) {
    const code = normalizeReferralCode(ref[1]);
    const known =
      code &&
      (await env.DB.prepare("SELECT 1 AS ok FROM referral_codes WHERE code = ?")
        .bind(code)
        .first());
    if (code && known) {
      extra.append(
        "set-cookie",
        `${REFERRAL_COOKIE}=${code}; Max-Age=${REFERRAL_TTL_SECS}; Path=/; Secure; SameSite=Lax`,
      );
    }
  }

  const res = new Response(shell.body, shell);
  for (const [k, v] of extra) res.headers.append(k, v);
  if (extra.has("set-cookie")) res.headers.set("cache-control", "private, no-store");
  if (rewrite) {
    // Tags differ per page and change as vaults fill: let caches keep it only briefly.
    if (!extra.has("set-cookie")) {
      res.headers.set(
        "cache-control",
        playerPreviewPath(url.pathname, url.searchParams) ? PRIVATE : "public, max-age=60",
      );
    }
    res.headers.delete("etag");
    return rewrite.transform(res);
  }
  return res;
}
