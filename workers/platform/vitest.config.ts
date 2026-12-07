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

// A throwaway VAPID pair (base64url public point and private d) for the push sender.
async function testVapid(): Promise<{ publicKey: string; privateKey: string }> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
  ])) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
  const raw = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  const publicKey = Buffer.from(raw).toString("base64url");
  return { publicKey, privateKey: jwk.d as string };
}

export default defineConfig(async () => ({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      // The AI binding in wrangler.jsonc is remote-only and needs a logged-in account. Tests
      // never call it: they put a scripted fake on env.AI (test/ai/mock-ai.ts).
      remoteBindings: false,
      miniflare: {
        bindings: {
          ENVIRONMENT: "test",
          RPC_URL: "http://rpc.test",
          HOT_KEY: await testHotKey(),
          NONCE_SECRET: "test-nonce-secret",
          HELIUS_WEBHOOK_SECRET: "test-webhook-secret",
          INDEXER_ADMIN_SECRET: "test-admin-secret",
          // Production runs everything on; the suites that test "flag off" start from off and switch on.
          FEATURE_ERROR_REPORTING: "off",
          FEATURE_STATUS: "off",
          FEATURE_ABUSE_RULES: "off",
          FEATURE_ADMIN_FRESH_SIGNIN: "off",
          FEATURE_AGE_GATE: "off",
          FEATURE_AI_COMMUNITY: "off",
          FEATURE_AI_MARKET: "off",
          FEATURE_ANALYTICS: "off",
          FEATURE_BOTS: "off",
          FEATURE_CREDENTIALS: "off",
          FEATURE_CSP_ENFORCE: "off",
          FEATURE_HEAD_TO_HEAD: "off",
          FEATURE_ORACLE_PANEL: "off",
          FEATURE_PARTNERS: "off",
          FEATURE_PLAY_LIMITS: "off",
          FEATURE_REFERRALS: "off",
          FEATURE_SHARE: "off",
          FEATURE_SOLANA_PAY: "off",
          FEATURE_LEADERBOARDS: "off",
          FEATURE_MODES: "off",
          FEATURE_PUSH: "off",
          FEATURE_BLINK_BUY: "off",
          // The wrangler value is "on"; the assistant suites switch it on, the flag-off tests rely on this.
          FEATURE_AI: "off",
          FEATURE_CHAT: "on",
          FEATURE_CHAT_DMS: "on",
          FEATURE_CHAT_GROUPS: "on",
          FEATURE_DISCUSSIONS: "on",
          FEATURE_DISCUSSION_IMAGES: "on",
          FEATURE_INSIGHTS: "on",
          FEATURE_PROFILES: "on",
          FEATURE_SOCIAL_GRAPH: "on",
          FEATURE_NOTIFICATIONS: "on",
          FEATURE_COMMUNITIES: "on",
          FEATURE_TEAMS: "on",
          FEATURE_TOURNAMENTS: "on",
          FEATURE_PROGRESSION: "on",
          FEATURE_SPECTATOR: "on",
          FEATURE_COMMUNITY_CHALLENGES: "on",
=======
          FEATURE_EMBED: "on",
          FEATURE_DEVELOPER_PORTAL: "on",
          FEATURE_PUBLIC_API: "on",
          FEATURE_WEBHOOKS: "on",
          WEBHOOK_MASTER_SECRET: "test-webhook-master-secret",
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
          ...(await testVapid().then((k) => ({
            VAPID_PUBLIC_KEY: k.publicKey,
            VAPID_PRIVATE_KEY: k.privateKey,
            VAPID_SUBJECT: "https://safecrack.test",
          }))),
        },
        // Discussion images: a local bucket for tests only (wrangler.jsonc binds FILES once R2 exists).
        r2Buckets: ["FILES"],
      },
    }),
  ],
  // The first test in a file pays for the workerd cold start (~4 s on a slow machine).
  test: { setupFiles: ["./test/setup.ts"], testTimeout: 20_000 },
}));
