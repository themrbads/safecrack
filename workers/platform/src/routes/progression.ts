// Owned by workstream: progression. XP, levels, streaks, quests, achievements and the
// personal feed. All numbers come from chain data via src/progression/evaluate.ts; the only
// thing a player does here is claim a finished quest's XP. Off unless FEATURE_PROGRESSION=on.
import {
  ACHIEVEMENTS,
  achievementById,
  comingSoonQuests,
  dailyKey,
  dayKey,
  type EarnedAchievement,
  levelProgress,
  parseQuestInstanceId,
  periodBounds,
  type QuestDef,
  type QuestState,
  type QuestView,
  questById,
  questInstanceId,
  questSet,
  RULES_VERSION,
  type StreakView,
  weeklyKey,
} from "@safecrack/shared";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { requireSession } from "../auth/session";
import { nowSecs } from "../lib/db";
import type { AppBindings } from "../lib/env";
import { ApiException } from "../lib/errors";
import { describeRoute } from "../lib/openapi";
import { localLimit } from "../lib/rate-limit";
import { zAddress } from "../lib/validate";
import { canView, targetByWallet, walletHidden } from "../profiles/store";
import { emptyPeriod, emptyState, type FoldState, type PeriodAgg } from "../progression/fold";
import { evaluateRounds, findDirtyRounds, loadSeasons, parsePeriod } from "../progression/evaluate";
import { ingestExternalEvent } from "../progression/external";
import { questStatus } from "../progression/quests";

export const progressionRoutes = new Hono<AppBindings>();

const off = (c: Context<AppBindings>) => c.env.FEATURE_PROGRESSION !== "on";
progressionRoutes.use("/progress/*", async (c, next) => (off(c) ? notFound() : next()));
for (const p of [
  "/quests",
  "/quests/*",
  "/achievements",
  "/streaks/*",
  "/feed/*",
  "/internal/progression/*",
]) {
  progressionRoutes.use(p, async (c, next) => (off(c) ? notFound() : next()));
}
function notFound(): never {
  throw new ApiException("not_found", "Route not found");
}

/** The session's wallet, or null when signed out (for routes that work both ways). */
async function optionalWallet(c: Context<AppBindings>): Promise<string | null> {
  try {
    await requireSession(c, async () => {});
    return c.get("wallet") ?? null;
  } catch {
    return null;
  }
}

interface ProgressRow {
  wallet: string;
  xp_total: number;
  xp_derived: number;
  xp_quests: number;
  state: string;
  updated_at: number;
}

const DAY = 86_400;

/** Streaks as of `now`: a day streak is broken once a day is missed beyond the freeze. */
export function liveStreaks(s: FoldState, now: number): StreakView {
  const today = dayKey(now);
  const gap = s.day.last
    ? Math.round((Date.parse(today) - Date.parse(s.day.last)) / (DAY * 1000))
    : null;
  const alive = gap !== null && (gap <= 1 || (gap === 2 && s.day.freezes > 0));
  return {
    win: { current: s.win.current, best: s.win.best },
    day: {
      current: alive ? s.day.current : 0,
      best: s.day.best,
      freezes: s.day.freezes,
      playedToday: gap === 0,
      lastDay: s.day.last,
    },
  };
}

async function loadProgress(db: D1Database, wallet: string) {
  const row = await db
    .prepare(
      "SELECT wallet, xp_total, xp_derived, xp_quests, state, updated_at FROM player_progress WHERE wallet = ?",
    )
    .bind(wallet)
    .first<ProgressRow>();
  const state = row ? (JSON.parse(row.state) as FoldState) : emptyState();
  return { row, state };
}

async function earnedOf(db: D1Database, wallet: string): Promise<EarnedAchievement[]> {
  const rows = await db
    .prepare(
      "SELECT achievement_id, tier, earned_at, round, evidence FROM achievements_earned WHERE wallet = ? ORDER BY earned_at DESC, achievement_id",
    )
    .bind(wallet)
    .all<{
      achievement_id: string;
      tier: string;
      earned_at: number;
      round: string | null;
      evidence: string;
    }>();
  return rows.results.map((r) => ({
    id: r.achievement_id,
    tier: r.tier as EarnedAchievement["tier"],
    earnedAt: r.earned_at,
    round: r.round,
    evidence: JSON.parse(r.evidence) as string[],
  }));
}

