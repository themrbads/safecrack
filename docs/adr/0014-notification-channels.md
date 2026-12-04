# 0014. Notifications: one `notify()`, channels, caps, and a Durable Object push sender

- Status: accepted (2026-12-04)
- Decides: tracker rows F5.9.01 to 10, F10.3.01 to 11, P11.01 to 07; wave3-contracts.md contract 2 (`notify()`)
- Deciders: notifications workstream, under ADR 0001 (free tiers only) and ADR 0002 (D1, SIWS sessions)
- Research: [notification-architecture.md](../research/notification-architecture.md), [web-push-vapid.md](../research/web-push-vapid.md)

## Context

Every Wave 3 feature wants to notify players, and each would otherwise write its own preferences, caps, push and inbox. Push has to run inside free-plan limits: 10 ms CPU and 50 subrequests per Worker invocation, 100k D1 writes a day, no email domain, no card.

## Decision

1. **One door.** `notify(env, input)` (`workers/platform/src/notifications/notify.ts`, input schema `notifyInputSchema` in `packages/shared`). Order: validate, self, blocks, one D1 read batch, duplicate, mute, preference, cap, one write batch (dedupe key plus inbox row), channels. Returns an outcome (`stored`, `grouped`, `duplicate`, `blocked`, `capped`, ...), never throws into the caller. Kinds are an append-only list (`NOTIFY_KINDS`, 23 today) with one `KIND_SPECS` entry each (section, per-channel defaults, urgency, grouping, title/body/link templates).
2. **Channel interface** (`channels.ts`): `{ id, enabled(env), send(delivery, prefs) }`. Three exist: `inapp` (the inbox row, written in the pipeline's batch), `push` (outbox rows, below), and `email` (a stub that reports itself disabled; needs a domain we don't have). Each channel call is in its own try/catch.
3. **Idempotency.** Every notification carries a `dedupeKey` (chain events use deterministic ones such as `ticket:<address>`). `notification_keys (wallet, dedupe_key)` records it; a second call changes nothing. The key is checked before the cap so retries don't spend the cap. Safe under Queues' at-least-once delivery.
4. **Grouping.** `groupKey` plus a partial unique index on unread rows folds repeats into one row with a count; a group pushes once, on its first event, and the push `tag` replaces older alerts on the device.
5. **Caps and preferences.** 100 in-app and 20 push per player per day (`DAILY_CAP`); suppressed ones are counted. Preferences are kind by channel overrides over per-kind defaults, plus quiet hours (minutes and a UTC offset, pushes are held until they end), a daily digest, "pause 24 h", show-previews, mutes, and a new-vault mode. In-app can't be switched off for results, DMs and similar.
6. **Sending path.** Pushes go to `push_outbox`; the `PushSender` Durable Object (SQLite class, one instance) drains due rows on an alarm: 25 per alarm, urgent first. The cron `notificationsJob` is the fallback and sends at most 2 per tick if rows are 2 minutes overdue. Failures retry after 1, 5 and 30 minutes then drop; 404/410 deletes the subscription; 5 failures in a row delete it. Max 5 devices per player. A feature flag pair gates it: Worker vars `FEATURE_NOTIFICATIONS` and `FEATURE_PUSH` (both `off` by default in production), PostHog flags `notifications` and `web_push` for the app.
7. **Web Push by hand** with WebCrypto (RFC 8291 encryption, RFC 8292 VAPID ES256), checked against the RFC 8291 Appendix A vector. Keys: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` as Worker secrets (made with `scripts/gen-vapid.mjs`, which prints and writes nothing). Subscription endpoints are secret capabilities: never logged.
8. **Event fan-out.** One Queues consumer (`events.ts`, registered in `indexer/publish.ts`) turns `VaultOpened`, `VaultSettled` and `VaultVoided` into one idempotent `fanout:*` row in `notification_jobs`; the cron job sends them 5 at a time with a cursor. This deviates from the brief's 50 per page: each `notify()` costs 2 to 3 D1 calls and a free invocation allows 50 subrequests, shared with the other cron jobs (insights uses about 25), so 5 keeps this job near 15. The cost is speed: 500 tickets take about 100 one-minute ticks. A perfect ticket also plans a "bell" fan-out to followers who rang the bell (max 500, grouped per followee in 8-hour windows).
9. **Inbox.** `GET /notifications` (30 per page, cursor), `GET /notifications/unread` (counts to 100, the bell shows 99+), `POST /notifications/read` (ids or all; a foreign id is a 403), prefs and pause routes, `PUT /notifications/subjects` (per player or community mute/bell), `GET/POST/DELETE /push/...`. Text is rendered at read time from `kind + data`, so templates can improve and DM previews follow the *current* privacy setting. `POST /notifications/test` exists for dev and is a 404 in production. The bell polls every 60 s while the tab is visible (and on focus).
10. **Retention.** Read rows after 30 days, all rows and keys after 90, old counters and finished fan-outs. Weekly summaries (Monday 08:00 UTC, in pages of 8 with a cursor, only on ticks when no fan-out ran) read `player_stats_daily` when it exists.
11. **Source of truth.** Nothing here decides money. A notification is a message about chain or app state; losing one is a missed message, never a wrong payout.

## Measured CPU (`workers/platform/test/webpush.test.ts`, Workers test pool)

| Step | CPU |
|---|---|
| One push: ECDH + HKDF + AES-GCM + a fresh VAPID signature, cold signing key (worst case) | 3.1 ms |
| Same, warm key and reused token | about 1.3 ms |
| `notify()` pipeline | about 2 to 3 D1 round trips (read batch, write batch, channel), little CPU |

So a 10 ms Worker request could send at most about 2 to 3 pushes, hence the Durable Object (an alarm gets 30 s of CPU) with 25 per alarm and `CRON_BATCH = 2` in the cron fallback. 1,000 pushes a day is about 1.3 to 3 s of CPU in total.

## Consequences

- Pushes are fast and don't depend on cron timing, and the cron job still delivers if the Durable Object fails.
- A large settle (hundreds of tickets) takes minutes to hours to finish notifying, in return for never exceeding a free limit. The first tickets are notified first.
- **New remote resources** (the orchestrator creates them; this session did not touch the account): Durable Object class `PushSender` with migration tag `v3` (`new_sqlite_classes`) in production and staging (re-check the tag after every sync), D1 migration `0012_notifications.sql`, three Worker secrets (VAPID), and the two Worker vars.
- Email waits for a domain; the channel and the grid column already exist.
- No server-side sign-out hook exists, so the app removes the device itself (`DELETE /push/subscription`) before signing out, with a 2 s limit.
- The service worker never caches `/api/` requests (a one-line guard in `app/public/sw.js`). Without it a same-origin Worker would serve a stale inbox forever.
- `blockedSet` is a shim until moderation's safety contract (PR #31) merges; swapping it is a one-import change.
