import { exports } from "cloudflare:workers";
import { expect, it } from "vitest";

it("GET /api/v1/health", async () => {
  const res = await exports.default.fetch("http://example.com/api/v1/health");
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true, version: "0.0.0" });
});

it("unknown api route uses the shared error shape", async () => {
  const res = await exports.default.fetch("http://example.com/api/v1/nope");
  expect(res.status).toBe(404);
  const body = (await res.json()) as { error: { code: string; requestId?: string } };
  expect(body.error.code).toBe("not_found");
  expect(body.error.requestId).toBeTruthy();
});
