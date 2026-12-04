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

/**
 * The tree for a prize list [{ wallet, amount }]. `total` is the sum of every
 * leaf; post it as `prize_total`. The program can't check that sum (it only
 * sees the root), so this is where it is checked.
 */
export function prizeTree(tournament, prizes) {
  const seen = new Set();
  let total = 0n;
  for (const { wallet, amount } of prizes) {
    const key = wallet.toBuffer().toString("hex");
    if (seen.has(key)) throw new Error(`wallet ${key} is listed twice; it could claim only once`);
    seen.add(key);
    if (BigInt(amount) <= 0n) throw new Error(`prize for ${key} must be positive`);
    total += BigInt(amount);
  }
  if (total >= 2n ** 64n) throw new Error("prize total does not fit in u64");
  const leaves = prizes.map(({ wallet, amount }) => leaf(tournament, wallet, amount));
  return { ...build(leaves), leaves, total };
}

/**
 * Throws unless every proof leads to the root and the leaves add up to exactly
 * `prizeTotal`. Call it right before post_tournament_root and don't post if it
 * throws: a smaller total locks winners out, a larger one lets the vault be
 * drained by a list nobody published.
 */
export function checkPrizeTree(tournament, prizes, tree, prizeTotal) {
  const again = prizeTree(tournament, prizes);
  if (!again.root.equals(tree.root)) throw new Error("root does not match the prize list");
  again.leaves.forEach((l, i) => {
    if (!verify(tree.proofs[i], tree.root, l)) throw new Error(`proof ${i} does not reach the root`);
  });
  if (again.total !== BigInt(prizeTotal)) {
    throw new Error(`leaves add up to ${again.total}, not the prize_total ${prizeTotal}; refusing to post`);
  }
  return again.total;
}
