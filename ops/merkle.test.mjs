// Run with `node --test ops/`. No packages needed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { build, checkPrizeTree, leaf, prizeTree, verify } from "./merkle.mjs";

const key = (b) => ({ toBuffer: () => Buffer.alloc(32, b) });
const t = key(1);

test("matches the program's known answer (merkle.rs)", () => {
  const leaves = [2, 3, 4].map((b, i) => leaf(t, key(b), 5 + i));
  assert.equal(leaves[0].toString("hex"), "3a4448ca4db88a01917052854ea85379628e4f85daa429ea5e4ec6e9092dc9cf");
  assert.equal(build(leaves).root.toString("hex"), "7fbf763c934f9fbdb1cbae0a7997c9dc7690d76394f452b39dedf6dc726cb419");
});

test("prize tree sums the leaves and every proof verifies", () => {
  const prizes = [2, 3, 4, 5, 6].map((b) => ({ wallet: key(b), amount: b * 1_000_000 }));
  const tree = prizeTree(t, prizes);
  assert.equal(tree.total, 20_000_000n);
  tree.leaves.forEach((l, i) => assert.ok(verify(tree.proofs[i], tree.root, l)));
  assert.equal(checkPrizeTree(t, prizes, tree, 20_000_000), 20_000_000n);
});

test("refuses to post when the total is wrong", () => {
  const prizes = [{ wallet: key(2), amount: 20 }, { wallet: key(3), amount: 10 }];
  const tree = prizeTree(t, prizes);
  assert.throws(() => checkPrizeTree(t, prizes, tree, 29), /refusing to post/);
  assert.throws(() => checkPrizeTree(t, prizes, tree, 31), /refusing to post/);
});

test("refuses a tree that doesn't match the list", () => {
  const prizes = [{ wallet: key(2), amount: 20 }, { wallet: key(3), amount: 10 }];
  const tree = prizeTree(t, prizes);
  const changed = [{ wallet: key(2), amount: 25 }, { wallet: key(3), amount: 5 }];
  assert.throws(() => checkPrizeTree(t, changed, tree, 30), /root does not match/);
  const badProof = { ...tree, proofs: [tree.proofs[1], tree.proofs[0]] };
  assert.throws(() => checkPrizeTree(t, prizes, badProof, 30), /proof 0/);
});

test("rejects duplicate wallets, zero prizes and u64 overflow", () => {
  assert.throws(() => prizeTree(t, [{ wallet: key(2), amount: 1 }, { wallet: key(2), amount: 1 }]), /twice/);
  assert.throws(() => prizeTree(t, [{ wallet: key(2), amount: 0 }]), /positive/);
  const big = 2n ** 63n;
  assert.throws(() => prizeTree(t, [{ wallet: key(2), amount: big }, { wallet: key(3), amount: big }]), /u64/);
});
