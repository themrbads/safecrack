// Authorization matrix: every route the Worker serves is called without a session. Anything that
// doesn't answer 401 or 403 must be listed in PUBLIC with the reason it is open; an unlisted
// route fails this test, and so does a stale entry. Then a signed-in player who is not an admin
// walks every admin and internal route, and the IDOR checks try another player's things.
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { api } from "../helpers";
import { call, cid, post as makePost, player as discussionsPlayer } from "../discussions-helpers";
import { hashToken } from "../../src/auth/session";
import { player } from "../safety-helpers";
import { callWith } from "./helpers";
import { concrete, inventory, WRITES } from "./route-inventory";

const ALL_ON = Object.fromEntries(
  [
    "FEATURE_ABUSE_RULES",
    "FEATURE_ADMIN_FRESH_SIGNIN",
    "FEATURE_AGE_GATE",
    "FEATURE_AI",
    "FEATURE_AI_COMMUNITY",
    "FEATURE_AI_MARKET",
    "FEATURE_ANALYTICS",
    "FEATURE_BLINK_BUY",
    "FEATURE_BOTS",
    "FEATURE_CHAT",
    "FEATURE_CHAT_DMS",
    "FEATURE_CHAT_GROUPS",
    "FEATURE_COMMUNITIES",
    "FEATURE_COMMUNITY_CHALLENGES",
    "FEATURE_CREDENTIALS",
    "FEATURE_DEVELOPER_PORTAL",
    "FEATURE_DISCUSSIONS",
    "FEATURE_DISCUSSION_IMAGES",
    "FEATURE_EMBED",
    "FEATURE_ERROR_REPORTING",
    "FEATURE_HEAD_TO_HEAD",
    "FEATURE_INSIGHTS",
    "FEATURE_LEADERBOARDS",
    "FEATURE_MODES",
    "FEATURE_NOTIFICATIONS",
    "FEATURE_ORACLE_PANEL",
    "FEATURE_PARTNERS",
    "FEATURE_PLAY_LIMITS",
    "FEATURE_PROFILES",
    "FEATURE_PROGRESSION",
    "FEATURE_PUBLIC_API",
    "FEATURE_PUSH",
    "FEATURE_REFERRALS",
    "FEATURE_SHARE",
    "FEATURE_SOCIAL_GRAPH",
    "FEATURE_SOLANA_PAY",
    "FEATURE_SPECTATOR",
    "FEATURE_STATUS",
    "FEATURE_TEAMS",
    "FEATURE_TOURNAMENTS",
    "FEATURE_WEBHOOKS",
  ].map((k) => [k, "on"]),
);

/**
 * Routes that answer someone with no session, and why that is fine. Reads of public game and
 * chain data, sign-in itself, the cookie-free game endpoints (they check the owner's wallet
 * signature on the transaction instead of a cookie), and secret-checked internal endpoints.
 */
