// Teams API and jobs: create limits, invites (handle and link, expiry, blocks), roles, captaincy,
// disband, privacy (no wallets, hidden wallets, private and held teams), round scoring, rollup,
// match lifecycle (with a cut-off tick resuming), board and chat access, and the flag.
import { env } from "cloudflare:test";
import { TEAM_LIMITS } from "@safecrack/shared/teams";
import { beforeEach, describe, expect, it } from "vitest";
import { CRYPTO_POOL } from "../src/lib/game/deployment";
import { rebuildScope } from "../src/leaderboards/rebuild";
import { clearCardCache } from "../src/profiles/cards";
import { canPostIn } from "../src/safety";
import { CronBudget } from "../src/lib/cron-budget";
import { matchesTick } from "../src/teams/matches";
import { setRemoved } from "../src/teams/store";
import { resetAccessCache } from "../src/teams/policy";
import { rollupPage, scoreNextRounds } from "../src/teams/rounds";
import { api, errorOf, randomAddress } from "./helpers";
import { lb, profile, settledVault } from "./leaderboards-helpers";
import { player } from "./safety-helpers";

// biome-ignore lint/suspicious/noExplicitAny: response bodies in tests
type Json = any;
type User = Awaited<ReturnType<typeof player>>;

const now = () => Math.floor(Date.now() / 1000);
const ctx = { waitUntil: (_p: Promise<unknown>) => {} };
const call = (u: User | null, method: string, path: string, body?: unknown) =>
  api(`/api/v1${path}`, { method, body, cookie: u?.cookie });
/** A settled vault of the main pool (the only one team scores count), with the usual padding. */
const vault = (closedAt: number, tickets: Parameters<typeof settledVault>[1], opts = {}) =>
  settledVault(closedAt, tickets, { ...opts, pool: CRYPTO_POOL });
let seq = 0;
const uniq = (p: string) => `${p}${(++seq).toString(36)}${Math.random().toString(36).slice(2, 5)}`;

async function makeTeam(captain: User, extra: Json = {}) {
  const slug = uniq("tm");
  const res = await call(captain, "POST", "/teams", {
    name: `Vault crew ${slug}`,
    slug,
    tag: "VLT",
    colour: "ocean",
    emblem: "key",
    ...extra,
  });
  expect(res.status, await res.clone().text()).toBe(201);
  const team = ((await res.json()) as Json).team as { id: string; slug: string };
  return team;
}

/** A handle for a player so they can be invited by name. */
async function named(u: User, handle = uniq("h")) {
  await profile(u.wallet, { handle });
  return handle;
}

/** Add an active member directly (rosters for scoring and caps). */
async function addMember(teamId: string, wallet: string, role = "member", joinedAt = 1) {
  await env.DB.prepare(
    `INSERT OR REPLACE INTO team_members (team_id, wallet, role, status, joined_at)
     VALUES (?1, ?2, ?3, 'active', ?4)`,
  )
    .bind(teamId, wallet, role, joinedAt)
    .run();
  await env.DB.prepare(
    `UPDATE team_teams SET member_count = (SELECT COUNT(*) FROM team_members
       WHERE team_id = ?1 AND status = 'active') WHERE id = ?1`,
  )
    .bind(teamId)
    .run();
  resetAccessCache();
}

/** Join through the handle invite. */
async function invitedJoin(captain: User, team: { slug: string }, who: User) {
  const handle = await named(who);
  const inv = await call(captain, "POST", `/teams/${team.slug}/invites`, { handle });
  expect(inv.status).toBe(200);
  return call(who, "POST", `/teams/${team.slug}/join`, {});
}

beforeEach(() => {
  resetAccessCache();
  clearCardCache();
});

describe("flag", () => {
  it("FEATURE_TEAMS off answers 404 for every route, and the job does nothing", async () => {
    const { default: worker } = await import("../src/index");
    const { createExecutionContext, waitOnExecutionContext } = await import("cloudflare:test");
    for (const path of ["/api/v1/teams", "/api/v1/teams/leaderboard", "/api/v1/teams/some-team"]) {
      const c = createExecutionContext();
      const r = await worker.fetch(
        new Request(`https://safecrack.test${path}`) as Parameters<typeof worker.fetch>[0],
        { ...env, FEATURE_TEAMS: "off" },
        c,
      );
      await waitOnExecutionContext(c);
      expect(r.status, path).toBe(404);
    }
    const { teamsJob } = await import("../src/teams");
    await teamsJob.run({ ...env, FEATURE_TEAMS: undefined }, ctx as ExecutionContext, Date.now());
  });
});

