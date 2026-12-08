// Call markets (ADR 0038): pure rules shared by the pm-AMM keeper and its tests.
// No chain or network code here, so every rule is easy to test.
//
// A vault's five calls each get one PREDICT pm-AMM binary market. The market id is
// derived from the vault, so the app finds a vault's markets without any index:
//   marketId = CALL_MARKET_BASE + poolId * 2^32 + roundId * 8 + callIndex
// and the market account is the pm-AMM PDA ["market", marketId as u64 LE]. The app keeps
// the same formula in app/src/features/call-markets/ids.ts (a test checks they agree).

/** 0x5AFE_C000_0000_0000: far above the SDK's random 48-bit ids, so nobody collides by chance. */
export const CALL_MARKET_BASE = 0x5afec000_00000000n;
export const PM_AMM_PROGRAM_ID = "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y";
export const MUSDC_MINT = "3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ";
export const FAUCET_URL = "https://pm-amm-devnet.vercel.app/api/faucet";
const LEG_OFF = 3;
const MIN_MARKET_SECS = 300; // the pm-AMM program refuses markets shorter than this
const CREATE_MARGIN_SECS = 60; // the create transaction has to land before end - 300

/** The pm-AMM market id for call `leg` of vault `roundId` in pool `poolId`. */
export function callMarketId(poolId, roundId, leg) {
  if (!Number.isInteger(poolId) || poolId < 0 || poolId > 0xff) throw new Error(`bad pool id ${poolId}`);
  if (!Number.isInteger(roundId) || roundId < 0 || roundId >= 2 ** 29) throw new Error(`bad round id ${roundId}`);
  if (!Number.isInteger(leg) || leg < 0 || leg > 4) throw new Error(`bad call ${leg}`);
  return CALL_MARKET_BASE + (BigInt(poolId) << 32n) + BigInt(roundId) * 8n + BigInt(leg);
}

/** Market name (1..64 bytes on chain), e.g. "Safecrack vault 438 · SOL ends higher". */
export function callMarketName(roundId, label) {
  const name = `Safecrack vault ${roundId} · ${label}`;
  const bytes = Buffer.from(name, "utf8");
  return bytes.length <= 64 ? name : bytes.subarray(0, 64).toString("utf8").replace(/�+$/, "");
}

/** Which calls of a pool get a market: live calls only, capped at `perVault`. */
export function callsToList(legs, perVault) {
  return legs
    .map((leg, i) => ({ leg, i }))
    .filter(({ leg }) => leg.kind !== LEG_OFF)
    .slice(0, perVault)
    .map(({ i }) => i);
}

/** Should the keeper open markets for this vault now? Only a vault still taking tickets
 *  whose end is far enough away for the pm-AMM's 300 s minimum, and only every `every`th
 *  vault (the SOL budget, see ADR 0038). */
export function shouldOpen(round, now, every = 1) {
  if (!round || round.state !== 0) return false;
  if (round.id % every !== 0) return false;
  return round.end - now >= MIN_MARKET_SECS + CREATE_MARGIN_SECS;
}

/** How a call market resolves, from the settled Safecrack round on chain:
 *  "yes"/"no" from the call's bit in the result mask; a cancelled vault resolves "no"
 *  (no price was taken, so the call did not happen); null while the vault is still open. */
export function resolutionFor(round, leg) {
  if (!round) return null;
  if (round.state === 2) return "no";
  if (round.state !== 1 || round.result == null) return null;
  return (round.result >> leg) & 1 ? "yes" : "no";
}

/** A new, empty state file. */
export const emptyState = () => ({ version: 1, solFunded: 0, markets: {} });

/** The record for one market, created if missing. Keyed by the market id as a string. */
export function marketRecord(state, { poolId, roundId, leg, pda }) {
  const key = callMarketId(poolId, roundId, leg).toString();
  state.markets[key] ??= { poolId, roundId, leg, pda, created: null, resolved: null, side: null, lp: null };
  return state.markets[key];
}

/** Markets whose vault may have settled and that the keeper has not resolved yet. */
export const awaitingResolution = (state, now) =>
  Object.values(state.markets).filter((m) => m.created && !m.resolved && (m.end ?? 0) <= now);

/** Resolved markets whose liquidity the keeper has not taken back yet. */
export const awaitingLpClaim = (state) => Object.values(state.markets).filter((m) => m.resolved && !m.lp);

/** Lamports the keeper may still pull from the deployer, under a hard total cap. */
export function solTopUp({ balance, funded, want, floor, cap }) {
  if (balance >= floor) return 0;
  return Math.max(0, Math.min(want - balance, cap - funded));
}
