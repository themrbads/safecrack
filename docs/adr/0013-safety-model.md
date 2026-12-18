# 0013. Safety model: blocks and where they are enforced, sanctions, secure messaging, retention

- Status: accepted (2026-12-04)
- Decides: tracker rows F5.8.01–13, F17.7.01–08, and the moderation half of F5.1.15–18
- Deciders: moderation workstream, under ADR 0001 (free platform) and ADR 0002 (D1 conventions)
- Research: [moderation-systems.md](../research/moderation-systems.md), [spam-and-bot-heuristics.md](../research/spam-and-bot-heuristics.md), [chat-privacy-and-encryption.md](../research/chat-privacy-and-encryption.md)
- Code: `workers/platform/src/safety/`, `workers/platform/src/routes/safety.ts`, `packages/shared/src/safety.ts`, `migrations/0010_safety.sql`

## Context

Wave 3 adds posts, chat, DMs, follows and communities. Six workstreams write user content, and every one of them needs the same answers: is this person blocked, muted or banned? Is this text spam? Who may moderate here? We need one place for those answers, at $0, inside 10 ms of CPU per request and the D1 free limits (5M reads, 100k writes a day).

## Decision 1: blocks, and the server/client split

- **One table** `blocks (blocker, blocked, created_at)`, primary key both columns, plus an index on `(blocked, blocker)`. `blockedSet(wallet)` reads both directions in one `UNION` query and keeps the answer for 30 s in the isolate's memory. A new block drops the cache for both wallets in that isolate. **Bound: other isolates may let a just-blocked person through for up to 30 s.** That is the price of not reading D1 on every message.
- **A block works both ways.** Neither side can follow, DM, reply to, mention, react to or invite the other. Every block call runs the registered block hooks: social-graph removes follows both ways, chat closes DM requests. They run even when the block already existed, so blocking again repairs a hook that failed the first time; hooks must be idempotent. Unblocking does not bring follows back.
- **DM privacy** is part of `canInteract(…, "dm")`: it reads social-graph's `getPrivacy(target).dm`. `nobody` refuses, `followers` needs the sender to follow the target, and `requests` and `everyone` pass (chat turns a stranger's first DM into a request). A privacy refusal also reads "Not available".
- **Nobody learns they were blocked.** A refusal caused by a block answers exactly like a missing user: `404 "Not available"` (`assertAllowed`). `GET /blocks` lists only the people you blocked, never who blocked you.
- Migration 0024 adds a random reference per block. The list and data export omit hidden wallet addresses and profile names. The block reference is scoped to the caller for unblocking and orders export pages without placing wallet addresses in cursors. Raw wallet writes cannot select or remove a hidden block. Existing blocks are backfilled, and older servers still create a reference through a trigger.
- **Where it is enforced:**

  | Path | Enforced by | Why |
  |---|---|---|
  | Follows, DMs, group invites, mentions, replies, reactions, notifications | **Server** (`canInteract` before the write) | One cheap cached read per pair |
  | Feeds, reply lists, community member lists | **Server** (drop `blockedSet` members from the rows) | The set is small (max 1,000 blocks) |
  | Public chat rooms (global, vault, asset, community rooms) | **Client** (the app hides listed public wallets and stores the per-room alias beside its block reference when blocking a hidden author) | A room broadcasts one frame to thousands of sockets. Filtering per viewer would mean one D1 read per viewer per message. The blocked person's messages still reach the blocker's device but are not shown. |

  So in a public room a blocked person can still *see* the blocker's messages, like on Discord or Telegram. They cannot reply to, mention or DM them, because those go through the server checks.

## Decision 2: roles and sanctions

- **Permissions** are a fixed list: `remove_content, warn, mute, ban, pin, edit_rules, manage_roles, view_reports`. `permissionsFor(role)` maps roles to permissions and is tested as a table. Global admins come from the `ADMIN_WALLETS` var; global moderators (and extra admins) from the `moderators` table. Community roles come from the communities workstream through `registerScopePolicy("community", …)`.
- **Scope policies fail closed.** If no policy is registered for `dm`, `group` or `community`, nobody can read or post there, and an error is logged. Only `public` and `tournament` default to open.
- **One `sanctions` table** for every action against a person: `remove` (one piece of content), `warn`, `mute` (15 min, 1 h, 24 h, 7 d) and `ban` (optional expiry). Each row has a scope: `global` (global staff) or the scope key (`community:<id>`, `group:<id>`). `canPostIn` refuses a wallet with an active mute or ban in that scope or in `global`. `canInteract` refuses only global ones, so a community mute doesn't stop DMs. Expiry needs no job: "active" means `lifted_at IS NULL AND (expires_at IS NULL OR expires_at > now)`. Active sanctions are cached for 5 s per isolate. **Bound: a new mute or ban takes effect everywhere within 5 s**, and at once in the isolate that issued it. Guideline acceptance is cached only once it is "yes", so accepting works at once everywhere.
- **Every action needs a reason code and writes an append-only `mod_log` row.** Undo (within 10 minutes) and appeal results add new rows. Nothing is edited.
- **Moderators can't act on themselves, on an owner or admin of the scope, or on global staff** (unless they are a global admin). A moderator who removes more than 20 things in 10 minutes is paused for an hour and the admin list is notified.
- **Appeals:** one per sanction, up to 500 characters, decided by a different moderator than the one who acted. `reversed` lifts the sanction and restores the content through its adapter.