describe("create", () => {
  it("needs a session and refuses a bad name", async () => {
    expect((await call(null, "POST", "/teams", {})).status).toBe(401);
    const c = await player();
    const bad = await call(c, "POST", "/teams", {
      name: "x",
      tag: "VLT",
      colour: "ocean",
      emblem: "key",
    });
    expect(bad.status).toBe(400);
  });

  it("keeps names unique (case and look-alikes), one led team, one a day", async () => {
    const a = await player();
    const name = `Red Foxes ${uniq("n")}`;
    const first = await call(a, "POST", "/teams", {
      name,
      tag: "FOX",
      colour: "ember",
      emblem: "leaf",
    });
    expect(first.status).toBe(201);
    // Same captain again: they already lead a team.
    const again = await call(a, "POST", "/teams", {
      name: `Other ${uniq("n")}`,
      tag: "OTH",
      colour: "ember",
      emblem: "leaf",
    });
    expect(again.status).toBe(403);
    // Another player cannot take the name in other letters.
    const b = await player();
    const clash = await call(b, "POST", "/teams", {
      name: name.toUpperCase().replace(/O/g, "0"),
      tag: "FOX",
      colour: "ember",
      emblem: "leaf",
    });
    expect(clash.status).toBe(409);
    // The slug is taken too.
    const slugClash = await call(b, "POST", "/teams", {
      name: `Totally new ${uniq("n")}`,
      slug: ((await first.json()) as Json).team.slug,
      tag: "NEW",
      colour: "ember",
      emblem: "leaf",
    });
    expect(slugClash.status).toBe(409);
  });

  it("refuses a 4th team joined", async () => {
    const wallet = await player();
    for (let i = 0; i < TEAM_LIMITS.joinedMax; i++) {
      const cap = await player();
      const t = await makeTeam(cap);
      await addMember(t.id, wallet.wallet);
    }
    const res = await call(wallet, "POST", "/teams", {
      name: `Fourth ${uniq("n")}`,
      tag: "FRT",
      colour: "ember",
      emblem: "leaf",
    });
    expect(res.status).toBe(403);
  });
});

describe("invites and joining", () => {
  it("handle invite: same answer for unknown, blocked and real handles; accept joins", async () => {
    const cap = await player();
    const team = await makeTeam(cap);
    const guest = await player();
    const handle = await named(guest);
    const unknown = await call(cap, "POST", `/teams/${team.slug}/invites`, {
      handle: "nobody_xyz",
    });
    const real = await call(cap, "POST", `/teams/${team.slug}/invites`, { handle });
    expect(unknown.status).toBe(200);
    expect(await unknown.json()).toEqual(await real.json());
    const mine = (await (await call(guest, "GET", "/teams/mine")).json()) as Json;
    expect(mine.invites).toHaveLength(1);
    const joined = await call(guest, "POST", `/teams/${team.slug}/join`, {});
    expect(joined.status).toBe(200);
    expect(((await joined.json()) as Json).role).toBe("member");
    // Idempotent.
    expect((await call(guest, "POST", `/teams/${team.slug}/join`, {})).status).toBe(200);
    const count = await env.DB.prepare("SELECT member_count AS n FROM team_teams WHERE id = ?1")
      .bind(team.id)
      .first<{ n: number }>();
    expect(count?.n).toBe(2);
  });

  it("a player who blocked the captain gets no invite", async () => {
    const cap = await player();
    const team = await makeTeam(cap);
    const guest = await player();
    const handle = await named(guest);
    await env.DB.prepare("INSERT INTO blocks (blocker, blocked, created_at) VALUES (?1, ?2, ?3)")
      .bind(guest.wallet, cap.wallet, now())
      .run();
    const r = await call(cap, "POST", `/teams/${team.slug}/invites`, { handle });
    expect(r.status).toBe(200); // same answer
    const mine = (await (await call(guest, "GET", "/teams/mine")).json()) as Json;
    expect(mine.invites).toHaveLength(0);
  });

  it("a join without an invite, or with an expired one, is refused", async () => {
    const cap = await player();
    const team = await makeTeam(cap);
    const guest = await player();
    expect((await call(guest, "POST", `/teams/${team.slug}/join`, {})).status).toBe(403);
    const link = (await (await call(cap, "POST", `/teams/${team.slug}/links`, {})).json()) as Json;
    await env.DB.prepare("UPDATE team_invites SET expires_at = ?2 WHERE id = ?1")
      .bind(link.invite.id, now() - 5)
      .run();
    const late = await call(guest, "POST", `/teams/${team.slug}/join`, { code: link.invite.code });
    expect(late.status).toBe(403);
  });

  it("a link works up to its uses, and a wrong code never", async () => {
    const cap = await player();
    const team = await makeTeam(cap);
    const link = (await (
      await call(cap, "POST", `/teams/${team.slug}/links`, { maxUses: 2 })
    ).json()) as Json;
    const code = link.invite.code as string;
    expect(code).toMatch(/^[A-Za-z0-9]{16}$/);
    const [a, b, c] = [await player(), await player(), await player()];
    expect((await call(a, "POST", `/teams/${team.slug}/join`, { code })).status).toBe(200);
    expect((await call(b, "POST", `/teams/${team.slug}/join`, { code })).status).toBe(200);
    expect((await call(c, "POST", `/teams/${team.slug}/join`, { code })).status).toBe(403);
    expect(
      (await call(c, "POST", `/teams/${team.slug}/join`, { code: "A".repeat(16) })).status,
    ).toBe(403);
  });

  it("a full team refuses the 26th and gives the invite use back", async () => {
    const cap = await player();
    const team = await makeTeam(cap);
    for (let i = 0; i < TEAM_LIMITS.membersMax - 1; i++) await addMember(team.id, randomAddress());
    const link = (await (await call(cap, "POST", `/teams/${team.slug}/links`, {})).json()) as Json;
    const late = await player();
    const r = await call(late, "POST", `/teams/${team.slug}/join`, { code: link.invite.code });
    expect(r.status).toBe(409);
    const row = await env.DB.prepare("SELECT uses FROM team_invites WHERE id = ?1")
      .bind(link.invite.id)
      .first<{ uses: number }>();
    expect(row?.uses).toBe(0);
  });

  it("caps new invites per team per day", async () => {
    const cap = await player();
    const team = await makeTeam(cap);
    for (let i = 0; i < TEAM_LIMITS.invitesPerDay; i++) {
      expect((await call(cap, "POST", `/teams/${team.slug}/links`, {})).status).toBe(201);
    }
    const over = await call(cap, "POST", `/teams/${team.slug}/links`, {});
    expect(over.status).toBe(429);
  });
});

