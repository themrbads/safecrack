// Owned by workstream: head-to-head. Duels API (docs/adr/0024-head-to-head-challenges.md). Every
// route answers 404 while FEATURE_HEAD_TO_HEAD is not "on". The program decides who is paid; these
// routes only prepare transactions, check the chain, and keep invitations and records.
//
//   GET  /challenges/options                  vaults with open rounds, stake presets, wallet warning
//   POST /challenges/tx/prepare {step,...}    unsigned transaction for create, accept, link, cancel
//   POST /challenges/tx/relay {tx}            check, co-sign as fee payer and send (no settle)
//   POST /challenges {duel, opponent?, ...}   store a challenge once its Duel exists on chain
//   GET  /challenges?mine=1                   my challenges, sent and received
//   GET  /challenges/leaderboard              top 50 (>= 5 settled duels), cached 60 s
//   GET  /challenges/suggestions              people I follow, as cards, to challenge
//   GET  /challenges/record/:handle           W-L-T, streak, staked
//   GET  /challenges/vs/:a/:b                 head-to-head record of two handles
//   GET  /challenges/:id                      one challenge (public; extra buttons for a signed-in side)
//   POST /challenges/:id/{decline,accept-ready,cancel,settle,refresh,rematch}
//
// Players are addressed by handle. A response carries profile cards and never a wallet beside one.
import {
  BOARD_TOP_N,
  CHALLENGE_STATUSES,
  isRivalry,
  LOCK_GUARD_SECS,
  MAX_CREATED_PER_DAY,
  STAKE_CAP,
  STAKE_PRESETS,
  type VersusView,
} from "@safecrack/shared/challenges";
import {
  challengeId,
  createChallengeBody,
  listQuery,
  txPrepareBody,
  txRelayBody,
} from "@safecrack/shared/challenge-schemas";
import { type Address, address } from "@solana/kit";
import { type Context, Hono } from "hono";
import { requireSession } from "../auth/session";
import { assertOn } from "../challenges/flag";
import { boardRows } from "../challenges/board";
import { recordFrom, scoredDuelsOf, toRecordView } from "../challenges/records";
import {
  assertCanInvite,
  buildAccept,
  buildCancel,
  buildCreate,
  buildLink,
  buildSettle,
  checkLimits,
  mustLoad,
  notAvailable,
  readDuel,
  storeChallenge,
  walletOfHandle,
} from "../challenges/service";
import { checkDuelRelayTx, duelTx } from "../challenges/tx";
import {
  type ChallengeRow,
  buildViews,
  opponentOf as opponentOfRow,
  VIEW_SQL,
} from "../challenges/views";
import { nowSecs } from "../lib/db";
import type { AppBindings } from "../lib/env";
import { ApiException } from "../lib/errors";
import { CRYPTO_POOL, GAME_POOLS, modesOn, poolServed } from "../lib/game/deployment";
import { guardSpend } from "../lib/game/budget";
import { cosign, decodeWireTransaction, verifyPlayerSignatures } from "../lib/game/tickets";
import { describeRoute } from "../lib/openapi";
import { rateLimit, refundLimit } from "../lib/rate-limit";
import { getHotKey } from "../lib/solana/hot-key";
import { getRpc, latestBlockhash, sendSigned } from "../lib/solana/rpc";
import { jsonBody, queryParams } from "../lib/validate";
import { getProfileCard, getProfileCards } from "../profiles/cards";
import { targetByHandle } from "../profiles/store";
import { blockedSet } from "../safety";
import { checkContent } from "../safety";
import { followingIds } from "../social/graph";
import { viewerOf } from "../communities/viewer";

export const challengeRoutes = new Hono<AppBindings>();

const ip = (c: Context<AppBindings>) => c.req.header("cf-connecting-ip") ?? "local";
const wallet = (c: Context<AppBindings>) => c.get("wallet") as string;

challengeRoutes.use("/challenges", async (c, next) => {
  assertOn(c.env);
  await next();
});
challengeRoutes.use("/challenges/*", async (c, next) => {
  assertOn(c.env);
  await next();
});