const PUBLIC: Record<string, string> = {
  "GET /bots/status":
    "module is off by default and answers 404 until its flag is on; sign-in or its own secret is checked when on",
  "GET /credentials/:file\\.(json|svg)}":
    "public credential file by id (flag off: 404); no private data",
  "GET /embed/vault": "the widget frame page: public by design, own locked-down policy (ADR 0029)",
  "GET /oracle/history":
    "module is off by default and answers 404 until its flag is on; sign-in or its own secret is checked when on",
  "GET /oracle/status":
    "module is off by default and answers 404 until its flag is on; sign-in or its own secret is checked when on",
  "GET /public/health": "public API status (API-key platform)",
  "GET /public/openapi.json": "public API schema",
  "GET /tournaments": "public list of tournaments",
  "GET /tournaments/:id": "public tournament page (404 when missing)",
  "GET /tournaments/:id/prizes": "public prizes",
  "GET /tournaments/:id/standings": "public standings (profile cards respect privacy)",
  "POST /bots/discord": "bot webhook: signature checked in the handler (404 while off)",
  "POST /bots/telegram": "bot webhook: secret checked in the handler (404 while off)",
  "GET /achievements": "public read of chain-derived or published content; nothing private",
  "GET /chat/rooms":
    "room reads: public rooms only, hidden rooms answer 404 (privacy rules in chat module)",
  "GET /chat/rooms/:roomId":
    "room reads: public rooms only, hidden rooms answer 404 (privacy rules in chat module)",
  "GET /chat/rooms/:roomId/history":
    "room reads: public rooms only, hidden rooms answer 404 (privacy rules in chat module)",
  "GET /chat/rooms/:roomId/ws":
    "room reads: public rooms only, hidden rooms answer 404 (privacy rules in chat module)",
  "GET /communities/:slug": "public read of chain-derived or published content; nothing private",
  "GET /communities/:slug/announcements":
    "public read of chain-derived or published content; nothing private",
  "GET /communities/:slug/events":
    "public read of chain-derived or published content; nothing private",
  "GET /communities/:slug/members":
    "public read of chain-derived or published content; nothing private",
  "GET /discover/communities":
    "public profile data through getProfileCards (hidden wallets never shown)",
  "GET /discover/players":
    "public profile data through getProfileCards (hidden wallets never shown)",
  "GET /exports/:file": "public read of chain-derived or published content; nothing private",
  "GET /exports/me/:file": "public read of chain-derived or published content; nothing private",
  "GET /exports/schema": "public status or schema, no player data",
  "GET /feed/public": "public read of chain-derived or published content; nothing private",
  "GET /game/calls/config":
    "public config: the relayer address for call-market trades (404 while the flag is off)",
  "GET /game/config":
    "cookie-free game endpoint: checks the owner wallet signature on the transaction (or is public config/state)",
  "GET /game/state":
    "cookie-free game endpoint: checks the owner wallet signature on the transaction (or is public config/state)",
  "GET /health": "public status or schema, no player data",
  "GET /indexer/status": "public status or schema, no player data",
  "GET /insights/crowd": "public read of chain-derived or published content; nothing private",
  "GET /leaderboards/:scope/:period":
    "public read of chain-derived or published content; nothing private",
  "GET /media/:id": "public read of chain-derived or published content; nothing private",
  "GET /media/config": "public status or schema, no player data",
  "GET /modes": "public read of chain-derived or published content; nothing private",
  "GET /modes/:id": "public read of chain-derived or published content; nothing private",
  "GET /modes/status": "public status or schema, no player data",
  "GET /openapi.json": "public status or schema, no player data",
  "GET /players/:handle/followers":
    "public profile data through getProfileCards (hidden wallets never shown)",
  "GET /players/:handle/following":
    "public profile data through getProfileCards (hidden wallets never shown)",
  "GET /players/:handle/social":
    "public profile data through getProfileCards (hidden wallets never shown)",
  "GET /players/:wallet/summary":
    "public profile data through getProfileCards (hidden wallets never shown)",
  "GET /players/:wallet/tickets":
    "public profile data through getProfileCards (hidden wallets never shown)",
  "GET /posts": "public read of chain-derived or published content; nothing private",
  "GET /posts/:id": "public read of chain-derived or published content; nothing private",
  "GET /posts/:id/replies": "public read of chain-derived or published content; nothing private",
  "GET /posts/:id/thread": "public read of chain-derived or published content; nothing private",
  "GET /profiles/:handle":
    "public profile data through getProfileCards (hidden wallets never shown)",
  "GET /profiles/:handle/history":
    "public profile data through getProfileCards (hidden wallets never shown)",
  "GET /profiles/:handle/stats":
    "public profile data through getProfileCards (hidden wallets never shown)",
  "GET /profiles/:handle/stats/series":
    "public profile data through getProfileCards (hidden wallets never shown)",
  "GET /profiles/by-wallet/:wallet":
    "public profile data through getProfileCards (hidden wallets never shown)",
  "GET /profiles/by-wallet/:wallet/history":
    "public profile data through getProfileCards (hidden wallets never shown)",
  "GET /profiles/by-wallet/:wallet/stats":
    "public profile data through getProfileCards (hidden wallets never shown)",
  "GET /profiles/by-wallet/:wallet/stats/series":
    "public profile data through getProfileCards (hidden wallets never shown)",
  "GET /profiles/cards": "public profile data through getProfileCards (hidden wallets never shown)",
  "GET /progress/:wallet":
    "public profile data through getProfileCards (hidden wallets never shown)",
  "GET /quests": "public read of chain-derived or published content; nothing private",
  "GET /rounds": "public read of chain-derived or published content; nothing private",
  "GET /rounds/:id": "public read of chain-derived or published content; nothing private",
  "GET /search/posts": "public read of chain-derived or published content; nothing private",
  "GET /security/config": "public status or schema, no player data",
  "GET /vaults": "public read of chain-derived or published content; nothing private",
  "GET /vaults/:id": "public read of chain-derived or published content; nothing private",
  "GET /vaults/:pool/demo": "public read of chain-derived or published content; nothing private",
  "GET /vaults/:pool/live": "public read of chain-derived or published content; nothing private",
  "GET /vaults/:pool/snapshot":
    "public read of chain-derived or published content; nothing private",
  "POST /auth/logout": "sign-in itself (logout only clears the caller's own cookie)",
  "POST /auth/nonce": "sign-in itself (logout only clears the caller's own cookie)",
  "POST /auth/verify": "sign-in itself (logout only clears the caller's own cookie)",
  "POST /csp-report": "browser beacon: counts per directive, capped per isolate and per day",
  "POST /game/calls/relay":
    "cookie-free game endpoint: checks the player's wallet signature and that the transaction is only a pm-AMM call trade",
  "POST /game/faucet":
    "cookie-free game endpoint: checks the owner wallet signature on the transaction (or is public config/state)",
  "POST /game/feedback":
    "cookie-free game endpoint: checks the owner wallet signature on the transaction (or is public config/state)",
  "POST /game/prepare":
    "cookie-free game endpoint: checks the owner wallet signature on the transaction (or is public config/state)",
  "POST /game/relay":
    "cookie-free game endpoint: checks the owner wallet signature on the transaction (or is public config/state)",
  "POST /vaults/:pool/event": "bearer-token publish endpoint (404 while the token is unset)",
  "GET /actions/vault/:roundId":
    "Solana Action (Blink): public by design; POST only returns an unsigned transaction the wallet signs",
  "GET /admin/analytics/ai":
    "admin analytics: answers a plain 404 to anyone who is not a signed-in admin (hides that it exists)",
  "GET /admin/analytics/crowd":
    "admin analytics: answers a plain 404 to anyone who is not a signed-in admin (hides that it exists)",
  "GET /admin/analytics/engagement":
    "admin analytics: answers a plain 404 to anyone who is not a signed-in admin (hides that it exists)",
  "GET /admin/analytics/funnel":
    "admin analytics: answers a plain 404 to anyone who is not a signed-in admin (hides that it exists)",
  "GET /admin/analytics/players":
    "admin analytics: answers a plain 404 to anyone who is not a signed-in admin (hides that it exists)",
  "GET /admin/analytics/retention":
    "admin analytics: answers a plain 404 to anyone who is not a signed-in admin (hides that it exists)",
  "GET /admin/moderation/ai-notes":
    "404 unless the AI classifier is on; then a session and moderator role are required",
  "GET /assistant/status":
    "assistant: visitors may ask a few questions a day (quota by visitor key); own stats need a session",
  "GET /challenges/:id": "public challenge pages, records and leaderboard; writes need a session",
  "GET /challenges/leaderboard":
    "public challenge pages, records and leaderboard; writes need a session",
  "GET /challenges/options":
    "public challenge pages, records and leaderboard; writes need a session",
  "GET /challenges/record/:handle":
    "public challenge pages, records and leaderboard; writes need a session",
  "GET /challenges/vs/:a/:b":
    "public challenge pages, records and leaderboard; writes need a session",
  "GET /communities/:slug/digest":
    "public read of chain-derived or published content; nothing private",
  "GET /community-challenges":
    "public challenge pages, records and leaderboard; writes need a session",
  "GET /community-challenges/:id":
    "public challenge pages, records and leaderboard; writes need a session",
  "GET /community-challenges/presets":
    "public challenge pages, records and leaderboard; writes need a session",
  "GET /digest/trending": "public AI market brief and trending digest (cached, no player data)",
  "GET /health/deep": "public status: component health, no player data",
  "GET /market/brief": "public AI market brief and trending digest (cached, no player data)",
  "GET /p/:slug":
    "partner public page, logo and outbound link (only the partner's own listed links)",
  "GET /p/:slug/follow":
    "partner public page, logo and outbound link (only the partner's own listed links)",
  "GET /p/:slug/go":
    "partner public page, logo and outbound link (only the partner's own listed links)",
  "GET /p/:slug/logo":
    "partner public page, logo and outbound link (only the partner's own listed links)",
  "GET /public/communities":
    "public API: anonymous reads by design (lower limits than a key), public data only",
  "GET /public/communities/:slug":
    "public API: anonymous reads by design (lower limits than a key), public data only",
  "GET /public/datasets/:file":
    "public API: anonymous reads by design (lower limits than a key), public data only",
  "GET /public/leaderboards/:board":
    "public API: anonymous reads by design (lower limits than a key), public data only",
  "GET /public/profiles/:handle":
    "public API: anonymous reads by design (lower limits than a key), public data only",
  "GET /public/profiles/:handle/stats":
    "public API: anonymous reads by design (lower limits than a key), public data only",
  "GET /public/rounds/:roundId/verify":
    "public API: anonymous reads by design (lower limits than a key), public data only",
  "GET /public/tournaments":
    "public API: anonymous reads by design (lower limits than a key), public data only",
  "GET /public/tournaments/:id":
    "public API: anonymous reads by design (lower limits than a key), public data only",
  "GET /public/vaults":
    "public API: anonymous reads by design (lower limits than a key), public data only",
  "GET /public/vaults/:roundId":
    "public API: anonymous reads by design (lower limits than a key), public data only",
  "GET /public/vaults/:roundId/crowd":
    "public API: anonymous reads by design (lower limits than a key), public data only",
  "GET /public/vaults/:roundId/result":
    "public API: anonymous reads by design (lower limits than a key), public data only",
  "GET /referrals/code/:code": "checks a referral code exists; no player data",
  "GET /share/preview": "share card preview for link unfurls; public data only",
  "GET /spectate/:target": "spectator view of public play; hidden wallets answer 404",
  "GET /status": "public status: component health, no player data",
  "GET /teams": "public team pages, matches and leaderboard; writes need a session",
  "GET /teams/:slug": "public team pages, matches and leaderboard; writes need a session",
  "GET /teams/:slug/matches": "public team pages, matches and leaderboard; writes need a session",
  "GET /teams/:slug/matches/:id":
    "public team pages, matches and leaderboard; writes need a session",
  "GET /teams/leaderboard": "public team pages, matches and leaderboard; writes need a session",
  "POST /actions/vault/:roundId":
    "Solana Action (Blink): public by design; POST only returns an unsigned transaction the wallet signs",
  "POST /admin/analytics/eval-runs":
    "admin analytics: answers a plain 404 to anyone who is not a signed-in admin (hides that it exists)",
  "POST /admin/analytics/rebuild":
    "admin analytics: answers a plain 404 to anyone who is not a signed-in admin (hides that it exists)",
  "POST /admin/moderation/ai-feedback":
    "404 unless the AI classifier is on; then a session and moderator role are required",
  "POST /assistant/ask":
    "assistant: visitors may ask a few questions a day (quota by visitor key); own stats need a session",
};

