// Run with `node --test ops/`. The crank's RPC failover (ADR 0012 G), against a local HTTP server.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { failoverFetch } from "./rpc-failover.mjs";

async function serve(status) {
  const hits = [];
  const server = createServer((req, res) => {
    hits.push(req.url);
    res.statusCode = typeof status === "function" ? status() : status;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "ok" }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, hits, close: () => server.close() };
}
const post = { method: "POST", body: "{}" };

test("uses the first endpoint while it answers", async () => {
  const [a, b] = [await serve(200), await serve(200)];
  const f = failoverFetch([a.url, b.url]);
  assert.equal((await f("ignored", post)).status, 200);
  assert.equal(a.hits.length, 1);
  assert.equal(b.hits.length, 0);
  a.close(); b.close();
});

test("moves to the next endpoint on a 429, then stays there for the cooldown", async () => {
  const [a, b] = [await serve(429), await serve(200)];
  let t = 1000;
  const logs = [];
  const f = failoverFetch([a.url, b.url], { now: () => t, cooldownMs: 60_000, log: (m) => logs.push(m) });
  assert.equal((await f("x", post)).status, 200);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /429/);
  assert.equal((await f("x", post)).status, 200);
  assert.equal(a.hits.length, 1, "public endpoint is not hammered during the cooldown");
  assert.equal(b.hits.length, 2);
  t += 61_000; // cooldown over: the preferred endpoint is tried again
  await f("x", post);
  assert.equal(a.hits.length, 2);
  a.close(); b.close();
});

test("fails over when an endpoint is down", async () => {
  const down = await serve(200);
  const dead = down.url;
  down.close();
  const b = await serve(200);
  const f = failoverFetch([dead, b.url], { log: () => {} });
  assert.equal((await f("x", post)).status, 200);
  b.close();
});

test("when every endpoint is limited, the caller sees the last 429 and the error path stays visible", async () => {
  const [a, b] = [await serve(429), await serve(429)];
  const f = failoverFetch([a.url, b.url], { log: () => {} });
  assert.equal((await f("x", post)).status, 429);
  assert.equal(a.hits.length + b.hits.length, 2);
  a.close(); b.close();
  const dead = await serve(200);
  const url = dead.url;
  dead.close();
  await assert.rejects(failoverFetch([url], { log: () => {} })("x", post));
});

test("a malformed second endpoint is logged without throwing, and without printing the string (it may hold a key)", async () => {
  const a = await serve(429);
  const logs = [];
  const f = failoverFetch([a.url, "not a url?api-key=SECRET"], { log: (m) => logs.push(m) });
  try {
    assert.equal((await f("x", post)).status, 429); // the bad endpoint fails, the last real answer surfaces
    assert.ok(logs.some((m) => m.includes("endpoint 2")));
    assert.ok(logs.every((m) => !m.includes("SECRET")));
  } finally {
    a.close();
  }
});
