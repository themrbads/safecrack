import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { actionsOf, base58decode, compare, format, readShadow } from "./crank-parity.mjs";

const idl = JSON.parse(readFileSync(new URL("../idl/safecrack.json", import.meta.url), "utf8"));
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const b58 = (bytes) => {
  let n = BigInt(`0x${Buffer.from(bytes).toString("hex") || "0"}`);
  let s = "";
  while (n > 0n) {
    s = ALPHABET[Number(n % 58n)] + s;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    s = `1${s}`;
  }
  return s;
};
const disc = (name) => idl.instructions.find((i) => i.name === name).discriminator;

const NOW = 1_800_000_000;
const plan = (action, key, round, at, extra = {}) => ({ action, key, round, plannedAt: at, ...extra });

test("base58decode round-trips a known value", () => {
  assert.deepEqual([...base58decode("2g")], [97]);
  assert.deepEqual([...base58decode("11")], [0, 0]);
});

test("identical plan and chain: pass, with the delay measured", () => {
  const planned = [plan("open_round", "open_round:P:5", null, NOW - 1000), plan("record_price", "record_price:R:0", "R", NOW - 900), plan("settle", "settle:R", "R", NOW - 800)];
  const real = [
    { type: "open_round", key: "open_round:P:5", round: "R", at: NOW - 995 },
    { type: "record_price", key: "record_price:R:0", round: "R", at: NOW - 897 },
    { type: "settle", key: "settle:R", round: "R", at: NOW - 790 },
  ];
  const r = compare(planned, real, { now: NOW });
  assert.equal(r.pass, true);
  assert.equal(r.matched, 3);
  assert.equal(r.types.record_price.medianDelay, 3);
});

test("a missed price recording fails even when it is under 1%", () => {
  const planned = Array.from({ length: 200 }, (_, i) => plan("settle", `settle:R${i}`, `R${i}`, NOW - 1000));
  const real = planned.map((p) => ({ type: "settle", key: p.key, round: p.round, at: NOW - 990 }));
  planned.push(plan("record_price", "record_price:Rx:1", "Rx", NOW - 1000));
  const r = compare(planned, real, { now: NOW });
  assert.equal(r.missedPrice, true);
  assert.equal(r.pass, false);
});

test("an extra transaction the plan never wanted is counted; plans younger than the grace are not judged", () => {
  const planned = [plan("settle", "settle:R", "R", NOW - 1000), plan("settle", "settle:Young", "Young", NOW - 30)];
  const real = [
    { type: "settle", key: "settle:R", round: "R", at: NOW - 990 },
    { type: "void_round", key: "void_round:Z", round: "Z", at: NOW - 500 },
  ];
  const r = compare(planned, real, { now: NOW });
  assert.deepEqual(r.extras, ["void_round:Z"]);
  assert.equal(r.planned, 1);
});

test("claims are compared per round, not per transaction", () => {
  const planned = [plan("claim", "claim:R:t1", "R", NOW - 1000), plan("claim", "claim:R:t4", "R", NOW - 1000)];
  const real = [
    { type: "claim", key: "claim:R", round: "R", at: NOW - 990 },
    { type: "claim", key: "claim:R", round: "R", at: NOW - 985 },
    { type: "claim", key: "claim:R", round: "R", at: NOW - 980 },
  ];
  const r = compare(planned, real, { now: NOW });
  assert.equal(r.types.claim.matched, 2);
  assert.equal(r.pass, true);
});

test("an empty window is NO DATA, never a pass", () => {
  assert.equal(compare([], [], { now: NOW }).pass, false);
});

test("a failed transaction yields no action", () => {
  assert.deepEqual(actionsOf({ meta: { err: {} }, transaction: { message: { accountKeys: [], instructions: [] } } }, "P"), []);
});

test("reads real instruction bytes: record_price phase and open_round id", () => {
  const tx = (data, accounts) => ({
    blockTime: NOW,
    meta: { err: null },
    transaction: { message: { accountKeys: ["Fee", "Prog", "Pool", "Round", "Feed"], instructions: [{ programIdIndex: 1, accounts, data: b58(data) }] } },
  });
  const rp = actionsOf(tx([...disc("record_price"), 1], [2, 3, 4]), "Prog");
  assert.deepEqual(rp.map((a) => a.key), ["record_price:Round:1"]);
  const id = new Uint8Array(8);
  new DataView(id.buffer).setBigUint64(0, 123456789n, true);
  const open = actionsOf(tx([...disc("open_round"), ...id, ...new Uint8Array(16)], [2, 3]), "Prog");
  assert.deepEqual(open.map((a) => a.key), ["open_round:Pool:123456789"]);
  assert.deepEqual(actionsOf(tx([...disc("settle")], [2, 3]), "Other"), []);
});

const HOUR = 3600;
const fullPlan = (from, to) => {
  const planned = [];
  const real = [];
  for (let t = from, i = 0; t <= to; t += 900, i++) {
    planned.push(plan("settle", `settle:R${i}`, `R${i}`, t));
    real.push({
      type: "settle",
      key: `settle:R${i}`,
      round: `R${i}`,
      at: t + 5,
    });
  }
  return { planned, real };
};

test("a Worker dead for the first 40 of 48 hours does not pass a 48h gate", () => {
  const { planned, real } = fullPlan(NOW - 8 * HOUR, NOW - 600);
  const r = compare(planned, real, { now: NOW, hours: 48 });
  assert.equal(r.mismatchPct, 0);
  assert.equal(r.lateStart, true);
  assert.equal(r.pass, false);
  assert.match(format(r), /did not cover the whole window/);
});

test("a log that covers the window passes, a first plan a few minutes late is allowed", () => {
  const { planned, real } = fullPlan(NOW - 48 * HOUR + 400, NOW - 600);
  const r = compare(planned, real, { now: NOW, hours: 48 });
  assert.equal(r.lateStart, false);
  assert.equal(r.pass, true);
});

test("a truncated /shadow list fails the gate", () => {
  const { planned, real } = fullPlan(NOW - 48 * HOUR, NOW - 600);
  const r = compare(planned, real, { now: NOW, hours: 48, truncated: true });
  assert.equal(r.pass, false);
  assert.match(format(r), /cut short/);
});

test("readShadow pages through /shadow until the Worker says it is done", async () => {
  const pages = [
    { rows: [{ id: 1 }, { id: 2 }], truncated: true, nextAfter: 2 },
    { rows: [{ id: 3 }], truncated: false, nextAfter: null },
  ];
  const seen = [];
  const fetchFn = async (u) => {
    seen.push(u);
    return { json: async () => pages[seen.length - 1] };
  };
  const out = await readShadow("https://w.test/", 48, fetchFn);
  assert.deepEqual(out, {
    rows: [{ id: 1 }, { id: 2 }, { id: 3 }],
    truncated: false,
  });
  assert.match(seen[1], /after=2/);
});

test("readShadow reports truncated when the cursor stalls, and rejects an answer without the flag", async () => {
  const stuck = async () => ({
    json: async () => ({ rows: [{ id: 1 }], truncated: true, nextAfter: 0 }),
  });
  assert.equal((await readShadow("https://w.test", 1, stuck)).truncated, true);
  const old = async () => ({ json: async () => ({ rows: [] }) });
  await assert.rejects(
    () => readShadow("https://w.test", 1, old),
    /truncated flag/,
  );
});
