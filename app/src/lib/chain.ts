// Ticket buying. The server prepares the transaction with the relayer as fee payer, the
// player's wallet signs it (a burner key in this browser, or Phantom, Solflare or any Wallet
// Standard wallet), and the server co-signs as fee payer and sends it.

import { Buffer } from "buffer";
import { Transaction, type TransactionInstruction } from "@solana/web3.js";
import { call } from "./api";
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
  { programId, roundId, picks, poster }: BuyArgs & { programId: string },
  onStep: (s: BuyStep) => void = () => {},
): Promise<string> {
  onStep("preparing");
  const { tx: b64 } = await call<{ tx: string }>("/prepare", { owner: signer.address, roundId, picks, poster });
  const tx = Transaction.from(Buffer.from(b64, "base64"));
  const allowed = new Set([programId, COMPUTE_BUDGET]);
  if (!tx.instructions.every((ix) => allowed.has(ix.programId.toBase58())))
    throw new Error("The server sent an unexpected transaction, so it was not signed");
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
