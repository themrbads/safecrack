# Notification architecture: fan-out, grouping, outbox, and why not email

Workstream `notifications`, 2026-12-04. Code: [`workers/platform/src/notifications/`](../../workers/platform/src/notifications/), contract [`packages/shared/src/notifications.ts`](../../packages/shared/src/notifications.ts). Decision: [ADR 0014](../adr/0014-notification-channels.md). Companion: [web-push-vapid.md](web-push-vapid.md).

## The problem

Many features want to tell a player something (a reply, a result, a follower, an invite). Each one should not re-invent preferences, quiet hours, caps, blocking, push, and the inbox. So there is one door, `notify()`, and one set of rules behind it.

## The pipeline

`notify({kind, to, actor?, ref?, dedupeKey, groupKey?, data})` runs these steps in order and stops at the first "no":

1. **Validate** with zod (reject unknown kinds).
2. **Self**: never notify someone about their own action.
3. **Blocks** (moderation's `blockedSet`, shim until PR #31): drop if either side blocked the other.
4. **One D1 read batch**: the dedupe key, the player's settings, preference overrides, mutes, today's counters.
5. **Duplicate**: the key `(recipient, dedupeKey)` was seen before, so do nothing (queues deliver at least once; every caller is safe to run twice).
6. **Mute** (a muted player or community), **preference** (kind by channel, with defaults per kind), **cap** (100 in-app and 20 push per day per player; over the cap is counted, not delivered).
7. **Write batch**: remember the key and add or fold the inbox row (see grouping).
8. **Channels**: `inapp` (already written), `push` (an outbox row per device), `email` (stub). Each runs in its own try/catch, so a failing channel never loses the inbox row.

The dedupe key is checked *before* the cap, so a retried event can't use up a player's cap twice.

## Grouping

Ten replies in a thread shouldn't be ten rows or ten buzzes. A kind can set `groupBy: "ref"`; the group key is `kind:refType:refId` (or a caller-given key). A partial unique index `(wallet, group_key) WHERE read_at IS NULL` makes the rule structural: while the group row is unread, the next event does `INSERT ... ON CONFLICT DO UPDATE SET count = count + 1, updated_at = ...`, so there is one row with "×10". Once the player reads it, the next event starts a new row. A group pushes only on its *first* event, so grouped events are quiet, and the push `tag` is the group, so a newer alert replaces the older one on the device.

Followed-player activity groups per followee in 8-hour windows, so a follower gets at most 3 pushes a day from one player.

## Preferences, quiet hours, digest, pause

- **Defaults per kind** live next to the text templates in the shared package, so Worker, app and tests agree. In-app is always on for kinds that matter (results, DMs); others can be turned off.
- **Quiet hours** are minutes after midnight plus a UTC offset (an offset, not a place name, so no timezone database is needed). A push during quiet hours is *held*, not dropped: its outbox row is scheduled for when quiet hours end. Every kind waits, urgent ones too; "urgent" only means high push urgency, never grouped or digested, and sent first.
- **Digest**: digest-kind pushes are skipped, and a daily job at 09:00 local sends one "you have N new" push per player.
- **Pause 24 h** sets `paused_until`; pushes stop, the inbox keeps filling.
- **Preview privacy**: DM text is hidden unless the player turns "show message text" on, in the push and in the inbox.

## Fan-out under the free limits

One event can mean thousands of notifications (a vault settles with 500 tickets). A free Worker invocation allows 50 subrequests, and each `notify()` costs two D1 calls, so a loop in the queue consumer would crash halfway and, on retry, start again. So the consumer does only a cheap thing: it inserts one idempotent *plan* row into `notification_jobs` (`fanout:results:<round>`). The cron job then works through plans 5 notifications per tick with a cursor, resuming where it stopped. Everything inside is idempotent (dedupe keys like `ticket:<address>`), so a crash or a double run only repeats work that does nothing. Cost of speed: a 500-ticket vault takes about 100 minutes of one-minute ticks at 5 per tick if nothing else is queued, which is why "result ready" for the first tickets is quick and the last ones aren't. See the ADR for why not 50 per page (the brief's number): 50 `notify()` calls would need 100 or more subrequests, and the cron invocation is shared with other jobs.

## The outbox

Pushes aren't sent inline. `enqueuePush` writes a `push_outbox` row per device (max 5 devices a player) and wakes the `PushSender` Durable Object, which drains due rows on an alarm (25 per alarm, urgent first), deletes sent ones, and retries failures after 1, 5 and 30 minutes, then drops. A subscription that fails 5 times in a row is deleted, and 404 or 410 deletes it at once. The cron job drains a couple of rows if the DO missed them (alarms are reliable but the fallback is cheap).

## Why not email at $0

Email needs a sender domain with SPF, DKIM and DMARC set up and a provider (Resend, Postmark, MailChannels, SES). Free tiers exist, but all of them require a domain we own to send from; `workers.dev` can't be verified, and sending from a shared address lands in spam. We have no domain yet (HUMAN-NEEDED lists it). So the `email` channel exists in the registry as a stub that reports itself disabled; the preferences screen shows "coming when we have our own domain"; the moment a domain exists, one file implements `send()` and the grid already has the column.

## Why not WebSockets for the bell

The realtime socket exists for vaults, but a notification may land for someone who isn't in any room. A 60 s poll of one indexed count query (`LIMIT 100`) while the tab is visible, plus a fetch when it regains focus, costs one D1 read per minute per open tab, well inside 5M reads a day, and has no connection to keep alive. If it grows, a per-user DO socket is the upgrade path.

## Sources

- Cloudflare: Queues delivery guarantees, D1 batch and limits, Durable Object alarms, Workers limits (all 2026-12-04).
- SQLite: partial indexes, `INSERT ... ON CONFLICT DO UPDATE ... RETURNING`.
- [idempotent-event-processing.md](idempotent-event-processing.md) (deterministic ids, recompute-not-increment).