async function progressView(db: D1Database, wallet: string, now: number, mine: boolean) {
  const [{ row, state }, achievements] = await Promise.all([
    loadProgress(db, wallet),
    earnedOf(db, wallet),
  ]);
  const xp = row?.xp_total ?? 0;
  const streaks = liveStreaks(state, now);
  return {
    wallet,
    level: levelProgress(xp),
    xp: { total: xp, fromPlay: row?.xp_derived ?? 0, fromQuests: row?.xp_quests ?? 0 },
    streaks: mine ? streaks : { win: streaks.win, day: { ...streaks.day, freezes: 0 } },
    totals: {
      rounds: state.rounds,
      tickets: state.tickets,
      calls: state.calls,
      correct: state.correct,
      perfect: state.perfect,
    },
    records: {
      bestWinStreak: state.win.best,
      bestDayStreak: state.day.best,
      bestDayCorrect: state.bestDayBefore,
    },
    achievements,
    rulesVersion: RULES_VERSION,
    updatedAt: row?.updated_at ?? null,
  };
}

/**
 * Reading someone else's progress by address must respect their privacy settings, or it would
 * undo hiding a wallet: a hidden wallet or a private profile is the same 404 the profiles routes
 * give, for everyone but the owner. If the lookup fails we can't tell, so it is a 404 too.
 */
async function assertVisible(c: Context<AppBindings>, wallet: string, viewer: string | null) {
  if (wallet === viewer) return;
  localLimit(`progress-read:${c.req.header("cf-connecting-ip") ?? "local"}`, 120, 60);
  try {
    const t = await targetByWallet(c.env.DB, wallet);
    // No profile row means nothing is hidden.
    if (!t || (!walletHidden(t) && canView(t, viewer ?? undefined))) return;
  } catch {
    /* fail closed */
  }
  throw new ApiException("not_found", "Profile not found");
}

// Public progress is the same for everyone for 30 s (it only changes when a round settles).
const publicCache = new Map<string, { at: number; body: unknown }>();
function remember(key: string, at: number, body: unknown) {
  if (publicCache.size > 500) publicCache.clear();
  publicCache.set(key, { at, body });
}

describeRoute({
  method: "get",
  path: "/api/v1/progress/me",
  summary: "My level, XP, streaks and badges",
  tags: ["progression"],
  auth: true,
});
progressionRoutes.get("/progress/me", requireSession, async (c) => {
  const wallet = c.get("wallet") as string;
  return c.json(await progressView(c.env.DB, wallet, nowSecs(), true));
});

describeRoute({
  method: "get",
  path: "/api/v1/progress/{wallet}",
  summary: "A player's public level, XP and badges",
  tags: ["progression"],
});
progressionRoutes.get("/progress/:wallet", async (c) => {
  const wallet = zAddress.safeParse(c.req.param("wallet"));
  if (!wallet.success) throw new ApiException("bad_request", "Not a Solana address");
  const now = nowSecs();
  await assertVisible(c, wallet.data, await optionalWallet(c));
  const hit = publicCache.get(wallet.data);
  if (hit && hit.at > now - 30) return c.json(hit.body);
  const body = await progressView(c.env.DB, wallet.data, now, false);
  remember(wallet.data, now, body);
  return c.json(body);
});

describeRoute({
  method: "get",
  path: "/api/v1/streaks/me",
  summary: "My winning and daily streaks",
  tags: ["progression"],
  auth: true,
});
progressionRoutes.get("/streaks/me", requireSession, async (c) => {
  const { state } = await loadProgress(c.env.DB, c.get("wallet") as string);
  return c.json({
    ...liveStreaks(state, nowSecs()),
    rules: {
      win: "A round counts when your best ticket in it got at least 3 of the 5 calls right. Rounds you skip don't break it; voided rounds don't count.",
      day: "Play at least one vault that settles on a UTC day. Each week you play earns one freeze (you can hold one), which covers a single missed day.",
    },
  });
});

// ---------- quests
async function periodRows(db: D1Database, wallet: string, keys: string[]) {
  if (!keys.length) return new Map<string, PeriodAgg>();
  const rows = await db
    .prepare(
      `SELECT period_key, rounds, tickets, calls, correct, data FROM progression_periods
       WHERE wallet = ? AND period_key IN (${keys.map(() => "?").join(",")})`,
    )
    .bind(wallet, ...keys)
    .all<{
      period_key: string;
      rounds: number;
      tickets: number;
      calls: number;
      correct: number;
      data: string;
    }>();
  return new Map(rows.results.map((r) => [r.period_key, parsePeriod(r)]));
}

