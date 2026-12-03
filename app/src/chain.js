// Burner wallet and ticket buying. The browser holds only a throwaway devnet key;
// the server reads the chain, pays fees and hands out play-USDC.

import { Buffer } from "buffer";
import { Keypair, Transaction } from "@solana/web3.js";
import { call } from "./api.js";

const KEY = "safecrack.burner.v1";
const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111";

export function loadWallet() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw)));
  } catch {
    /* fall through to a new wallet */
  }
  const kp = Keypair.generate();
  try {
    localStorage.setItem(KEY, JSON.stringify(Array.from(kp.secretKey)));
  } catch {
    /* private mode: the wallet lasts for this tab only */
  }
  return kp;
}

export function resetWallet() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
  return loadWallet();
}

export const faucet = (owner) => call("/faucet", { owner });
export const sendFeedback = (owner, rounds, answer) => call("/feedback", { owner, rounds, answer });

/** Ask the server for a ticket transaction, check it, sign it, relay it.
 *  `onStep` hears "preparing", "signing" and "sending" so the button can say what is happening. */
export async function buyTicket(wallet, { programId, roundId, picks, poster }, onStep = () => {}) {
  onStep("preparing");
  const { tx: b64 } = await call("/prepare", { owner: wallet.publicKey.toBase58(), roundId, picks, poster });
  const tx = Transaction.from(Buffer.from(b64, "base64"));
  const allowed = new Set([programId, COMPUTE_BUDGET]);
  if (!tx.instructions.every((ix) => allowed.has(ix.programId.toBase58())))
    throw new Error("The server sent an unexpected transaction, so it was not signed");
  onStep("signing");
  tx.partialSign(wallet);
  onStep("sending");
  const { signature } = await call("/relay", { tx: tx.serialize({ requireAllSignatures: false }).toString("base64") });
  return signature;
}
