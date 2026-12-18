// Owned by workstream: head-to-head. The write side of challenges: limits, safety checks, the
// on-chain verification that stands between "a transaction landed" and "a row is stored", and the
// transaction builders. Money is decided by the program; nothing here can move it.
import {
  DECLINE_COOLDOWN_SECS,
  LOCK_GUARD_SECS,
  MAX_CREATED_PER_DAY,
  MAX_PENDING_OUT,
  MAX_PENDING_PER_OPPONENT,
  NO_KEY,
  STAKE_CAP,
  STAKE_MIN,
  stakeUnits,
} from "@safecrack/shared/challenges";
import { duelPda, ticketPda } from "@safecrack/shared/pdas";
import { type Address, address } from "@solana/kit";
import { decodeAccount } from "../indexer/idl-coder";
import { nowSecs } from "../lib/db";
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { GAME_POOLS, MINT, PROGRAM_ID, poolServed, modesOn } from "../lib/game/deployment";
import { ownerTokenAccount, roundAddress } from "../lib/game/reads";
import { getRpc } from "../lib/solana/rpc";
import { targetByHandle, walletHidden } from "../profiles/store";
import { canInteract } from "../safety";
import type { ChallengeRow } from "./views";
import { VIEW_SQL } from "./views";
import { acceptDuelIx, cancelDuelIx, createDuelIx, escrowOf, linkDuelIx, settleDuelIx } from "./tx";

/** 12 base32 characters without look-alikes (matches SHARE_TOKEN_PATTERN). */
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
export function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join("");
}

export const notAvailable = () => new ApiException("not_found", "Not available");

export async function walletOfHandle(env: Env, handle: string): Promise<string> {
  const t = await targetByHandle(env.DB, handle);
  if (!t) throw new ApiException("not_found", "No player with that handle");
  return t.wallet;
}

/** Is this wallet hidden? The create screen warns before the first duel (the chain shows it). */
export async function hiddenWallet(env: Env, handle: string): Promise<boolean> {
  const t = await targetByHandle(env.DB, handle);
  return !!t && walletHidden(t);
}

export async function loadChallenge(env: Env, id: string): Promise<ChallengeRow | null> {
  return env.DB.prepare(`${VIEW_SQL} WHERE c.id = ?`).bind(id).first<ChallengeRow>();
}

export async function mustLoad(env: Env, id: string): Promise<ChallengeRow> {
  const row = await loadChallenge(env, id);
  if (!row) throw notAvailable();
  return row;
}

// ---------- limits (checked before any money moves, and again when the row is stored) ----------

export async function checkLimits(
  env: Env,
  challenger: string,
  opponent: string | null,
  now = nowSecs(),
): Promise<void> {
  const [pending, toOpponent, cooldown] = await env.DB.batch<{ n: number }>([
    env.DB.prepare(
      `SELECT COUNT(*) AS n FROM challenges c LEFT JOIN duels d ON d.address = c.duel
       WHERE c.challenger = ?1 AND c.status = 'invited' AND d.accepted_at IS NULL AND d.cancelled_at IS NULL
         AND (c.lock_ts IS NULL OR c.lock_ts > ?2)`,
    ).bind(challenger, now),
    env.DB.prepare(
      `SELECT COUNT(*) AS n FROM challenges c LEFT JOIN duels d ON d.address = c.duel
       WHERE c.challenger = ?1 AND c.opponent = ?3 AND c.status = 'invited' AND d.accepted_at IS NULL
         AND d.cancelled_at IS NULL AND (c.lock_ts IS NULL OR c.lock_ts > ?2)`,
    ).bind(challenger, now, opponent ?? ""),
    env.DB.prepare(
      `SELECT COUNT(*) AS n FROM challenges WHERE challenger = ?1 AND opponent = ?3
         AND status = 'declined' AND declined_at > ?2`,
    ).bind(challenger, now - DECLINE_COOLDOWN_SECS, opponent ?? ""),
  ]);
  if ((pending?.results[0]?.n ?? 0) >= MAX_PENDING_OUT) {
    throw new ApiException(
      "rate_limited",
      `You have ${MAX_PENDING_OUT} challenges waiting. Cancel one or wait.`,
    );
  }
  if (opponent && (toOpponent?.results[0]?.n ?? 0) >= MAX_PENDING_PER_OPPONENT) {
    throw new ApiException(
      "rate_limited",
      "You already have 3 challenges waiting for this player.",
    );
  }
  if (opponent && (cooldown?.results[0]?.n ?? 0) > 0) {
    throw new ApiException("rate_limited", "This player declined recently. Try again in an hour.");
  }
}

