// The burner: a throwaway devnet key kept in this browser. It is the zero-setup default, so a
// new player can buy a ticket without installing anything. The server pays every fee.

import { Keypair } from "@solana/web3.js";
import { ed25519 } from "@noble/curves/ed25519";
import type { TicketSigner } from "../chain";

const KEY = "safecrack.burner.v1";

export function loadBurner(): { keypair: Keypair; created: boolean } {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { keypair: Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw))), created: false };
  } catch {
    /* fall through to a new wallet */
  }
  const keypair = Keypair.generate();
  try {
    localStorage.setItem(KEY, JSON.stringify(Array.from(keypair.secretKey)));
  } catch {
    /* private mode: the wallet lasts for this tab only */
  }
  return { keypair, created: true };
}

export function resetBurner() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
  return loadBurner();
}

export function burnerSigner(keypair: Keypair): TicketSigner {
  return {
    address: keypair.publicKey.toBase58(),
    kind: "burner",
    name: "Burner",
    async signTransaction(tx) {
      tx.partialSign(keypair);
      return tx;
    },
  };
}

/** A plain ed25519 signature over `message`, the same as a wallet's signMessage. */
export const burnerSignMessage = (keypair: Keypair, message: Uint8Array) => ed25519.sign(message, keypair.secretKey.slice(0, 32));
