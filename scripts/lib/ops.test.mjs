// node --test scripts/lib/ops.test.mjs
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { appTables, Digest, insertSql, pageSql, parseArgs, primaryKey, sqlLiteral, tablesFromMigrations } from "./ops.mjs";

const migrations = fileURLToPath(new URL("../../workers/platform/migrations", import.meta.url));

test("app tables come from the migrations: app data in, chain-derived out", () => {
  const tables = appTables(migrations);
  for (const t of ["players", "profiles", "follows", "posts", "communities", "notification_prefs", "chat_rooms", "reports", "moderators"]) {
    assert.ok(tables.includes(t), `${t} should be backed up`);
  }
  for (const t of ["tickets", "rounds", "sessions", "auth_nonces", "posts_fts", "health_samples", "board_entries", "notifications"]) {
    assert.ok(!tables.includes(t), `${t} should not be backed up`);
  }
});

test("virtual tables are found and never backed up, shadows included", () => {
  const dir = mkdtempSync(join(tmpdir(), "mig-"));
  writeFileSync(
    join(dir, "0001_a.sql"),
    "-- CREATE TABLE commented (x);\nCREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY);\nCREATE VIRTUAL TABLE notes_fts USING fts5(body);\nCREATE TABLE notes_fts_data (id INTEGER);\nCREATE TABLE gone (id INTEGER);\n",
  );
  writeFileSync(join(dir, "0002_b.sql"), "DROP TABLE IF EXISTS gone;\n");
  const found = tablesFromMigrations(dir);
  assert.deepEqual(found.virtual, ["notes_fts"]);
  assert.ok(!found.real.includes("gone") && !found.real.includes("commented"));
  assert.deepEqual(appTables(dir), ["notes"]);
  assert.equal(found.lastMigration, "0002_b.sql");
});

test("a new table is backed up unless it is on the skip list", () => {
  const dir = mkdtempSync(join(tmpdir(), "mig-"));
  writeFileSync(join(dir, "0001_a.sql"), "CREATE TABLE brand_new (id TEXT PRIMARY KEY);");
  assert.deepEqual(appTables(dir), ["brand_new"]);
});

test("sql literals escape quotes and encode blobs", () => {
  assert.equal(sqlLiteral("it's"), "'it''s'");
  assert.equal(sqlLiteral(null), "NULL");
  assert.equal(sqlLiteral(7), "7");
  assert.equal(sqlLiteral([1, 255]), "X'01ff'");
  assert.equal(insertSql("t", { a: 1, b: "x" }), 'INSERT OR REPLACE INTO "t" ("a", "b") VALUES (1, \'x\');');
});

test("keyset paging uses the whole primary key, or rowid when there is none", () => {
  const info = [{ name: "b", pk: 2 }, { name: "a", pk: 1 }, { name: "c", pk: 0 }];
  assert.deepEqual(primaryKey(info), ["a", "b"]);
  const first = pageSql("t", ["a", "b"], null, 10);
  assert.match(first.sql, /ORDER BY "a", "b" LIMIT 10/);
  const next = pageSql("t", ["a", "b"], { a: 1, b: 2 }, 10);
  assert.match(next.sql, /WHERE \("a", "b"\) > \(\?, \?\)/);
  assert.deepEqual(next.params, [1, 2]);
  assert.match(pageSql("t", [], null, 5).sql, /ORDER BY "rowid"/);
});

test("digest changes when a row changes and not when it is repeated", () => {
  const d = (rows) => {
    const x = new Digest();
    for (const r of rows) x.add(r);
    return x.result();
  };
  assert.deepEqual(d([{ a: 1 }, { a: 2 }]), d([{ a: 1 }, { a: 2 }]));
  assert.notEqual(d([{ a: 1 }, { a: 2 }]).sha256, d([{ a: 1 }, { a: 3 }]).sha256);
});

test("arguments", () => {
  assert.deepEqual(parseArgs(["--out", "x", "--local", "--n", "3"], ["local"]), { out: "x", local: true, n: "3" });
});

test("the REST query sends the token as a header, never in the URL, and hides failures' detail", async () => {
  const { restQuery } = await import("../backup-d1.mjs");
  const seen = [];
  const ok = restQuery({
    account: "acct",
    database: "db",
    token: "SECRET-TOKEN",
    fetchImpl: async (url, init) => {
      seen.push({ url, init });
      return new Response(JSON.stringify({ success: true, result: [{ results: [{ a: 1 }] }] }), { status: 200 });
    },
  });
  assert.deepEqual(await ok("SELECT 1", []), [{ a: 1 }]);
  assert.ok(!seen[0].url.includes("SECRET-TOKEN"));
  assert.equal(seen[0].init.headers.authorization, "Bearer SECRET-TOKEN");
  const bad = restQuery({
    account: "a",
    database: "d",
    token: "SECRET-TOKEN",
    fetchImpl: async () => new Response(JSON.stringify({ success: false, errors: [{ message: "nope" }] }), { status: 400 }),
  });
  await assert.rejects(bad("x"), (e) => e.message.includes("nope") && !e.message.includes("SECRET-TOKEN"));
});
