// Ticket buying. The server prepares the transaction with the relayer as fee payer, the
// player's wallet signs it (a burner key in this browser, or Phantom, Solflare or any Wallet
// Standard wallet), and the server co-signs as fee payer and sends it.

import { Buffer } from "buffer";
import { PublicKey, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { call } from "./api";
import { ENTER_DATA_LEN, ENTER_DISCRIMINATOR, ENTER_OWNER, ENTER_PAYER, PROGRAM_ID } from "./program";
import type { BuyArgs } from "./types";

const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111";
// Phantom may add Lighthouse assertions (read-only checks) to a transaction before signing.
// They can't move funds; the relay decides whether to accept them.
export const LIGHTHOUSE = "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95";

/** Anything that can sign a ticket for `address`: the burner or a connected wallet. */
export interface TicketSigner {
  address: string;
  kind: "burner" | "standard";
  /** Wallet name for display and analytics ("Burner", "Phantom", ...). */
  name: string;
  signTransaction(tx: Transaction): Promise<Transaction>;
}

export type BuyStep = "preparing" | "signing" | "sending";

export const faucet = (owner: string, turnstileToken?: string) => call("/faucet", { owner, ...(turnstileToken ? { turnstileToken } : {}) });
export const sendFeedback = (owner: string, rounds: number, answer: string) => call("/feedback", { owner, rounds, answer });

const same = (a: TransactionInstruction, b: TransactionInstruction) =>
  a.programId.equals(b.programId) &&
  Buffer.from(a.data).equals(Buffer.from(b.data)) &&
  a.keys.length === b.keys.length &&
  a.keys.every((k, i) => {
    const o = b.keys[i];
    return !!o && k.pubkey.equals(o.pubkey) && k.isSigner === o.isSigner && k.isWritable === o.isWritable;
  });

/** Why a transaction the server prepared must not be signed, or null if it is exactly a ticket:
 *  one Safecrack `enter` for these calls and this owner, with someone else paying the fee,
 *  plus compute budget settings. The owner signs nothing else and is writable nowhere, so
 *  the most a ticket can take is its stake, through the Safecrack program's own checks. */
export function preparedProblem(tx: Transaction, owner: string, picks: number, poster?: string | null, pool?: string): string | null {
  const bad = "The server sent an unexpected transaction, so it was not signed";
  const payer = tx.feePayer?.toBase58();
  if (!payer || payer === owner) return bad;
  if (!tx.instructions.every((ix) => [PROGRAM_ID, COMPUTE_BUDGET].includes(ix.programId.toBase58()))) return bad;
  const ours = tx.instructions.filter((ix) => ix.programId.toBase58() === PROGRAM_ID);
  const ix = ours[0];
  if (ours.length !== 1 || !ix) return bad;
  const d = ix.data;
  if (d.length !== ENTER_DATA_LEN || ENTER_DISCRIMINATOR.some((b, i) => d[i] !== b) || d[8] !== picks) return bad;
  const posterKey = poster ? new PublicKey(poster) : PublicKey.default;
  if (!posterKey.toBuffer().equals(Buffer.from(d.subarray(9, 41)))) return bad;
  if (pool && ix.keys[0]?.pubkey.toBase58() !== pool) return bad; // a special vault's ticket enters that pool
  if (ix.keys[ENTER_OWNER]?.pubkey.toBase58() !== owner || ix.keys[ENTER_PAYER]?.pubkey.toBase58() !== payer) return bad;
  if (tx.instructions.some((i) => i.keys.some((k) => k.isWritable && k.pubkey.toBase58() === owner))) return bad;
  return null;
}

/** Why a transaction the wallet handed back can't be sent, or null if it is the one we asked
 *  it to sign: same fee payer, same instructions, plus at most some Lighthouse checks. */
export function signedProblem(asked: Transaction, signed: Transaction, owner: string): string | null {
  if (!signed.feePayer?.equals(asked.feePayer!)) return "Your wallet changed who pays the fee, so the ticket was not sent";
  const extra = signed.instructions.filter((ix) => !asked.instructions.some((a) => same(a, ix)));
  const missing = asked.instructions.filter((a) => !signed.instructions.some((ix) => same(a, ix)));
  if (missing.length || extra.some((ix) => ix.programId.toBase58() !== LIGHTHOUSE))
    return "Your wallet changed the ticket, so it was not sent";
  if (!signed.signatures.some((s) => s.publicKey.toBase58() === owner && s.signature)) return "Your wallet didn't sign the ticket";
  return null;
}

/** Ask the server for a ticket transaction, check it, sign it, relay it.
 *  `onStep` hears "preparing", "signing" and "sending" so the button can say what is happening. */
export async function buyTicket(
  signer: TicketSigner,
  { roundId, picks, poster, pool }: BuyArgs,
  onStep: (s: BuyStep) => void = () => {},
): Promise<string> {
  onStep("preparing");
  const { tx: b64 } = await call<{ tx: string }>("/prepare", { ...(pool ? { pool } : {}), owner: signer.address, roundId, picks, poster });
  const tx = Transaction.from(Buffer.from(b64, "base64"));
  const unexpected = preparedProblem(tx, signer.address, picks, poster, pool);
  if (unexpected) throw new Error(unexpected);
  onStep("signing");
  const signed = await signer.signTransaction(tx);
  const problem = signedProblem(tx, signed, signer.address);
  if (problem) throw new Error(problem);
  onStep("sending");
  const { signature } = await call<{ signature: string }>("/relay", {
    tx: signed.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64"),
  });
  return signature;
}
