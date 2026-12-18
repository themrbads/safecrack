// Call markets (docs/adr/0038-call-markets-pm-amm.md): the sponsored relay for PREDICT pm-AMM
// trades. A burner has no SOL, so the platform hot key pays the fee and the rent of the player's
// token accounts, exactly as it does for tickets. The rule here decides what it will co-sign.
import type { Address, ReadonlyUint8Array } from "@solana/kit";
import { COMPUTE_BUDGET_PROGRAM_ADDRESS } from "@solana-program/compute-budget";
import { TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { type LegacyMessage, MAX_CU_PRICE } from "./tickets";

export const PM_AMM_PROGRAM = "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y";
export const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const SYSTEM_PROGRAM = "11111111111111111111111111111111";
/** Collateral the call markets may trade in: Safecrack's play-USDC, or PREDICT's devnet mUSDC. */
export const CALL_COLLATERAL = new Set([
  "4m6RasYPotduEiQqBZAgcrVuSNtCFmPCXfkHSXZv2grg",
  "3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ",
]);
const SWAP = [248, 198, 158, 145, 225, 117, 135, 200];
const CLAIM_WINNINGS = [161, 215, 24, 59, 14, 236, 242, 221];
/** A pm-AMM swap needs about 1.4M compute units (the SDK's HEAVY budget). */
export const CALL_MAX_CU_LIMIT = 1_400_000;
const MAX_ATAS = 3;
export const CALL_RELAY_PER_MINUTE = 10;
export const CALL_RELAY_PER_IP_PER_MINUTE = 30;

export interface CallRelayCheck {
  problem: string | null;
  owner?: Address;
  market?: Address;
  kind?: "swap" | "claim";
}

const starts = (d: ReadonlyUint8Array, disc: number[]) =>
  d.length >= 8 && disc.every((b, i) => d[i] === b);
const u32 = (d: ReadonlyUint8Array, at: number) =>
  new DataView(d.buffer, d.byteOffset, d.byteLength).getUint32(at, true);
const u64 = (d: ReadonlyUint8Array, at: number) =>
  new DataView(d.buffer, d.byteOffset, d.byteLength).getBigUint64(at, true);

function budgetProblem(d: ReadonlyUint8Array | undefined): string | null {
  if (d?.[0] === 2 && d.length === 5)
    return u32(d, 1) <= CALL_MAX_CU_LIMIT ? null : "compute limit too high";
  if (d?.[0] === 3 && d.length === 9)
    return u64(d, 1) <= MAX_CU_PRICE ? null : "priority fee too high";
  return "only compute-unit price and limit instructions are allowed";
}

/**
 * Accept only: compute budget (capped), up to three "create token account if missing" for the
 * player (paid by the relayer, for the market's YES, NO or collateral mint), and exactly one
 * pm-AMM swap or claim signed by the player, where the relayer is the fee payer and appears in no
 * other account. The pm-AMM program checks the market itself, and a failed transaction keeps no
 * rent, so a bad market costs the relayer one fee at most (and the rate limits bound that).
 */
export function checkCallRelayTx(msg: LegacyMessage, relayer: Address): CallRelayCheck {
  const keys = msg.staticAccounts;
  if (keys[0] !== relayer) return { problem: "fee payer must be the relayer" };
  if (msg.header.numSignerAccounts !== 2)
    return { problem: "exactly the relayer and the player sign" };
  const atas: Address[][] = [];
  let trade: { accounts: Address[]; kind: "swap" | "claim" } | null = null;
  for (const ix of msg.instructions) {
    const program = keys[ix.programAddressIndex];
    const accounts = (ix.accountIndices ?? []).map((i) => keys[i] as Address);
    const data = ix.data ?? new Uint8Array();
    if (accounts.some((a) => a === undefined)) return { problem: "malformed instruction" };
    if (program === COMPUTE_BUDGET_PROGRAM_ADDRESS) {
      const problem = budgetProblem(data);
      if (problem) return { problem };
      continue;
    }
    if (program === ATA_PROGRAM) {
      if (data.length !== 1 || data[0] !== 1 || accounts.length !== 6)
        return { problem: "only create-if-missing token accounts" };
      if (accounts[0] !== relayer || accounts.slice(1).includes(relayer))
        return { problem: "relayer used outside payer" };
      if (accounts[4] !== SYSTEM_PROGRAM || accounts[5] !== TOKEN_PROGRAM_ADDRESS)
        return { problem: "bad token account instruction" };
      if (atas.push(accounts) > MAX_ATAS) return { problem: "too many token accounts" };
      continue;
    }
    if (program !== PM_AMM_PROGRAM) return { problem: "only call market trades are relayed" };
    if (trade) return { problem: "exactly one trade per transaction" };
    if (starts(data, SWAP) && data.length === 25 && accounts.length === 12)
      trade = { accounts, kind: "swap" };
    else if (starts(data, CLAIM_WINNINGS) && data.length === 16 && accounts.length === 10)
      trade = { accounts, kind: "claim" };
    else return { problem: "only buys, sells and claims are relayed" };
    if (accounts.includes(relayer)) return { problem: "relayer used outside payer" };
    if (data[8] !== undefined && trade.kind === "swap" && data[8] > 5)
      return { problem: "bad swap direction" };
  }
  if (!trade) return { problem: "exactly one trade per transaction" };
  const [owner, market, collateral, yes, no] = trade.accounts;
  if (!owner || !market || !collateral || !yes || !no) return { problem: "malformed trade" };
  if (owner === relayer) return { problem: "bad owner" };
  if (keys[1] !== owner) return { problem: "the player must be the second signer" };
  if (!CALL_COLLATERAL.has(collateral)) return { problem: "unknown collateral" };
  const mints = new Set<string>([collateral, yes, no]);
  for (const a of atas) {
    if (a[2] !== owner) return { problem: "token accounts must belong to the player" };
    if (!mints.has(a[3] as string)) return { problem: "token account for another mint" };
  }
  return { problem: null, owner, market, kind: trade.kind };
}
