// Community challenges (workstream: spectator-events, ADR 0025): create, join, invitations, the
// tracker job (cursor, no double count, finalize, announce once), privacy and the flag gate.
import { env } from "cloudflare:test";
import { CHALLENGE_LIMITS } from "@safecrack/shared/community-challenges";
import { beforeEach, describe, expect, it } from "vitest";
import { communityChallengesJob } from "../src/community-challenges";
import {
  ROUNDS_PER_TICK,
  runChallengesTick,
  trackChallenge,
} from "../src/community-challenges/job";
import { challengeById, GRACE_SECS } from "../src/community-challenges/store";
import { resetAccessCache } from "../src/communities/policy";
import type { Env } from "../src/lib/env";
import { type Player, player } from "./discussions-helpers";
import { api, randomAddress } from "./helpers";
import {
  insertPool,
  insertRounds,
  resetAll,
  type SeedRound,
  setProfile,
  T0,
} from "./insights-helpers";

// biome-ignore lint/suspicious/noExplicitAny: response bodies in tests
type Json = any;

const TABLES = ["cc_standings", "cc_participants", "cc_sides", "cc_challenges"];
const call = (who: Player | null, method: string, path: string, body?: unknown) =>
  api(`/api/v1/community-challenges${path}`, { method, body, cookie: who?.cookie });

let seq = 0;
async function community(owner: string, visibility = "public") {
  const id = `cc${(++seq).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const now = T0;
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO communities (id, slug, name, owner, visibility, created_at, updated_at, last_active_at)
       VALUES (?1, ?1, ?2, ?3, ?4, ?5, ?5, ?5)`,
    ).bind(id, `Crew ${id}`, owner, visibility, now),
    env.DB.prepare(
      `INSERT INTO community_members (community_id, wallet, role, status, joined_at, updated_at)
       VALUES (?1, ?2, 'owner', 'active', ?3, ?3)`,
    ).bind(id, owner, now),
  ]);
  return id;
}
async function member(communityId: string, wallet: string, role = "member") {
  await env.DB.prepare(
    `INSERT INTO community_members (community_id, wallet, role, status, joined_at, updated_at)
     VALUES (?1, ?2, ?3, 'active', ?4, ?4)`,
  )
    .bind(communityId, wallet, role, T0)
    .run();
  resetAccessCache();
}

beforeEach(async () => {
  await resetAll();
  await env.DB.batch([
    ...TABLES.map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
    env.DB.prepare("DELETE FROM community_members"),
    env.DB.prepare("DELETE FROM community_announcements"),
    env.DB.prepare("DELETE FROM communities"),
  ]);
  resetAccessCache();
});

const campBody = (community: string, extra: Json = {}) => ({
  kind: "camp",
  community,
  title: "SOL or BTC",
  days: 3,
  ...extra,
});

describe("create", () => {
  it("lets the owner start a camp challenge and lists it on the community", async () => {
    const owner = await player();
    const cid = await community(owner.wallet);
    const res = await call(owner, "POST", "", campBody(cid));
    expect(res.status).toBe(201);
    const made = (await res.json()) as Json;
    expect(made.status).toBe("live");
    const list = await call(null, "GET", `?community=${cid}`);
    expect(list.status).toBe(200);
    const body = (await list.json()) as Json;
    expect(body.challenges).toHaveLength(1);
    expect(body.challenges[0].sides.map((s: Json) => s.label)).toEqual(["SOL camp", "BTC camp"]);
  });

  it("refuses a plain member, and a tournament that is not open yet", async () => {
    const owner = await player();
    const other = await player();
    const cid = await community(owner.wallet);
    await member(cid, other.wallet);
    expect((await call(other, "POST", "", campBody(cid))).status).toBe(403);
    const t = await call(owner, "POST", "", { ...campBody(cid), kind: "tournament" });
    expect(t.status).toBe(409);
    expect((await call(null, "POST", "", campBody(cid))).status).toBe(401);
  });

  it("allows two a day for one community, however fast the requests come", async () => {
    const owner = await player();
    const cid = await community(owner.wallet);
    const codes = await Promise.all(
      [1, 2, 3, 4].map(() => call(owner, "POST", "", campBody(cid)).then((r) => r.status)),
    );
    expect(codes.filter((c) => c === 201)).toHaveLength(CHALLENGE_LIMITS.createsPerDay);
    expect(codes.filter((c) => c !== 201).every((c) => c === 429)).toBe(true);
  });
});

