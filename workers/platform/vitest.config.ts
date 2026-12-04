import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
  // Relative to this package: npm runs the tests from workers/platform.
  const migrations = await readD1Migrations("migrations");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            HELIUS_WEBHOOK_SECRET: "test-webhook-secret",
            INDEXER_ADMIN_SECRET: "test-admin-secret",
          },
        },
      }),
    ],
    test: {
      setupFiles: ["./test/apply-migrations.ts"],
      // The first test in a file pays for the workerd cold start (~4 s on a slow machine).
      testTimeout: 20_000,
    },
  };
});
