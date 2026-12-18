// node --test tests/load/lib.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkCap, checkTarget, estimate, FREE_DAILY, percentile, summarize } from "./lib.mjs";

const staging = "https://safecrack-staging.example.workers.dev";

test("localhost is always allowed", () => {
  for (const t of ["http://localhost:8787", "http://127.0.0.1:8787", "http://[::1]:8787"]) {
    assert.deepEqual(checkTarget(t, {}).ok, true, t);
    assert.equal(checkTarget(t, {}).local, true);
  }
});

test("a remote host needs LOAD_TARGET, a matching URL and a staging name", () => {
  assert.equal(checkTarget(staging, {}).ok, false);
  assert.equal(checkTarget(staging, { LOAD_TARGET: staging }).ok, true);
  assert.equal(checkTarget(staging, { LOAD_TARGET: staging }).local, false);
  assert.equal(checkTarget("https://safecrack-staging.other.workers.dev", { LOAD_TARGET: staging }).ok, false);
});

test("production is refused, even if LOAD_TARGET points at it", () => {
  const prod = "https://safecrack.example.workers.dev";
  assert.equal(checkTarget(prod, { LOAD_TARGET: prod }).ok, false);
  assert.equal(checkTarget("https://safecrack.app", { LOAD_TARGET: "https://safecrack.app" }).ok, false);
  const named = "https://safecrack-staging.example.workers.dev";
  assert.equal(checkTarget(named, { LOAD_TARGET: named, LOAD_PRODUCTION_HOSTS: "safecrack-staging.example.workers.dev" }).ok, false);
});

test("junk targets are refused", () => {
  assert.equal(checkTarget("not a url", {}).ok, false);
  assert.equal(checkTarget("ftp://localhost", {}).ok, false);
  assert.equal(checkTarget("http://safecrack-staging.example.workers.dev", { LOAD_TARGET: "http://safecrack-staging.example.workers.dev" }).ok, false);
});

test("the estimate adds scenarios up", () => {
  const e = estimate({ sockets: 200, reads: 100 });
  assert.equal(e.requests, 300);
  assert.equal(e.doRequests, 200);
  assert.equal(e.d1Reads, 2500);
  assert.throws(() => estimate({ nope: 1 }));
});

test("staging stays under 5% of every daily quota, counting twice the estimate and what is used already", () => {
  const cap = (FREE_DAILY.requests * 5) / 100; // 5,000
  assert.equal(checkCap(estimate({ reads: 2000 }), { local: false }).ok, true); // 2,000 x2 = 4,000, under 5,000
  assert.equal(checkCap(estimate({ reads: 2501 }), { local: false }).ok, false); // 5,002 > 5,000
  assert.equal(checkCap(estimate({ reads: 2000 }), { local: false, usedToday: { requests: 2000 } }).ok, false);
  assert.equal(checkCap(estimate({ reads: 99_999 }), { local: true }).ok, true);
  assert.equal(checkCap(estimate({ sockets: 200 }), { local: false }).rows.find((r) => r.metric === "requests").cap, cap);
});

test("percentiles", () => {
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50), 5);
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95), 10);
  assert.equal(percentile([], 50), null);
  assert.equal(summarize([5, 1, 3], { 200: 3 }).p50, 3);
});