describe("join", () => {
  it("picks a camp once: the same camp again is fine, the other one is refused", async () => {
    const owner = await player();
    const fan = await player();
    const cid = await community(owner.wallet);
    await member(cid, fan.wallet);
    const { id } = (await (await call(owner, "POST", "", campBody(cid))).json()) as Json;
    expect((await call(fan, "POST", `/${id}/join`, { camp: "SOL" })).status).toBe(200);
    expect((await call(fan, "POST", `/${id}/join`, { camp: "SOL" })).status).toBe(200);
    expect((await call(fan, "POST", `/${id}/join`, { camp: "BTC" })).status).toBe(409);
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM cc_participants").first<{
      n: number;
    }>();
    expect(n?.n).toBe(1);
  });

  it("keeps outsiders of a private community out", async () => {
    const owner = await player();
    const stranger = await player();
    const cid = await community(owner.wallet, "private");
    const { id } = (await (await call(owner, "POST", "", campBody(cid))).json()) as Json;
    expect((await call(stranger, "GET", `/${id}`)).status).toBe(404);
    expect((await call(stranger, "POST", `/${id}/join`, { camp: "SOL" })).status).toBe(404);
    expect((await call(null, "GET", `/${id}`)).status).toBe(404);
  });
});

describe("versus invitation", () => {
  async function versus() {
    const a = await player();
    const b = await player();
    const ca = await community(a.wallet);
    const cb = await community(b.wallet);
    const res = await call(a, "POST", "", {
      kind: "versus",
      community: ca,
      title: "Crew duel",
      days: 3,
      opponent: cb,
    });
    expect(res.status).toBe(201);
    const { id, status } = (await res.json()) as Json;
    expect(status).toBe("invited");
    return { a, b, ca, cb, id };
  }

  it("is seen and answered only by the invited community's owner or admin", async () => {
    const { a, b, cb, id } = await versus();
    const fan = await player();
    await member(cb, fan.wallet);
    expect((await call(fan, "POST", `/${id}/accept`)).status).toBe(404);
    expect((await call(a, "POST", `/${id}/accept`)).status).toBe(404);
    const inbox = (await (await call(b, "GET", "/invitations")).json()) as Json;
    expect(inbox.invitations).toHaveLength(1);
    expect(inbox.invitations[0].forCommunity.id).toBe(cb);
    expect((await call(b, "POST", `/${id}/accept`)).status).toBe(200);
    // A second answer (double submit) is refused, and the challenge went live once.
    expect((await call(b, "POST", `/${id}/accept`)).status).toBe(409);
    expect((await challengeById(env, id))?.status).toBe("live");
  });

  it("expires when nobody answers, and the tick cancels it", async () => {
    const { b, id } = await versus();
    const later = Math.floor(Date.now() / 1000) + CHALLENGE_LIMITS.inviteTtlSecs + 10;
    await runChallengesTick(env, later);
    expect((await challengeById(env, id))?.status).toBe("cancelled");
    // Too late: the invitation is gone, so accepting is a conflict and nothing goes live.
    expect((await call(b, "POST", `/${id}/accept`)).status).toBe(409);
    expect((await challengeById(env, id))?.status).toBe("cancelled");
  });

  it("can be declined, which cancels it", async () => {
    const { b, id } = await versus();
    expect((await call(b, "POST", `/${id}/decline`)).status).toBe(200);
    expect((await challengeById(env, id))?.status).toBe("cancelled");
  });
});

