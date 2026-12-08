// Public API: profiles, stats, boards, communities, tournaments. Seeds one public player, one with
// a hidden wallet, one with a private profile, and checks what an anonymous key may learn.
import { env } from "cloudflare:test";
import { emptyTotals } from "@safecrack/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { clearBoardCache } from "../src/routes/leaderboards";
import { clearCardCache } from "../src/profiles/cards";
import { clearProfileCache } from "../src/profiles/store";
import { buildSummary } from "../src/profiles/summary";
import { periodAt } from "../src/leaderboards/periods";
import { errorOf, randomAddress } from "./helpers";
import { developerWith, type Json, makeKey, pubGet, resetPublicApi } from "./public-helpers";

const NOW = Math.floor(Date.now() / 1000);
const week = periodAt("week", NOW);

interface Player {
  wallet: string;
  handle: string;
}
let pub: Player;
let ghost: Player; // wallet hidden
let closed: Player; // profile private
let optOut: Player; // hidden from boards
let key: string;
let testKey: string;

async function addPlayer(handle: string, v: Record<string, string | number>): Promise<Player> {
  const wallet = randomAddress();
  await env.DB.prepare(
    `INSERT INTO profiles (wallet, handle, handle_key, display_name, bio, avatar, wallet_visibility,
       profile_visibility, hide_from_boards, created_at, updated_at)
     VALUES (?1, ?2, ?2, ?3, 'bio of ' || ?2, 'ring-2', ?4, ?5, ?6, 1000, 1000)`,
  )
    .bind(
      wallet,
      handle,
      `Name ${handle}`,
      v.wallet ?? "public",
      v.profile ?? "public",
      v.hide ?? 0,
    )
    .run();
  const totals = emptyTotals(wallet);
  totals.calls = { correct: 30, total: 50 };
  const summary = JSON.stringify(buildSummary(totals, NOW));
  await env.DB.prepare(
    `INSERT INTO player_stats (wallet, vaults, tickets, voided, calls, correct, perfect, sol_calls,
       sol_correct, btc_calls, btc_correct, yes_calls, no_calls, current_streak, best_streak, payout,
       totals, summary, version, created_at, updated_at)
     VALUES (?1, 10, 10, 0, 50, 30, 1, 25, 15, 25, 15, 20, 30, 2, 4, 0, '{}', ?2, 1, 1, ?3)`,
  )
    .bind(wallet, summary, NOW)
    .run();
  await env.DB.prepare(
    `INSERT INTO board_entries (scope, period_key, metric, wallet, score, last_slot, calls, correct,
       tickets, perfect, streak, updated_at) VALUES ('global', ?1, 'accuracy', ?2, ?3, 1, 50, 30, 10, 1, 2, ?4)`,
  )
    .bind(week.key, wallet, 0.5 + handle.length / 100, NOW)
    .run();
  return { wallet, handle };
}

beforeEach(async () => {
  await resetPublicApi();
  await env.DB.batch(
    [
      "profiles",
      "player_stats",
      "board_entries",
      "board_meta",
      "communities",
      "community_stats",
    ].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  );
  clearBoardCache();
  clearCardCache();
  clearProfileCache();
  pub = await addPlayer("pubpal", {});
  ghost = await addPlayer("ghost_w", { wallet: "hidden" });
  closed = await addPlayer("closed_p", { profile: "private" });
  optOut = await addPlayer("optout_p", { hide: 1 });
  await env.DB.prepare(
    `INSERT INTO board_meta (scope, period_key, computed_at, row_count, players, eligible, tickets, calls, correct)
     VALUES ('global', ?1, ?2, 4, 4, 4, 40, 200, 120)`,
  )
    .bind(week.key, NOW)
    .run();
  const dev = await developerWith();
  key = (await makeKey(dev.cookie)).key;
  testKey = (await makeKey(dev.cookie, { kind: "test" })).key;
});

const get = async (path: string, k = key) => {
  const res = await pubGet(path, k);
  return { res, body: (await res.json()) as Json };
};

describe("profiles and stats", () => {
  it("shows a public player with wallet", async () => {
    const { res, body } = await get("/profiles/pubpal");
    expect(res.status).toBe(200);
    expect(body.person).toMatchObject({
      handle: "pubpal",
      displayName: "Name pubpal",
      wallet: pub.wallet,
    });
    expect(body.bio).toBe("bio of pubpal");
  });

  it("hides the wallet of a hidden-wallet player and withholds their stats", async () => {
    const p = await get("/profiles/ghost_w");
    expect(p.body.person.handle).toBe("ghost_w");
    expect(p.body.person.wallet).toBeNull();
    const s = await get("/profiles/ghost_w/stats");
    expect(s.body.stats).toBeNull();
    const ok = await get("/profiles/pubpal/stats");
    expect(ok.body.stats.totals.calls).toBe(50);
    expect(ok.body.stats.accuracy.overall.pct).toBe(60);
  });

  it("answers 404 for a private profile, a missing one and an address", async () => {
    for (const path of [
      "/profiles/closed_p",
      "/profiles/closed_p/stats",
      "/profiles/nobody_here",
      `/profiles/${pub.wallet}`,
      "/profiles/x",
    ]) {
      const { res, body } = await get(path);
      expect(res.status, path).toBe(404);
      expect(body.error.code).toBe("not_found");
    }
  });
});