function questView(
  wallet: string,
  periodKey: string,
  q: QuestDef,
  agg: PeriodAgg | undefined,
  claimed: Set<string>,
  now: number,
): QuestView {
  const bounds = periodBounds(periodKey) as { start: number; end: number };
  const st = questStatus(q, agg);
  const done = !!agg?.done[q.id];
  let state: QuestState = "active";
  if (claimed.has(`${periodKey}.${q.id}`)) state = "claimed";
  else if (bounds.end <= now) state = "expired";
  else if (done) state = "done";
  else if (st.locked) state = "locked";
  return {
    id: questInstanceId(wallet, periodKey, q.id),
    questId: q.id,
    periodKey,
    kind: q.kind,
    name: q.name,
    description: q.description,
    target: q.target,
    progress: done ? q.target : st.progress,
    xp: q.xp,
    state,
    endsAt: bounds.end,
    ...(st.note ? { note: st.note } : {}),
  };
}

/**
 * Today's and this week's period rows. Before the first round of a period the evaluator
 * hasn't created the row yet, so build the reference (last day's or last week's numbers)
 * the same way it will.
 */
async function currentPeriods(db: D1Database, wallet: string, state: FoldState, now: number) {
  const dk = dailyKey(now);
  const wk = weeklyKey(now);
  const lastDayKey = state.day.last ? `d-${state.day.last}` : null;
  const prevWeekKey = weeklyKey(now - 7 * DAY);
  const rows = await periodRows(db, wallet, [
    dk,
    wk,
    prevWeekKey,
    ...(lastDayKey ? [lastDayKey] : []),
  ]);
  const day =
    rows.get(dk) ??
    (lastDayKey && lastDayKey !== dk
      ? emptyPeriod([rows.get(lastDayKey)?.correct ?? 0])
      : emptyPeriod());
  const pw = rows.get(prevWeekKey);
  const week = rows.get(wk) ?? emptyPeriod(pw ? [pw.correct, pw.calls] : null);
  return { dk, wk, day, week };
}

describeRoute({
  method: "get",
  path: "/api/v1/quests",
  summary:
    "Today's and this week's challenges with progress (your session, or ?wallet= read-only) and history",
  tags: ["progression"],
});
progressionRoutes.get("/quests", async (c) => {
  const db = c.env.DB;
  const now = nowSecs();
  // Progress is public chain data, so ?wallet= shows it read-only; claiming needs the session.
  const session = await optionalWallet(c);
  const asked = c.req.query("wallet");
  if (asked !== undefined && !zAddress.safeParse(asked).success) {
    throw new ApiException("bad_request", "Not a Solana address");
  }
  const wallet = asked ?? session;
  if (wallet && wallet !== session) await assertVisible(c, wallet, session);
  const canClaim = !!session && session === wallet;
  // Signed-out reads of an address are the same for everyone for 30 s.
  const cacheKey = wallet && !session ? `q:${wallet}` : null;
  const cached = cacheKey ? publicCache.get(cacheKey) : undefined;
  if (cached && cached.at > now - 30) return c.json(cached.body);
  const dk = dailyKey(now);
  const wk = weeklyKey(now);
  const comingSoon = comingSoonQuests().map((q) => ({
    id: q.id,
    kind: q.kind,
    period: q.period,
    name: q.name,
    description: q.description,
  }));
  if (!wallet) {
    const plain = (key: string) =>
      questSet(key).map((q) => ({ ...questView("", key, q, undefined, new Set(), now), id: null }));
    return c.json({
      signedIn: false,
      wallet: null,
      canClaim: false,
      daily: { periodKey: dk, endsAt: periodBounds(dk)?.end, quests: plain(dk) },
      weekly: { periodKey: wk, endsAt: periodBounds(wk)?.end, quests: plain(wk) },
      comingSoon,
      history: [],
    });
  }
  const { state } = await loadProgress(db, wallet);
  const [cur, claimRows, past] = await Promise.all([
    currentPeriods(db, wallet, state, now),
    db
      .prepare(
        "SELECT source_id FROM xp_ledger WHERE wallet = ? AND source = 'quest' AND created_at >= ?",
      )
      .bind(wallet, now - 70 * DAY)
      .all<{ source_id: string }>(),
    db
      .prepare(
        `SELECT period_key, rounds, tickets, calls, correct, data FROM progression_periods
         WHERE wallet = ? AND ((period_key >= 'd-' AND period_key < ?) OR (period_key >= 'w-' AND period_key < ?))
         ORDER BY period_key DESC LIMIT 40`,
      )
      .bind(wallet, dk, wk)
      .all<{
        period_key: string;
        rounds: number;
        tickets: number;
        calls: number;
        correct: number;
        data: string;
      }>(),
  ]);
  const claimed = new Set(claimRows.results.map((r) => r.source_id));
  const history = past.results
    .filter((r) => r.period_key >= dailyKey(now - 14 * DAY) || r.period_key.startsWith("w-"))
    .slice(0, 22)
    .map((r) => {
      const agg = parsePeriod(r);
      return {
        periodKey: r.period_key,
        quests: questSet(r.period_key).map((q) =>
          questView(wallet, r.period_key, q, agg, claimed, now),
        ),
      };
    });
  const body = {
    signedIn: !!session,
    wallet,
    canClaim,
    daily: {
      periodKey: dk,
      endsAt: periodBounds(dk)?.end,
      quests: questSet(dk).map((q) => questView(wallet, dk, q, cur.day, claimed, now)),
    },
    weekly: {
      periodKey: wk,
      endsAt: periodBounds(wk)?.end,
      quests: questSet(wk).map((q) => questView(wallet, wk, q, cur.week, claimed, now)),
    },
    comingSoon,
    history,
  };
  if (cacheKey) remember(cacheKey, now, body);
  return c.json(body);
});

