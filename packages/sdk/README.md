# @safecrack/sdk

Typed client for the Safecrack public API, plus the check for signed webhooks. No runtime dependencies; uses `fetch` and WebCrypto (Node 18+, Deno, Bun, Workers, browsers). ESM and CJS.

> **Keep your API key on a server.** A key in a browser bundle can be copied by anyone who opens the page. Use a `sk_test_` key while you build (fixed sample data, own limits).

## Install

Until the package is on npm, install the tarball attached to the latest `sdk-v*` release on GitHub:

```sh
npm i https://github.com/<org>/safecrack/releases/download/sdk-v0.1.0/safecrack-sdk-0.1.0.tgz
```

(After `npm publish --access public` is done it will be `npm i @safecrack/sdk`.)

## Read data

```ts
import { Safecrack } from "@safecrack/sdk";

const sc = new Safecrack({ apiKey: process.env.SAFECRACK_KEY! }); // baseUrl, fetch optional

const open = await sc.vaults.list({ status: "active" });
const vault = await sc.vaults.get("227");
const result = await sc.vaults.result("227");
const crowd = await sc.vaults.crowd("227");
const stats = await sc.profiles.stats("ada"); // a hidden wallet gives { stats: null }
const board = await sc.leaderboards.get("global", { period: "weekly", metric: "accuracy" });
const live = await sc.tournaments.list({ status: "live" });

for await (const v of sc.vaults.all({ status: "settled" })) console.log(v.roundId); // every page
```

Lists answer `{ data, next }`. Pass `next` back as `cursor`, or use the `all()` helpers.

## Verify a settlement yourself

```ts
const report = await sc.rounds.verify("227");
if (!report.ok) console.error(report.checks.filter((c) => c.status === "failed"));
```

`verify` fetches the proof (the two Pyth prices, the legs and the ticket counts) and re-computes the result, the winners and each share on your machine with the same math as the on-chain program.

## Follow events

Two ways, pick one:

```ts
// 1. Poll, no server of your own needed. ETag + jittered backoff, resumes from a cursor.
const ctl = new AbortController();
for await (const e of sc.events.poll({
  types: ["VaultSettled"],
  signal: ctl.signal,
  onCursor: save,
})) {
  console.log(e.type, e.data); // `e.type` narrows `e.data`
}

// 2. Webhooks: Safecrack calls your https URL. Verify every request.
import { verifyWebhook, WebhookSignatureError } from "@safecrack/sdk";

app.post("/hooks/safecrack", express.raw({ type: "application/json" }), async (req, res) => {
  try {
    const event = await verifyWebhook(
      req.body.toString("utf8"), // the RAW body, before JSON.parse
      req.header("safecrack-signature"),
      process.env.SAFECRACK_WEBHOOK_SECRET!, // whsec_..., shown once when you add the endpoint
    );
    if (alreadySeen(event.id)) return res.sendStatus(200); // delivery is at least once
    handle(event);
    res.sendStatus(200);
  } catch (e) {
    if (e instanceof WebhookSignatureError) return res.sendStatus(400);
    throw e;
  }
});
```

- Answer with any 2xx within 5 seconds. Anything else is retried after 10 s, 1 min, 10 min, 1 h and 6 h, then the delivery is marked dead (replay it from the portal).
- `Safecrack-Event-Id` is the same on every attempt: dedupe on it. Events can arrive out of order: use `occurredAt`.
- While you rotate a secret, pass both: `verifyWebhook(body, header, [newSecret, oldSecret])`.
- `toleranceSecs` (default 300) is how far the timestamp may be from your clock.
- `signWebhook(body, secret)` signs a body the same way, for testing your handler.

## Embed a vault

```ts
import { PredictionCard } from "@safecrack/sdk";
new PredictionCard({ vault: "current", theme: "dark" }).html(); // paste into your page
```

## Datasets

```ts
for await (const row of sc.datasets.stream("crowd", { query: { from: "2026-12-01" } })) {
  /* ... */
}
```

Rows arrive page by page, so a long export never sits in memory (`format: "csv"` yields arrays of text).

## Errors and retries

Every error extends `SafecrackError`: `ApiError` (has `status`, `code`, `requestId`), `AuthError` (401, 403), `NotFoundError` (404; also what a private profile looks like), `RateLimitError` (429, `retryAfterSecs`), `NetworkError`, `WebhookSignatureError`.

429 and 5xx and dropped connections are retried twice (`maxRetries`) with full jitter, and `Retry-After` is obeyed up to 30 s (`maxRetryDelayMs`). Each attempt times out after 30 s (`timeoutMs`).

## Privacy

Players can hide their wallet. A hidden player is never in a response or a webhook as anything but "Hidden player" with no wallet or handle, and private profiles answer 404.

## Versions

Semantic versioning; `0.x` while the API is in beta. See `docs/adr/0028-webhooks-and-sdk.md` in the repo.
