// Call prices (ADR 0038): the PREDICT pm-AMM market behind each call of a vault.
// Pure code: market ids and addresses, the account layout, the pm-AMM price and buy quotes, and
// the swap and claim instructions. Written by hand from the pm-AMM IDL (@pm-amm/sdk 0.2.0) so the
// app doesn't ship Anchor; ops/pmamm-lib.mjs holds the same id formula (a test checks they agree).

import { Buffer } from "buffer";
import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";

export const PM_AMM_PROGRAM = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
/** The keeper that opens and resolves Safecrack's call markets (ops/pmamm-keeper.mjs). A market
 *  at one of our ids made by anyone else is ignored. */
export const CALL_KEEPER = new PublicKey("3RdTgX79BrGQ9K2sz2uhpGv5w7ExUMnLNc1DMyUj1fq6");
export const PLAY_USDC = "4m6RasYPotduEiQqBZAgcrVuSNtCFmPCXfkHSXZv2grg";
export const MUSDC = "3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ";
export const PROTOCOL_DAO = new PublicKey("4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph");
export const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const ATA_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const COMPUTE_BUDGET = new PublicKey("ComputeBudget111111111111111111111111111111");

export const CALL_MARKET_BASE = 0x5afec000_00000000n;
export const FEE_BPS = 200; // 2% on the collateral side of a buy

/** The pm-AMM market id for call `leg` (0-4) of vault `roundId` in pool `poolId`. */
export function callMarketId(poolId: number, roundId: number, leg: number): bigint {
  return CALL_MARKET_BASE + (BigInt(poolId) << 32n) + BigInt(roundId) * 8n + BigInt(leg);
}

const u64le = (n: bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(n);
  return b;
};
const pda = (seeds: (Buffer | Uint8Array)[], program = PM_AMM_PROGRAM) => PublicKey.findProgramAddressSync(seeds, program)[0];

export const marketAddress = (id: bigint) => pda([Buffer.from("market"), u64le(id)]);
export const yesMint = (market: PublicKey) => pda([Buffer.from("yes_mint"), market.toBuffer()]);
export const noMint = (market: PublicKey) => pda([Buffer.from("no_mint"), market.toBuffer()]);
export const marketVault = (market: PublicKey) => pda([Buffer.from("vault"), market.toBuffer()]);
export const ata = (owner: PublicKey, mint: PublicKey) => pda([owner.toBuffer(), TOKEN_PROGRAM.toBuffer(), mint.toBuffer()], ATA_PROGRAM);

// ---------- the Market account (Anchor layout, field order from the IDL) ----------

export const MARKET_DISCRIMINATOR = [219, 190, 213, 55, 0, 227, 198, 154] as const;

export interface CallMarket {
  authority: string;
  collateralMint: string;
  yesMint: string;
  noMint: string;
  startTs: number;
  endTs: number;
  /** I80F48 values as plain numbers (raw 6-dp units). */
  lZero: number;
  reserveYes: number;
  reserveNo: number;
  lastAccrualTs: number;
  resolved: boolean;
  /** 0 unresolved, 1 YES, 2 NO. */
  winningSide: number;
}

const FRAC = 2n ** 48n;
const i80f48 = (raw: bigint) => Number(raw / FRAC) + Number(raw % FRAC) / 2 ** 48;

export function decodeMarket(data: Uint8Array): CallMarket | null {
  if (data.length < 315 || MARKET_DISCRIMINATOR.some((b, i) => data[i] !== b)) return null;
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const key = (at: number) => new PublicKey(data.subarray(at, at + 32)).toBase58();
  const i64 = (at: number) => Number(v.getBigInt64(at, true));
  const u128 = (at: number) => v.getBigUint64(at, true) + (v.getBigUint64(at + 8, true) << 64n);
  return {
    authority: key(8),
    collateralMint: key(48),
    yesMint: key(80),
    noMint: key(112),
    startTs: i64(176),
    endTs: i64(184),
    lZero: i80f48(u128(192)),
    reserveYes: i80f48(u128(208)),
    reserveNo: i80f48(u128(224)),
    lastAccrualTs: i64(240),
    resolved: data[312] === 1,
    winningSide: data[313] ?? 0,
  };
}

