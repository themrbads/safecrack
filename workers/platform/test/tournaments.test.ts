import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { scoreTournament, DEFAULT_RULES } from "@safecrack/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { acceptGuidelines } from "../src/safety";
import { tournamentsJob } from "../src/tournaments/job";
import { node } from "../src/tournaments/merkle";
import { scoreStep } from "../src/tournaments/scoring";
import { getTournament } from "../src/tournaments/store";
import {
  ADMIN,
  addTournament,
  enter,
  lb,
  ON,
  profile,
  randomAddress,
  resetTournaments,
  sessionFor,
  T0,
  tickAll,
  vault,
} from "./tournaments-helpers";

const get = (path: string, cookie?: string) => lb(`/api/v1${path}`, { cookie, env: ON });
const post = (path: string, body: unknown, cookie?: string, headers?: Record<string, string>) =>
  lb(`/api/v1${path}`, { cookie, body, headers, env: ON });

beforeEach(resetTournaments);

describe("flag and schedule", () => {
  it("is a 404 everywhere and a no-op job when the flag is off", async () => {
    const off = { FEATURE_TOURNAMENTS: "off" } as const;
    expect((await lb("/api/v1/tournaments", { env: off })).status).toBe(404);
    expect((await lb("/api/v1/tournaments/mine", { env: off })).status).toBe(404);
    const ctx = createExecutionContext();
    await tournamentsJob.run({ ...env, ...off }, ctx, Date.UTC(2026, 11, 7, 0, 0));
    await waitOnExecutionContext(ctx);
    const { n } = (await env.DB.prepare("SELECT COUNT(*) AS n FROM tournaments").first<{
      n: number;
    }>()) ?? { n: -1 };
    expect(n).toBe(0);
  });

  it("creates the current and next windows once, however often the job runs", async () => {
    const ms = Date.UTC(2026, 11, 7, 0, 0);
    for (let i = 0; i < 3; i++) {
      const ctx = createExecutionContext();
      await tournamentsJob.run({ ...env, ...ON }, ctx, ms);
      await waitOnExecutionContext(ctx);
    }
    const { results } = await env.DB.prepare("SELECT id, kind FROM tournaments ORDER BY id").all<{
      id: string;
      kind: string;
    }>();
    const ids = results.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain("daily-2026-12-07");
    expect(ids).toContain("daily-2026-12-08");
    expect(ids).toContain("weekly-2026-12-07");
    const count = ids.length;
    const ctx = createExecutionContext();
    await tournamentsJob.run({ ...env, ...ON }, ctx, ms);
    await waitOnExecutionContext(ctx);
    expect(
      (await env.DB.prepare("SELECT COUNT(*) AS n FROM tournaments").first<{ n: number }>())?.n,
    ).toBe(count);
  });
});

describe("registration", () => {
  it("is idempotent, needs a session, and applies the entry rules", async () => {
    await addTournament("t-open", {
      status: "open",
      startsAt: Math.floor(Date.now() / 1000) + 600,
      endsAt: Math.floor(Date.now() / 1000) + 86_400,
      entry: { maxEntrants: 2 },
    });
    const a = randomAddress();
    expect((await post("/tournaments/t-open/register", {})).status).toBe(401);
    const ca = await sessionFor(a);
    expect((await post("/tournaments/t-open/register", {}, ca)).status).toBe(201);
    expect((await post("/tournaments/t-open/register", {}, ca)).status).toBe(200);
    expect((await getTournament(env, "t-open", true))?.entrants).toBe(1);

    const b = await sessionFor(randomAddress());
    expect((await post("/tournaments/t-open/register", {}, b)).status).toBe(201);
    // The vault is full: a third player is told why, and nothing is stored.
    const c = await post("/tournaments/t-open/register", {}, await sessionFor(randomAddress()));
    expect(c.status).toBe(403);
    expect(JSON.stringify(await c.json())).toContain("full");
    expect((await getTournament(env, "t-open", true))?.entrants).toBe(2);
  });

  it("refuses invite-only without an invite and shows the rule before trying", async () => {
    await addTournament("t-inv", {
      status: "open",
      startsAt: Math.floor(Date.now() / 1000) + 600,
      endsAt: Math.floor(Date.now() / 1000) + 86_400,
      entry: { inviteOnly: true },
    });
    const w = randomAddress();
    const cookie = await sessionFor(w);
    const view = (await (await get("/tournaments/t-inv", cookie)).json()) as {
      you: { canRegister: boolean; checks: Array<{ rule: string; ok: boolean }> };
    };
    expect(view.you.canRegister).toBe(false);
    expect(view.you.checks.find((c) => c.rule === "invite")?.ok).toBe(false);
    expect((await post("/tournaments/t-inv/register", {}, cookie)).status).toBe(403);
    await env.DB.prepare(
      "INSERT INTO tournament_invites (tournament_id, wallet, invited_by, created_at) VALUES ('t-inv', ?, 'x', 1)",
    )
      .bind(w)
      .run();
    expect((await post("/tournaments/t-inv/register", {}, cookie)).status).toBe(201);
  });

  it("hides drafts from everyone but the organizer", async () => {
    const org = randomAddress();
    await addTournament("t-draft", { status: "draft", organizer: org });
    expect((await get("/tournaments/t-draft")).status).toBe(404);
    expect((await get("/tournaments/t-draft", await sessionFor(randomAddress()))).status).toBe(404);
    expect((await get("/tournaments/t-draft", await sessionFor(org))).status).toBe(200);
  });
});