export const CREATED_PER_DAY = MAX_CREATED_PER_DAY;

/** The same refusal for a blocked pair, a sanction or privacy: the page says "not available". */
export async function assertCanInvite(env: Env, actor: string, target: string): Promise<void> {
  const verdict = await canInteract(env, actor, target, "invite");
  if (!verdict.ok) throw notAvailable();
}

// ---------- reading the chain ----------

export interface DuelAccount {
  pool: string;
  round: string;
  duelId: bigint;
  challenger: string;
  opponent: string | null;
  stake: bigint;
  state: number;
  lockTs: number;
  rentPayer: string;
  challengerPicks: number;
  opponentPicks: number;
}

/** One RPC read of a Duel account, or null when it doesn't exist (yet, or any more). */
export async function readDuel(env: Env, duel: string): Promise<DuelAccount | null> {
  const rpc = getRpc(env);
  let info: { value: unknown };
  try {
    info = await rpc
      .getAccountInfo(address(duel), { encoding: "base64", commitment: "confirmed" })
      .send();
  } catch {
    throw new ApiException("upstream_unavailable", "Could not read the chain, try again");
  }
  const value = info.value as { owner: string; data: readonly [string, string] } | null;
  if (!value) return null;
  if (value.owner !== PROGRAM_ID)
    throw new ApiException("bad_request", "That is not a Safecrack duel");
  const decoded = decodeAccount(value.data[0]);
  if (decoded?.name !== "Duel")
    throw new ApiException("bad_request", "That is not a Safecrack duel");
  const d = decoded.data;
  const key = (v: unknown) => String(v);
  return {
    pool: key(d.pool),
    round: key(d.round),
    duelId: BigInt(d.duel_id as bigint | number),
    challenger: key(d.challenger),
    opponent: key(d.opponent) === NO_KEY ? null : key(d.opponent),
    stake: BigInt(d.stake as bigint | number),
    state: Number(d.state),
    lockTs: Number(d.lock_ts),
    rentPayer: key(d.rent_payer),
    challengerPicks: Number(d.challenger_picks),
    opponentPicks: Number(d.opponent_picks),
  };
}

// ---------- create ----------

export interface CreateInput {
  duel: string;
  opponentHandle?: string;
  message?: string;
  parentId?: string;
}

/**
 * Verify a duel on chain and store its challenge. The account must belong to this program, be
 * the PDA its own fields derive, be owned by the signed-in wallet as challenger, sit on a served
 * pool, still be open before lock, and name exactly the opponent the player gave (or nobody).
 */
export async function storeChallenge(
  env: Env,
  wallet: string,
  input: CreateInput,
  now = nowSecs(),
): Promise<{ id: string; created: boolean }> {
  const existing = await env.DB.prepare("SELECT id, challenger FROM challenges WHERE duel = ?")
    .bind(input.duel)
    .first<{ id: string; challenger: string }>();
  if (existing) {
    if (existing.challenger !== wallet) throw notAvailable();
    return { id: existing.id, created: false };
  }
  const acct = await readDuel(env, input.duel);
  if (!acct) {
    throw new ApiException("conflict", "Still confirming on chain. Try again in a few seconds.");
  }
  if (acct.challenger !== wallet) throw notAvailable();
  const derived = await duelPda(
    PROGRAM_ID,
    acct.round as Address,
    acct.challenger as Address,
    acct.duelId,
  );
  if (derived !== input.duel) throw new ApiException("bad_request", "That is not a Safecrack duel");
  if (!poolServed(acct.pool, modesOn(env)) || !GAME_POOLS.has(acct.pool)) {
    throw new ApiException("bad_request", "That vault is not open for challenges");
  }
  if (acct.state !== 0) throw new ApiException("conflict", "That duel was already accepted");
  // The program has no maximum; the app does. A stake outside the range is never listed (and stays
  // below 2^53 base units afterwards, so Number() below is exact).
  if (acct.stake < stakeUnits(STAKE_MIN) || acct.stake > stakeUnits(STAKE_CAP)) {
    throw new ApiException("bad_request", `Stakes are ${STAKE_MIN} to ${STAKE_CAP} play-USDC`);
  }
  if (acct.lockTs <= now) {
    throw new ApiException(
      "conflict",
      "That vault already locked. Cancel the duel to get your stake back.",
    );
  }
  let opponent: string | null = null;
  if (input.opponentHandle) opponent = await walletOfHandle(env, input.opponentHandle);
  if ((acct.opponent ?? null) !== opponent) {
    throw new ApiException("bad_request", "The duel names a different opponent than you chose");
  }
  if (opponent) await assertCanInvite(env, wallet, opponent);
  await checkLimits(env, wallet, opponent, now);
  const roundRow = await env.DB.prepare("SELECT round_id FROM rounds WHERE address = ?")
    .bind(acct.round)
    .first<{ round_id: number | null }>();
  const id = newToken();
  const parent = input.parentId
    ? await env.DB.prepare(
        "SELECT id FROM challenges WHERE id = ? AND (challenger = ?2 OR opponent = ?2)",
      )
        .bind(input.parentId, wallet)
        .first<{ id: string }>()
    : null;
  await env.DB.prepare(
    `INSERT INTO challenges (id, duel, challenger, opponent, pool, round, round_id, stake, message,
       status, parent_id, created_at, lock_ts)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'invited', ?, ?, ?)
     ON CONFLICT(duel) DO NOTHING`,
  )
    .bind(
      id,
      input.duel,
      wallet,
      opponent,
      acct.pool,
      acct.round,
      roundRow?.round_id ?? null,
      Number(acct.stake),
      input.message?.trim() || null,
      parent?.id ?? null,
      now,
      acct.lockTs,
    )
    .run();
  const stored = await env.DB.prepare("SELECT id FROM challenges WHERE duel = ?")
    .bind(input.duel)
    .first<{ id: string }>();
  return { id: stored?.id ?? id, created: stored?.id === id };
}