/** Pools served for duels with their next open rounds. */
challengeRoutes.get("/challenges/options", async (c) => {
  const viewer = await viewerOf(c);
  const now = nowSecs();
  const pools = [...GAME_POOLS.keys()].filter((p) => poolServed(p, modesOn(c.env)));
  const { results } = await c.env.DB.prepare(
    `SELECT pool, round_id, lock_ts FROM rounds WHERE state = 0 AND round_id IS NOT NULL
       AND lock_ts > ? AND pool IN (${pools.map(() => "?").join(",")}) ORDER BY lock_ts LIMIT 24`,
  )
    .bind(now + LOCK_GUARD_SECS, ...pools)
    .all<{ pool: string; round_id: number; lock_ts: number }>();
  c.header("cache-control", "private, no-store");
  return c.json({
    presets: STAKE_PRESETS,
    cap: STAKE_CAP,
    pools: pools.map((pool) => ({
      pool,
      main: pool === (CRYPTO_POOL as string),
      rounds: results
        .filter((r) => r.pool === pool)
        .slice(0, 4)
        .map((r) => ({ roundId: r.round_id, lockTs: r.lock_ts })),
    })),
    createdPerDay: MAX_CREATED_PER_DAY,
    ...(viewer ? { walletHidden: await viewerHidden(c, viewer) } : {}),
  });
});

async function viewerHidden(c: Context<AppBindings>, w: string): Promise<boolean> {
  return (await getProfileCard(c.env, w, w)).walletHidden;
}

describeRoute({
  method: "post",
  path: "/api/v1/challenges/tx/prepare",
  summary: "Unsigned duel transaction",
  tags: ["challenges"],
  body: txPrepareBody,
});
challengeRoutes.post(
  "/challenges/tx/prepare",
  requireSession,
  jsonBody(txPrepareBody),
  async (c) => {
    const body = c.req.valid("json");
    const me = wallet(c);
    await rateLimit(c.env, `duel-prepare:${me}`, 20, 60);
    const hot = await getHotKey(c.env);
    const blockhash = await latestBlockhash(getRpc(c.env));
    const now = nowSecs();
    if (body.step === "create") {
      const opponent = body.opponent ? await walletOfHandle(c.env, body.opponent) : null;
      if (opponent === me) throw new ApiException("bad_request", "You can't challenge yourself");
      if (opponent) await assertCanInvite(c.env, me, opponent);
      await checkLimits(c.env, me, opponent, now);
      const built = await buildCreate(
        c.env,
        me,
        {
          pool: body.pool,
          roundId: body.roundId,
          stake: body.stake,
          opponent,
          duelId: body.duelId ? BigInt(body.duelId) : undefined,
        },
        hot.address,
        now,
      );
      return c.json({
        tx: duelTx(built.ix, hot.address, blockhash),
        duel: built.duel,
        duelId: built.duelId.toString(),
        lockTs: built.lockTs,
      });
    }
    const row = await mustLoad(c.env, body.id);
    const [view] = await buildViews(c.env, [row], me, now);
    if (!view) throw notAvailable();
    if (body.step === "accept") {
      if (!view.you.canAccept)
        throw new ApiException("conflict", "This challenge can't be accepted now");
      await assertCanInvite(c.env, row.challenger, me);
      await assertCanInvite(c.env, me, row.challenger);
      return c.json({ tx: duelTx(await buildAccept(me, row), hot.address, blockhash) });
    }
    if (body.step === "link") {
      if (!view.you.canLink)
        throw new ApiException("conflict", "You can't link a ticket right now");
      const ticket = await c.env.DB.prepare(
        "SELECT 1 AS ok FROM tickets WHERE round = ? AND owner = ? AND picks = ?",
      )
        .bind(row.round, me, body.picks)
        .first();
      if (!ticket) throw new ApiException("bad_request", "Buy that ticket first, then link it");
      return c.json({ tx: duelTx(await buildLink(me, row, body.picks), hot.address, blockhash) });
    }
    // cancel before lock: the challenger signs. After lock anyone can; the Worker does it (/:id/cancel).
    if (!view.you.canCancel || view.you.side !== "challenger")
      throw new ApiException("conflict", "This challenge can't be cancelled");
    if (view.round.lockTs !== null && now >= view.round.lockTs) {
      throw new ApiException("conflict", "The vault locked. Use Cancel and get stake back.");
    }
    const payer = await rentPayerOf(c, row);
    return c.json({
      tx: duelTx(await buildCancel(row, payer, address(me)), hot.address, blockhash),
    });
  },
);