describe("scoring and standings", () => {
  async function seed() {
    const [a, b, c] = [randomAddress(), randomAddress(), randomAddress()];
    await addTournament("t-live", { status: "live" });
    for (const w of [a, b, c]) await enter("t-live", w);
    await vault(T0 + 900, [
      { owner: a, right: 5 },
      { owner: b, right: 3 },
      { owner: c, right: 3 },
    ]);
    await vault(T0 + 1800, [
      { owner: a, right: 2 },
      { owner: b, right: 4 },
    ]);
    return { a, b, c };
  }

  it("matches the shared scoring function, and a replayed tick adds nothing", async () => {
    const { a, b, c } = await seed();
    await tickAll(T0 + 2000);
    const rows = (
      await env.DB.prepare(
        "SELECT wallet, points, rounds, perfect FROM tournament_scores WHERE tournament_id = 't-live'",
      ).all<{ wallet: string; points: number; rounds: number; perfect: number }>()
    ).results;
    const tickets = (
      await env.DB.prepare(
        "SELECT address, owner AS wallet, round, picks, entry_at AS at, entry_slot AS slot FROM tickets",
      ).all<{
        address: string;
        wallet: string;
        round: string;
        picks: number;
        at: number;
        slot: number;
      }>()
    ).results.map((t) => ({ ...t, tail: false }));
    const rounds = (
      await env.DB.prepare(
        "SELECT address, lock_ts AS lockTs, result_mask AS resultMask FROM rounds",
      ).all<{ address: string; lockTs: number; resultMask: number }>()
    ).results.map((r) => ({ ...r, offMask: 0, settled: true }));
    const expected = scoreTournament(DEFAULT_RULES, {
      window: { start: T0, end: T0 + 86_400 },
      entrants: [a, b, c].map((wallet) => ({ wallet, registeredAt: T0 - 3600 })),
      rounds,
      tickets,
    });
    for (const e of expected) {
      const got = rows.find((r) => r.wallet === e.wallet);
      expect({ points: got?.points, rounds: got?.rounds, perfect: got?.perfect }).toEqual({
        points: e.points,
        rounds: e.rounds,
        perfect: e.perfect,
      });
    }
    const before = JSON.stringify(rows);
    const t = await getTournament(env, "t-live", true);
    if (t)
      await scoreStep(
        env,
        { ...t, cursor_slot: 0, cursor_round: "", cursor_ticket: "" },
        T0 + 3000,
      );
    const after = (
      await env.DB.prepare(
        "SELECT wallet, points, rounds, perfect FROM tournament_scores WHERE tournament_id = 't-live'",
      ).all<{ wallet: string; points: number; rounds: number; perfect: number }>()
    ).results;
    expect(JSON.stringify(after)).toBe(before);
  });

  it("ranks players, pins your row, and never sends a wallet", async () => {
    const { a, b, c } = await seed();
    await profile(b, { hide: true });
    await profile(a, { handle: "alice", displayName: "Alice" });
    await tickAll(T0 + 2000);
    const res = await get("/tournaments/t-live/standings", await sessionFor(c));
    const body = (await res.json()) as {
      rows: Array<{
        rank: number;
        points: number;
        you: boolean;
        person: { hidden: boolean; wallet: string | null; handle: string | null };
      }>;
      total: number;
    };
    const text = JSON.stringify(body);
    // A hidden player is anonymous, and no row ever carries a wallet field.
    expect(text).not.toContain(b);
    expect(body.rows.every((r) => r.person.wallet === null)).toBe(true);
    expect(body.total).toBe(3);
    expect(body.rows[0]?.person.handle).toBe("alice");
    expect(body.rows.find((r) => r.person.hidden)).toBeTruthy();
    expect(body.rows.filter((r) => r.you)).toHaveLength(1);
    // Ranks share on ties and start at 1.
    expect(body.rows.map((r) => r.rank)[0]).toBe(1);
  });

  it("closes after the window: ranks, completion events once, points-only goes straight to paid", async () => {
    const { a, b } = await seed();
    await env.DB.prepare(
      "UPDATE tournaments SET ends_at = ?, status = 'scoring' WHERE id = 't-live'",
    )
      .bind(T0 + 3600)
      .run();
    const now = T0 + 3600 + 7 * 3600;
    await tickAll(now, 20);
    const t = await getTournament(env, "t-live", true);
    expect(t?.status).toBe("paid");
    const ranks = (
      await env.DB.prepare(
        "SELECT wallet, rank FROM tournament_scores WHERE tournament_id = 't-live' ORDER BY rank",
      ).all<{ wallet: string; rank: number }>()
    ).results;
    expect(ranks[0]?.rank).toBe(1);
    expect([a, b]).toContain(ranks[0]?.wallet);
    await tickAll(now + 100, 5);
    const events = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM progression_events WHERE id LIKE 'tc:t-live:%'",
    ).first<{ n: number }>();
    expect(events?.n).toBe(3);
  });

  it("resumes where a cut-off tick stopped", async () => {
    const { a } = await seed();
    await tickAll(T0 + 2000, 1);
    const part = await getTournament(env, "t-live", true);
    expect(part?.cursor_round).not.toBe("");
    await tickAll(T0 + 2100);
    const done = (
      await env.DB.prepare(
        "SELECT points FROM tournament_scores WHERE tournament_id = 't-live' AND wallet = ?",
      )
        .bind(a)
        .first<{ points: number }>()
    )?.points;
    expect(done).toBe(5 + 3 + 2);
  });
});

