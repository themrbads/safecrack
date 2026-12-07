// Run with `node --test ops/`. No packages needed (the scoring file is loaded as TypeScript by Node 22).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { DEFAULT_RULES } from "../packages/shared/src/tournament-scoring.ts";
import { verify } from "./merkle.mjs";
import { computeResult, resultBody, rulesHash } from "./tournament-score.mjs";

const key = (name) => ({ toBuffer: () => Buffer.alloc(32, name.charCodeAt(0)) });
const RESULT = 0b11111;
const base = {
  rules: { ...DEFAULT_RULES },
  window: { start: 1000, end: 2000 },
  entrants: ["a", "b", "c"].map((wallet) => ({ wallet, registeredAt: 0 })),
  rounds: [{ address: "r1", lockTs: 1100, resultMask: RESULT, offMask: 0, settled: true }],
  tickets: [
    { address: "t1", wallet: "a", round: "r1", picks: RESULT, at: 1000, slot: 1, tail: false },
    { address: "t2", wallet: "b", round: "r1", picks: 0b11100, at: 1001, slot: 2, tail: false },
    { address: "t3", wallet: "c", round: "r1", picks: 0b11100, at: 1002, slot: 3, tail: false },
  ],
  prizeTotal: "100",
  shares: [5000, 3000, 2000],
};

test("scores, ranks and splits prizes the way the Worker does", () => {
  const { rows, paid } = computeResult(base);
  assert.deepEqual(rows.map((r) => [r.wallet, r.rank, r.points]), [["a", 1, 8], ["b", 2, 3], ["c", 3, 3]]);
  assert.deepEqual(paid.map((p) => [p.wallet, p.amount]), [["a", 50n], ["b", 30n], ["c", 20n]]);
});

test("every proof in the upload body reaches its root and the leaves add up", () => {
  const { paid } = computeResult(base);
  const body = resultBody(key("T"), paid, key);
  assert.equal(body.total, "100");
  const root = Buffer.from(body.root, "hex");
  for (const p of body.prizes) {
    assert.ok(verify(p.proof.map((h) => Buffer.from(h, "hex")), root, Buffer.from(p.leaf, "hex")));
  }
  assert.equal(body.prizes.reduce((s, p) => s + BigInt(p.amount), 0n), 100n);
});

test("refuses shares over 100% and a list that doesn't add up to the prize total", () => {
  assert.throws(() => computeResult({ ...base, shares: [10_000, 10_000] }), /over 100%/);
  const { paid } = computeResult(base);
  assert.equal(resultBody(key("T"), paid, key, "100").total, "100");
  assert.throws(() => resultBody(key("T"), paid, key, "90"), /not the prize total/);
  const short = computeResult({ ...base, shares: [5000, 3000] });
  assert.throws(() => resultBody(key("T"), short.paid, key, "100"), /not the prize total/);
});

test("input order does not change the result", () => {
  const a = computeResult(base);
  const b = computeResult({ ...base, tickets: [...base.tickets].reverse(), entrants: [...base.entrants].reverse() });
  assert.deepEqual(a, b);
});

test("rules_hash changes with the rules and with the scoring file", () => {
  const file = readFileSync(new URL("../packages/shared/src/tournament-scoring.ts", import.meta.url));
  const h = rulesHash(file, DEFAULT_RULES);
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.notEqual(h, rulesHash(file, { ...DEFAULT_RULES, perfectBonus: 4 }));
  assert.notEqual(h, rulesHash(Buffer.concat([file, Buffer.from(" ")]), DEFAULT_RULES));
});
