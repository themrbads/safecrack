#!/usr/bin/env node
// Back up Safecrack's app data (profiles, social, discussions, communities, moderation,
// notification settings, chat membership) from D1 into one SQL file plus a manifest of row
// counts and checksums. Chain-derived tables are not dumped: scripts/reindex.mjs rebuilds them.
//
//   CF_ACCOUNT_ID=... CF_D1_DATABASE_ID=... CF_API_TOKEN=... \
//     node scripts/backup-d1.mjs --out backups [--age-recipient age1...] [--dry-run]
//   node scripts/backup-d1.mjs --sqlite path/to.db --out backups     (a local SQLite file; drills)
//
// Why not `wrangler d1 export`: it blocks the database while it runs and refuses databases with
// virtual tables (posts_fts). This reads the app tables page by page through the REST query
// endpoint instead (docs/research/backups-without-r2.md). CF_API_TOKEN needs only "D1 Read".
// Nothing secret is printed or written. With --age-recipient the plaintext is encrypted with
// `age` and deleted; the repo only ever holds the public key.
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { appTables, Digest, insertSql, parseArgs, readTable, tablesFromMigrations } from "./lib/ops.mjs";

const here = dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS = join(here, "..", "workers", "platform", "migrations");

/** A query function over the D1 REST API. One call is one D1 query, billed as rows read. */
export function restQuery({ account, database, token, fetchImpl = fetch }) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${account}/d1/database/${database}/query`;
  return async (sql, params = []) => {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ sql, params }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.success === false) {
      // Cloudflare's error text can echo the query, never the token. Keep it short anyway.
      const msg = body.errors?.[0]?.message ?? `HTTP ${res.status}`;
      throw new Error(`D1 query failed: ${String(msg).slice(0, 200)}`);
    }
    return body.result?.[0]?.results ?? [];
  };
}

/** A query function over a local SQLite file (node:sqlite), for drills and tests. */
export async function sqliteQuery(path) {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(path, { readOnly: true });
  return Object.assign(
    async (sql, params = []) => db.prepare(sql).all(...params).map((r) => ({ ...r })),
    { close: () => db.close() },
  );
}

/** Dump `tables` through `query` into `sqlPath`; returns the manifest. */
export async function dumpTables(query, tables, sqlPath, { log = () => {} } = {}) {
  const manifest = { createdAt: new Date().toISOString(), lastMigration: tablesFromMigrations(MIGRATIONS).lastMigration, tables: {} };
  writeFileSync(sqlPath, `-- Safecrack app-data backup. Schema comes from the migrations up to ${manifest.lastMigration}.\n-- Restore: apply migrations to an empty D1, then import this file.\n`);
  for (const table of tables) {
    const digest = new Digest();
    let batch = [];
    for await (const rows of readTable(query, table)) {
      for (const row of rows) {
        digest.add(row);
        batch.push(insertSql(table, row));
      }
      appendFileSync(sqlPath, `${batch.join("\n")}\n`);
      batch = [];
    }
    manifest.tables[table] = digest.result();
    log(`${table}: ${manifest.tables[table].rows} rows`);
  }
  return manifest;
}

function encrypt(plain, recipient) {
  const out = `${plain}.age`;
  const r = spawnSync("age", ["-r", recipient, "-o", out, plain], { stdio: ["ignore", "inherit", "inherit"] });
  if (r.error || r.status !== 0) throw new Error("age failed (is it installed? `apt install age`)");
  rmSync(plain);
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2), ["dry-run"]);
  const tables = appTables(MIGRATIONS);
  if (args["dry-run"]) {
    console.log(`Would back up ${tables.length} tables:\n${tables.join(", ")}`);
    return;
  }
  const day = new Date().toISOString().slice(0, 10);
  const outDir = String(args.out ?? "backups");
  mkdirSync(outDir, { recursive: true });
  let query;
  if (args.sqlite) {
    query = await sqliteQuery(String(args.sqlite));
  } else {
    const { CF_ACCOUNT_ID: account, CF_D1_DATABASE_ID: database, CF_API_TOKEN: token } = process.env;
    if (!account || !database || !token) {
      console.error("Set CF_ACCOUNT_ID, CF_D1_DATABASE_ID and CF_API_TOKEN (a D1 Read token), or pass --sqlite <file>.");
      process.exit(2);
    }
    query = restQuery({ account, database, token });
  }
  // A table in the live database that no migration or skip rule mentions is worth a warning.
  const live = (await query("SELECT name FROM sqlite_master WHERE type = 'table'", [])).map((r) => r.name);
  const known = new Set([...tablesFromMigrations(MIGRATIONS).real, ...tablesFromMigrations(MIGRATIONS).virtual]);
  const strangers = live.filter((t) => !known.has(t) && !/^(sqlite_|_cf_|d1_|posts_fts_)/.test(t));
  if (strangers.length) console.warn(`Warning: tables in the database but in no migration (not backed up): ${strangers.join(", ")}`);
  const present = tables.filter((t) => live.includes(t));
  const sqlPath = join(outDir, `safecrack-${day}.sql`);
  const started = Date.now();
  const manifest = await dumpTables(query, present, sqlPath, { log: console.log });
  writeFileSync(join(outDir, `safecrack-${day}.manifest.json`), `${JSON.stringify(manifest, null, 2)}\n`);
  let final = sqlPath;
  if (args["age-recipient"]) final = encrypt(sqlPath, String(args["age-recipient"]));
  const rows = Object.values(manifest.tables).reduce((n, t) => n + t.rows, 0);
  console.log(`Backed up ${present.length} tables, ${rows} rows in ${((Date.now() - started) / 1000).toFixed(1)} s -> ${final}`);
  query.close?.();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    console.error(String(err.message ?? err));
    process.exit(1);
  });
}
