// Read the world once for the planner (stage 2 of the loop, docs/research/crank-on-workers.md).
// D1 (the indexer's read model) only says WHICH accounts to read; every decision uses chain data.
// One getMultipleAccounts covers all pools, the ops wallet and the hinted rounds. If D1 is empty,
// late or broken, rounds are found the way the old crank did: walk `prev` from `pool.lastOpened`.
import { decodePool, decodeRound } from "@safecrack/shared/accounts";
import {
  CRANK_MAX_LIVE_POOLS,
  openablePools,
  type PoolSnap,
  type RoundSnap,
  type Snapshot,
  type UnpaidRound,
  ACTIVITY_LOOKBACK,
} from "@safecrack/shared/crank-plan";
import { NONE, type Pool, type Round } from "@safecrack/shared/domain";
import type { ChainPort } from "./chain/ports";
import { PROGRAM } from "./chain/instructions";
import { roundPda } from "@safecrack/shared/pdas";
import type { Address } from "@solana/kit";
import type { PoolConfig } from "./deployment";
import { log } from "./log";

export interface LoadDeps {
  db: D1Database;
  chain: ChainPort;
  pools: readonly PoolConfig[];
  opsAddress: string;
}

export interface Loaded {
  snapshot: Snapshot;
  /** The slot of the chain read: the loop ignores an answer older than one it already saw. */
  slot: number;
  /** Round accounts by address, decoded: the executor reuses them instead of reading again. */
  rounds: Map<string, Round>;
  poolAccounts: Map<string, Pool>;
  notes: string[];
}

interface Hints {
  open: { address: string; pool: string }[];
  recent: string[];
  registry: Map<string, string> | null;
  /** Tickets D1 has not seen claimed, on rounds that are finished. Chain decides which still exist. */
  unclaimed: { ticket: string; round: string; pool: string; roundId: number }[];
}

/** Most unclaimed tickets looked at per pass: keeps the one getMultipleAccounts to a few chunks. */
const UNPAID_LOOKAHEAD = 60;

const none = (n: bigint): number | null => (n === NONE ? null : Number(n));

async function readHints(db: D1Database, pools: readonly PoolConfig[]): Promise<Hints> {
  const hints: Hints = { open: [], recent: [], registry: null, unclaimed: [] };
  const addresses = pools.map((p) => p.address);
  try {
    const marks = addresses.map((_, i) => `?${i + 1}`).join(",");
    const { results } = await db
      .prepare(`SELECT address, pool FROM rounds WHERE state = 0 AND pool IN (${marks})`)
      .bind(...addresses)
      .all<{ address: string; pool: string }>();
    hints.open = results;
  } catch (e) {
    log("warn", "D1 open-round hints unavailable, walking the chain", {
      err: String(e).slice(0, 80),
    });
  }
  try {
    const marks = addresses.map((_, i) => `?${i + 2}`).join(",");
    const { results } = await db
      .prepare(
        `SELECT t.address AS ticket, t.round AS round, t.pool AS pool, r.round_id AS roundId
         FROM tickets t JOIN rounds r ON r.address = t.round
         WHERE r.state IN (1, 2) AND t.claim_sig IS NULL AND t.pool IN (${marks})
         ORDER BY r.closed_at LIMIT ?1`,
      )
      .bind(UNPAID_LOOKAHEAD, ...addresses)
      .all<{ ticket: string; round: string; pool: string; roundId: number }>();
    hints.unclaimed = results;
  } catch (e) {
    log("warn", "D1 unclaimed-ticket hints unavailable", { err: String(e).slice(0, 80) });
  }
  for (const p of pools.filter((x) => x.mode)) {
    try {
      const { results } = await db
        .prepare("SELECT address FROM rounds WHERE pool = ?1 ORDER BY round_id DESC LIMIT ?2")
        .bind(p.address, ACTIVITY_LOOKBACK)
        .all<{ address: string }>();
      hints.recent.push(...results.map((r) => r.address));
    } catch {
      // activity is then read by walking `prev`
    }
  }
  try {
    const { results } = await db
      .prepare("SELECT pool, status FROM vault_modes")
      .all<{ pool: string; status: string }>();
    hints.registry = new Map(results.map((r) => [r.pool, r.status]));
  } catch {
    // The registry is unreadable (or the table does not exist yet): devnet.json alone decides.
  }
  return hints;
}

const recorded = (points: Round["start"], n: number) =>
  points.slice(0, n).every((p) => p.publishTs !== 0n);