// ---------- pm-AMM math (Moallemi & Robinson 2024; same formulas as @pm-amm/sdk/math) ----------

export const phi = (z: number) => Math.exp((-z * z) / 2) / Math.sqrt(2 * Math.PI);
export function capitalPhi(z: number) {
  if (z < -8) return 0;
  if (z > 8) return 1;
  const [a1, a2, a3, a4, a5, p] = [0.254829592, -0.284496736, 1.421413741, -1.453152027, 1.061405429, 0.3275911];
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + p * x);
  const erf = 1 - ((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t * Math.exp(-x * x);
  return 0.5 * (1 + (z < 0 ? -1 : 1) * erf);
}

export interface MarketState {
  x: number;
  y: number;
  lEff: number;
  /** Price of YES, 0..1 (1 or 0 once resolved). */
  price: number;
  secondsLeft: number;
  expired: boolean;
  winner: "yes" | "no" | null;
}

/** The market as the program sees it at `now`: liquidity L_eff = L0·√(T−t) and reserves rescaled
 *  from the last accrual, so quotes match what a swap would get. */
export function marketState(m: CallMarket, now: number): MarketState {
  const secondsLeft = Math.max(m.endTs - now, 0);
  const lEff = m.lZero * Math.sqrt(Math.max(m.endTs - now, 1));
  const lLast = m.lZero * Math.sqrt(Math.max(m.endTs - m.lastAccrualTs, 1));
  const k = lLast > 0 ? lEff / lLast : 0;
  const x = m.reserveYes * k;
  const y = m.reserveNo * k;
  const winner = m.winningSide === 1 ? "yes" : m.winningSide === 2 ? "no" : null;
  const price = winner ? (winner === "yes" ? 1 : 0) : lEff > 0 ? capitalPhi((y - x) / lEff) : 0.5;
  return { x, y, lEff, price, secondsLeft, expired: secondsLeft === 0, winner };
}

const base = (u: number) => u * capitalPhi(u) + phi(u);
function solve(f: (u: number) => number, target: number, increasing: boolean) {
  let lo = -40;
  let hi = 40;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (increasing ? f(mid) < target : f(mid) > target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Tokens a buy of `amountIn` (raw collateral units) gets, after the 2% fee. On the curve
 *  x = L(uΦ(u)+φ(u)−u), y = L(uΦ(u)+φ(u)), u = (y−x)/L. */
export function quoteBuy(s: MarketState, side: "yes" | "no", amountIn: number): number {
  if (s.expired || s.winner || amountIn <= 0) return 0;
  const d = amountIn - Math.floor((amountIn * FEE_BPS) / 10_000);
  const { x, y, lEff: L } = s;
  if (side === "yes") {
    const yn = y + d;
    return Math.max(0, Math.floor(d + (x - (yn - L * solve(base, yn / L, true)))));
  }
  const xn = x + d;
  return Math.max(0, Math.floor(d + (y - (xn + L * solve((v) => base(v) - v, xn / L, false)))));
}

/** 1% slippage by default. */
export const minOut = (out: number, bps = 100) => Math.floor((out * (10_000 - bps)) / 10_000);

/** "62% YES" for a price; "YES" or "NO" once resolved. */
export function priceLabel(s: Pick<MarketState, "price" | "winner">) {
  if (s.winner) return s.winner === "yes" ? "Came YES" : "Came NO";
  const p = Math.round(s.price * 100);
  return p >= 50 ? `${p}% YES` : `${100 - p}% NO`;
}

// ---------- instructions ----------

const SWAP = [248, 198, 158, 145, 225, 117, 135, 200];
const CLAIM_WINNINGS = [161, 215, 24, 59, 14, 236, 242, 221];
export const DIRECTION = { usdcToYes: 0, usdcToNo: 1 } as const;

const w = (pubkey: PublicKey, isSigner = false) => ({ pubkey, isSigner, isWritable: true });
const r = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: false });

export function createAtaIdempotent(payer: PublicKey, owner: PublicKey, mint: PublicKey) {
  return new TransactionInstruction({
    programId: ATA_PROGRAM,
    keys: [w(payer, true), w(ata(owner, mint)), r(owner), r(mint), r(SystemProgram.programId), r(TOKEN_PROGRAM)],
    data: Buffer.from([1]),
  });
}

export function computeLimit(units: number) {
  const data = Buffer.alloc(5);
  data[0] = 2;
  data.writeUInt32LE(units, 1);
  return new TransactionInstruction({ programId: COMPUTE_BUDGET, keys: [], data });
}

/** Buy YES or NO with collateral. The creator's fee account is skipped (program id) when the
 *  buyer is the creator, as Anchor encodes a missing optional account. */
export function swapIx(o: { owner: PublicKey; market: PublicKey; m: CallMarket; side: "yes" | "no"; amountIn: number; minOutput: number }) {
  const mint = new PublicKey(o.m.collateralMint);
  const creator = new PublicKey(o.m.authority);
  const yes = yesMint(o.market);
  const no = noMint(o.market);
  const data = Buffer.alloc(8 + 1 + 8 + 8);
  data.set(SWAP, 0);
  data[8] = DIRECTION[o.side === "yes" ? "usdcToYes" : "usdcToNo"];
  data.writeBigUInt64LE(BigInt(o.amountIn), 9);
  data.writeBigUInt64LE(BigInt(o.minOutput), 17);
  return new TransactionInstruction({
    programId: PM_AMM_PROGRAM,
    keys: [
      w(o.owner, true),
      w(o.market),
      r(mint),
      w(yes),
      w(no),
      w(marketVault(o.market)),
      w(ata(o.owner, mint)),
      w(ata(o.owner, yes)),
      w(ata(o.owner, no)),
      w(ata(PROTOCOL_DAO, mint)),
      creator.equals(o.owner) ? r(PM_AMM_PROGRAM) : w(ata(creator, mint)),
      r(TOKEN_PROGRAM),
    ],
    data,
  });
}

export function claimIx(o: { owner: PublicKey; market: PublicKey; m: CallMarket }) {
  const mint = new PublicKey(o.m.collateralMint);
  const yes = yesMint(o.market);
  const no = noMint(o.market);
  const data = Buffer.alloc(16);
  data.set(CLAIM_WINNINGS, 0);
  data[8] = 1; // the amount is ignored on chain; the SDK sends 1
  return new TransactionInstruction({
    programId: PM_AMM_PROGRAM,
    keys: [
      w(o.owner, true),
      r(o.market),
      r(mint),
      w(yes),
      w(no),
      w(marketVault(o.market)),
      w(ata(o.owner, yes)),
      w(ata(o.owner, no)),
      w(ata(o.owner, mint)),
      r(TOKEN_PROGRAM),
    ],
    data,
  });
}

/** Everything a buy needs, in order: compute budget, the buyer's three token accounts (made if
 *  missing; `payer` pays their rent), then the swap. */
export function buyInstructions(o: Parameters<typeof swapIx>[0] & { payer: PublicKey }) {
  return [
    computeLimit(1_400_000),
    createAtaIdempotent(o.payer, o.owner, new PublicKey(o.m.collateralMint)),
    createAtaIdempotent(o.payer, o.owner, yesMint(o.market)),
    createAtaIdempotent(o.payer, o.owner, noMint(o.market)),
    swapIx(o),
  ];
}

export function claimInstructions(o: Parameters<typeof claimIx>[0]) {
  return [computeLimit(400_000), claimIx(o)];
}