/** Who gets the rent back: the indexer's column, else one chain read. */
async function rentPayerOf(c: Context<AppBindings>, row: ChallengeRow): Promise<Address> {
  const d = await c.env.DB.prepare("SELECT rent_payer FROM duels WHERE address = ?")
    .bind(row.duel)
    .first<{ rent_payer: string | null }>();
  if (d?.rent_payer) return address(d.rent_payer);
  const acct = await readDuel(c.env, row.duel);
  if (!acct) throw new ApiException("conflict", "That duel is already closed");
  return address(acct.rentPayer);
}

describeRoute({
  method: "post",
  path: "/api/v1/challenges/tx/relay",
  summary: "Co-sign a duel transaction as fee payer and send it",
  tags: ["challenges"],
  body: txRelayBody,
});
challengeRoutes.post("/challenges/tx/relay", requireSession, jsonBody(txRelayBody), async (c) => {
  const me = wallet(c);
  const hot = await getHotKey(c.env);
  const { tx, message } = decodeWireTransaction(c.req.valid("json").tx);
  const pools = new Set([...GAME_POOLS.keys()].filter((p) => poolServed(p, modesOn(c.env))));
  const check = checkDuelRelayTx(message, hot.address, pools);
  if (check.problem || !check.player)
    throw new ApiException("bad_request", check.problem ?? "bad duel transaction");
  if (check.player !== me)
    throw new ApiException("forbidden", "That transaction is for another wallet");
  await verifyPlayerSignatures(tx, hot.address);
  await rateLimit(c.env, `duel-relay:${me}`, 10, 60);
  await rateLimit(c.env, `duel-relay:ip:${ip(c)}`, 30, 60);
  if (check.step === "create") {
    await rateLimit(
      c.env,
      `duel-create:${me}`,
      MAX_CREATED_PER_DAY,
      86_400,
      "Too many challenges today",
    );
  }
  const rpc = getRpc(c.env);
  await guardSpend(c.env, rpc, hot.address, "relay");
  const signed = await cosign(tx, hot);
  try {
    const signature = await sendSigned(rpc, signed, "Duel step");
    return c.json({ signature, duel: check.duel });
  } catch (err) {
    await refundLimit(c.env, "budget:relay");
    if (check.step === "create") await refundLimit(c.env, `duel-create:${me}`);
    throw err;
  }
});

describeRoute({
  method: "post",
  path: "/api/v1/challenges",
  summary: "Store a challenge after its duel exists on chain",
  tags: ["challenges"],
  body: createChallengeBody,
});
challengeRoutes.post("/challenges", requireSession, jsonBody(createChallengeBody), async (c) => {
  const body = c.req.valid("json");
  const me = wallet(c);
  await rateLimit(c.env, `duel-store:${me}`, 30, 60);
  let message = body.message?.trim();
  if (message) {
    const verdict = await checkContent(c.env, {
      wallet: me,
      scope: { kind: "public" },
      kind: "message",
      text: message,
    });
    if (verdict.verdict === "block")
      throw new ApiException("bad_request", "That message isn't allowed");
    // A held message is not shown to anyone: the challenge still goes out without it.
    if (verdict.verdict === "hold") message = undefined;
  }
  const { id, created } = await storeChallenge(c.env, me, {
    duel: body.duel,
    opponentHandle: body.opponent,
    message,
    parentId: body.parentId,
  });
  const row = await mustLoad(c.env, id);
  if (created && row.opponent) {
    c.executionCtx.waitUntil(
      import("../notifications/notify").then(({ notify }) =>
        notify(c.env, {
          kind: "challenge_invite",
          to: row.opponent as string,
          actor: me,
          ref: { type: "challenge", id },
          dedupeKey: `ch:${id}:invite`,
          data: { url: `/challenges/${id}`, text: message ?? "Head to head on this vault" },
        }),
      ),
    );
  }
  const [view] = await buildViews(c.env, [row], me);
  return c.json({ challenge: view, created }, created ? 201 : 200);
});

