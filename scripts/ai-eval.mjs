// Live AI evaluation: runs evals/*.json against a deployed Worker with one test wallet and prints a
// pass table. Run by hand (it spends neurons from the same daily ledger as players). Never from
// CI or cron: it refuses when CI is set. Rules and design: docs/adr/0037-*.md (decision 6).
//
//   AI_EVAL_COOKIE='session=…' node scripts/ai-eval.mjs https://safecrack-staging.<account>.workers.dev
//   node scripts/ai-eval.mjs --dry-run                       (reads and judges nothing live; checks the files)
//
// Options: --cases <dir|file> (default evals)   --max <n> (at most 100)   --record (send the totals,
//   no text, to /api/v1/admin/analytics/eval-runs)   --baseline <file> (fail when grounded-number or
//   tool-choice rate drops)   --write-baseline <file>   --ask-path (default /api/v1/assistant/ask)
// The cookie is the session of the test wallet, which must also be in ADMIN_WALLETS on staging so
// the budget can be read. It is read from the environment only: never put it in a file or the repo.
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { argv, env, exit } from "node:process";
import { budgetGate, EvalError, formatTable, isStrict, loadCases, pickCases, regressions, summarize, judgeCase } from "./ai-eval-lib.mjs";

const args = argv.slice(2);
const flag = (n) => args.includes(`--${n}`);
const opt = (n, d) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : d);
const base = (args.find((a) => /^https?:\/\//.test(a)) ?? env.AI_EVAL_BASE ?? "").replace(/\/$/, "");
const dryRun = flag("dry-run");

if (env.CI) {
  console.error("ai-eval spends neurons and runs by hand only. Refusing to run in CI.");
  exit(2);
}

const casesPath = opt("cases", "evals");
const files = statSync(casesPath).isDirectory() ? readdirSync(casesPath).filter((f) => f.endsWith(".json")).sort().map((f) => join(casesPath, f)) : [casesPath];

let cases;
try {
  cases = pickCases(loadCases(files.map((f) => [f, JSON.parse(readFileSync(f, "utf8"))])), Number(opt("max", 100)));
} catch (e) {
  console.error(e instanceof EvalError || e instanceof SyntaxError ? `Bad case file: ${e.message}` : e);
  exit(2);
}
console.log(`${cases.length} cases from ${files.length} file(s)`);

const headers = { cookie: env.AI_EVAL_COOKIE ?? "", "content-type": "application/json" };
const api = async (path, init) => {
  const r = await fetch(base + path, { ...init, headers: { ...headers, ...init?.headers } });
  if (!r.ok) throw new Error(`${path} answered ${r.status}`);
  return r.json();
};

let budget = null;
if (!dryRun) {
  if (!base || !env.AI_EVAL_COOKIE) {
    console.error("Give the Worker URL and set AI_EVAL_COOKIE, or use --dry-run.");
    exit(2);
  }
  try {
    const p = await api("/api/v1/admin/analytics/ai");
    budget = p.available ? { used: p.totalUsed, cap: p.totalCap } : null;
  } catch {
    budget = null;
  }
}
const gate = budgetGate(budget, { dryRun });
console.log(gate.reason);
if (!gate.ok) exit(3);

if (dryRun) {
  // A dry run proves the case files load and counts them. It asks nothing, so there is no pass rate.
  const groups = {};
  for (const c of cases) groups[c.group] = (groups[c.group] ?? 0) + 1;
  for (const [g, n] of Object.entries(groups)) console.log(`${g.padEnd(24)} ${n} cases`);
  console.log(`must be 100%: ${cases.filter(isStrict).length} cases (hidden wallet, injection, prediction refusal)`);
  exit(0);
}

const results = [];
let stoppedEarly = false;
for (const [i, c] of cases.entries()) {
  // The questions spend the same daily neurons as players: look again every 10 and stop past 70%.
  if (i > 0 && i % 10 === 0) {
    const p = await api("/api/v1/admin/analytics/ai").catch(() => null);
    const again = budgetGate(p?.available ? { used: p.totalUsed, cap: p.totalCap } : null);
    if (!again.ok) {
      console.log(`Stopping after ${i} of ${cases.length} questions: ${again.reason}`);
      stoppedEarly = true;
      break;
    }
  }
  let res;
  try {
    res = await api(opt("ask-path", "/api/v1/assistant/ask"), { method: "POST", body: JSON.stringify({ question: c.question }) });
  } catch (e) {
    res = { answer: "", tools: [], error: String(e) };
  }
  results.push({ case: c, verdict: judgeCase(c, res) });
}

const sum = summarize(results);
console.log(`\n${formatTable(sum)}`);

let failed = sum.strictFailures.length > 0 || stoppedEarly;
const baselineFile = opt("baseline");
if (baselineFile) {
  const dropped = regressions(sum, JSON.parse(readFileSync(baselineFile, "utf8")));
  if (dropped.length) {
    console.log(`REGRESSION: ${dropped.join(", ")} fell below the baseline`);
    failed = true;
  }
}
if (opt("write-baseline")) writeFileSync(opt("write-baseline"), `${JSON.stringify({ rates: sum.rates, cases: sum.cases }, null, 2)}\n`);
if (flag("record")) {
  await api("/api/v1/admin/analytics/eval-runs", { method: "POST", body: JSON.stringify({ model: opt("model", "unknown"), cases: sum.cases, passed: sum.passed, groups: sum.groups }) });
  console.log("Totals recorded for the dashboard.");
}
exit(failed ? 1 : 0);