export async function loadSnapshot(deps: LoadDeps): Promise<Loaded> {
  const { db, chain, pools, opsAddress } = deps;
  const notes: string[] = [];
  const hints = await readHints(db, pools);

  const keys = [
    ...new Set([
      ...pools.map((p) => p.address),
      opsAddress,
      ...hints.open.map((h) => h.address),
      ...hints.recent,
      ...hints.unclaimed.map((u) => u.ticket),
    ]),
  ];
  const read = await chain.accounts(keys);
  const byKey = new Map(keys.map((k, i) => [k, read.items[i] ?? null]));

  const rounds = new Map<string, Round>();
  for (const k of [...hints.open.map((h) => h.address), ...hints.recent]) {
    const acc = byKey.get(k);
    if (!acc) continue;
    try {
      rounds.set(k, decodeRound(acc.data));
    } catch {
      notes.push("a hinted round did not decode");
    }
  }
  const fetchRound = async (key: string): Promise<Round | null> => {
    const known = rounds.get(key);
    if (known) return known;
    const { items } = await chain.accounts([key]);
    const acc = items[0];
    if (!acc) return null;
    const r = decodeRound(acc.data);
    rounds.set(key, r);
    return r;
  };

  const poolAccounts = new Map<string, Pool>();
  const poolSnaps: PoolSnap[] = [];
  const openRounds: RoundSnap[] = [];
  for (const cfg of pools) {
    const acc = byKey.get(cfg.address);
    if (!acc) {
      notes.push(`${cfg.name}: pool account missing`);
      continue;
    }
    let pool: Pool;
    try {
      pool = decodePool(acc.data);
    } catch {
      notes.push(`${cfg.name}: pool account did not decode`);
      continue;
    }
    poolAccounts.set(cfg.address, pool);
    const lastOpened = none(pool.lastOpened);
    const nothingOpen = pool.lastOpened === NONE || pool.lastOpened === pool.lastClosed;
    const lastClosed = none(pool.lastClosed);

    // Unclosed rounds, oldest first: walk back from the last opened. Rounds close in order, so every
    // id at or below `lastClosed` is closed and ends the walk.
    const open: Round[] = [];
    let id: bigint = pool.lastOpened;
    for (let i = 0; !nothingOpen && id !== NONE && i < 50; i++) {
      const key = await roundPda(PROGRAM, cfg.address as Address, id);
      const r = await fetchRound(key);
      if (!r) break;
      if (r.state === 0) open.unshift(r);
      if (r.prev === NONE || (pool.lastClosed !== NONE && r.id <= pool.lastClosed)) break;
      id = r.prev;
    }
    for (const r of open) {
      const key = await roundPda(PROGRAM, cfg.address as Address, r.id);
      openRounds.push({
        address: key,
        pool: cfg.address,
        id: Number(r.id),
        lockTs: Number(r.lockTs),
        endTs: Number(r.endTs),
        state: r.state,
        startRecorded: recorded(r.start, pool.nFeeds),
        endRecorded: recorded(r.end, pool.nFeeds),
        hasResult: r.hasResult,
      });
    }

    const snap: PoolSnap = {
      address: cfg.address,
      name: cfg.name,
      kind: pool.kind === 0 ? "oracle" : "manual",
      retired: cfg.retired,
      roundSecs: pool.roundSecs,
      priceWindowSecs: pool.priceWindowSecs,
      nFeeds: pool.nFeeds,
      firstLockTs: Number(pool.firstLockTs),
      carry: Number(pool.carry),
      nextRound: Number(pool.nextRound),
      lastOpened,
      lastClosed,
    };
    if (cfg.mode) {
      snap.mode = {
        schedule: (cfg.mode.schedule ?? { type: "always" }) as never,
        startsAt: cfg.mode.startsAt ?? null,
        endsAt: cfg.mode.endsAt ?? null,
      };
      // "Did anyone play here lately": tickets over the last few opened rounds and the latest lock time.
      if (lastOpened !== null) {
        let tickets = 0;
        let lastLockTs: number | null = null;
        let walk: bigint = pool.lastOpened;
        let ok = true;
        for (let i = 0; i < ACTIVITY_LOOKBACK && walk !== NONE; i++) {
          const r = await fetchRound(await roundPda(PROGRAM, cfg.address as Address, walk));
          if (!r) {
            ok = i > 0; // the latest round must exist, older ones may be missing
            break;
          }
          if (i === 0) lastLockTs = Number(r.lockTs);
          tickets += r.tickets;
          walk = r.prev;
        }
        if (ok) snap.activity = { tickets, lastLockTs };
      }
    }
    poolSnaps.push(snap);
  }

  // Unpaid: tickets that still exist on chain (a claimed ticket account is closed), grouped by round.
  const unpaid = new Map<string, UnpaidRound>();
  for (const u of hints.unclaimed) {
    if (!byKey.get(u.ticket) || !poolAccounts.has(u.pool)) continue;
    const row = unpaid.get(u.round) ?? {
      pool: u.pool,
      round: u.round,
      roundId: u.roundId,
      tickets: [],
    };
    row.tickets.push(u.ticket);
    unpaid.set(u.round, row);
  }

  const ops = byKey.get(opsAddress);
  const modes = pools.flatMap((p) => (p.mode ? [p.mode] : []));
  return {
    snapshot: {
      pools: poolSnaps,
      openRounds,
      unpaid: [...unpaid.values()],
      opsSol: ops ? ops.lamports / 1e9 : null,
      canOpen: openablePools(modes, hints.registry, CRANK_MAX_LIVE_POOLS, (m) => notes.push(m)),
    },
    slot: read.slot,
    rounds,
    poolAccounts,
    notes,
  };
}