describeRoute({
  method: "get",
  path: "/api/v1/challenges",
  summary: "My challenges",
  tags: ["challenges"],
  query: listQuery as never,
});
challengeRoutes.get("/challenges", requireSession, queryParams(listQuery), async (c) => {
  const q = c.req.valid("query");
  if (!q.mine) throw new ApiException("bad_request", "Only mine=1 is supported");
  const me = wallet(c);
  const limit = q.limit ?? 30;
  const cursor = q.cursor ? Number(q.cursor) : null;
  const { results } = await c.env.DB.prepare(
    `${VIEW_SQL} WHERE (c.challenger = ?1 OR c.opponent = ?1 OR d.accepted_by = ?1)
       AND (?2 IS NULL OR c.created_at < ?2) ORDER BY c.created_at DESC LIMIT ?3`,
  )
    .bind(me, cursor, limit + 1)
    .all<ChallengeRow>();
  const page = results.slice(0, limit);
  const views = await buildViews(c.env, page, me);
  // A blocked pair stays out of the list while nothing is committed. Once the opponent has
  // accepted, stake is in escrow and both players must still see the duel to link and settle it.
  const blocked = await blockedSet(c.env, me);
  const items = views.filter((v, i) => {
    const row = page[i] as ChallengeRow;
    const other = row.challenger === me ? (row.d_accepted_by ?? row.opponent) : row.challenger;
    return !(other && blocked.has(other) && NOT_COMMITTED.has(v.status)) || v.you.canCancel;
  });
  c.header("cache-control", "private, no-store");
  return c.json({
    items,
    next: results.length > limit ? String(page[page.length - 1]?.created_at) : null,
    statuses: CHALLENGE_STATUSES,
  });
});

/** Statuses where nothing is on chain yet, so a block can hide the challenge. */
const NOT_COMMITTED: ReadonlySet<string> = new Set(["invited", "declined", "expired"]);

let boardCache: { at: number; value: unknown } | null = null;
export const clearChallengeBoardCache = () => {
  boardCache = null;
};

challengeRoutes.get("/challenges/leaderboard", async (c) => {
  const now = Date.now();
  if (boardCache && now - boardCache.at < 60_000) {
    c.header("cache-control", "public, max-age=60");
    return c.json(boardCache.value);
  }
  const rows = await boardRows(c.env, BOARD_TOP_N);
  boardCache = { at: now, value: rows };
  c.header("cache-control", "public, max-age=60");
  return c.json(rows);
});

challengeRoutes.get("/challenges/suggestions", requireSession, async (c) => {
  const me = wallet(c);
  const [following, blocked] = await Promise.all([followingIds(c.env, me), blockedSet(c.env, me)]);
  const ids = following.filter((w) => !blocked.has(w)).slice(0, 24);
  const cards = await getProfileCards(c.env, ids, me);
  const items = ids
    .map((w) => cards.get(w))
    .filter((card) => !!card?.handle)
    .slice(0, 8);
  c.header("cache-control", "private, no-store");
  return c.json({ items });
});

challengeRoutes.get("/challenges/record/:handle", async (c) => {
  const viewer = await viewerOf(c);
  const t = await targetByHandle(c.env.DB, c.req.param("handle"));
  if (!t || ((t.profile?.profile_visibility ?? "public") === "private" && t.wallet !== viewer))
    throw notAvailable();
  if (viewer && (await blockedSet(c.env, viewer)).has(t.wallet)) throw notAvailable();
  const duels = await scoredDuelsOf(c.env, t.wallet);
  const card = await getProfileCard(c.env, t.wallet, viewer ?? undefined);
  c.header("cache-control", "private, max-age=30");
  return c.json(toRecordView(card, recordFrom(t.wallet, duels)));
});