## Decision 3: content checks

- `checkContent` runs pure heuristics (links, unknown domains, shorteners, scam phrases, pasted addresses, caps and symbol floods, mass mentions, repeated text, new accounts). Scores: `allow` under 0.4, `hold` from 0.4 (stored but shown only to the author, and queued), `block` from 0.8 (not stored). The thresholds live only in `packages/shared/src/safety.ts`.
- **Honest false-positive note:** the test set of 50 normal chat lines all pass, but the rules will still catch some real people. Examples: someone pasting three explorer links, a brand-new player sharing a link (held until a moderator approves it or the account is an hour old), someone shouting in caps after a win. That is why the middle band *holds* instead of deleting, and only scam phrases and floods reach *block*. Repeated-text detection is counted per isolate with a 53-bit hash, and the oldest entries go first when the table is full. The same text from other wallets counts only with 5 wallets plus a link or mention (a raid advertising something), or 10 wallets without one, because honest players repeat short phrases. Spam spread across many Cloudflare locations is caught later, or by reports.
- **Look-alike letters:** `normalise` applies Unicode NFKC, which folds full-width and styled letters (`ｓｅｅｄ` → `seed`). It does not map Cyrillic or Greek look-alikes (`ѕееd`) to Latin. A scammer can get past the phrase list that way. Reports and the Wave 5 classifier are the backstop. A confusables table (Unicode TR39) is a possible later addition.
- **Model hook:** `MODERATION_CLASSIFIER=ai` (Wave 5) adds a Workers AI classifier. Its score can raise a verdict to `hold` but never to `block` (no automatic bans from a model). Calls are capped by a daily budget of 150 (3,000 of the 10,000 free neurons, at about 20 neurons per Llama Guard call). Once the budget is spent, the isolate stops asking for it until the window resets. A failure or an empty budget falls back to the heuristic alone.
- **New accounts** (under 1 hour old and no indexed ticket): links are held, 3 posts and replies a day. `canPostIn` counts the post. If `checkContent` then blocks it, the count is given back.

## Decision 4: reports

