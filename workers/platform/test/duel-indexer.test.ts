import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { applyTransactions } from "../src/indexer/apply";
import type { DecodedTx, ProgramIx } from "../src/indexer/decode";

const ALICE = "AliceWallet1111111111111111111111111111111";
const BOB = "BobWallet2222222222222222222222222222222222";
const NO_KEY = "11111111111111111111111111111111";
const POOL = "Pool1111111111111111111111111111111111111";
const ROUND = "Round111111111111111111111111111111111111";
const STAKE = 10_000_000;

const TABLES = ["duels", "duel_links", "duel_pairs", "indexed_txs", "chain_events"];
beforeEach(async () => {
  await env.DB.batch(TABLES.map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
});

let slot = 1_000;
function tx(
  name: string,
  accounts: Record<string, string>,
  args: ProgramIx["args"],
  events: ProgramIx["events"] = [],
  signature = `sig-${name}-${slot}`,
): DecodedTx {
  slot += 1;
  return {
    signature,
    slot,
    blockTime: 1_800_000_000 + slot,
    ok: true,
    logsComplete: true,
    tokenDeltas: new Map(),
    ixs: [{ ixIndex: 0, call: 0, inner: false, name, args, accounts, events }],
  };
}

const create = (duel: string, id: number, opponent: string, challenger = ALICE) =>
  tx(
    "create_duel",
    { duel, pool: POOL, round: ROUND, challenger, payer: "Relayer" },
    { duel_id: BigInt(id), stake: BigInt(STAKE), opponent },
    [
      {
        name: "DuelCreated",
        data: {
          duel,
          pool: POOL,
          round: ROUND,
          round_id: 7n,
          challenger,
          opponent,
          stake: BigInt(STAKE),
        },
      },
    ],
  );
const accept = (duel: string, opponent = BOB) => tx("accept_duel", { duel, opponent }, {});
const link = (duel: string, player: string, picks: number) =>
  tx("link_duel_ticket", { duel, round: ROUND, ticket: `T-${player}`, player }, {}, [
    { name: "DuelTicketLinked", data: { duel, player, ticket: `T-${player}`, picks } },
  ]);
const settle = (duel: string, c: number, o: number, winner: string, voided = false) =>
  tx("settle_duel", { duel, round: ROUND }, {}, [
    {
      name: "DuelSettled",
      data: {
        duel,
        round: ROUND,
        voided,
        challenger_score: c,
        opponent_score: o,
        winner,
        to_challenger:
          winner === ALICE ? BigInt(2 * STAKE) : winner === NO_KEY ? BigInt(STAKE) : 0n,
        to_opponent: winner === BOB ? BigInt(2 * STAKE) : winner === NO_KEY ? BigInt(STAKE) : 0n,
      },
    },
  ]);

const rows = (sql: string) =>
  env.DB.prepare(sql)
    .all()
    .then((r) => r.results);
const pairs = () => rows("SELECT a, b, wins_a, wins_b, ties, settled FROM duel_pairs");
const whole = async () => ({
  duels: await rows("SELECT * FROM duels ORDER BY address"),
  links: await rows("SELECT * FROM duel_links ORDER BY duel, player"),
  pairs: await rows("SELECT * FROM duel_pairs"),
});

/** A full duel from create to settle. */
function fullDuel(duel: string, id: number, c: number, o: number, winner: string, voided = false) {
  return [
    create(duel, id, BOB),
    accept(duel),
    link(duel, ALICE, 0b11101),
    link(duel, BOB, 0b00000),
    settle(duel, c, o, winner, voided),
  ];
}

describe("duel indexer handlers", () => {
  it("stores a whole duel and counts the pair once it settles", async () => {
    await applyTransactions(env.DB, fullDuel("D1", 1, 5, 1, ALICE), "poll");
    const [d] = await rows("SELECT * FROM duels WHERE address = 'D1'");
    expect(d).toMatchObject({
      challenger: ALICE,
      invited: BOB,
      accepted_by: BOB,
      round_id: 7,
      stake: STAKE,
      duel_id: "1",
      rent_payer: "Relayer",
      challenger_score: 5,
      opponent_score: 1,
      winner: ALICE,
      to_challenger: 2 * STAKE,
      voided: 0,
    });
    const links = await rows("SELECT player, picks FROM duel_links ORDER BY player");
    expect(links).toEqual([
      { player: ALICE, picks: 0b11101 },
      { player: BOB, picks: 0 },
    ]);
    // a < b, so wins_a belongs to the lower wallet string.
    const [lo, hi] = [ALICE, BOB].sort();
    expect(await pairs()).toEqual([
      {
        a: lo,
        b: hi,
        wins_a: lo === ALICE ? 1 : 0,
        wins_b: lo === ALICE ? 0 : 1,
        ties: 0,
        settled: 1,
      },
    ]);
  });

  it("is the same after a replay, and in any arrival order (settle first)", async () => {
    const forward = fullDuel("D1", 1, 4, 4, NO_KEY);
    await applyTransactions(env.DB, forward, "poll");
    const once = await whole();
    await applyTransactions(env.DB, forward, "backfill", { force: true });
    expect(await whole()).toEqual(once);

    await env.DB.batch(TABLES.map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
    // Backfill walks backwards: the settle comes before the create. Arrival order is by slot, so
    // give the settle the lowest slot by building it first.
    const reversed = [...forward].reverse().map((t, i) => ({ ...t, slot: 500 + i }));
    for (const t of reversed) await applyTransactions(env.DB, [t], "backfill");
    const normal = (w: Awaited<ReturnType<typeof whole>>) =>
      JSON.stringify(w, (_k, v) => v).replace(
        /"(created|accepted|settled|cancelled)_(sig|slot|at)":[^,}]*,?/g,
        "",
      );
    expect(normal(await whole())).toEqual(normal(once));
    expect((await pairs())[0]).toMatchObject({ ties: 1, settled: 1 });
  });

  it("counts wins, ties and ignores refunds (void, unlinked) in the record", async () => {
    await applyTransactions(env.DB, fullDuel("D1", 1, 5, 1, ALICE), "poll");
    await applyTransactions(env.DB, fullDuel("D2", 2, 3, 4, BOB), "poll");
    await applyTransactions(env.DB, fullDuel("D3", 3, 4, 4, NO_KEY), "poll");
    await applyTransactions(env.DB, fullDuel("D4", 4, 0, 0, NO_KEY, true), "poll");
    await applyTransactions(
      env.DB,
      [create("D5", 5, BOB), accept("D5"), link("D5", ALICE, 3), settle("D5", 2, -1, NO_KEY)],
      "poll",
    );
    const [p] = (await pairs()) as {
      a: string;
      wins_a: number;
      wins_b: number;
      ties: number;
      settled: number;
    }[];
    const aliceWins = p?.a === ALICE ? p.wins_a : p?.wins_b;
    const bobWins = p?.a === ALICE ? p.wins_b : p?.wins_a;
    expect({ aliceWins, bobWins, ties: p?.ties, settled: p?.settled }).toEqual({
      aliceWins: 1,
      bobWins: 1,
      ties: 1,
      settled: 3,
    });
    // The refunds are still stored as settled duels, only not counted as a record.
    const stored = await rows("SELECT address FROM duels WHERE settled_at IS NOT NULL");
    expect(stored).toHaveLength(5);
  });

  it("learns the opponent of an open duel from accept_duel", async () => {
    await applyTransactions(env.DB, [create("D1", 1, NO_KEY), accept("D1")], "poll");
    const [d] = await rows("SELECT invited, accepted_by FROM duels");
    expect(d).toEqual({ invited: null, accepted_by: BOB });
  });

  it("fills the columns a settle without its event left empty when the settle is replayed", async () => {
    const full = settle("D2", 4, 1, ALICE);
    const bare = tx("settle_duel", { duel: "D2", round: ROUND }, {}); // settle seen without its event
    await applyTransactions(env.DB, [create("D2", 2, BOB), accept("D2"), bare], "poll");
    const [before] = await rows("SELECT challenger_score FROM duels WHERE address = 'D2'");
    expect(before).toMatchObject({ challenger_score: null });
    await applyTransactions(env.DB, [{ ...full, slot: bare.slot + 1 }], "backfill", {
      force: true,
    });
    const [after] = await rows("SELECT challenger_score, winner FROM duels WHERE address = 'D2'");
    expect(after).toMatchObject({ challenger_score: 4, winner: ALICE });
  });

  it("records a cancel, and leaves a settle without its event unscored (no record)", async () => {
    await applyTransactions(
      env.DB,
      [create("D1", 1, BOB), tx("cancel_duel", { duel: "D1" }, {})],
      "poll",
    );
    const [d] = await rows("SELECT cancelled_at FROM duels");
    expect((d as { cancelled_at: number }).cancelled_at).toBeGreaterThan(0);

    await applyTransactions(
      env.DB,
      [create("D2", 2, BOB), accept("D2"), tx("settle_duel", { duel: "D2", round: ROUND }, {})],
      "poll",
    );
    const [s] = await rows("SELECT settled_at, challenger_score FROM duels WHERE address = 'D2'");
    expect(s).toMatchObject({ challenger_score: null });
    expect((s as { settled_at: number }).settled_at).toBeGreaterThan(0);
    expect(await pairs()).toEqual([]);
  });

  it("ignores a failed transaction", async () => {
    const bad = { ...create("D1", 1, BOB), ok: false };
    await applyTransactions(env.DB, [bad], "poll");
    expect(await rows("SELECT * FROM duels")).toEqual([]);
  });
});