// ---- the tracker ---------------------------------------------------------------------------

/** A camp challenge started at T0 with `n` players who each play `rounds` settled vaults. */
async function playedChallenge(n: number, rounds: number, hidden: string[] = []) {
  const owner = await player();
  const cid = await community(owner.wallet);
  const made = await (await import("../src/community-challenges/store")).createChallenge(
    env as unknown as Env,
    owner.wallet,
    { kind: "camp", community: cid, title: "SOL or BTC", days: 3 },
    T0,
  );
  const players: Player[] = [];
  for (let i = 0; i < n; i++) {
    const p = await player();
    players.push(p);
    await member(cid, p.wallet);
    await env.DB.prepare(
      "INSERT INTO cc_participants (challenge, wallet, side, joined_at) VALUES (?1, ?2, ?3, ?4)",
    )
      .bind(made.id, p.wallet, i % 2 === 0 ? "a" : "b", T0 + 1)
      .run();
  }
  for (const w of hidden) await setProfile(w, { wallet: "hidden" });
  await insertPool();
  const seeded: SeedRound[] = [];
  for (let r = 1; r <= rounds; r++)
    seeded.push({
      address: randomAddress(),
      roundId: r,
      lockTs: T0 + r * 900,
      state: 1,
      result: 0b10101,
      tickets: players.map((p, i) => ({
        address: randomAddress(),
        owner: p.wallet,
        picks: i % 3 === 0 ? 0b10101 : 0b11111,
        entryAt: T0 + r * 900 - 100,
      })),
    });
  await insertRounds(seeded);
  return { owner, cid, id: made.id, players, rounds: seeded };
}
const tallies = async (id: string) =>
  (
    await env.DB.prepare(
      "SELECT wallet, rounds, correct, calls FROM cc_participants WHERE challenge = ?1 ORDER BY wallet",
    )
      .bind(id)
      .all<{ wallet: string; rounds: number; correct: number; calls: number }>()
  ).results;
const NOW = T0 + 10 * 900;