// ---------- transaction builders (unsigned; the Worker never signs for a player) ----------

export function randomDuelId(): bigint {
  const b = crypto.getRandomValues(new Uint8Array(8));
  b[7] = (b[7] ?? 0) & 0x7f; // keep it below 2^63 so it is a safe positive number everywhere
  return new DataView(b.buffer).getBigUint64(0, true);
}

export async function buildCreate(
  env: Env,
  wallet: string,
  a: { pool: string; roundId: number; stake: number; opponent: string | null; duelId?: bigint },
  relayer: Address,
  now = nowSecs(),
) {
  if (!poolServed(a.pool, modesOn(env)) || !GAME_POOLS.has(a.pool)) {
    throw new ApiException("bad_request", "That vault is not open for challenges");
  }
  const round = await roundAddress(address(a.pool), a.roundId);
  const row = await env.DB.prepare("SELECT state, lock_ts FROM rounds WHERE address = ?")
    .bind(round)
    .first<{ state: number; lock_ts: number | null }>();
  if (row?.state !== 0 || row.lock_ts === null) {
    throw new ApiException("bad_request", "That vault is not open yet");
  }
  if (row.lock_ts - now < LOCK_GUARD_SECS) {
    throw new ApiException("conflict", "Too close to lock. Pick the next vault.");
  }
  const duelId = a.duelId ?? randomDuelId();
  const duel = await duelPda(PROGRAM_ID, round, address(wallet), duelId);
  const ix = createDuelIx({
    pool: address(a.pool),
    round,
    duel,
    escrow: await escrowOf(duel),
    challenger: address(wallet),
    payer: relayer,
    challengerToken: await ownerTokenAccount(address(wallet)),
    duelId,
    stake: stakeUnits(a.stake),
    opponent: a.opponent ? address(a.opponent) : null,
  });
  return { ix, duel, duelId, lockTs: row.lock_ts };
}

export async function buildAccept(wallet: string, c: ChallengeRow) {
  const duel = address(c.duel);
  return acceptDuelIx({
    duel,
    escrow: await escrowOf(duel),
    opponent: address(wallet),
    opponentToken: await ownerTokenAccount(address(wallet)),
  });
}

export async function buildLink(wallet: string, c: ChallengeRow, picks: number) {
  const round = address(c.round);
  return linkDuelIx({
    duel: address(c.duel),
    round,
    ticket: await ticketPda(PROGRAM_ID, round, address(wallet), picks),
    player: address(wallet),
  });
}

export async function buildCancel(c: ChallengeRow, rentPayer: Address, authority: Address) {
  const duel = address(c.duel);
  return cancelDuelIx({
    duel,
    escrow: await escrowOf(duel),
    rentPayer,
    challengerToken: await ownerTokenAccount(address(c.challenger)),
    authority,
  });
}

export async function buildSettle(c: ChallengeRow, opponent: string, rentPayer: Address) {
  const duel = address(c.duel);
  return settleDuelIx({
    duel,
    round: address(c.round),
    escrow: await escrowOf(duel),
    rentPayer,
    challengerToken: await ownerTokenAccount(address(c.challenger)),
    opponentToken: await ownerTokenAccount(address(opponent)),
  });
}

export { MINT };
