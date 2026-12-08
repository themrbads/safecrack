import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Tests use the platform's real migrations (the crank binds the same database) and a throwaway key.
async function testOpsKey(): Promise<string> {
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
          OPS_KEY: await testOpsKey(),
          RPC_URLS: "http://rpc.test",
          TEST_MIGRATIONS: await readD1Migrations("../platform/migrations"),
        },
      },
    }),
  ],
  test: { setupFiles: ["./test/setup.ts"], testTimeout: 20_000 },
}));
