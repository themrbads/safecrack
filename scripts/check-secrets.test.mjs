import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { compare, parseInventory, secretsInEnv } from "./check-secrets.mjs";

const md = `<!-- secrets:start -->
| name | holder | required | blast radius | rotation |
|---|---|---|---|---|
| \`HOT_KEY\` | platform | yes | x | y |
| \`OTLP_*\` | platform | no | x | y |
| \`HELIUS_API_KEY\` | crank | no | x | y |
<!-- secrets:end -->`;

test("parses rows and flags undocumented and missing names", () => {
  const rows = parseInventory(md);
  assert.equal(rows.length, 3);
  assert.deepEqual(compare(rows, new Set(["HOT_KEY", "OTLP_ENDPOINT"]), { checkRequired: true }), []);
  assert.deepEqual(compare(rows, new Set(["HOT_KEY", "STRAY"]), { checkRequired: true }), [
    "undocumented: STRAY",
  ]);
  assert.deepEqual(compare(rows, new Set(), { checkRequired: true }), ["missing (required): HOT_KEY"]);
});

test("reads secret fields (single and plural comments) from an Env interface", () => {
  const src = `export interface Env {
  /** Secret. Hot key. */
  HOT_KEY?: string;
  /** Var. Not one. */
  ADMIN_WALLETS?: string;
  /** Secrets. VAPID pair. */
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;

  FEATURE_X?: string;
}`;
  assert.deepEqual([...secretsInEnv(src)].sort(), ["HOT_KEY", "VAPID_PRIVATE_KEY", "VAPID_PUBLIC_KEY"]);
});

test("the real inventory parses and covers every secret in env.ts", () => {
  const rows = parseInventory(readFileSync(new URL("../docs/security/secrets.md", import.meta.url), "utf8"));
  const env = readFileSync(new URL("../workers/platform/src/lib/env.ts", import.meta.url), "utf8");
  assert.deepEqual(compare(rows, secretsInEnv(env), { checkRequired: false }), []);
});