/** Admin-area routes a non-admin may open: they only say whether the caller is a moderator. */
const ADMIN_AREA_OPEN = new Set(["GET /admin/moderation/me"]);

describe("authorization matrix (no session)", () => {
  it("every route answers 401/403 unless it is listed as public", async () => {
    const open: string[] = [];
    const seen: Record<string, number> = {};
    let i = 0;
    for (const r of inventory()) {
      // A fresh address per call, so the per-address limiter never hides a route's real answer.
      const ip = `10.77.${Math.floor(i / 250)}.${(i++ % 250) + 1}`;
      const init = WRITES.has(r.method)
        ? { method: r.method, body: {}, ip }
        : { method: r.method, ip };
      const res = await callWith(concrete(r.raw), ALL_ON, init as never);
      seen[r.key] = res.status;
      if (res.status !== 401 && res.status !== 403 && !(r.key in PUBLIC)) {
        open.push(`${r.key} -> ${res.status}`);
      }
      if (res.body) await res.body.cancel();
    }
    expect(open, "unlisted open routes").toEqual([]);
    const stale = Object.keys(PUBLIC).filter((k) => !(k in seen));
    expect(stale, "PUBLIC entries for routes that no longer exist").toEqual([]);
    const wrongly = Object.keys(PUBLIC).filter((k) => seen[k] === 401 || seen[k] === 403);
    expect(wrongly, "PUBLIC entries that are actually protected: remove them").toEqual([]);
  });
});