- `reports` keeps one row per report, with a snapshot of the text at report time (the author may edit or delete it later). `report_targets` keeps one row per reported thing, so a queue page is a single indexed read. A report costs 2 writes.
- Limits: 10 reports a day per wallet, 3 per target per reporter ever, one open report per reporter and target (a repeat returns the open one), no reports on your own content.
- **Reporter weight** = (actioned + 1) / (actioned + dismissed + 1), at least 0.1. A reporter with 5 or more dismissed reports and fewer than 1 in 4 actioned is flagged for admins. The queue sorts by total weight, then age.
- **Brigading:** 5 *distinct* reporters on one target within 10 minutes, with their weights (one per reporter) adding up to at least 2.5, hold it. Accounts under an hour old with no ticket (`isNewAccount`) report with weight 0 and don't count at all, so fresh wallets can't hold anything (hidden, not deleted) and queue it. Flagged reporters and the author don't count. One wallet can never hold anything: a unique index on open reports (migration 0021, `reporter + target`) makes a second open report a no-op, so parallel requests make one row. Reports never ban anyone automatically.
- **Report budgets.** Besides the 10 a day per wallet, all reports together are capped at 2,000 a day (`spendBudget`; a report is about 10 D1 row writes with its indexes), of which new accounts can use at most 500 (`reports-new`), so a swarm of fresh wallets can't lock established players out. A request that loses the race on the unique index wrote nothing and is refunded from both counters. A reporter must be allowed to report in the scope: the policy's optional `canReport(env, reporter, scopeId, targetId)` if it has one (a DM policy: you took part in that room), else `canRead`; otherwise the answer is the same 404 as for something that doesn't exist.
- **Hold ordering.** The hold is claimed in D1 first (`held = 1` where it was 0), then the adapter hides the content; if the adapter fails the claim is undone and the next report retries. An adapter without `hold` never records a hold.
- **Wallet privacy in staff views.** Site staff (global role) see raw wallets in the queue, log and appeals. Community staff get an opaque ref per wallet and scope (`user-` plus 16 hex of HMAC-SHA256 keyed by `NONCE_SECRET` with a `staff-ref:` domain prefix, over `scope` + wallet; no new secret). Wallets are public, so an unkeyed hash could be matched by hashing every known wallet; with the key and the scope in the message, refs can't be matched and the same person has a different ref in every community. Without the secret the view fails (503), it never falls back to raw wallets. Their own wallet and the `system` and `retention` actors are left as they are. They act on the reported thing, not on a wallet: `POST /admin/moderation/sanctions` takes `targetKind` + `targetId` and the server looks up the author and scope; the `wallet` + `scope` form is for site staff only. Players never see which moderator acted or any internal note: `/me/safety`, their appeals and their data export leave out `issued_by` and `note`.
- **Self protection.** Resolving or dismissing reports about yourself, or about staff you may not act on, is refused like any other action (`assertNotProtected`). A scope policy must provide `roleOf`; without it moderation fails closed.
- Reporters are never shown to the reported person. Reports and the mod log are readable only by moderators of that scope and global staff, never in the public API or in PostHog.
- **A closed target stays closed.** If a moderator dismissed a held item, `reportHeld` for the same target does nothing: the `report_targets` row is not reopened and no new open report is added. The owning workstream must therefore restore the content when a held target is dismissed (the adapter's `restore`), because later calls will not queue it again. Held content with no open queue row after a dismissal is the expected, visible state, not a leak.
- **Failures after a verdict.** `checkContent` has already decided by the time it refunds a new-account post, and the refund only happens if `canPostIn` counted a hit for that wallet in the same isolate in the last minute, so an edit path that calls `checkContent` alone gets no free posts. A failed refund is logged (`safety.refund_failed`) and the verdict is returned. `reportHeld` never throws: a D1 failure is logged (`safety.report_held_failed`) and the item is retried on the next `reportHeld` call and by the hourly job. The retry queue lives in one isolate, so it is best effort: the content stays hidden from everyone but its author, and the error log is the alert to look at.

## Decision 5: secure messaging (not end-to-end)

DMs and group chats are encrypted in transit (TLS) and at rest (Cloudflare encrypts Durable Object and D1 storage). **They are not end-to-end encrypted.** The Worker can read them, because it has to run `checkContent`, enforce blocks and keep reports provable. Only one human path exists: when someone reports a message, moderators see that message and up to 20 messages before it (the report snapshot). Nothing else is readable by staff, and no wallet key is ever used for chat. Real E2E would need per-device keys and key backup, and it would make report review impossible. We revisit it only if the product needs it.

## Decision 6: retention

| Data | Kept | How |
|---|---|---|
| Reports and their snapshots | 180 days after closing | deleted by the `retention` job |
| Removed content text (tombstoned, also `sanctions.snapshot`) | 30 days after removal | snapshot nulled; adapters' `prune` drops their own copy |
| Mod log | 1 year | deleted by the `retention` job |
| Held content nobody reviewed | 14 days | adapters' `prune` |
| Deleted DM bodies | 30 days | chat's adapter `prune` |
| Blocks, sanctions (without text) | while the account exists | needed to enforce them |

**Appeal window: 30 days**, the same as how long the removed text is kept (`APPEAL_WINDOW_DAYS`); the settings page says so. Appeals are decided in three steps (claim the appeal, lift the action, record the result) and the claim is released if lifting fails, so a failed decision can be tried again. Held items closed by retention get a `mod_log` row (`held_expired`), and their open reports are closed as actioned in the same batch (reporters credited, free to report again, rows pruned later). People with no site role get a 404 for a thing they may not act on, the same as for one that doesn't exist.

One `retention` job in `src/jobs.ts` deletes in pages of a few hundred rows per tick, so it stays inside the per-invocation budget. It is idempotent: running it twice deletes nothing new.

## Consequences

- Every Wave 3 write path costs one or two cached reads extra, plus a Durable Object hit for brand-new accounts' posts.
- Public-room blocks are client-side by design (decision 1). We wrote that in the guidelines page so players know.
- Workstreams that store content must register an adapter, or moderators can't act on that content.
