#!/usr/bin/env node
// Prints a fresh VAPID key pair for Web Push (RFC 8292) and the commands that store it.
//   node scripts/gen-vapid.mjs
// Nothing is written to disk. The private key is a Worker secret: never commit it, never paste it
// in a chat or log. The public key is not secret (the app fetches it from /api/v1/push/key).
import { webcrypto as crypto } from "node:crypto";

const b64url = (buf) => Buffer.from(buf).toString("base64url");
const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
const publicKey = b64url(await crypto.subtle.exportKey("raw", pair.publicKey));
const privateKey = (await crypto.subtle.exportKey("jwk", pair.privateKey)).d;

console.log(`VAPID_PUBLIC_KEY=${publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${privateKey}`);
console.log("VAPID_SUBJECT=https://<your-worker>.workers.dev   # an https contact URL (or mailto:)");
console.log(`
Set them (from workers/platform, once per environment):
  npx wrangler secret put VAPID_PUBLIC_KEY --env staging
  npx wrangler secret put VAPID_PRIVATE_KEY --env staging
  npx wrangler secret put VAPID_SUBJECT --env staging
Local: put the three lines above in workers/platform/.dev.vars.
Then set FEATURE_NOTIFICATIONS and FEATURE_PUSH to "on" in wrangler.jsonc vars.
Keep one pair per environment: a new pair makes every existing browser subscription fail with 403.`);
