// Burner wallet + server calls. The browser holds only a throwaway devnet key;
// the server reads the chain, pays fees and hands out play-USDC.

import { Buffer } from "buffer";
import { Keypair, Transaction, PublicKey } from "@solana/web3.js";

const KEY = "potshot.burner.v1";
const API_KEY = "potshot.api.v1";

// The server can move (a tunnel URL changes on restart), so a link with
// ?api=https://... overrides the build-time default and is remembered.
function apiUrl() {
  let api = new URLSearchParams(location.search).get("api");
  try {
    if (api) localStorage.setItem(API_KEY, api);
    else api = localStorage.getItem(API_KEY);
  } catch {
    /* storage blocked: use the link or the default */
  }
  return (api || import.meta.env.VITE_API_URL || "http://localhost:8787").replace(/\/$/, "");
}
export const API = apiUrl();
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

async function call(path, body) {
  const r = await fetch(API + path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `Server error ${r.status}`);
  return j;
}

export const getState = (owner) => call(`/state?owner=${owner}`);
export const faucet = (owner) => call("/faucet", { owner });

/** Ask the server for a ticket transaction, check it, sign it, relay it. */
export async function buyTicket(wallet, { programId, roundId, picks, poster }) {
  const { tx: b64 } = await call("/prepare", { owner: wallet.publicKey.toBase58(), roundId, picks, poster });
  const tx = Transaction.from(Buffer.from(b64, "base64"));
  const allowed = new Set([programId, COMPUTE_BUDGET]);
  if (!tx.instructions.every((ix) => allowed.has(ix.programId.toBase58())))
    throw new Error("Unexpected transaction from server");
  tx.partialSign(wallet);
  const { signature } = await call("/relay", { tx: tx.serialize({ requireAllSignatures: false }).toString("base64") });
  return signature;
}

export const short = (a) => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : "");
export const usdc = (n) => (n / 1e6).toLocaleString(undefined, { maximumFractionDigits: 2 });
export const isValidKey = (s) => {
  try {
    new PublicKey(s);
    return true;
  } catch {
    return false;
  }
};