describe("a signed-in player who is not an admin", () => {
  it("never gets a 2xx from an admin or internal route", async () => {
    const p = await player();
    const bad: string[] = [];
    let i = 0;
    for (const r of inventory().filter((x) => /^\/(admin|internal)\//.test(x.path))) {
      const ip = `10.78.${Math.floor(i / 250)}.${(i++ % 250) + 1}`;
      const init = WRITES.has(r.method)
        ? { method: r.method, body: {}, ip }
        : { method: r.method, ip };
      const res = await callWith(concrete(r.raw), { ...ALL_ON, ADMIN_WALLETS: "someone-else" }, {
        ...init,
        cookie: p.cookie,
      } as never);
      if (res.status < 300 && !ADMIN_AREA_OPEN.has(r.key)) bad.push(`${r.key} -> ${res.status}`);
      if (res.body) await res.body.cancel();
    }
    expect(bad).toEqual([]);
  });
});

describe("IDOR: another player's things", () => {
  it("a player cannot end someone else's session", async () => {
    const a = await player();
    const b = await player();
    const aId = await hashToken(a.cookie.split("=")[1] as string);
    const res = await api(`/api/v1/me/sessions/${aId}`, { method: "DELETE", cookie: b.cookie });
    expect(res.status).toBeLessThan(500);
    const still = await env.DB.prepare("SELECT 1 AS ok FROM sessions WHERE id = ?1")
      .bind(aId)
      .first();
    expect(still).toBeTruthy();
  });

  it("a player cannot edit or delete someone else's post", async () => {
    const author = await discussionsPlayer();
    const other = await discussionsPlayer();
    const { post } = await makePost(author);
    const edit = await call("PATCH", `/api/v1/posts/${post.id}`, other, { body: "hijacked" });
    expect([403, 404]).toContain(edit.status);
    const del = await call("DELETE", `/api/v1/posts/${post.id}`, other);
    expect([403, 404]).toContain(del.status);
    const row = await env.DB.prepare("SELECT body FROM posts WHERE id = ?1")
      .bind(post.id)
      .first<{ body: string }>();
    expect(row?.body).not.toBe("hijacked");
    expect(cid()).toBeTruthy();
  });
});
