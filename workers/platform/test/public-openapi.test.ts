// The public OpenAPI document: valid shape, every public route described with an example, every
// $ref resolves, and it stays small enough to ship to the developer portal.
import { describe, expect, it } from "vitest";
import { api } from "./helpers";
import type { Json } from "./public-helpers";

const ROUTES = [
  "/health",
  "/vaults",
  "/vaults/{roundId}",
  "/vaults/{roundId}/result",
  "/vaults/{roundId}/crowd",
  "/profiles/{handle}",
  "/profiles/{handle}/stats",
  "/leaderboards/{board}",
  "/tournaments",
  "/tournaments/{id}",
  "/communities",
  "/communities/{slug}",
  "/rounds/{roundId}/verify",
  "/datasets",
  "/datasets/{file}",
];

const refsOf = (node: unknown, out: string[] = []): string[] => {
  if (Array.isArray(node)) for (const n of node) refsOf(n, out);
  else if (node && typeof node === "object")
    for (const [k, v] of Object.entries(node)) {
      if (k === "$ref" && typeof v === "string") out.push(v);
      else refsOf(v, out);
    }
  return out;
};

describe("public OpenAPI document", () => {
  it("describes every public route with an example, resolves every $ref and stays under 200 KB", async () => {
    const res = await api("/api/v1/public/openapi.json");
    const text = await res.text();
    expect(text.length).toBeLessThan(200_000);
    const doc = JSON.parse(text) as Json;
    expect(doc.openapi).toBe("3.1.0");
    expect(doc.info.title).toBeTruthy();
    for (const r of ROUTES) {
      const op = doc.paths[`/api/v1/public${r}`]?.get;
      expect(op, r).toBeTruthy();
      expect(op.summary, r).toBeTruthy();
      expect(op.tags, r).toContain("public");
      // Dataset downloads are CSV or JSON lines, not JSON.
      const types =
        r === "/datasets/{file}" ? ["text/csv", "application/x-ndjson"] : ["application/json"];
      for (const type of types) {
        expect(op.responses?.["200"]?.content?.[type], `${r} ${type}`).toBeTruthy();
      }
      const ok = op.responses?.["200"]?.content?.[types[0] as string];
      expect(ok?.example, `${r} example`).toBeTruthy();
      expect(ok?.schema, `${r} schema`).toBeTruthy();
      const methods = Object.keys(doc.paths[`/api/v1/public${r}`]);
      expect(methods, r).toEqual(["get"]);
    }
    const ids = Object.values(doc.paths as Record<string, Json>).flatMap((p) =>
      Object.values(p as Record<string, Json>)
        .map((o) => o.operationId)
        .filter(Boolean),
    );
    expect(new Set(ids).size).toBe(ids.length);
    for (const ref of refsOf(doc)) {
      const parts = ref.replace(/^#\//, "").split("/");
      let at: Json = doc;
      for (const p of parts) at = at?.[p];
      expect(at, ref).toBeTruthy();
    }
    // Only the public and developer routes are in this document.
    for (const path of Object.keys(doc.paths)) {
      expect(/^\/api\/v1\/(public|developer)\//.test(path), path).toBe(true);
    }
  });
});