describe("tracker", () => {
  it("counts each player's first ticket per vault once, however often it runs", async () => {
    const c = await playedChallenge(4, 3);
    await runChallengesTick(env, NOW);
    const first = await tallies(c.id);
    expect(first.every((t) => t.rounds === 3 && t.calls > 0)).toBe(true);
    await runChallengesTick(env, NOW + 300);
    await runChallengesTick(env, NOW + 600);
    expect(await tallies(c.id)).toEqual(first);
  });

  it("ignores a second ticket in the same vault and tickets from before the player joined", async () => {
    const c = await playedChallenge(1, 1);
    const who = c.players[0] as Player;
    const round = c.rounds[0] as SeedRound;
    await env.DB.batch([
      // a worse second ticket in the same vault
      env.DB.prepare(
        "INSERT INTO tickets (address, round, pool, owner, picks, entry_at) VALUES (?1, ?2, 'p', ?3, 0, ?4)",
      ).bind(randomAddress(), round.address, who.wallet, round.lockTs - 50),
    ]);
    await runChallengesTick(env, NOW);
    const [t] = await tallies(c.id);
    expect(t?.rounds).toBe(1);
    const again = await env.DB.prepare(
      "SELECT correct, calls FROM cc_participants WHERE challenge = ?1",
    )
      .bind(c.id)
      .first<Json>();
    expect(again.calls).toBe(t?.calls);
    // before joining: pull joined_at past the ticket's entry time
    await env.DB.prepare(
      "UPDATE cc_participants SET rounds = 0, correct = 0, calls = 0, joined_at = ?2 WHERE challenge = ?1",
    )
      .bind(c.id, round.lockTs)
      .run();
    await env.DB.prepare("UPDATE cc_challenges SET cursor = ''").run();
    await runChallengesTick(env, NOW + 300);
    expect((await tallies(c.id))[0]?.rounds).toBe(0);
  });

  it("resumes after a cut-off tick: a stale cursor never counts a round twice", async () => {
    const c = await playedChallenge(2, 3);
    const stale = (await challengeById(env, c.id)) as NonNullable<
      Awaited<ReturnType<typeof challengeById>>
    >;
    await trackChallenge(env as unknown as Env, stale, NOW);
    const done = await tallies(c.id);
    // Another worker still holds the row it read before the first page was applied.
    await trackChallenge(env as unknown as Env, stale, NOW + 1);
    expect(await tallies(c.id)).toEqual(done);
  });

  it("takes a long window in pages", async () => {
    const c = await playedChallenge(1, ROUNDS_PER_TICK + 2);
    await runChallengesTick(env, NOW + 20 * 900);
    expect((await tallies(c.id))[0]?.rounds).toBe(ROUNDS_PER_TICK);
    await runChallengesTick(env, NOW + 20 * 900 + 300);
    expect((await tallies(c.id))[0]?.rounds).toBe(ROUNDS_PER_TICK + 2);
  });

  it("finalizes after the grace hour and posts the result once per community", async () => {
    const c = await playedChallenge(10, 3);
    const row = (await challengeById(env, c.id)) as NonNullable<
      Awaited<ReturnType<typeof challengeById>>
    >;
    const end = row.ends_at + GRACE_SECS + 5;
    await runChallengesTick(env, end - 400); // tracks the rounds
    await runChallengesTick(env, end); // caught up and over: finalizes
    expect((await challengeById(env, c.id))?.status).toBe("final");
    await runChallengesTick(env, end + 300); // announces
    await runChallengesTick(env, end + 600);
    await runChallengesTick(env, end + 900);
    const posts = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM community_announcements WHERE community_id = ?1",
    )
      .bind(c.cid)
      .first<{ n: number }>();
    expect(posts?.n).toBe(1);
    const view = (await (await call(null, "GET", `/${c.id}`)).json()) as Json;
    expect(view.status).toBe("final");
    expect(view.sides.every((s: Json) => s.ranked)).toBe(true);
  });

  it("does nothing with the flag off", async () => {
    const c = await playedChallenge(2, 2);
    const off = { ...env, FEATURE_COMMUNITY_CHALLENGES: "off" } as unknown as Env;
    await communityChallengesJob.run(off, {} as ExecutionContext, (T0 + 60) * 1000);
    expect((await tallies(c.id)).every((t) => t.rounds === 0)).toBe(true);
  });
});

describe("privacy and the flag", () => {
  it("never puts a wallet in a response, and shows a hidden player as one", async () => {
    const c = await playedChallenge(6, 3);
    const hidden = (c.players[0] as Player).wallet;
    await setProfile(hidden, { wallet: "hidden" });
    await runChallengesTick(env, NOW);
    const res = await call(null, "GET", `/${c.id}`);
    const text = await res.text();
    // A public wallet may be linked by its profile page; the hidden one appears nowhere.
    expect(text).not.toContain(hidden);
    const view = JSON.parse(text) as Json;
    expect(view.sides.flatMap((s: Json) => s.top).some((p: Json) => p.hidden)).toBe(true);
  });

  it("answers 404 on every route when the flag is off", async () => {
    const owner = await player();
    const cid = await community(owner.wallet);
    const { default: worker } = await import("../src/index");
    const { createExecutionContext, waitOnExecutionContext } = await import("cloudflare:test");
    const ctx = createExecutionContext();
    const res = await worker.fetch(
      new Request(
        `https://safecrack.test/api/v1/community-challenges?community=${cid}`,
      ) as Parameters<typeof worker.fetch>[0],
      { ...env, FEATURE_COMMUNITY_CHALLENGES: "off" } as unknown as Env,
      ctx,
    );
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(404);
  });

  it("lists the presets with tournaments marked not open", async () => {
    const body = (await (await call(null, "GET", "/presets")).json()) as Json;
    expect(body.presets).toHaveLength(6);
    expect(body.presets.find((p: Json) => p.kind === "tournament").available).toBe(false);
  });
});