describe("leaderboards", () => {
  it("lists players, skips opt-outs, nulls private identities, never sends hidden wallets", async () => {
    const { res, body } = await get("/leaderboards/global?period=weekly&limit=10");
    expect(res.status).toBe(200);
    expect(body.board).toBe("global");
    const handles = body.data.map((r: Json) => r.person?.handle ?? null);
    expect(handles).toContain("pubpal");
    expect(handles).toContain("ghost_w");
    expect(handles).not.toContain("optout_p");
    const privRow = body.data.find((r: Json) => r.person === null);
    expect(privRow).toBeTruthy();
    const text = JSON.stringify(body);
    expect(text).not.toContain(ghost.wallet);
    expect(text).not.toContain(closed.wallet);
    expect(text).not.toContain(optOut.wallet);
    expect(text).toContain(pub.wallet);
    expect(body.data.map((r: Json) => r.rank)).toEqual(
      [...body.data.map((r: Json) => r.rank)].sort((a, b) => a - b),
    );
  });

  it("rejects unknown periods, metrics and boards; hides private community boards", async () => {
    for (const [qs, status] of [
      ["?period=nonsense", 400],
      ["?metric=nope", 400],
      ["?limit=500", 400],
    ] as const) {
      expect((await pubGet(`/leaderboards/global${qs}`, key)).status).toBe(status);
    }
    expect((await pubGet("/leaderboards/tournament:x", key)).status).toBe(404);
    expect((await pubGet("/leaderboards/community:nothing", key)).status).toBe(404);
  });
});

describe("communities and tournaments", () => {
  async function addCommunity(
    id: string,
    v: { visibility?: string; archived?: boolean; owner?: string },
  ) {
    await env.DB.prepare(
      `INSERT INTO communities (id, slug, slug_key, name, description, visibility, join_mode, tags, kind,
         owner, rules, member_count, created_at, updated_at, last_active_at, archived_at)
       VALUES (?1, ?1, ?1, ?1, 'about', ?2, 'open', '["solana"]', 'player', ?3, '["Be kind"]', 7, 10, 10, 20, ?4)`,
    )
      .bind(id, v.visibility ?? "public", v.owner ?? pub.wallet, v.archived ? 30 : null)
      .run();
  }

  it("shows public communities, hides private and archived ones, owner through the card", async () => {
    await addCommunity("open-room", {});
    await addCommunity("secret-room", { visibility: "private" });
    await addCommunity("old-room", { archived: true });
    await addCommunity("ghost-room", { owner: ghost.wallet });
    await addCommunity("closed-room", { owner: closed.wallet });
    const list = await get("/communities?mode=popular");
    const slugs = list.body.data.map((c: Json) => c.slug);
    expect(slugs).toContain("open-room");
    expect(slugs).not.toContain("secret-room");
    expect(slugs).not.toContain("old-room");
    const one = await get("/communities/open-room");
    expect(one.body).toMatchObject({ slug: "open-room", rules: ["Be kind"], memberCount: 7 });
    expect(one.body.owner.wallet).toBe(pub.wallet);
    const g = await get("/communities/ghost-room");
    expect(g.body.owner.wallet).toBeNull();
    expect(JSON.stringify(g.body)).not.toContain(ghost.wallet);
    // An owner with a private profile has no owner object at all: no handle, name or avatar.
    const c = await get("/communities/closed-room");
    expect(c.body.slug).toBe("closed-room");
    expect(c.body.owner).toBeNull();
    const cdump = JSON.stringify(c.body);
    for (const secret of [closed.wallet, closed.handle, `Name ${closed.handle}`, "ring-2"]) {
      expect(cdump, secret).not.toContain(secret);
    }
    for (const s of ["secret-room", "old-room", "missing", "BAD SLUG!"]) {
      expect((await pubGet(`/communities/${s}`, key)).status, s).toBe(404);
    }
  });

  it("tournament routes are a stub: live keys get an empty list and 404, only sandbox keys see samples", async () => {
    const list = await get("/tournaments");
    expect(list.body).toEqual({ data: [], next: null });
    expect((await pubGet("/tournaments/sandbox-cup-1", key)).status).toBe(404);
  });
});

describe("sandbox key", () => {
  it("answers every route from fixtures, ignoring the database", async () => {
    await env.DB.batch(
      ["profiles", "player_stats", "board_entries", "communities"].map((t) =>
        env.DB.prepare(`DELETE FROM ${t}`),
      ),
    );
    const p = await get("/profiles/sandbox_ana", testKey);
    expect(p.body.person.handle).toBe("sandbox_ana");
    expect((await get("/profiles/sandbox_ana/stats", testKey)).body.stats.totals.calls).toBe(400);
    expect((await get("/leaderboards/global", testKey)).body.data).toHaveLength(3);
    expect((await get("/communities", testKey)).body.data).toHaveLength(2);
    expect((await get("/communities/sandbox-starter", testKey)).body.owner).toBeNull();
    expect((await get("/tournaments?status=finished", testKey)).body.data).toHaveLength(1);
    expect((await get("/tournaments/sandbox-cup-2", testKey)).body.id).toBe("sandbox-cup-2");
    expect((await pubGet("/profiles/pubpal", testKey)).status).toBe(404);
    expect((await errorOf(await pubGet("/tournaments/nope", testKey))).code).toBe("not_found");
  });
});
