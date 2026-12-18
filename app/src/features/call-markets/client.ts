// Call prices (ADR 0038): reading a vault's pm-AMM markets and the player's tokens from devnet,
// and sending a buy or a claim. Reads are one getMultipleAccounts call each; sends go through the
// Worker's sponsored relay (so a burner with no SOL can trade) and fall back to the wallet paying
// its own fee when the relay isn't there.

import { Buffer } from "buffer";
import { Connection, PublicKey, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { API, errorText } from "../../lib/api";
import type { TicketSigner } from "../../lib/chain";
import { CALL_KEEPER, type CallMarket, ata, buyInstructions, callMarketId, claimInstructions, decodeMarket, marketAddress } from "./pmamm";

export const RPC_URL = "https://api.devnet.solana.com";
let conn: Connection | null = null;
export const connection = () => {
  conn ??= new Connection(RPC_URL, "confirmed");
  return conn;
};

export interface CallMarketView {
  roundId: number;
  leg: number;
  address: string;
  m: CallMarket;
  /** The player's YES and NO tokens (raw units), 0 when they hold none. */
  yes: number;
  no: number;
}

const tokenAmount = (data: Uint8Array | undefined) =>
  data && data.length >= 72 ? Number(new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(64, true)) : 0;

/** The call markets of these vaults that exist (and were made by Safecrack's keeper), with the
 *  player's position in each. Two RPC calls whatever the number of vaults. */
export async function loadCallMarkets(
  poolId: number,
  roundIds: number[],
  owner: string | null,
  c = connection(),
): Promise<CallMarketView[]> {
  const wanted = roundIds.flatMap((roundId) =>
    [0, 1, 2, 3, 4].map((leg) => ({ roundId, leg, key: marketAddress(callMarketId(poolId, roundId, leg)) })),
  );
  if (wanted.length === 0) return [];
  const infos = await c.getMultipleAccountsInfo(wanted.map((w) => w.key));
  const found = wanted
    .map((w, i) => {
      const info = infos[i];
      const m = info && info.owner.toBase58() === "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y" ? decodeMarket(info.data) : null;
      return m && m.authority === CALL_KEEPER.toBase58() ? { ...w, m } : null;
    })
    .filter((x) => x !== null);
  let held: number[] = [];
  if (owner && found.length) {
    const me = new PublicKey(owner);
    const accounts = found.flatMap((f) => [ata(me, new PublicKey(f.m.yesMint)), ata(me, new PublicKey(f.m.noMint))]);
    held = (await c.getMultipleAccountsInfo(accounts)).map((a) => tokenAmount(a?.data));
  }
  return found.map((f, i) => ({
    roundId: f.roundId,
    leg: f.leg,
    address: f.key.toBase58(),
    m: f.m,
    yes: held[2 * i] ?? 0,
    no: held[2 * i + 1] ?? 0,
  }));
}

let relayer: Promise<string | null> | null = null;
/** The Worker's fee payer, or null when this server has no sponsored relay for call markets. */
function sponsor(): Promise<string | null> {
  relayer ??= fetch(`${API}/calls/config`)
    .then((r) => (r.ok ? (r.json() as Promise<{ relayer?: string }>) : null))
    .then((j) => j?.relayer ?? null)
    .catch(() => null);
  return relayer;
}

async function send(signer: TicketSigner, build: (payer: PublicKey) => TransactionInstruction[], c = connection()): Promise<string> {
  const owner = new PublicKey(signer.address);
  const feePayer = await sponsor();
  const { blockhash } = await c.getLatestBlockhash("confirmed");
  if (feePayer) {
    const payer = new PublicKey(feePayer);
    const tx = new Transaction({ feePayer: payer, recentBlockhash: blockhash }).add(...build(payer));
    const signed = await signer.signTransaction(tx);
    const r = await fetch(`${API}/calls/relay`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tx: signed.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64") }),
    });
    const j: unknown = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(errorText(j, r.status));
    return (j as { signature: string }).signature;
  }
  // No sponsor: the wallet pays its own fee (a connected wallet with devnet SOL).
  if ((await c.getBalance(owner)) < 10_000_000) throw new Error("This wallet needs a little devnet SOL to pay the fee. Nothing was sent.");
  const tx = new Transaction({ feePayer: owner, recentBlockhash: blockhash }).add(...build(owner));
  const signed = await signer.signTransaction(tx);
  const sig = await c.sendRawTransaction(Buffer.from(signed.serialize()), { skipPreflight: false });
  await c.confirmTransaction(sig, "confirmed");
  return sig;
}

export function buy(
  signer: TicketSigner,
  v: Pick<CallMarketView, "address" | "m">,
  side: "yes" | "no",
  amountIn: number,
  minOutput: number,
) {
  const owner = new PublicKey(signer.address);
  const market = new PublicKey(v.address);
  return send(signer, (payer) => buyInstructions({ owner, payer, market, m: v.m, side, amountIn, minOutput }));
}

export function claim(signer: TicketSigner, v: Pick<CallMarketView, "address" | "m">) {
  return send(signer, () => claimInstructions({ owner: new PublicKey(signer.address), market: new PublicKey(v.address), m: v.m }));
}

/** The player's balance of the market's collateral (play-USDC), raw units. */
export async function collateralBalance(owner: string, mint: string, c = connection()) {
  const info = await c.getAccountInfo(ata(new PublicKey(owner), new PublicKey(mint)));
  return tokenAmount(info?.data);
}
