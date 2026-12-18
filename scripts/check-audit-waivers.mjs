#!/usr/bin/env node
// Fails when `npm audit --omit=dev` finds a high or critical advisory that has no live waiver in
// docs/security/waivers.md. Usage: node scripts/check-audit-waivers.mjs [--file audit.json]
// (without --file it runs `npm audit --omit=dev --json` itself). Prints advisory ids and package
// names only.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const WAIVERS = new URL("../docs/security/waivers.md", import.meta.url);

/** Rows of the waivers table: id | advisory | package | reason | expires | approved by. */
export function parseWaivers(markdown) {
  const out = [];
  for (const line of markdown.split("\n")) {
    if (!line.startsWith("|")) continue;
    const cells = line
      .split("|")
      .slice(1, -1)
      .map((c) => c.trim());
    if (cells.length < 6 || /^-+$/.test(cells[0].replace(/[:\s]/g, "")) || cells[0] === "id") continue;
    const [id, advisory, pkg, reason, expires, approvedBy] = cells;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(expires)) continue;
    out.push({ id, advisory, pkg, reason, expires, approvedBy });
  }
  return out;
}

const advisoryId = (url) => (String(url).match(/GHSA-[a-z0-9-]+/i) ?? [String(url)])[0].toUpperCase();

/** High and critical findings in an `npm audit --json` report that no waiver covers on `today`. */
export function unwaived(report, waivers, today = new Date().toISOString().slice(0, 10)) {
  const live = waivers.filter((w) => w.expires >= today);
  const bad = [];
  for (const [name, v] of Object.entries(report.vulnerabilities ?? {})) {
    if (v.severity !== "high" && v.severity !== "critical") continue;
    // Advisories are the object entries in `via`; strings point at another package's entry.
    const ids = v.via.filter((x) => typeof x === "object").map((x) => advisoryId(x.url ?? x.source));
    if (ids.length === 0) continue;
    const packageWaived = live.some((w) => w.pkg === name && w.advisory === "*");
    const missing = ids.filter(
      (id) => !packageWaived && !live.some((w) => w.advisory.toUpperCase() === id),
    );
    if (missing.length) bad.push({ name, severity: v.severity, advisories: missing });
  }
  return bad;
}

function main() {
  const i = process.argv.indexOf("--file");
  let raw;
  if (i > 0) raw = readFileSync(process.argv[i + 1], "utf8");
  else {
    try {
      raw = execFileSync("npm", ["audit", "--omit=dev", "--json"], { encoding: "utf8" });
    } catch (err) {
      // npm audit exits 1 when it finds anything; the report is still on stdout.
      raw = err.stdout?.toString() ?? "";
    }
  }
  const report = JSON.parse(raw);
  if (report.error) {
    console.error(`npm audit failed: ${report.error.summary ?? report.error.code}`);
    process.exit(2);
  }
  const bad = unwaived(report, parseWaivers(readFileSync(WAIVERS, "utf8")));
  if (!bad.length) {
    console.log("npm audit: no un-waived high or critical advisories");
    return;
  }
  for (const b of bad) console.error(`${b.severity}  ${b.name}  ${b.advisories.join(" ")}`);
  console.error("Fix the dependency, or add a dated line to docs/security/waivers.md.");
  process.exit(1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
