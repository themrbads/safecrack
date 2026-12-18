// Checks a published prize tree against its root with sha256 (WebCrypto). The same rules as
// programs/safecrack/src/merkle.rs and ops/merkle.mjs: node = sha256(0x01 | smaller | larger),
// an odd node is carried up. The Worker never builds a tree; it only verifies what the ops script
// uploads, so a malformed upload is refused before anything is stored.
import { address, getAddressEncoder } from "@solana/kit";

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
export const fromHex = (s: string): Uint8Array => {
  if (!/^(?:[0-9a-f]{2})*$/.test(s)) throw new Error("not hex");
  return Uint8Array.from(s.match(/../g) ?? [], (h) => Number.parseInt(h, 16));
};

const cmp = (a: Uint8Array, b: Uint8Array): number => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const d = (a[i] as number) - (b[i] as number);
    if (d !== 0) return d;
  }
  return a.length - b.length;
};

export async function node(a: Uint8Array, b: Uint8Array): Promise<Uint8Array> {
  const [lo, hi] = cmp(a, b) <= 0 ? [a, b] : [b, a];
  const buf = new Uint8Array(1 + lo.length + hi.length);
  buf[0] = 1;
  buf.set(lo, 1);
  buf.set(hi, 1 + lo.length);
  return new Uint8Array(await crypto.subtle.digest("SHA-256", buf));
}

/** The root of `leaves` (hex), built the way the script builds it. */
export async function rootOf(leaves: readonly string[]): Promise<string> {
  if (leaves.length === 0) throw new Error("no leaves");
  let level = leaves.map(fromHex);
  while (level.length > 1) {
    const next: Uint8Array[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const a = level[i] as Uint8Array;
      const b = level[i + 1];
      next.push(b ? await node(a, b) : a);
    }
    level = next;
  }
  return hex(level[0] as Uint8Array);
}

/** Does `proof` lead from `leaf` to `root`? */
export async function verifyProof(
  proof: readonly string[],
  root: string,
  leaf: string,
): Promise<boolean> {
  let acc = fromHex(leaf);
  for (const p of proof) acc = await node(acc, fromHex(p));
  return hex(acc) === root;
}

/**
 * A prize leaf, the same as programs/safecrack/src/merkle.rs and ops/merkle.mjs:
 * sha256(0x00 | tournament | wallet | amount as u64 little-endian). Binds a leaf to one
 * tournament, one wallet and one amount, so an uploaded list can't carry a leaf for anything else.
 * Throws on a malformed address or an amount outside u64.
 */
export async function leafOf(tournament: string, wallet: string, amount: bigint): Promise<string> {
  if (amount <= 0n || amount >= 2n ** 64n) throw new Error("amount outside u64");
  const enc = getAddressEncoder();
  const buf = new Uint8Array(1 + 32 + 32 + 8);
  buf.set(enc.encode(address(tournament)), 1);
  buf.set(enc.encode(address(wallet)), 33);
  new DataView(buf.buffer).setBigUint64(65, amount, true);
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", buf)));
}
