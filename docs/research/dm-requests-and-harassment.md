# Direct messages, message requests and harassment

Workstream `chat`, 2026-12-04. Code: [`workers/platform/src/chat/dm.ts`](../../workers/platform/src/chat/dm.ts). Decision: [ADR 0015](../adr/0015-chat-room-protocol-persistence-dm-rules.md) (section "DM rules"). Related: moderation's block and sanction ADR (contract 1 in `docs/roadmap/briefs/wave3-contracts.md`).

## The problem

Private messages are where most online harassment happens: a stranger can reach you directly, nobody else sees it, and blocking one account does nothing against the next one. Safecrack also hands out wallets for free (burner accounts), so new accounts cost an abuser nothing.

## What the big apps do

- **Instagram / Facebook Messenger: message requests.** A message from someone you don't follow goes to a separate "Requests" folder. You see a preview, then Accept, Delete or Block. The sender is not told you saw it. Until you accept, they can't send more (Instagram allows one message; Messenger allows a few).
- **Twitter/X: DM settings.** "Allow message requests from: everyone / verified / nobody", plus a "low quality" filter.
- **Discord**: DMs off from server members by default for large servers; friend requests first.
- **Signal / WhatsApp**: a "message request" screen for unknown senders with Accept, Delete, Block, Report.

Common ideas: **a request step for strangers**, **one message until accepted**, **silent decline**, **block is immediate and invisible**, and **limits on how many strangers you can cold-message**.

## Safecrack's rules

The recipient's privacy choice (`getPrivacy(recipient).dm`, from social-graph) decides what happens when someone opens a DM:

| Recipient setting | Sender follows recipient | Sender doesn't follow |
|---|---|---|
| `everyone` | delivered | delivered |
| `followers` | delivered | refused ("not available") |
| `requests` (default) | delivered | **message request** |
| `nobody` | refused | refused |
| either side blocked the other | refused | refused |

Rules for a message request:

- The sender may send **one** message of at most **300 characters** until the recipient accepts. Further sends get "waiting for them to accept".
- A sender can start at most **10 new requests a day**, and can request the **same person at most 3 times ever** (after declines). These stop "spray and pray" and repeat pestering.
- The recipient sees the request in **Messages → Requests** with Accept, Decline, Block and Report. A failed first send leaves the composer available. Retrying uses the same attempt and keeps the first copy that the room successfully saved.
- **Decline is silent**: the sender keeps seeing their message as sent. They are never told.
- **Accept** opens a normal chat for both.
- **Block** (moderation's `POST /blocks/:wallet`) removes the room from both lists and refuses connects and sends. The blocked side sees the same "not available" as for a wallet that doesn't exist, so blocking reveals nothing.
- A request creates **one** notification (`dm_request`). Ordinary DMs notify (`dm`) only when the recipient has no open socket in that room, at most once per 5 minutes per room.
- Blocks are checked when the room is created, at every connect, and on every 20th message (cheap, and a block made mid-conversation also closes the other side's sockets through moderation's block hook).

## Other abuse controls

- Links from accounts under 1 hour old are held by moderation's `checkContent`.
- Group invites: 20 a day per sender; inviting someone who blocked you or whom you blocked is refused.
- Reports from a DM include the last 20 messages as a snapshot, so a moderator can judge context. Moderators can read only reported messages; there is no "read anyone's DMs" tool.
- DM text is never put in search, notifications (the notification says "new message from X", no text), PostHog or logs.

## Privacy and encryption

DMs are stored in the room's own SQLite (Cloudflare encrypts storage at rest). They are **not end-to-end encrypted**: the server can read them, which is what lets reports and the content check work. End-to-end encryption (e.g. Signal protocol, or wallet-key based) would make moderation of reported DMs impossible without the reporter's cooperation and adds key management to every device. This is moderation's call in its secure-messaging ADR (F17.7.02); chat follows it and keeps the door open (messages are opaque text to the room).

## Sources (read 2026-12-04)

- Instagram Help, "Message requests": https://help.instagram.com/1102105943158115
- X Help, "About Direct Messages" (message request settings): https://help.x.com/en/using-x/direct-messages
- Signal support, "Message requests": https://support.signal.org/hc/en-us/articles/360007459591
- Discord Safety Center, "Controlling who can DM you": https://discord.com/safety/360043653152-four-steps-to-a-super-safe-account
- Pew Research Center, "The State of Online Harassment" (2021): https://www.pewresearch.org/internet/2021/01/13/the-state-of-online-harassment/

The delivery follow-up was checked on 2026-12-05. [D1 batches](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch) commit membership and inbox changes together, and the [Durable Object SQLite API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/) keeps the receipt with the message. An HTTP retry can finish either side of the write without putting private bodies into D1 or charging a second attempt.
