# Chat privacy and encryption

Written 2026-12-04 by workstream moderation. Decision: `docs/adr/0013-safety-model.md` (decisions 5 and 6). Code: `workers/platform/src/safety/index.ts` (adapters and `prune`), `workers/platform/src/routes/safety.ts`, `workers/platform/src/jobs.ts` (the `retention` job). Related: `docs/research/moderation-systems.md`.

## The problem

DMs and group chats feel private. Players will ask three things:

1. Can someone read my messages?
2. Can I report an abusive message, and who sees it then?
3. How long do you keep my data, and can I take it with me?

Safecrack also has to run `checkContent` on messages, enforce blocks, and let moderators act on reports. Those jobs need the server to read message text. That decision limits how private chat can be. This note explains the options and why we chose "secure, not end-to-end".

## How it works inside

### Encryption in transit

**TLS** (the "https" lock) scrambles data between the app and the server so people on the network cannot read it. Cloudflare says traffic between a Worker and Durable Objects or D1, and between nodes inside its network, is protected with TLS. Access over the HTTP API and Wrangler also uses HTTPS. The players' connection to the Worker is HTTPS, and live chat runs over a WebSocket on that same secure connection (wss).

### Encryption at rest

**At rest** means on the disk.

- **Durable Objects:** Cloudflare says all data, including metadata, is encrypted on disk automatically, with no setup. Keys are managed by Cloudflare. The page names LUKS disk encryption with AES-256.
- **D1:** Cloudflare says D1 encrypts all stored objects, including metadata and live and inactive databases, automatically. Keys are managed by Cloudflare. The cipher is AES-256 in GCM mode.

What this protects against: someone stealing a disk. What it does not protect against: Cloudflare itself, or our own Worker code, which can read the data normally. "Encrypted at rest" is not "nobody but me can read it".

### End-to-end encryption (E2E)

In E2E, messages are locked on the sender's device and unlocked only on the receiver's device. The server carries scrambled bytes it cannot read. The keys never leave devices.

- **Signal protocol.** Signal's Double Ratchet gives each message its own key. It gives **forward secrecy** (a stolen key cannot open older messages) and **break-in recovery** (fresh key material heals the chat after a theft). The spec says all of that state lives on each party's devices.
- **MLS (Messaging Layer Security), RFC 9420.** A standard for the same idea in groups. Members agree on shared keys without being online together, and the server cannot read messages. It has forward secrecy and post-compromise security, and its cost grows with the logarithm of group size, so it works for groups from two to thousands.
- **Cost of E2E for us.** It needs per-device keys, a way to add a new device, a key backup story, and handling for lost phones. Wallets are not suitable: using a wallet key to encrypt chat would tie chat to wallet custody, and the ADR forbids it.

### Why E2E conflicts with moderation

If the server cannot read a message, then:

- `checkContent` cannot scan it for scams.
- A block hook or a mute can still work (those need only IDs), but spam in DMs cannot be seen.
- A reported message cannot be reviewed, because the moderator only has scrambled bytes. The reporter could paste the text, but nothing proves the sender wrote it.

Meta solved the last problem with **message franking**. In Messenger's Secret Conversations whitepaper (v2.0, May 2017), the sender attaches a franking tag with each encrypted message. The server processes the tag and returns a value. Both go to the receiver. To report, the receiver sends the plaintext, the returned value, a nonce and context. The server recomputes the tag and checks it matches. That proves the reported text is what was sent, without the server reading anything before the report. Meta's 2023 Messenger E2E overview says the ability to report does not relax E2E. Academic work (Grubbs, Lu and Ristenpart, CRYPTO 2017) analysed the scheme, and a 2019 paper by Dodis and others found a flaw in attachment handling that Facebook fixed. The same sources say WhatsApp also uses franking, but I did not find WhatsApp's own whitepaper in my search, so for WhatsApp this is second-hand.

Franking solves "prove this report is real". It does not solve scanning, and it needs client crypto code we do not have. It is a good model for a future E2E version.

### What "a reported message can be read by moderators, nothing else" means for us

Our design (ADR decision 5):

- DMs and group chats are encrypted in transit and at rest, and **not** end-to-end. The Worker can read them.
- Staff do not browse chats. There is no admin screen for reading someone's DMs.
- When a person reports a message, the report stores a **snapshot**: that message and up to 20 messages before it, so a moderator sees what led up to it. That snapshot is the only path by which a human reads chat text.
- Snapshots are visible only to moderators of that scope and global staff. They are not in the public API and not sent to PostHog.
- The reported person never sees who reported.
- Snapshots are deleted 180 days after the report closes. Removed content is text-nulled after 30 days.
- No wallet key is ever used for chat.

Be honest with players: "not end-to-end" means the platform code can read messages, and our own jobs (spam check) do. The guidelines page says so in plain words.

## Data retention norms and our table

Common norms: keep data only as long as there is a reason, delete the rest, and tell people. GDPR Article 5 calls this storage limitation. I did not fetch Article 5 itself. The table below is the ADR's, unchanged.

| Data | Kept | How |
|---|---|---|
| Reports and their snapshots | 180 days after closing | deleted by the `retention` job |
| Removed content text (tombstoned, also `sanctions.snapshot`) | 30 days after removal | snapshot nulled; adapters' `prune` drops their own copy |
| Mod log | 1 year | deleted by the `retention` job |
| Held content nobody reviewed | 14 days | adapters' `prune` |
| Deleted DM bodies | 30 days | chat's adapter `prune` |
| Blocks, sanctions (without text) | while the account exists | needed to enforce them |

