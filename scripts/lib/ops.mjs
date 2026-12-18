// Pure helpers shared by scripts/backup-d1.mjs and scripts/restore-drill.mjs. No network, no
// files except reading the migrations folder, so node:test covers them (ops.test.mjs).
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Tables that are NOT backed up: chain-derived (rebuilt by scripts/reindex.mjs and
 * scripts/rebuild-stats.mjs), cached or counted state, expiring rows, and this workstream's own
 * operational tables. Everything else a migration creates is app data and IS backed up, so a
 * new table is protected by default. docs/research/backups-without-r2.md has the reasons.
 */
export const NOT_BACKED_UP = new Set([
  // 0001-0003: schema marker, expiring auth rows, the indexer's read model
  "schema_meta", "auth_nonces", "sessions",
  "pools", "rounds", "tickets", "price_snapshots", "chain_events", "indexed_txs",
  "indexer_missing", "indexer_cursor",
  // 0006: cached fold state
  "player_progress", "progression_rounds", "progression_cursor",
  // 0011-0012: recounted nightly, pull-on-read feed, inbox (pruned at 90 days), queues, counters
  "follow_counts", "player_discovery", "activities", "social_state",
  "notifications", "notification_keys", "notification_counters", "push_outbox", "notification_jobs",
  // 0014: rebuilt from posts (the FTS table is virtual and also skipped by rule)
  "post_trending",
  // 0016-0019: rebuilt from tickets, caches, job state
  "round_crowd", "crowd_buckets", "crowd_daily", "export_cache",
  "community_stats", "community_job_state",
  "board_entries", "board_daily", "board_days", "board_tails", "board_meta",
  "faucet_buckets", "board_cursor",
  "stats_tickets", "stats_rounds", "stats_refolds", "stats_cursor",
  "player_stats", "player_stats_daily", "stats_guard",
  // 0038: operational samples and results, regenerated every minute
  "health_samples", "health_daily", "job_runs", "dead_letters", "quota_usage", "health_alerts",
]);

const CREATE = /CREATE\s+(VIRTUAL\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`[]?(\w+)["`\]]?/gi;
const DROP = /DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?["`[]?(\w+)["`\]]?/gi;

/** Every table the migrations leave behind, in creation order, split into real and virtual. */
export function tablesFromMigrations(dir) {
  const files = readdirSync(dir).filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort();
  const real = new Set();
  const virtual = new Set();
  for (const f of files) {
    // Comments can mention "CREATE TABLE"; strip them first.
    const sql = readFileSync(join(dir, f), "utf8").replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const m of sql.matchAll(CREATE)) (m[1] ? virtual : real).add(m[2]);
    for (const m of sql.matchAll(DROP)) {
      real.delete(m[1]);
      virtual.delete(m[1]);
    }
  }
  return { real: [...real], virtual: [...virtual], lastMigration: files.at(-1) ?? null };
}

/** The tables to back up: app data only. Virtual tables (FTS5) and their shadows never. */
export function appTables(dir) {
  const { real, virtual } = tablesFromMigrations(dir);
  const shadow = (t) => virtual.some((v) => t === v || t.startsWith(`${v}_`));
  return real.filter((t) => !NOT_BACKED_UP.has(t) && !shadow(t) && !/^(sqlite_|_cf_|d1_)/.test(t));
}

/** One SQL literal. Blobs come from D1's REST API as arrays of byte values. */
export function sqlLiteral(v) {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "NULL";
  if (typeof v === "boolean") return v ? "1" : "0";
  if (Array.isArray(v) || v instanceof Uint8Array) return `X'${Buffer.from(v).toString("hex")}'`;
  return `'${String(v).replaceAll("'", "''")}'`;
}

const ident = (s) => `"${String(s).replaceAll('"', '""')}"`;
export const quoteIdent = ident;

/** One INSERT per row (no statement near D1's 100,000-byte limit). OR REPLACE: migrations seed a few rows (seasons, vault_modes) that the dump also holds. */
export function insertSql(table, row) {
  const cols = Object.keys(row);
  return `INSERT OR REPLACE INTO ${ident(table)} (${cols.map(ident).join(", ")}) VALUES (${cols.map((c) => sqlLiteral(row[c])).join(", ")});`;
}

/**
 * Keyset page over the primary key (tables are often WITHOUT ROWID, so rowid is not an option;
 * a table with no declared key falls back to rowid). `after` is the last row of the previous
 * page, or null for the first page. Returns { sql, params }.
 */
export function pageSql(table, pk, after, limit) {
  const keys = pk.length ? pk : ["rowid"];
  const order = keys.map(ident).join(", ");
  if (!after) return { sql: `SELECT * FROM ${ident(table)} ORDER BY ${order} LIMIT ${limit}`, params: [] };
  const left = `(${keys.map(ident).join(", ")})`;
  const right = `(${keys.map(() => "?").join(", ")})`;
  return {
    sql: `SELECT * FROM ${ident(table)} WHERE ${left} > ${right} ORDER BY ${order} LIMIT ${limit}`,
    params: keys.map((k) => after[k]),
  };
}

/** The columns that make up the primary key, in key order, from PRAGMA table_info rows. */
export const primaryKey = (info) =>
  info.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name);

/**
 * Read a table page by page through `query(sql, params) -> rows[]`. Yields each page. When
 * the table has no declared key, the rows carry no `rowid`, so the cursor is the page count.
 */
export async function* readTable(query, table, limit = 500) {
  const info = await query(`PRAGMA table_info(${ident(table)})`, []);
  const pk = primaryKey(info);
  let after = null;
  let offset = 0;
  for (;;) {
    let rows;
    if (pk.length) {
      const { sql, params } = pageSql(table, pk, after, limit);
      rows = await query(sql, params);
    } else {
      rows = await query(`SELECT * FROM ${ident(table)} ORDER BY rowid LIMIT ${limit} OFFSET ${offset}`, []);
      offset += rows.length;
    }
    if (rows.length === 0) return;
    yield rows;
    if (rows.length < limit) return;
    after = rows.at(-1);
  }
}

/** A running count and checksum of a table's rows. Same rows in the same key order, same digest. */
export class Digest {
  constructor() {
    this.count = 0;
    this.hash = createHash("sha256");
  }
  add(row) {
    this.count++;
    this.hash.update(JSON.stringify(Object.values(row), (_k, v) => (v instanceof Uint8Array ? Buffer.from(v).toString("hex") : v)));
    this.hash.update("\n");
  }
  result() {
    return { rows: this.count, sha256: this.hash.digest("hex") };
  }
}

/** Parse `--name value` and `--flag` arguments. */
export function parseArgs(argv, flags = []) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const name = a.slice(2);
    if (flags.includes(name) || i + 1 >= argv.length || argv[i + 1].startsWith("--")) out[name] = true;
    else out[name] = argv[++i];
  }
  return out;
}