challengeRoutes.get("/challenges/vs/:a/:b", async (c) => {
  const viewer = await viewerOf(c);
  const [ta, tb] = await Promise.all([
    targetByHandle(c.env.DB, c.req.param("a")),
    targetByHandle(c.env.DB, c.req.param("b")),
  ]);
  if (!ta || !tb || ta.wallet === tb.wallet) throw notAvailable();
  for (const t of [ta, tb]) {
    if ((t.profile?.profile_visibility ?? "public") === "private" && t.wallet !== viewer)
      throw notAvailable();
  }
  if (viewer) {
    const blocked = await blockedSet(c.env, viewer);
    if (blocked.has(ta.wallet) || blocked.has(tb.wallet)) throw notAvailable();
  }
  const [lo, hi] = ta.wallet < tb.wallet ? [ta.wallet, tb.wallet] : [tb.wallet, ta.wallet];
  const pair = await c.env.DB.prepare(
    "SELECT wins_a, wins_b, ties, settled, last_at FROM duel_pairs WHERE a = ? AND b = ?",
  )
    .bind(lo, hi)
    .first<{
      wins_a: number;
      wins_b: number;
      ties: number;
      settled: number;
      last_at: number | null;
    }>();
  const aIsLo = ta.wallet === lo;
  const winsA = pair ? (aIsLo ? pair.wins_a : pair.wins_b) : 0;
  const winsB = pair ? (aIsLo ? pair.wins_b : pair.wins_a) : 0;
  const { results } = await c.env.DB.prepare(
    `${VIEW_SQL} WHERE ((c.challenger = ?1 AND COALESCE(d.accepted_by, c.opponent) = ?2)
                     OR (c.challenger = ?2 AND COALESCE(d.accepted_by, c.opponent) = ?1))
       AND d.settled_at IS NOT NULL ORDER BY d.settled_at DESC LIMIT 5`,
  )
    .bind(ta.wallet, tb.wallet)
    .all<ChallengeRow>();
  const cards = await getProfileCards(c.env, [ta.wallet, tb.wallet], viewer ?? undefined);
  const out: VersusView = {
    a: cards.get(ta.wallet) as VersusView["a"],
    b: cards.get(tb.wallet) as VersusView["b"],
    winsA,
    winsB,
    ties: pair?.ties ?? 0,
    settled: pair?.settled ?? 0,
    rivalry: isRivalry({ winsA, winsB, settled: pair?.settled ?? 0 }),
    lastAt: pair?.last_at ?? null,
    recent: await buildViews(c.env, results, viewer),
  };
  c.header("cache-control", "private, max-age=30");
  return c.json(out);
});

/** One challenge for its two sides and, as a public page, for anyone with the link. */
challengeRoutes.get("/challenges/:id", async (c) => {
  const id = c.req.param("id");
  if (!challengeId.safeParse(id).success) throw notAvailable();
  const viewer = await viewerOf(c);
  const row = await mustLoad(c.env, id);
  const [view] = await buildViews(c.env, [row], viewer);
  if (viewer && view && NOT_COMMITTED.has(view.status)) {
    const blocked = await blockedSet(c.env, viewer);
    const other = row.challenger === viewer ? opponentOfRow(row) : row.challenger;
    // Accepted, linked and settled duels have stake in escrow: both players keep seeing them.
    if (other && blocked.has(other) && row.challenger !== viewer) throw notAvailable();
  }
  c.header("cache-control", "private, no-store");
  return c.json({ challenge: view });
});

challengeRoutes.post("/challenges/:id/decline", requireSession, async (c) => {
  const me = wallet(c);
  const row = await mustLoad(c.env, c.req.param("id"));
  const [view] = await buildViews(c.env, [row], me);
  if (!view?.you.canDecline) throw new ApiException("conflict", "You can't decline this challenge");
  await c.env.DB.prepare(
    "UPDATE challenges SET status = 'declined', declined_at = ? WHERE id = ? AND status = 'invited'",
  )
    .bind(nowSecs(), row.id)
    .run();
  return c.json({ ok: true });
});

/** After the cancel/settle/accept/link transaction landed: read the Duel once and sync the rows. */
challengeRoutes.post("/challenges/:id/refresh", requireSession, async (c) => {
  const me = wallet(c);
  await rateLimit(c.env, `duel-refresh:${me}`, 20, 60);
  const row = await mustLoad(c.env, c.req.param("id"));
  if (me !== row.challenger && me !== opponentOfRow(row) && row.opponent !== null)
    throw notAvailable();
  const acct = await readDuel(c.env, row.duel);
  if (acct) {
    const stmts = [];
    if (acct.state === 1 && acct.opponent) {
      stmts.push(
        c.env.DB.prepare(
          `INSERT INTO duels (address, accepted_by, accepted_at) VALUES (?, ?, ?)
           ON CONFLICT(address) DO UPDATE SET accepted_by = COALESCE(duels.accepted_by, excluded.accepted_by),
             accepted_at = COALESCE(duels.accepted_at, excluded.accepted_at)`,
        ).bind(row.duel, acct.opponent, nowSecs()),
      );
      for (const [player, picks] of [
        [acct.challenger, acct.challengerPicks],
        [acct.opponent, acct.opponentPicks],
      ] as const) {
        if (picks !== 255) {
          stmts.push(
            c.env.DB.prepare(
              "INSERT INTO duel_links (duel, player, picks, linked_at) VALUES (?, ?, ?, ?) ON CONFLICT(duel, player) DO NOTHING",
            ).bind(row.duel, player, picks, nowSecs()),
          );
        }
      }
    }
    if (stmts.length) await c.env.DB.batch(stmts);
  }
  const [view] = await buildViews(c.env, [await mustLoad(c.env, row.id)], me);
  c.header("cache-control", "private, no-store");
  return c.json({ challenge: view });
});

