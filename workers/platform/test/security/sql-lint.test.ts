// Lint: no `.prepare(` receives text built from user data. The argument must be a plain string,
// or a template whose ${...} parts are on the reviewed list below: a constant column list, or a
// run of "?" placeholders. Anything else fails here, so a new interpolation needs a human look
// (and a line in SAFE_INTERPOLATIONS saying why it is safe).
import { describe, expect, it } from "vitest";

const files = import.meta.glob("../../src/**/*.ts", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** An interpolation is safe when it only builds "?" placeholders or names a fixed constant. */
const SAFE_INTERPOLATIONS: RegExp[] = [
  /^[A-Za-z_.]*\.map\(\s*\(\s*_?[A-Za-z]*\s*\)\s*=>\s*["']\?["']\s*\)\s*\.join\(\s*["'],\s?["']\s*\)$/, // ids.map(() => "?").join(",")
  /^placeholders\([^)]*\)$/, // helper that returns "?,?,?"
  /^[A-Z][A-Z0-9_]*$/, // a module constant like COLS, TABLE
];

/** Fixed-text helpers reviewed by hand: file suffix plus the exact expression. */
const REVIEWED: { file: string; expr: string; why: string }[] = [];

/**
 * Dynamic .prepare() sites that existed on 2026-12-07 (placeholder runs, fixed column lists, fixed
 * WHERE fragments, all with bound values). Spot-checked by hand: routes/chain.ts, communities.ts,
 * leaderboards.ts, chat.ts. Reviewed by hand on 2026-12-08 for the final integration (ai, aicommunity,
 * aimarket, analytics, community-challenges, partners, public, share, teams, webhooks): every
 * interpolation is a typed union ("views" | "embed_views" | "link_clicks", "a" | "b"), a constant
 * SQL fragment, a "?" run, or a server-computed number; none holds request data. A file may not
 * gain a site; add one only after a human look and a bump here with a note in the PR. Lowering a
 * number is always welcome.
 */
const BASELINE: Record<string, number> = {
  "src/ai/budget.ts": 2,
  "src/aicommunity/digest.ts": 2,
  "src/aicommunity/job.ts": 2,
  "src/aicommunity/modnotes.ts": 2,
  "src/aimarket/facts.ts": 1,
  "src/aimarket/job.ts": 1,
  "src/analytics/read.ts": 3,
  "src/analytics/rollup.ts": 10,
  "src/chat/dm-pairs.ts": 5,
  "src/chat/dm.ts": 2,
  "src/communities/discovery.ts": 5,
  "src/communities/events.ts": 6,
  "src/communities/membership.ts": 5,
  "src/communities/policy.ts": 1,
  "src/communities/stats.ts": 4,
  "src/communities/store.ts": 2,
  "src/community-challenges/store.ts": 2,
  "src/community-challenges/view.ts": 4,
  "src/discussions/engage.ts": 9,
  "src/discussions/feed.ts": 1,
  "src/discussions/posts.ts": 1,
  "src/discussions/rows.ts": 3,
  "src/discussions/trending.ts": 6,
  "src/indexer/apply.ts": 7,
  "src/indexer/reconcile.ts": 3,
  "src/indexer/sync.ts": 3,
  "src/insights/exports.ts": 3,
  "src/insights/history.ts": 3,
  "src/insights/rollup.ts": 8,
  "src/insights/summary.ts": 2,
  "src/leaderboards/aggregate.ts": 3,
  "src/leaderboards/rebuild.ts": 6,
  "src/lib/cron-budget.ts": 1,
  "src/notifications/events.ts": 1,
  "src/notifications/inbox.ts": 2,
  "src/notifications/notify.ts": 1,
  "src/partners/analytics.ts": 4,
  "src/partners/campaigns.ts": 4,
  "src/profiles/rollup.ts": 15,
  "src/progression/evaluate.ts": 10,
  "src/public/vaults.ts": 2,
  "src/routes/chain.ts": 2,
  "src/routes/chat.ts": 1,
  "src/routes/communities.ts": 6,
  "src/routes/community-challenges.ts": 1,
  "src/routes/leaderboards.ts": 7,
  "src/routes/partners.ts": 1,
  "src/routes/profiles.ts": 1,
  "src/routes/progression.ts": 3,
  "src/routes/share.ts": 1,
  "src/routes/social.ts": 3,
  "src/routes/teams.ts": 1,
  "src/routes/tournaments.ts": 1,
  "src/safety/actions.ts": 8,
  "src/safety/appeals.ts": 2,
  "src/safety/export.ts": 1,
  "src/safety/reports.ts": 3,
  "src/share/referrals.ts": 8,
  "src/share/targets.ts": 1,
  "src/social/discovery.ts": 4,
  "src/social/feed.ts": 3,
  "src/social/follows.ts": 9,
  "src/social/graph.ts": 4,
  "src/teams/matches.ts": 3,
  "src/teams/rounds.ts": 1,
  "src/tournaments/job.ts": 2,
  "src/tournaments/scoring.ts": 7,
  "src/webhooks/deliver.ts": 1,
  "src/webhooks/store.ts": 2,
};

function skipString(src: string, i: number): number {
  const q = src[i];
  i++;
  while (i < src.length && src[i] !== q) i += src[i] === "\\" ? 2 : 1;
  return i + 1;
}

/** The text of the first argument of the call whose "(" is at `open`. */
function firstArg(src: string, open: number): string {
  let depth = 0;
  for (let i = open + 1; i < src.length; ) {
    const ch = src[i] as string;
    if (ch === '"' || ch === "'") {
      i = skipString(src, i);
      continue;
    }
    if (ch === "`") {
      i = skipTemplate(src, i);
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") {
      if (depth === 0) return src.slice(open + 1, i).trim();
      depth--;
    } else if (ch === "," && depth === 0) return src.slice(open + 1, i).trim();
    i++;
  }
  return src.slice(open + 1).trim();
}

function skipTemplate(src: string, i: number): number {
  i++;
  while (i < src.length && src[i] !== "`") {
    if (src[i] === "\\") i += 2;
    else if (src[i] === "$" && src[i + 1] === "{") i = skipBraces(src, i + 1);
    else i++;
  }
  return i + 1;
}

function skipBraces(src: string, i: number): number {
  let depth = 0;
  for (; i < src.length; i++) {
    const ch = src[i];
    if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return i + 1;
    else if (ch === "`") i = skipTemplate(src, i) - 1;
    else if (ch === '"' || ch === "'") i = skipString(src, i) - 1;
  }
  return i;
}

/** The ${...} expressions of a template literal, outermost only. */
function interpolations(tpl: string): string[] {
  const out: string[] = [];
  for (let i = 1; i < tpl.length - 1; ) {
    if (tpl[i] === "\\") i += 2;
    else if (tpl[i] === "$" && tpl[i + 1] === "{") {
      const end = skipBraces(tpl, i + 1);
      out.push(tpl.slice(i + 2, end - 1).trim());
      i = end;
    } else i++;
  }
  return out;
}

export function lintSql(src: string): string[] {
  const problems: string[] = [];
  for (const m of src.matchAll(/\.prepare\(/g)) {
    const arg = firstArg(src, (m.index ?? 0) + m[0].length - 1);
    const line = src.slice(0, m.index).split("\n").length;
    if (arg.startsWith("`")) {
      for (const expr of interpolations(arg)) {
        const ok =
          SAFE_INTERPOLATIONS.some((re) => re.test(expr)) || REVIEWED.some((r) => r.expr === expr);
        if (!ok) problems.push(`line ${line}: unreviewed \${${expr.slice(0, 80)}} in .prepare()`);
      }
    } else if (!/^["']/.test(arg) || skipString(arg, 0) !== arg.length) {
      // A variable or call: the SQL text is built elsewhere, so it must be checked there.
      problems.push(`line ${line}: .prepare(${arg.slice(0, 60)}) is not a literal`);
    }
  }
  return problems;
}

describe("SQL text is never built from user data", () => {
  it("the scanner catches interpolation, concatenation and variables", () => {
    expect(lintSql("db.prepare(`SELECT * FROM t WHERE a = '${name}'`)")).toHaveLength(1);
    expect(lintSql("db.prepare('SELECT * FROM t WHERE a = ' + name)")).toHaveLength(1);
    expect(lintSql("db.prepare(sql)")).toHaveLength(1);
    expect(
      lintSql('db.prepare(`SELECT 1 WHERE id IN (${ids.map(() => "?").join(",")})`)'),
    ).toHaveLength(0);
    expect(lintSql("db.prepare(`SELECT ${COLS} FROM posts`)")).toHaveLength(0);
    expect(lintSql('db.prepare("SELECT 1")')).toHaveLength(0);
  });

  it("no file gains a dynamic .prepare() beyond its reviewed baseline, and none holds request data", () => {
    const found: Record<string, string[]> = {};
    for (const [file, src] of Object.entries(files)) {
      const p = lintSql(src);
      if (p.length) found[file.replace("../../", "")] = p;
    }
    const over = Object.entries(found)
      .filter(([f, p]) => p.length > (BASELINE[f] ?? 0))
      .map(
        ([f, p]) =>
          `${f}: ${p.length} dynamic .prepare() sites, baseline ${BASELINE[f] ?? 0}:\n  ${p.join("\n  ")}`,
      );
    expect(over).toEqual([]);
    // Request data never goes straight into SQL text, whatever the baseline says.
    const tainted = Object.values(found)
      .flat()
      .filter((p) => /\$\{[^}]*\b(c\.req|body|searchParams|\.query\()/.test(p));
    expect(tainted).toEqual([]);
  });
});
