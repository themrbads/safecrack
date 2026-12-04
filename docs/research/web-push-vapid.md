# Web Push, VAPID and encryption at $0

Workstream `notifications`, 2026-12-04. Code: [`webpush.ts`](../../workers/platform/src/notifications/webpush.ts), [`sender.ts`](../../workers/platform/src/notifications/sender.ts), [`usePush.ts`](../../app/src/features/notifications/usePush.ts), [`sw.js`](../../app/public/sw.js). Decision: [ADR 0014](../adr/0014-notification-channels.md).

## The problem

A player wants to hear "your vault settled" when Safecrack is closed. A web page can't keep a connection open once it's closed, so the browser vendor runs one for us: Google (FCM) for Chrome and Android, Mozilla autopush for Firefox, Apple for Safari and installed iPhone web apps. Our server hands a message to that push service and the service wakes the browser's service worker. It costs nothing, needs no card, and needs no domain of ours (unlike email).

## How it works, in four steps

1. **Subscribe (in the browser).** After a tap, the page asks permission (`Notification.requestPermission()`), then calls `registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })`. The browser returns a *subscription*: an `endpoint` URL on the vendor's push service plus two keys, `p256dh` (the browser's public key, 65 bytes) and `auth` (a 16-byte secret). We store all three. **The endpoint is a secret capability**: anyone who has it can push to that browser, so we never log it.
2. **Prove who we are (VAPID, RFC 8292).** We hold one P-256 key pair. The public half is the `applicationServerKey` the browser subscribed with, so the push service knows only our key may push to this subscription. With each push we send `Authorization: vapid t=<jwt>, k=<public key>`. The JWT (ES256) says `aud` (the push service's origin), `exp` (up to 24 h; we use 12 h) and `sub` (a contact URL). It is a signature, so WebCrypto's ECDSA does it. We reuse one token per push service for an hour.
3. **Encrypt (RFC 8291, `aes128gcm`).** The push service must not read the message. For each message we make a fresh P-256 key, do ECDH with the browser's `p256dh`, mix in the `auth` secret and a random salt with HKDF (written out as HMAC-SHA-256 steps as in the RFC's pseudocode), and get a content key and a nonce. The body is `salt | record size | key id length | our public key | AES-128-GCM(message || 0x02)`. Our message is small JSON `{title, body, url, tag}` (the `tag` is an HMAC of the group key, never the key: a tag is readable on the device), far under the 3993-byte limit of one record. The code is checked against the RFC's Appendix A test vector byte for byte, and with a decrypt round trip like a browser's.
4. **Send (RFC 8030).** `POST` the body to the endpoint with `TTL` (how long the service may hold it if the device is off; we use 6 h), `Urgency` (`high` for results and DMs) and `Topic` (a newer push with the same topic replaces an undelivered older one, so a group of alerts shows once). `201` means accepted. `404` or `410` means the subscription is gone, so we delete it. `429` and `5xx` mean try again later. Other `4xx` mean our request is wrong (bad payload or VAPID) and retrying won't help.

In the browser the service worker's `push` event runs `showNotification(title, {body, tag, data: {url}})` (a browser must show something for each push, which is what `userVisibleOnly` promises). `notificationclick` focuses an open tab or opens the url.

## Limits that shaped the design

- **10 ms CPU per Worker request, 50 subrequests (free plan).** One push is one `fetch`. Encryption plus signing measured 1.3 ms warm and 3.1 ms worst case (cold signing key). So a request may send only a couple. A Durable Object alarm has far more CPU time, so the `PushSender` DO sends 25 per alarm and the cron job is only the fallback (2 per tick). See the ADR.
- **No Node library.** `web-push` needs Node `crypto`. Workers have WebCrypto, which has ECDH, HKDF, HMAC, ECDSA and AES-GCM, so we wrote it (about 200 lines).
- **WebCrypto detail:** ECDH `deriveBits` takes the other key as `{ public }`, but `@cloudflare/workers-types` spells it `$public`, so one cast is needed.
- **Safari / iPhone** only pushes to a web app *added to the Home Screen* (iOS 16.4+). The app says so instead of failing. Desktop Safari and all Chromium and Firefox browsers push from a normal tab.
- **Subscriptions expire** (browser cleanup, "clear site data", a vendor rotating endpoints). The server learns from a 404 or 410 and deletes. The app notices when the browser has no subscription but we had one (`expired`) and offers "Turn on alerts" again.
- **Permission is one-shot.** If the player taps "Block", only the browser's site settings can undo it, so the app never asks on page load, only after the "Turn on alerts" tap, and explains the blocked state.

## Alternatives

| Option | Why not |
|---|---|
| `web-push` npm library | Needs Node crypto; heavier bundle; hides the thing Heris wants to learn. |
| OneSignal, Firebase Cloud Messaging SDK | Third-party accounts and data sharing; FCM SDK ties us to Google's client library. Plain Web Push works with FCM's endpoint anyway. |
| Email | Needs a verified domain we don't have (`workers.dev` can't be verified). Stubbed channel. |
| Telegram/Discord bots | Other apps' accounts; not in the product. |

## Sources (read 2026-12-04)

- RFC 8030 (Generic Event Delivery Using HTTP Push), RFC 8291 (Message Encryption for Web Push, Appendix A vector), RFC 8292 (VAPID), RFC 8188 (aes128gcm).
- MDN: Push API, `PushManager.subscribe`, `ServiceWorkerRegistration.showNotification`, Notification permissions.
- web.dev "Web push protocol" and Apple's "Sending web push notifications in web apps and browsers" (iOS 16.4).
- Cloudflare Workers limits (free plan: 10 ms CPU, 50 subrequests) and Web Crypto API docs.