describeRoute({
  method: "post",
  path: "/api/v1/quests/{id}/claim",
  summary: "Claim a finished challenge's XP (once; a repeat is a no-op)",
  tags: ["progression"],
  auth: true,
});
progressionRoutes.post("/quests/:id/claim", requireSession, async (c) => {
  const wallet = c.get("wallet") as string;
  const parsed = parseQuestInstanceId(c.req.param("id"));
  if (!parsed) throw new ApiException("bad_request", "Unknown challenge id");
  if (parsed.wallet !== wallet)
    throw new ApiException("forbidden", "That challenge belongs to another wallet");
  localLimit(`quest-claim:${wallet}`, 30, 60);
  const now = nowSecs();
  const bounds = periodBounds(parsed.periodKey);
  const q = questById(parsed.questId);
  if (
    !bounds ||
    !q ||
    bounds.start > now ||
    !questSet(parsed.periodKey).some((x) => x.id === q.id)
  ) {
    throw new ApiException("not_found", "No such challenge");
  }
  const db = c.env.DB;
  const agg = (await periodRows(db, wallet, [parsed.periodKey])).get(parsed.periodKey);
  const doneIn = agg?.done[q.id];
  if (!doneIn) throw new ApiException("conflict", "This challenge isn't finished yet");
  const sourceId = `${parsed.periodKey}.${q.id}`;
  // A claim must come while its period is open. A repeat of one already made is still a no-op.
  if (bounds.end <= now) {
    const had = await db
      .prepare("SELECT 1 AS x FROM xp_ledger WHERE id = ?")
      .bind(`${wallet}:quest:${sourceId}`)
      .first();
    if (!had) throw new ApiException("conflict", "This challenge has ended");
  }
  const quests =
    "(SELECT COALESCE(SUM(amount), 0) FROM xp_ledger WHERE wallet = ? AND source = 'quest')";
  const [ins] = await db.batch([
    db
      .prepare(
        `INSERT INTO xp_ledger (id, wallet, source, source_id, amount, reason, signature, rules_version, created_at)
         VALUES (?, ?, 'quest', ?, ?, ?, NULL, ?, ?) ON CONFLICT(id) DO NOTHING RETURNING id`,
      )
      .bind(
        `${wallet}:quest:${sourceId}`,
        wallet,
        sourceId,
        q.xp,
        `challenge: ${q.name}`,
        RULES_VERSION,
        now,
      ),
    db
      .prepare(
        `UPDATE player_progress SET xp_quests = ${quests}, xp_total = xp_derived + ${quests}, updated_at = ?
         WHERE wallet = ? AND xp_quests IS NOT ${quests}`,
      )
      .bind(wallet, wallet, now, wallet, wallet),
  ]);
  const first = (ins?.results?.length ?? 0) > 0;
  const row = await db
    .prepare("SELECT xp_total FROM player_progress WHERE wallet = ?")
    .bind(wallet)
    .first<{ xp_total: number }>();
  const total = row?.xp_total ?? 0;
  const level = levelProgress(total);
  await db
    .prepare("UPDATE player_progress SET level = ? WHERE wallet = ? AND level IS NOT ?")
    .bind(level.level, wallet, level.level)
    .run();
  publicCache.delete(wallet);
  publicCache.delete(`q:${wallet}`);
  publicCache.delete(`a:${wallet}`);
  return c.json({ claimed: true, alreadyClaimed: !first, xp: q.xp, level });
});