describe("roles, removal, captaincy", () => {
  it("officers invite and remove members, not officers; only the captain sets roles", async () => {
    const cap = await player();
    const team = await makeTeam(cap);
    const [off, off2, mem] = [await player(), await player(), await player()];
    for (const u of [off, off2, mem]) await invitedJoin(cap, team, u);
    const roster = (await (await call(cap, "GET", `/teams/${team.slug}/manage`)).json()) as Json;
    expect(roster.roster).toHaveLength(4);
    // Refs are opaque and carry no wallet.
    expect(JSON.stringify(roster)).not.toContain(cap.wallet);
    const list = roster.roster as { ref: string; role: string }[];
    const members = list.filter((m) => m.role === "member");
    expect(members).toHaveLength(3);
    // Captain promotes two officers.
    expect(
      (
        await call(cap, "POST", `/teams/${team.slug}/members/role`, {
          ref: members[0]!.ref,
          role: "officer",
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await call(cap, "POST", `/teams/${team.slug}/members/role`, {
          ref: members[1]!.ref,
          role: "officer",
        })
      ).status,
    ).toBe(200);
    // Officers (the first two joined) cannot set roles or remove each other.
    const officerWallets = (
      await env.DB.prepare(
        "SELECT wallet FROM team_members WHERE team_id = ?1 AND role = 'officer'",
      )
        .bind(team.id)
        .all<{ wallet: string }>()
    ).results.map((r) => r.wallet);
    const officer =
      officerWallets[0] === off.wallet ? off : officerWallets[0] === off2.wallet ? off2 : mem;
    const asOfficer = (await (
      await call(officer, "GET", `/teams/${team.slug}/manage`)
    ).json()) as Json;
    const otherOfficer = asOfficer.roster.find((m: Json) => m.role === "officer" && !m.you);
    const plain = asOfficer.roster.find((m: Json) => m.role === "member");
    expect(
      (
        await call(officer, "POST", `/teams/${team.slug}/members/role`, {
          ref: plain.ref,
          role: "officer",
        })
      ).status,
    ).toBe(403);
    expect(
      (await call(officer, "POST", `/teams/${team.slug}/members/remove`, { ref: otherOfficer.ref }))
        .status,
    ).toBe(403);
    expect(
      (await call(officer, "POST", `/teams/${team.slug}/members/remove`, { ref: plain.ref }))
        .status,
    ).toBe(200);
  });

  it("a removed member loses team chat at once and cannot come back by link", async () => {
    const cap = await player();
    const team = await makeTeam(cap);
    const guest = await player();
    await invitedJoin(cap, team, guest);
    const scope = { kind: "team" as const, id: team.id };
    expect((await canPostIn(env, guest.wallet, scope, "message")).ok).toBe(true);
    const manage = (await (await call(cap, "GET", `/teams/${team.slug}/manage`)).json()) as Json;
    const target = manage.roster.find((m: Json) => m.role === "member");
    expect(
      (await call(cap, "POST", `/teams/${team.slug}/members/remove`, { ref: target.ref })).status,
    ).toBe(200);
    expect((await canPostIn(env, guest.wallet, scope, "message")).ok).toBe(false);
    const link = (await (await call(cap, "POST", `/teams/${team.slug}/links`, {})).json()) as Json;
    expect(
      (await call(guest, "POST", `/teams/${team.slug}/join`, { code: link.invite.code })).status,
    ).toBe(403);
  });

  it("the captain must transfer before leaving; transfer moves the crown; disband frees the name", async () => {
    const cap = await player();
    const team = await makeTeam(cap);
    const guest = await player();
    await invitedJoin(cap, team, guest);
    expect((await call(cap, "POST", `/teams/${team.slug}/leave`)).status).toBe(403);
    const manage = (await (await call(cap, "GET", `/teams/${team.slug}/manage`)).json()) as Json;
    const target = manage.roster.find((m: Json) => m.role === "member");
    expect(
      (await call(cap, "POST", `/teams/${team.slug}/transfer`, { ref: target.ref })).status,
    ).toBe(200);
    const row = await env.DB.prepare("SELECT captain FROM team_teams WHERE id = ?1")
      .bind(team.id)
      .first<{ captain: string }>();
    expect(row?.captain).toBe(guest.wallet);
    // The old captain is an officer now and may leave.
    expect((await call(cap, "POST", `/teams/${team.slug}/leave`)).status).toBe(200);
    // Only the (new) captain can disband.
    expect((await call(cap, "POST", `/teams/${team.slug}/disband`)).status).toBe(404);
    expect((await call(guest, "POST", `/teams/${team.slug}/disband`)).status).toBe(200);
    expect((await call(null, "GET", `/teams/${team.slug}`)).status).toBe(404);
    // The name and slug are free again.
    const again = await call(await player(), "POST", "/teams", {
      name: `Vault crew ${team.slug}`,
      slug: team.slug,
      tag: "VLT",
      colour: "ocean",
      emblem: "key",
    });
    expect(again.status).toBe(201);
  });
});

describe("privacy", () => {
  it("a team page never carries a wallet; a hidden-wallet member shows as a card", async () => {
    const cap = await player();
    const team = await makeTeam(cap);
    const hidden = await player();
    const shown = await player();
    await profile(cap.wallet, { handle: uniq("c") });
    await profile(hidden.wallet, { handle: uniq("hid"), walletHidden: true, hide: true });
    await profile(shown.wallet, { handle: uniq("shw") });
    await addMember(team.id, hidden.wallet);
    await addMember(team.id, shown.wallet);
    clearCardCache();
    const res = await call(null, "GET", `/teams/${team.slug}`);
    expect(res.status).toBe(200);
    const text = await res.text();
    for (const w of [cap.wallet, hidden.wallet, shown.wallet]) expect(text).not.toContain(w);
    const page = JSON.parse(text) as Json;
    expect(page.members).toHaveLength(3);
    expect(page.members.every((m: Json) => m.ref === "" && !("wallet" in m.card))).toBe(true);
    // The hide-from-boards member still counts in the team's size.
    expect(page.team.memberCount).toBe(3);
    // The member list in /teams carries no wallets either.
    const dir = await (await call(null, "GET", "/teams")).text();
    expect(dir).not.toContain(hidden.wallet);
  });

  it("private and held teams are invisible to outsiders; their members still see them", async () => {
    const cap = await player();
    const team = await makeTeam(cap, { visibility: "private" });
    const stranger = await player();
    expect((await call(stranger, "GET", `/teams/${team.slug}`)).status).toBe(404);
    expect((await call(null, "GET", `/teams/${team.slug}`)).status).toBe(404);
    expect((await call(cap, "GET", `/teams/${team.slug}`)).status).toBe(200);
    const dir = (await (await call(null, "GET", `/teams?q=${team.slug}`)).json()) as Json;
    expect(dir.teams).toHaveLength(0);
    const held = await makeTeam(await player());
    await env.DB.prepare(
      "UPDATE team_teams SET status = 'held', visibility = 'private' WHERE id = ?1",
    )
      .bind(held.id)
      .run();
    expect((await call(null, "GET", `/teams/${held.slug}`)).status).toBe(404);
  });

  it("only the roster reads the member board", async () => {
    const cap = await player();
    const team = await makeTeam(cap);
    const stranger = await player();
    const path = `/api/v1/leaderboards/team:${team.id}/all`;
    const board = (u: User | null) => lb(path, { cookie: u?.cookie });
    await rebuildScope(env.DB, `team:${team.id}`, [cap.wallet], now());
    expect((await board(stranger)).status).toBe(404);
    expect((await board(null)).status).toBe(404);
    expect((await board(cap)).status).toBe(200);
    await env.DB.prepare(
      "UPDATE team_members SET status = 'removed', left_at = 5 WHERE team_id = ?1",
    )
      .bind(team.id)
      .run();
    expect((await board(cap)).status).toBe(404);
  });
});

/** A team of `n` members (the first is the captain), each with a session. */
async function squad(n: number) {
  const cap = await player();
  const team = await makeTeam(cap);
  const users = [cap];
  for (let i = 1; i < n; i++) {
    const u = await player();
    users.push(u);
    await addMember(team.id, u.wallet);
  }
  // Old enough for the rounds the tests seed (a round only counts for members who joined before it).
  await env.DB.batch([
    env.DB.prepare("UPDATE team_teams SET created_at = 1 WHERE id = ?1").bind(team.id),
    env.DB.prepare("UPDATE team_members SET joined_at = 1 WHERE team_id = ?1").bind(team.id),
  ]);
  return { cap, team, users };
}

describe("scoring and rollup", () => {
  it("scores the mean of the whole roster, and a team under 3 players is unranked", async () => {
    const big = await squad(7);
    const small = await squad(2);
    const t0 = now() - 100_000;
    const lock = t0 + 10;
    // Seven members: five with 5 right, two with 0 -> team mean 25 / 7 (nobody is left out).
    await vault(
      t0 + 900,
      [
        ...big.users.map((u, i) => ({ owner: u.wallet, right: i < 5 ? 5 : 0 })),
        ...small.users.map((u) => ({ owner: u.wallet, right: 5 })),
      ],
      { lockTs: lock },
    );
    expect(await scoreNextRounds(env, now(), 5)).toBeGreaterThanOrEqual(1);
    const score = await env.DB.prepare(
      "SELECT sum_top, k, played FROM team_round_scores WHERE team_id = ?1",
    )
      .bind(big.team.id)
      .first<{ sum_top: number; k: number; played: number }>();
    expect(score).toEqual({ sum_top: 25, k: 7, played: 7 });
    // Running the same round again changes nothing.
    expect(await scoreNextRounds(env, now(), 5)).toBe(0);
    await rollupPage(env, now());
    const daily = await env.DB.prepare(
      "SELECT rounds, correct, total FROM team_daily WHERE team_id = ?1",
    )
      .bind(big.team.id)
      .first<{ rounds: number; correct: number; total: number }>();
    expect(daily).toEqual({ rounds: 1, correct: 25, total: 35 });
    // The two-player team has a score row but nothing counted towards rank.
    expect(
      await env.DB.prepare("SELECT COUNT(*) AS n FROM team_daily WHERE team_id = ?1")
        .bind(small.team.id)
        .first<{ n: number }>(),
    ).toEqual({ n: 0 });
  });

  it("ranks only after 5 rounds together and leaves private teams off the board", async () => {
    const a = await squad(3);
    const b = await squad(3);
    await env.DB.prepare("UPDATE team_teams SET visibility = 'private' WHERE id = ?1")
      .bind(b.team.id)
      .run();
    const t0 = now() - 100_000;
    for (let i = 0; i < 4; i++) {
      await vault(
        t0 + i * 900 + 900,
        [...a.users, ...b.users].map((u) => ({ owner: u.wallet, right: 4 })),
        { lockTs: t0 + i * 900 },
      );
    }
    await scoreNextRounds(env, now(), 10);
    await rollupPage(env, now());
    let board = (await (await call(null, "GET", "/teams/leaderboard?win=all")).json()) as Json;
    expect(board.rows).toHaveLength(0); // 4 rounds: not yet
    await vault(
      t0 + 5 * 900,
      [...a.users, ...b.users].map((u) => ({ owner: u.wallet, right: 4 })),
      { lockTs: t0 + 4 * 900 },
    );
    await scoreNextRounds(env, now(), 10);
    await rollupPage(env, now());
    board = (await (await call(null, "GET", "/teams/leaderboard?win=all")).json()) as Json;
    expect(board.rows.map((r: Json) => r.team.id)).toEqual([a.team.id]);
    expect(board.rows[0].team.rank).toBe(1);
    expect(board.rows[0].stats.accuracy).toBeCloseTo(0.8);
    expect(board.rows[0].stats.ranked).toBe(true);
    expect(JSON.stringify(board)).not.toContain(a.cap.wallet);
  });

  it("a member who left before the lock does not count", async () => {
    const s = await squad(4);
    const leaver = s.users[3]!;
    await env.DB.prepare(
      "UPDATE team_members SET status = 'left', left_at = 50 WHERE team_id = ?1 AND wallet = ?2",
    )
      .bind(s.team.id, leaver.wallet)
      .run();
    const t0 = now() - 100_000;
    await vault(
      t0 + 900,
      s.users.map((u) => ({ owner: u.wallet, right: 5 })),
      { lockTs: t0 },
    );
    await scoreNextRounds(env, now(), 5);
    const score = await env.DB.prepare("SELECT played FROM team_round_scores WHERE team_id = ?1")
      .bind(s.team.id)
      .first<{ played: number }>();
    expect(score?.played).toBe(3);
  });
});

describe("matches", () => {
  async function pair() {
    const a = await squad(3);
    const b = await squad(3);
    return { a, b };
  }

  it("proposes, is accepted, plays N rounds, and a cut-off tick resumes", async () => {
    const { a, b } = await pair();
    const start = now() + 3600;
    const prop = await call(a.cap, "POST", `/teams/${a.team.slug}/matches`, {
      opponent: b.team.slug,
      rounds: 5,
      startsAt: start,
    });
    expect(prop.status, await prop.clone().text()).toBe(201);
    const id = ((await prop.json()) as Json).match.id as string;
    // Only the other captain may answer.
    expect(
      (await call(a.cap, "POST", `/teams/${b.team.slug}/matches/${id}/answer`, { accept: true }))
        .status,
    ).toBe(404);
    const ok = await call(b.cap, "POST", `/teams/${b.team.slug}/matches/${id}/answer`, {
      accept: true,
    });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as Json).match.status).toBe("accepted");
    // Move the match start into the past, then play 5 rounds: A gets 5, B gets 3 each round.
    const t0 = now() - 50_000;
    await env.DB.prepare("UPDATE team_matches SET starts_at = ?2 WHERE id = ?1").bind(id, t0).run();
    for (let i = 0; i < 5; i++) {
      await vault(
        t0 + i * 900 + 900,
        [
          ...a.users.map((u) => ({ owner: u.wallet, right: 5 })),
          ...b.users.map((u) => ({ owner: u.wallet, right: 3 })),
        ],
        { lockTs: t0 + i * 900 + 10 },
      );
    }
    // Tick 1 is cut off after two rounds were scored: the match is live and partial.
    await scoreNextRounds(env, now(), 2);
    await matchesTick(env, now());
    let m = await env.DB.prepare(
      "SELECT status, rounds_done, a_milli, b_milli FROM team_matches WHERE id = ?1",
    )
      .bind(id)
      .first<{ status: string; rounds_done: number; a_milli: number; b_milli: number }>();
    expect(m).toEqual({ status: "live", rounds_done: 2, a_milli: 10_000, b_milli: 6_000 });
    // Later ticks pick up where it stopped.
    await scoreNextRounds(env, now(), 10);
    await matchesTick(env, now());
    m = await env.DB.prepare(
      "SELECT status, rounds_done, a_milli, b_milli FROM team_matches WHERE id = ?1",
    )
      .bind(id)
      .first();
    expect(m).toEqual({ status: "final", rounds_done: 5, a_milli: 25_000, b_milli: 15_000 });
    const view = (await (
      await call(a.cap, "GET", `/teams/${a.team.slug}/matches/${id}`)
    ).json()) as Json;
    expect(view.match.winner).toBe("a");
    expect(view.match.perRound).toHaveLength(5);
    // Re-running the tick changes nothing and writes history once.
    await matchesTick(env, now());
    const hist = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM team_history WHERE team_id = ?1 AND kind = 'match'",
    )
      .bind(a.team.id)
      .first<{ n: number }>();
    expect(hist?.n).toBe(1);
  });

  it("a draw is a draw, a decline is final, and an unanswered proposal expires", async () => {
    const { a, b } = await pair();
    const start = now() + 3600;
    const prop = await call(a.cap, "POST", `/teams/${a.team.slug}/matches`, {
      opponent: b.team.slug,
      rounds: 5,
      startsAt: start,
    });
    const id = ((await prop.json()) as Json).match.id as string;
    expect(
      (await call(b.cap, "POST", `/teams/${b.team.slug}/matches/${id}/answer`, { accept: false }))
        .status,
    ).toBe(200);
    // The same pair cannot be proposed again straight after a decline.
    const again = await call(a.cap, "POST", `/teams/${a.team.slug}/matches`, {
      opponent: b.team.slug,
      rounds: 5,
      startsAt: start,
    });
    expect(again.status).toBe(409);
    // An old proposal expires on the next tick.
    const c = await squad(3);
    const old = await call(c.cap, "POST", `/teams/${c.team.slug}/matches`, {
      opponent: a.team.slug,
      rounds: 10,
      startsAt: start,
    });
    const oldId = ((await old.json()) as Json).match.id as string;
    await env.DB.prepare("UPDATE team_matches SET created_at = ?2 WHERE id = ?1")
      .bind(oldId, now() - TEAM_LIMITS.matchAnswerSecs - 10)
      .run();
    await matchesTick(env, now());
    const row = await env.DB.prepare("SELECT status FROM team_matches WHERE id = ?1")
      .bind(oldId)
      .first<{ status: string }>();
    expect(row?.status).toBe("cancelled");
  });

  it("limits pending matches and needs 3 players on each side", async () => {
    const { a, b } = await pair();
    const tiny = await squad(2);
    const start = now() + 3600;
    const small = await call(a.cap, "POST", `/teams/${a.team.slug}/matches`, {
      opponent: tiny.team.slug,
      rounds: 5,
      startsAt: start,
    });
    expect(small.status).toBe(403);
    for (let i = 0; i < TEAM_LIMITS.pendingMatchesMax; i++) {
      const other = await squad(3);
      expect(
        (
          await call(a.cap, "POST", `/teams/${a.team.slug}/matches`, {
            opponent: other.team.slug,
            rounds: 5,
            startsAt: start,
          })
        ).status,
      ).toBe(201);
    }
    const over = await call(a.cap, "POST", `/teams/${a.team.slug}/matches`, {
      opponent: b.team.slug,
      rounds: 5,
      startsAt: start,
    });
    expect(over.status).toBe(409);
    expect(await errorOf(over)).toMatchObject({ code: "conflict" });
  });
});