describe("announcements", () => {
  it("lets only the organizer post, and notifies each entrant once", async () => {
    const org = randomAddress();
    const w1 = randomAddress();
    await addTournament("t-ann", { status: "live", organizer: org });
    await enter("t-ann", w1);
    expect(
      (await post("/tournaments/t-ann/announce", { text: "hi" }, await sessionFor(w1))).status,
    ).toBe(403);
    await acceptGuidelines(env, org);
    const ok = await post(
      "/tournaments/t-ann/announce",
      { text: "Round 5 is a double" },
      await sessionFor(org),
    );
    expect(ok.status, await ok.clone().text()).toBe(201);
    for (let i = 0; i < 4; i++) {
      const ctx = createExecutionContext();
      await tournamentsJob.run({ ...env, ...ON }, ctx, Date.UTC(2026, 11, 7, 0, 5 * (i + 1)));
      await waitOnExecutionContext(ctx);
    }
    const n = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM notifications WHERE kind = 'tournament_announcement' AND wallet = ?",
    )
      .bind(w1)
      .first<{ n: number }>();
    expect(n?.n).toBe(1);
  });
});

describe("prize result upload", () => {
  async function body(total = "100") {
    const l0 = "11".repeat(32);
    const l1 = "22".repeat(32);
    const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
    const root = hex(
      await node(
        Uint8Array.from(l0.match(/../g) ?? [], (h) => Number.parseInt(h, 16)),
        Uint8Array.from(l1.match(/../g) ?? [], (h) => Number.parseInt(h, 16)),
      ),
    );
    return {
      root,
      total,
      prizes: [
        { wallet: randomAddress(), rank: 1, amount: "60", leaf: l0, proof: [l1] },
        { wallet: randomAddress(), rank: 2, amount: "40", leaf: l1, proof: [l0] },
      ],
    };
  }

  it("needs the admin token", async () => {
    await addTournament("t-prize", { status: "scoring", prizeTotal: 100 });
    expect((await post("/internal/tournaments/t-prize/result", await body())).status).toBe(401);
  });

  it("stores a tree that rebuilds its root and gives each winner only their own proof", async () => {
    await addTournament("t-prize", { status: "scoring", prizeTotal: 100 });
    const b = await body();
    expect((await post("/internal/tournaments/t-prize/result", b, undefined, ADMIN)).status).toBe(
      200,
    );
    const winner = b.prizes[0]?.wallet ?? "";
    const hidden = b.prizes[1]?.wallet ?? "zz";
    await profile(hidden, { walletHidden: true });
    const view = (await (
      await get("/tournaments/t-prize/prizes", await sessionFor(winner))
    ).json()) as {
      mine: { amount: string; proof: string[] } | null;
      rows: unknown[];
      rootMatches: boolean | null;
    };
    expect(view.mine?.amount).toBe("60");
    expect(view.rows).toHaveLength(2);
    const other = (await (await get("/tournaments/t-prize/prizes")).json()) as { mine: unknown };
    expect(other.mine).toBeNull();
    expect(JSON.stringify(view)).not.toContain(hidden);
  });

  it("refuses a wrong total, a wrong root and a bad proof, and stores nothing", async () => {
    await addTournament("t-prize", { status: "scoring", prizeTotal: 100 });
    const good = await body();
    for (const bad of [
      { ...good, total: "101" },
      { ...good, root: "ab".repeat(32) },
      { ...good, prizes: good.prizes.map((p) => ({ ...p, proof: ["33".repeat(32)] })) },
    ]) {
      expect(
        (await post("/internal/tournaments/t-prize/result", bad, undefined, ADMIN)).status,
      ).toBe(400);
    }
    expect(
      (await env.DB.prepare("SELECT COUNT(*) AS n FROM tournament_prizes").first<{ n: number }>())
        ?.n,
    ).toBe(0);
  });
});

