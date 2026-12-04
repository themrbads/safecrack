import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { getDb, schema } from "../src/lib/db";
import { env } from "cloudflare:test";
import { getTableConfig } from "drizzle-orm/sqlite-core";

it("GET /api/v1/health", async () => {
  const res = await exports.default.fetch("http://example.com/api/v1/health");
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true, version: "0.1.0" });
  expect(res.headers.get("x-request-id")).toBeTruthy();
});

it("unknown api route uses the shared error shape", async () => {
  const res = await exports.default.fetch("http://example.com/api/v1/nope");
  expect(res.status).toBe(404);
  const body = (await res.json()) as { error: { code: string; requestId?: string } };
  expect(body.error.code).toBe("not_found");
  expect(body.error.requestId).toBeTruthy();
});

it("refuses bodies over 16 KB", async () => {
  const res = await exports.default.fetch("http://example.com/api/v1/game/feedback", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ answer: "x".repeat(20_000) }),
  });
  expect(res.status).toBe(400);
});

describe("OpenAPI", () => {
  it("documents every route from the zod schemas", async () => {
    const res = await exports.default.fetch("http://example.com/api/v1/openapi.json");
    const doc = (await res.json()) as {
      openapi: string;
      paths: Record<string, Record<string, any>>;
    };
    expect(doc.openapi).toBe("3.1.0");
    for (const p of ["state", "config", "prepare", "faucet", "relay", "feedback"]) {
      expect(doc.paths[`/api/v1/game/${p}`]).toBeTruthy();
    }
    for (const p of [
      "/api/v1/auth/nonce",
      "/api/v1/auth/verify",
      "/api/v1/auth/logout",
      "/api/v1/me",
    ]) {
      expect(doc.paths[p]).toBeTruthy();
    }
    const prepare = doc.paths["/api/v1/game/prepare"]?.post;
    expect(prepare.requestBody.content["application/json"].schema.properties.picks.maximum).toBe(
      31,
    );
    expect(doc.paths["/api/v1/me"]?.get.security).toEqual([{ session: [] }]);
  });
});

describe("D1 schema", () => {
  it("Drizzle tables match the migrated SQL tables", async () => {
    for (const table of [schema.players, schema.authNonces, schema.sessions, schema.feedback]) {
      const config = getTableConfig(table);
      const info = await env.DB.prepare(`PRAGMA table_info(${config.name})`).all<{
        name: string;
      }>();
      expect(info.results.map((c) => c.name).sort()).toEqual(
        config.columns.map((c) => c.name).sort(),
      );
    }
    expect(getDb(env)).toBeTruthy();
  });
});