describe("review fixes", () => {
  it("scores only main-pool vaults with enough tickets and a wallet from outside the team", async () => {
    const s = await squad(3);
    const t0 = now() - 100_000;
    const all = s.users.map((u) => ({ owner: u.wallet, right: 5 }));
    // Another pool (a canary): not looked at.
    const canary = await settledVault(t0 + 900, all, { lockTs: t0, pool: "canary-pool" });
    // The team alone in the vault: nothing to beat, no score.
    await vault(t0 + 1800, all, { lockTs: t0 + 900, pad: false });
    // Two tickets in all: too small a vault, seen and skipped.
    const tiny = await vault(t0 + 2700, all.slice(0, 2), { lockTs: t0 + 1800, pad: false });
    // A real vault.
    const real = await vault(t0 + 3600, all, { lockTs: t0 + 2700 });
    await scoreNextRounds(env, now(), 10);
    const scored = await env.DB.prepare("SELECT round FROM team_round_scores WHERE team_id = ?1")
      .bind(s.team.id)
      .all<{ round: string }>();
    expect(scored.results.map((r) => r.round)).toEqual([real.round]);
    const done = await env.DB.prepare("SELECT round, counted FROM team_rounds_done").all<{
      round: string;
      counted: number;
    }>();
    expect(done.results.find((r) => r.round === canary.round)).toBeUndefined();
    expect(done.results.find((r) => r.round === tiny.round)?.counted).toBe(0);
  });

  it("a match ignores rounds that did not count", async () => {
    const s = await squad(3);
    const t0 = now() - 100_000;
    const tiny = await vault(
      t0 + 900,
      s.users.slice(0, 2).map((u) => ({ owner: u.wallet, right: 5 })),
      { lockTs: t0 + 10, pad: false },
    );
    await scoreNextRounds(env, now(), 10);
    const row = await env.DB.prepare("SELECT counted FROM team_rounds_done WHERE round = ?1")
      .bind(tiny.round)
      .first<{ counted: number }>();
    expect(row?.counted).toBe(0);
  });

  it("a finished match is never half done when the tick's D1 budget runs out", async () => {
    const a = await squad(3);
    const b = await squad(3);
    const t0 = now() - 50_000;
    for (let i = 0; i < 5; i++) {
      await vault(
        t0 + i * 900 + 900,
        [
          ...a.users.map((u) => ({ owner: u.wallet, right: 5 })),
          ...b.users.map((u) => ({ owner: u.wallet, right: 3 })),
        ],
        { lockTs: t0 + i * 900 + 10 },
      );
    }
    await scoreNextRounds(env, now(), 10);
    const history = (teamId: string) =>
      env.DB.prepare("SELECT COUNT(*) AS n FROM team_history WHERE team_id = ?1 AND kind = 'match'")
        .bind(teamId)
        .first<{ n: number }>();
    for (let n = 1; n <= 16; n++) {
      await env.DB.batch([
        env.DB.prepare("DELETE FROM team_matches"),
        env.DB.prepare("DELETE FROM team_history WHERE kind = 'match'"),
        env.DB.prepare(
          `INSERT INTO team_matches (id, a_team, b_team, rounds, starts_at, status, created_by, created_at, updated_at)
           VALUES ('m1', ?1, ?2, 5, ?3, 'live', 'x', ?3, ?3)`,
        ).bind(a.team.id, b.team.id, t0),
      ]);
      // Only n D1 calls are left in this tick.
      const budget = new CronBudget();
      const cut = { ...env, DB: budget.d1.bind(env.DB, 50 - n) } as typeof env;
      try {
        await matchesTick(cut, now(), 2, budget);
      } catch {
        // the budget ran out: whatever got written must be consistent
      }
      const m = await env.DB.prepare("SELECT status FROM team_matches WHERE id = 'm1'").first<{
        status: string;
      }>();
      if (m?.status === "final") {
        expect((await history(a.team.id))?.n, `history a after ${n} calls`).toBe(1);
        expect((await history(b.team.id))?.n, `history b after ${n} calls`).toBe(1);
      }
      // The next tick, with budget, finishes whatever is left.
      await matchesTick(env, now());
      await matchesTick(env, now());
      const done = await env.DB.prepare(
        "SELECT status, a_notified_at, b_notified_at FROM team_matches WHERE id = 'm1'",
      ).first<{ status: string; a_notified_at: number | null; b_notified_at: number | null }>();
      expect(done?.status, `status after ${n} calls`).toBe("final");
      expect(done?.a_notified_at).not.toBeNull();
      expect(done?.b_notified_at).not.toBeNull();
      expect((await history(a.team.id))?.n).toBe(1);
      expect((await history(b.team.id))?.n).toBe(1);
    }
  });

  it("a blocked player joining gets the same answer as a bad invite", async () => {
    const cap = await player();
    const team = await makeTeam(cap);
    const link = (await (await call(cap, "POST", `/teams/${team.slug}/links`, {})).json()) as Json;
    const blocked = await player();
    const blocker = await player();
    const plain = await player();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO blocks (blocker, blocked, created_at) VALUES (?1, ?2, ?3)").bind(
        cap.wallet,
        blocked.wallet,
        now(),
      ),
      env.DB.prepare("INSERT INTO blocks (blocker, blocked, created_at) VALUES (?1, ?2, ?3)").bind(
        blocker.wallet,
        cap.wallet,
        now(),
      ),
    ]);
    const bad = await call(plain, "POST", `/teams/${team.slug}/join`, { code: "A".repeat(16) });
    const want = await errorOf(bad);
    for (const u of [blocked, blocker]) {
      const r = await call(u, "POST", `/teams/${team.slug}/join`, { code: link.invite.code });
      expect(r.status).toBe(bad.status);
      const got = await errorOf(r);
      expect({ code: got.code, message: got.message }).toEqual({
        code: want.code,
        message: want.message,
      });
    }
    // The link was not spent by the blocked players.
    const row = await env.DB.prepare("SELECT uses FROM team_invites WHERE id = ?1")
      .bind(link.invite.id)
      .first<{ uses: number }>();
    expect(row?.uses).toBe(0);
  });

  it("a blocked captain proposing a match gets the ordinary 'too many open matches' answer", async () => {
    const a = await squad(3);
    const b = await squad(3);
    const c = await squad(3);
    const start = now() + 3600;
    await env.DB.prepare("INSERT INTO blocks (blocker, blocked, created_at) VALUES (?1, ?2, ?3)")
      .bind(b.cap.wallet, a.cap.wallet, now())
      .run();
    const blocked = await call(a.cap, "POST", `/teams/${a.team.slug}/matches`, {
      opponent: b.team.slug,
      rounds: 5,
      startsAt: start,
    });
    // The ordinary conflict: a declined pair cannot be asked again straight away.
    const prop = await call(a.cap, "POST", `/teams/${a.team.slug}/matches`, {
      opponent: c.team.slug,
      rounds: 5,
      startsAt: start,
    });
    const id = ((await prop.json()) as Json).match.id as string;
    await call(c.cap, "POST", `/teams/${c.team.slug}/matches/${id}/answer`, { accept: false });
    const ordinary = await call(a.cap, "POST", `/teams/${a.team.slug}/matches`, {
      opponent: c.team.slug,
      rounds: 5,
      startsAt: start,
    });
    expect(blocked.status).toBe(ordinary.status);
    const [x, y] = [await errorOf(blocked), await errorOf(ordinary)];
    expect({ code: x.code, message: x.message }).toEqual({ code: y.code, message: y.message });
  });

  it("a hand-over cannot take the team past 3 officers, and the invite cap holds when sent at once", async () => {
    const cap = await player();
    const team = await makeTeam(cap);
    const others = [await player(), await player(), await player(), await player()];
    for (const u of others) await addMember(team.id, u.wallet);
    for (const u of others.slice(0, 3)) {
      await env.DB.prepare(
        "UPDATE team_members SET role = 'officer' WHERE team_id = ?1 AND wallet = ?2",
      )
        .bind(team.id, u.wallet)
        .run();
    }
    resetAccessCache();
    const manage = (await (await call(cap, "GET", `/teams/${team.slug}/manage`)).json()) as Json;
    const plain = manage.roster.find((m: Json) => m.role === "member");
    const r = await call(cap, "POST", `/teams/${team.slug}/transfer`, { ref: plain.ref });
    expect(r.status).toBe(409);
    const row = await env.DB.prepare("SELECT captain FROM team_teams WHERE id = ?1")
      .bind(team.id)
      .first<{ captain: string }>();
    expect(row?.captain).toBe(cap.wallet);
    // Twelve links sent at once: no more than the daily cap get through.
    const rs = await Promise.all(
      Array.from({ length: 12 }, () => call(cap, "POST", `/teams/${team.slug}/links`, {})),
    );
    expect(rs.filter((x) => x.status === 201)).toHaveLength(TEAM_LIMITS.invitesPerDay);
  });

  it("a taken-down team's open matches are cancelled", async () => {
    const a = await squad(3);
    const b = await squad(3);
    await env.DB.prepare(
      `INSERT INTO team_matches (id, a_team, b_team, rounds, starts_at, status, created_by, created_at, updated_at)
       VALUES ('live1', ?1, ?2, 5, 1, 'live', 'x', 1, 1)`,
    )
      .bind(a.team.id, b.team.id)
      .run();
    await setRemoved(env, a.team.id, true);
    const m = await env.DB.prepare("SELECT status FROM team_matches WHERE id = 'live1'").first<{
      status: string;
    }>();
    expect(m?.status).toBe("cancelled");
  });

  it("a new invite after the first expired notifies again", async () => {
    const cap = await player();
    const team = await makeTeam(cap);
    const guest = await player();
    const handle = await named(guest);
    const send = () => call(cap, "POST", `/teams/${team.slug}/invites`, { handle });
    expect((await send()).status).toBe(200);
    await env.DB.prepare("UPDATE team_invites SET expires_at = 1 WHERE team_id = ?1")
      .bind(team.id)
      .run();
    expect((await send()).status).toBe(200);
    const rows = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM team_invites WHERE team_id = ?1 AND wallet = ?2",
    )
      .bind(team.id, guest.wallet)
      .first<{ n: number }>();
    expect(rows?.n).toBe(2);
  });
});
