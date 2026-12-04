// Tournament prize tree, the same as programs/safecrack/src/merkle.rs:
// leaf = sha256(0x00 | tournament | wallet | amount u64 LE)
// node = sha256(0x01 | smaller | larger); an odd node is carried up unchanged.

import { createHash } from "node:crypto";

const sha256 = (...parts) => createHash("sha256").update(Buffer.concat(parts)).digest();

export function leaf(tournament, wallet, amount) {
  const a = Buffer.alloc(8);
  a.writeBigUInt64LE(BigInt(amount));
  return sha256(Buffer.from([0]), tournament.toBuffer(), wallet.toBuffer(), a);
}

export function node(a, b) {
  const [lo, hi] = Buffer.compare(a, b) <= 0 ? [a, b] : [b, a];
  return sha256(Buffer.from([1]), lo, hi);
}

/** Root and one proof per leaf, in leaf order. */
export function build(leaves) {
  if (!leaves.length) throw new Error("no leaves");
  const proofs = leaves.map(() => []);
  let level = leaves.map((h, i) => ({ h, under: [i] }));
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) {
      const a = level[i];
      const b = level[i + 1];
      if (!b) {
        next.push(a);
        continue;
      }
      a.under.forEach((j) => proofs[j].push(b.h));
      b.under.forEach((j) => proofs[j].push(a.h));
      next.push({ h: node(a.h, b.h), under: [...a.under, ...b.under] });
    }
    level = next;
  }
  return { root: level[0].h, proofs };
}

export const verify = (proof, root, l) => proof.reduce((acc, s) => node(acc, s), l).equals(root);
