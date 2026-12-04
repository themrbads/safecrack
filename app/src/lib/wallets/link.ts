// "Link my burner to my wallet": both keys sign the same statement, so anyone can check the
// two belong to one player. Kept in this browser until the server has a link endpoint
// (platform-core's sign-in records sessions, not links yet).

import { Buffer } from "buffer";
import { ed25519 } from "@noble/curves/ed25519";
import { PublicKey } from "@solana/web3.js";
import { readJson, writeJson } from "../storage";

const KEY = "safecrack.links.v1";

export interface Link {
  burner: string;
  wallet: string;
  message: string;
  burnerSig: string;
  walletSig: string;
  at: number;
}

export const linkMessage = (burner: string, wallet: string, at: number) =>
  `Safecrack: link burner ${burner} to wallet ${wallet}.\nBoth keys sign this. Devnet, play money.\nAt: ${new Date(at).toISOString()}`;

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

/** Both signatures check out against the statement. */
export function verifyLink(l: Link): boolean {
  try {
    const msg = new TextEncoder().encode(l.message);
    const ok = (sig: string, addr: string) => ed25519.verify(Buffer.from(sig, "base64"), msg, new PublicKey(addr).toBytes());
    return l.message === linkMessage(l.burner, l.wallet, l.at) && ok(l.burnerSig, l.burner) && ok(l.walletSig, l.wallet);
  } catch {
    return false;
  }
}

export async function makeLink(
  burner: string,
  wallet: string,
  signBurner: (m: Uint8Array) => Uint8Array,
  signWallet: (m: Uint8Array) => Promise<Uint8Array>,
  at = Date.now(),
): Promise<Link> {
  const message = linkMessage(burner, wallet, at);
  const bytes = new TextEncoder().encode(message);
  const walletSig = await signWallet(bytes);
  const link = { burner, wallet, message, burnerSig: b64(signBurner(bytes)), walletSig: b64(walletSig), at };
  if (!verifyLink(link)) throw new Error("The signatures didn't check out, so nothing was linked");
  return link;
}

export const loadLinks = () => readJson<Link[]>(KEY, []);
export function saveLink(l: Link) {
  const rest = loadLinks().filter((x) => !(x.burner === l.burner && x.wallet === l.wallet));
  writeJson(KEY, [...rest, l]);
}
