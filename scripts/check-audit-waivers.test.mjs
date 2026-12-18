import assert from "node:assert/strict";
import { test } from "node:test";
import { parseWaivers, unwaived } from "./check-audit-waivers.mjs";

const report = {
  vulnerabilities: {
    ws: { severity: "high", via: [{ url: "https://github.com/advisories/GHSA-37g9-w4hg-h9qr" }] },
    low: { severity: "moderate", via: [{ url: "https://github.com/advisories/GHSA-aaaa-bbbb-cccc" }] },
    derived: { severity: "high", via: ["ws"] },
  },
};
const table = `| id | advisory | package | reason | expires | approved by |
|---|---|---|---|---|---|
| W1 | GHSA-37g9-w4hg-h9qr | ws | dev only | 2027-01-01 | Heris |`;

test("a high advisory with no waiver fails; moderate and derived entries are ignored", () => {
  const bad = unwaived(report, [], "2026-12-07");
  assert.deepEqual(bad.map((b) => b.name), ["ws"]);
});

test("a live waiver covers it, an expired one does not", () => {
  const waivers = parseWaivers(table);
  assert.equal(waivers.length, 1);
  assert.deepEqual(unwaived(report, waivers, "2026-12-07"), []);
  assert.equal(unwaived(report, waivers, "2027-01-02").length, 1);
});

test("the empty template parses to no waivers", () => {
  assert.deepEqual(parseWaivers("| id | advisory | package | reason | expires | approved by |\n|---|---|---|---|---|---|\n"), []);
});
