import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// A throwaway hot key per test run, so no key ever sits in the repo.
async function testHotKey(): Promise<string> {
  const pair = (await crypto.subtle.generateKey("Ed25519", true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
  const bytes = (b64url: string) =>
    [...atob(b64url.replace(/-/g, "+").replace(/_/g, "/"))].map((ch) => ch.charCodeAt(0));
  return JSON.stringify([...bytes(jwk.d as string), ...bytes(jwk.x as string)]);
}

export default defineConfig(async () => ({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          ENVIRONMENT: "test",
          RPC_URL: "http://rpc.test",
          HOT_KEY: await testHotKey(),
          NONCE_SECRET: "test-nonce-secret",
          HELIUS_WEBHOOK_SECRET: "test-webhook-secret",
          INDEXER_ADMIN_SECRET: "test-admin-secret",
          FEATURE_CHAT: "on",
          FEATURE_CHAT_DMS: "on",
          FEATURE_CHAT_GROUPS: "on",
          FEATURE_DISCUSSIONS: "on",
          FEATURE_DISCUSSION_IMAGES: "on",
          FEATURE_INSIGHTS: "on",
          FEATURE_PROFILES: "on",
          FEATURE_COMMUNITIES: "on",
          FEATURE_PROGRESSION: "on",
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
        },
        // Discussion images: a local bucket for tests only (wrangler.jsonc binds FILES once R2 exists).
        r2Buckets: ["FILES"],
      },
    }),
  ],
  // The first test in a file pays for the workerd cold start (~4 s on a slow machine).
  test: { setupFiles: ["./test/setup.ts"], testTimeout: 20_000 },
}));