// ---------- achievements
describeRoute({
  method: "get",
  path: "/api/v1/achievements",
  summary: "Every badge, and the ones a wallet earned (?wallet= or your session)",
  tags: ["progression"],
});
progressionRoutes.get("/achievements", async (c) => {
  const db = c.env.DB;
  const now = nowSecs();
  const q = c.req.query("wallet");
  let wallet: string | null = null;
  if (q) {
    const r = zAddress.safeParse(q);
    if (!r.success) throw new ApiException("bad_request", "Not a Solana address");
    wallet = r.data;
  } else wallet = await optionalWallet(c);
  if (wallet && q) await assertVisible(c, wallet, await optionalWallet(c));
  const hit = wallet && q ? publicCache.get(`a:${wallet}`) : undefined;
  if (hit && hit.at > now - 60) return c.json(hit.body);
  const seasons = await loadSeasons(db, now);
  const catalog = ACHIEVEMENTS.flatMap((a) =>
    a.seasonal
      ? seasons.map((s) => ({
          ...a,
          id: `${a.id}@${s.id}`,
          season: { id: s.id, startsAt: s.startsAt, endsAt: s.endsAt },
        }))
      : [a],
  );
  const body = { catalog, earned: wallet ? await earnedOf(db, wallet) : [], wallet };
  if (wallet && q) remember(`a:${wallet}`, now, body);
  return c.json(body);
});

// ---------- feed
describeRoute({
  method: "get",
  path: "/api/v1/feed/me",
  summary: "My activity: badges, challenges, and (later) friends, communities and tournaments",
  tags: ["progression"],
  auth: true,
});
progressionRoutes.get("/feed/me", requireSession, async (c) => {
  const wallet = c.get("wallet") as string;
  const rows = await c.env.DB.prepare(
    `SELECT * FROM (
       SELECT * FROM (SELECT 'achievement' AS kind, achievement_id AS ref, earned_at AS at, evidence AS data
         FROM achievements_earned WHERE wallet = ?1 ORDER BY earned_at DESC LIMIT 30)
       UNION ALL SELECT * FROM (SELECT 'quest', source_id, created_at, reason
         FROM xp_ledger WHERE wallet = ?1 AND source = 'quest' ORDER BY created_at DESC LIMIT 30)
       UNION ALL SELECT * FROM (SELECT type, id, occurred_at, data
         FROM progression_events WHERE wallet = ?1 ORDER BY occurred_at DESC LIMIT 30)
     ) ORDER BY at DESC, ref LIMIT 30`,
  )
    .bind(wallet)
    .all<{ kind: string; ref: string; at: number; data: string }>();
  const items = rows.results.map((r) => {
    if (r.kind === "achievement") {
      const def = achievementById(r.ref);
      return {
        kind: r.kind,
        id: r.ref,
        at: r.at,
        title: `Badge: ${def?.name ?? r.ref}`,
        evidence: JSON.parse(r.data) as string[],
      };
    }
    if (r.kind === "quest") return { kind: r.kind, id: r.ref, at: r.at, title: r.data };
    return {
      kind: r.kind,
      id: r.ref,
      at: r.at,
      title: r.kind,
      data: JSON.parse(r.data) as unknown,
    };
  });
  return c.json({
    items,
    comingSoon: ["Friend activity", "Players you follow", "Community challenges", "Tournaments"],
  });
});

// ---------- internal (admin): rebuild, and the hook later waves call
const bearer = (c: Context<AppBindings>) => {
  const secret = c.env.INDEXER_ADMIN_SECRET;
  if (!secret || c.req.header("authorization") !== `Bearer ${secret}`) {
    throw new ApiException("unauthorized", "Admin token required");
  }
};

/** Refold everything: every round is evaluated again and every wallet refolded from scratch. */
progressionRoutes.post("/internal/progression/rebuild", async (c) => {
  bearer(c);
  const now = nowSecs();
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM progression_rounds"),
    c.env.DB.prepare("UPDATE player_progress SET rules_version = 0"),
    c.env.DB.prepare("DELETE FROM progression_cursor WHERE name = 'crawl'"),
  ]);
  const res = await evaluateRounds(c.env.DB, (await findDirtyRounds(c.env.DB, now)).rounds, now);
  return c.json({ ok: true, firstTick: { rounds: res.rounds, wallets: res.wallets } });
});

const externalBody = z.object({
  id: z.string().min(1).max(200),
  wallet: zAddress,
  type: z.string(),
  occurredAt: z.number().int(),
  data: z.record(z.string(), z.unknown()).default({}),
});

progressionRoutes.post("/internal/progression/events", async (c) => {
  bearer(c);
  const body = externalBody.safeParse(await c.req.json().catch(() => null));
  if (!body.success) throw new ApiException("bad_request", "Invalid event");
  return c.json(await ingestExternalEvent(c.env.DB, body.data));
});