describe("community tournaments", () => {
  const NOW = 1_900_000_000;
  const owner = randomAddress();
  const input = { title: "Club cup", startsAt: NOW + 7200, endsAt: NOW + 7200 + 86_400 };

  async function community(id: string, members: number, ageDays: number) {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM community_members WHERE community_id = ?").bind(id),
      env.DB.prepare("DELETE FROM communities WHERE id = ?").bind(id),
      env.DB.prepare(
        `INSERT INTO communities (id, slug, name, visibility, owner, member_count, created_at, updated_at, last_active_at)
         VALUES (?1, ?1, ?1, 'public', ?2, ?3, ?4, ?4, ?4)`,
      ).bind(id, owner, members, NOW - ageDays * 86_400),
      env.DB.prepare(
        `INSERT INTO community_members (community_id, wallet, role, status, joined_at, updated_at)
         VALUES (?1, ?2, 'owner', 'active', 1, 1)`,
      ).bind(id, owner),
    ]);
  }

  it("lets an owner make a draft, refuses young, small or foreign communities, and caps three", async () => {
    const { createCommunityTournament } = await import("../src/tournaments/community");
    await community("club", 8, 10);
    const id = await createCommunityTournament(env, "club", owner, input, NOW);
    const row = await env.DB.prepare(
      "SELECT status, community_id, organizer, rules FROM tournaments WHERE id = ?",
    )
      .bind(id)
      .first<{ status: string; community_id: string; organizer: string; rules: string }>();
    expect(row?.status).toBe("draft");
    expect(row?.organizer).toBe(owner);
    expect(JSON.parse(row?.rules ?? "{}").bestRounds).toBeNull();

    await expect(
      createCommunityTournament(env, "club", randomAddress(), input, NOW),
    ).rejects.toMatchObject({ code: "forbidden" });
    await community("tiny", 2, 10);
    await expect(createCommunityTournament(env, "tiny", owner, input, NOW)).rejects.toMatchObject({
      code: "forbidden",
    });
    await community("new", 8, 1);
    await expect(createCommunityTournament(env, "new", owner, input, NOW)).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(
      createCommunityTournament(env, "club", owner, { ...input, startsAt: NOW + 60 }, NOW),
    ).rejects.toMatchObject({ code: "bad_request" });

    await createCommunityTournament(env, "club", owner, input, NOW);
    await createCommunityTournament(env, "club", owner, input, NOW);
    await expect(createCommunityTournament(env, "club", owner, input, NOW)).rejects.toMatchObject({
      code: "conflict",
    });
  });
});