/** After lock the challenger's stake can be returned by anyone; the Worker is "anyone". */
challengeRoutes.post("/challenges/:id/cancel", requireSession, async (c) => {
  const me = wallet(c);
  await rateLimit(c.env, `duel-server-tx:${me}`, 6, 60);
  const row = await mustLoad(c.env, c.req.param("id"));
  const [view] = await buildViews(c.env, [row], me);
  if (!view?.you.canCancel || view.you.side !== "challenger")
    throw new ApiException("conflict", "This challenge can't be cancelled");
  if (view.round.lockTs === null || nowSecs() < view.round.lockTs) {
    throw new ApiException("conflict", "Before lock, cancel with your wallet");
  }
  const hot = await getHotKey(c.env);
  const rpc = getRpc(c.env);
  await guardSpend(c.env, rpc, hot.address, "relay");
  const payer = await rentPayerOf(c, row);
  const unsigned = duelTx(
    await buildCancel(row, payer, hot.address),
    hot.address,
    await latestBlockhash(rpc),
  );
  const { tx } = decodeWireTransaction(unsigned);
  try {
    return c.json({ signature: await sendSigned(rpc, await cosign(tx, hot), "Cancel") });
  } catch (err) {
    await refundLimit(c.env, "budget:relay");
    throw err;
  }
});

/** Settle is permissionless and needs no signature, so the Worker sends it for either player. */
challengeRoutes.post("/challenges/:id/settle", requireSession, async (c) => {
  const me = wallet(c);
  await rateLimit(c.env, `duel-server-tx:${me}`, 6, 60);
  const row = await mustLoad(c.env, c.req.param("id"));
  const [view] = await buildViews(c.env, [row], me);
  if (!view?.you.canSettle) throw new ApiException("conflict", "This duel can't be settled yet");
  const opponent = opponentOfRow(row);
  if (!opponent) throw new ApiException("conflict", "Nobody accepted this duel");
  const hot = await getHotKey(c.env);
  const rpc = getRpc(c.env);
  await guardSpend(c.env, rpc, hot.address, "relay");
  const payer = await rentPayerOf(c, row);
  const unsigned = duelTx(
    await buildSettle(row, opponent, payer),
    hot.address,
    await latestBlockhash(rpc),
  );
  const { tx } = decodeWireTransaction(unsigned);
  try {
    return c.json({ signature: await sendSigned(rpc, await cosign(tx, hot), "Settle") });
  } catch (err) {
    await refundLimit(c.env, "budget:relay");
    throw err;
  }
});

/** What a rematch needs: same stake and opponent, the next open round of the same vault. */
challengeRoutes.post("/challenges/:id/rematch", requireSession, async (c) => {
  const me = wallet(c);
  const row = await mustLoad(c.env, c.req.param("id"));
  const [view] = await buildViews(c.env, [row], me);
  if (!view?.you.canRematch) throw new ApiException("conflict", "You can't rematch this one");
  const next = await c.env.DB.prepare(
    `SELECT round_id, lock_ts FROM rounds WHERE pool = ? AND state = 0 AND round_id IS NOT NULL AND lock_ts > ?
     ORDER BY lock_ts LIMIT 1`,
  )
    .bind(row.pool, nowSecs() + LOCK_GUARD_SECS)
    .first<{ round_id: number; lock_ts: number }>();
  const other = view.you.side === "challenger" ? view.opponent : view.challenger;
  c.header("cache-control", "private, no-store");
  return c.json({
    prefill: {
      pool: row.pool,
      roundId: next?.round_id ?? null,
      lockTs: next?.lock_ts ?? null,
      stake: view.stake,
      opponent: other?.card?.handle ?? null,
      parentId: row.id,
    },
  });
});