The `retention` job deletes a few hundred rows per run so it stays inside Cloudflare's per-invocation limits. Running it twice deletes nothing extra.

I did not find a rule that sets these exact day counts. They are our choice, balancing appeals (people need time to complain; DSA Article 20 asks for six months, and our 180 days for reports roughly matches) against privacy.

## Data export (GDPR Article 20)

Article 20 says a person may receive the personal data they **provided** to a service "in a structured, commonly used and machine-readable format", and may move it to another service. It applies where the legal basis is consent or a contract, and the processing is automated. It does not cover everything: data the platform derived (like a spam score) is generally outside "provided", and the right must not harm others' rights. The page text I read did not state a time limit. Article 12 sets one month for responding, but I did not read Article 12.

For Safecrack: a JSON export of a player's own posts, DMs they sent, follows, blocks and settings meets the idea. Their own sent messages are theirs; messages others sent to them are shared data, so export carries only the sender's own words plus the text they received in their own conversations. This is a design suggestion, not a legal opinion. Safecrack is a devnet game with players possibly in the EU, so we aim at the principle without claiming compliance. The export endpoint is not part of this workstream's ADR.

## Sign-out everywhere

Session controls let a person end all their logins if a phone is lost or a wallet is shared.

- Each login has a session record (or a token with a version number). "Sign out everywhere" deletes all of the wallet's session records, or bumps the version, so old tokens fail on next use.
- The relevant platform code is in the auth workstream, not here. I did not read it for this note, so I cannot say how sessions are stored today.
- Moderation ties in at one point: a banned wallet's sessions are refused by `canPostIn` and `canInteract`, which check active sanctions on each request.
- Because the server can read chat, a hijacked session can read the owner's chats. That makes "sign out everywhere" more important here than in an E2E app, where a new login would not even see old messages.

## Limits (numbers)

| Limit | Number | Source |
|---|---|---|
| Report snapshot | reported message plus up to 20 before it | ADR decision 5 |
| Report and snapshot kept | 180 days after closing | ADR |
| Removed text kept | 30 days | ADR |
| Mod log kept | 1 year | ADR |
| Held and unreviewed content kept | 14 days | ADR |
| Deleted DM bodies kept | 30 days | ADR |
| Blocks cached | 30 s per Worker copy | ADR decision 1 |
| Worker CPU per request, Free | 10 ms | Cloudflare Workers limits |
| D1 writes per day, Free | 100,000 | project rule in `AGENTS.md` |

## Alternatives considered

- **True E2E with Signal-style keys.** Best privacy. Needs per-device key storage, backup and recovery, and breaks spam checks and report review unless franking is built. Too large for the current waves. Revisit "only if the product needs it" (ADR).
- **MLS for groups.** A good standard, but needs a client library and a delivery service. Not free of work. Same reasons.
- **E2E for DMs only, plain text for rooms.** Public rooms are public anyway. DMs are where abuse hides, so E2E there hurts moderation most.
- **Encrypt message bodies with a server key before storing.** Looks safer, but the same server holds the key, so it adds nothing a user can verify. Cloudflare's at-rest encryption already does the disk-theft case.
- **Keep chat forever.** Simplest. Bad for privacy and storage limits. Rejected for the table above.
- **Let moderators search all DMs.** Would catch more abuse. Rejected. A reported message only.

## How it fits Safecrack

- Decision 5 (secure messaging, not E2E) and decision 6 (retention) in `docs/adr/0013-safety-model.md` are the source. This note supports them. It does not change them.
- Each content workstream registers an adapter with `prune`, which the `retention` job calls. See `workers/platform/src/safety/index.ts`.
- The reporting code writes the 21-message snapshot (`workers/platform/src/routes/safety.ts`).
- The guidelines page tells players what staff can and cannot read.

## Sources (read 2026-12-04)

- Cloudflare, Durable Objects data security (encryption at rest and in transit): https://developers.cloudflare.com/durable-objects/reference/data-security/
- Cloudflare, D1 data security: https://developers.cloudflare.com/d1/reference/data-security/
- Signal, Double Ratchet specification: https://signal.org/docs/specifications/doubleratchet/
- IETF, RFC 9420, The Messaging Layer Security Protocol (I read the abstract and introduction only, about a third of the page): https://www.rfc-editor.org/rfc/rfc9420.html
- Meta, Messenger Secret Conversations technical whitepaper v2.0, May 2017 (abuse reporting section, seen through a search summary): https://about.fb.com/wp-content/uploads/2016/07/messenger-secret-conversations-technical-whitepaper.pdf
- Meta, Messenger End-to-End Encryption Overview, 2023-12-06 (seen through a search summary, not opened): https://engineering.fb.com/wp-content/uploads/2023/12/MessengerEnd-to-EndEncryptionOverview_12-6-2023.pdf
- Grubbs, Lu, Ristenpart, Message Franking via Committing Authenticated Encryption (CRYPTO 2017): https://eprint.iacr.org/2017/664.pdf
- Dodis and others, Fast Message Franking: From Invisible Salamanders to Encryptment: https://eprint.iacr.org/2019/016.pdf
- GDPR Article 20, right to data portability (gdpr-info.eu text): https://gdpr-info.eu/art-20-gdpr/
- DSA Article 20, internal complaint handling (six-month window): https://www.eu-digital-services-act.com/Digital_Services_Act_Article_20.html
- Cloudflare, Workers limits: https://developers.cloudflare.com/workers/platform/limits/
