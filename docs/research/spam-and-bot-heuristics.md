# Spam and bot heuristics, and the Workers AI option

Written 2026-12-04 by workstream moderation. Decision: `docs/adr/0013-safety-model.md` (decision 3). Code: `workers/platform/src/safety/heuristics.ts`, `workers/platform/src/safety/classifier.ts`, `workers/platform/src/safety/index.ts`, `packages/shared/src/safety.ts`. Related: `docs/research/turnstile-rate-limits.md`.

## The problem

Open chat and posts attract spam and scams. In crypto the common ones are:

- **Seed-phrase and private-key scams.** Someone asks you to "verify your wallet" and type your 12 words. Anyone who has the words owns the wallet.
- **Wallet drainers.** A link to a fake site asks you to connect and sign. The signature gives the site permission to move your tokens.
- **Fake airdrops and giveaways.** "Claim your free SOL". "Send 1 SOL and get 2 back".
- **"Wallet support" impersonation.** A stranger DMs "support team here, we can recover your wallet".
- **Plain flooding.** Capital letters, symbol walls, the same text pasted 20 times, tagging 30 people.

Safecrack is play money on devnet, so no real funds are at stake. But the social features will be copied into the real world later, and one scam link in a public room still ruins the room. We need a check that is free, fast (10 ms of CPU per request on the Workers Free plan) and explains itself.

## How it works inside

`checkContent` calls `scoreText`, a pure function (no network, no database). It adds up points for each signal and returns a score from 0 to 1 plus labels. Thresholds, in `packages/shared/src/safety.ts`:

- under 0.4: **allow**;
- 0.4 and up: **hold** (saved, shown only to the author, queued for a moderator);
- 0.8 and up: **block** (not saved).

### Signals and their weights (from `heuristics.ts`)

| Signal | Points |
|---|---|
| Any link from an account under 1 hour old or with no indexed ticket | 0.45 |
| More than 2 links | 0.25 |
| URL shortener (bit.ly, tinyurl.com, t.co and 10 more) | 0.40 each |
| Domain not on our known list (solscan, github, phantom and so on) | 0.15 each, up to 0.30 |
| Scam phrase (14 patterns) | 0.50 each, so one holds and two block |
| Pasted wallet address (Solana base58, 32 to 44 characters) | 0.15, plus 0.15 per extra up to 3 more |
| Caps: over 70 percent capitals in 12 or more letters | 0.25, or 0.45 if 24+ letters and over 80 percent |
| Symbol flood or one character repeated 10 times | 0.25, or 0.45 if almost all symbols |
| Mass mentions: 4 to 5, or more than 5 | 0.20 / 0.50 |
| Same text from the same wallet in the last hour | 0.30 (second time), 0.50 (third+) |
| Same text from 2+ other wallets | 0.45, or 0.60 for 4+ |
| New account | 0.05 |

### The pieces, in plain words

- **Link and domain rules.** We pull out every `http(s)://` URL and every bare domain such as `free-sol.xyz/claim`. Only certain endings count as a bare domain (`.com`, `.xyz`, `.app` and so on), so "e.g." and "lol." are not links. Each host is checked against a short known list and a shortener list.
- **URL shorteners** hide where a link goes. A scammer uses one so you cannot read the real address. That is why they score high even though they are not always bad.
- **Normalising.** Before matching, text is lowercased, folded with NFKC (this turns full-width and styled letters like "ｓｅｅｄ" back into plain ones), stripped of zero-width characters, and its spaces are squeezed. This stops simple tricks like "s e e d" with invisible characters between letters.
- **Scam phrases.** Patterns such as `seed ?phrase`, `private key`, `claim (your|the|free) (airdrop|...)`, `(connect|verify|sync) (your )?wallet`, `wallet ?(support|recovery) (team|agent)`, and "send N sol ... get N back". They are phrases that almost never appear in ordinary game chat.
- **Repeated-text hashing.** A hash is a short fingerprint of a text. We use 32-bit FNV-1a on the normalised text. Same message gives the same fingerprint, so we can count how often a wallet, or other wallets, sent it in the last hour. It is cheap and does not need the text stored. Two different messages can in rare cases share a fingerprint (a collision). For "same message" counting, that risk is small and harmless because the score alone only holds.
- **Per isolate.** The repeat counter lives in one Worker's memory. Cloudflare runs many copies in many places, so spam spread over many places is caught later, or by reports (ADR 0013, decision 3).
- **New-account rule.** An account under 1 hour old with no indexed ticket has its links held and is limited to 3 posts and replies a day.
- **Turnstile.** Cloudflare's free CAPTCHA replacement. It proves a real browser is there, before the faucet or sign-up. It does not read content. See `docs/research/turnstile-rate-limits.md`.

### Why our regexes avoid nested quantifiers (ReDoS)

A regular expression engine in JavaScript works by trying one path, and when it fails, backing up and trying another. This is called **backtracking**. With a pattern like `^(a+)+$` the inner and outer plus can split a run of letters many ways. OWASP's example: about 16 letters "a" followed by "!" makes the engine try around 65,000 paths, and each extra "a" doubles the work. This is **ReDoS** (regular expression denial of service). One crafted chat message could burn the whole 10 ms of CPU, or far more.

The warning signs OWASP lists are a repeated group that contains either another repeat (nested quantifier) or two options that can match the same text (overlapping alternation, like `(a|aa)+`).

Our rules:

- No repeat inside a repeated group.
- Gaps are bounded, such as `.{0,80}` and `.{0,40}`, never an open `.*` between phrases.
- Inputs are length-capped before they reach `scoreText`, and there is a CPU test (about 0.1 ms for 1,000 characters).
- The one rule with a group and a repeat, `\bsend \d+(?:\.\d+)? ?(?:sol|usdc)\b.{0,80}\b(?:get|receive|return)s? ...`, has only single-character-class repeats and a bounded gap. I could not run a ReDoS scanner (no tools run in this task), so the claim is "reviewed by eye and covered by the CPU test", not "proven safe".

## Why we hold instead of delete

No rule set is perfect. Real examples the ADR admits it will catch: someone pasting three explorer links, a new player sharing a link in their first hour, someone shouting in capitals after a win. If a wrong guess deleted the post, a real person would just lose it with no trace.

So:

- The middle band (0.4 to 0.79) **holds**: the author still sees it, a moderator can approve it in seconds, and nothing is lost.
- Only scam phrases and floods reach **block** (0.8+), because those have almost no innocent use.
- Held items nobody reviews are pruned after 14 days.
- The test set of 50 normal chat lines must all stay "allow", and 30 spam samples must be "hold" or "block". The tests live in `test/safety-heuristics.test.ts`.

## The Workers AI option (Wave 5)

`classifier.ts` has a hook: with `MODERATION_CLASSIFIER=ai` a Workers AI classifier can **raise** a verdict to hold, never to block. The cap is `AI_MAX_SCORE` (just under the block threshold). A failure or an empty budget falls back to heuristics. The ADR says a model alone must never trigger an automatic ban.

What I checked in Cloudflare's docs on 2026-12-04:

- **Free allowance:** 10,000 neurons a day, resetting at 00:00 UTC. Above that is paid ($0.011 per 1,000 neurons), which we will never enable.
- **Safety model:** `@cf/meta/llama-guard-3-8b`. Meta's Llama Guard 3, a Llama 3.1 8B model fine-tuned to say "safe" or "unsafe" and name the violated category. It classifies a prompt or a reply. Input is a `messages` array. Default `max_tokens` is 256. Context window 131,072 tokens.
- **Neuron cost:** 44,003 neurons per million input tokens and 2,730 per million output tokens (pricing page). That is about 0.044 neurons per input token. The model page gives dollar prices only: $0.484 per million input, $0.03 per million output.
- **Text classifier:** `@cf/huggingface/distilbert-sst-2-int8`, 2,394 neurons per million input tokens. It is a sentiment model (positive or negative). It is not a spam or safety model, so I would not use it for moderation. I did not look for other classifier models.

Checking `classifier.ts` (10 neurons per call, 300 calls a day = 3,000 neurons):

- 10 neurons is about 227 input tokens for Llama Guard. A short chat line is 20 to 50 tokens, but the model wraps it in a long fixed instruction listing the harm categories. I did not measure how many tokens Cloudflare counts for that wrapper, so I cannot confirm whether a real call lands under, at or over 10.
- Output is a few tokens ("unsafe S2"), which costs well under 0.1 neuron.
- If a real call turns out to be 20 neurons, the 3,000 budget gives 150 calls, not 300. Measure `usage` from the first real response before trusting the constant.
- Llama Guard's categories (violent crimes, hate, sexual content, and so on) do not include crypto scams as such. It may flag "specialised advice" or "defamation" but will not know a drainer link. So it adds little on top of the scam phrase rules. A custom prompt or a general model may fit better. Needs a test in Wave 5.

## Limits (numbers)

| Limit | Number | Source |
|---|---|---|
| Worker CPU per request, Free | 10 ms | Cloudflare Workers limits page |
| Subrequests per invocation, Free | 50 | same |
| Workers AI free neurons per day | 10,000 | Workers AI pricing |
| Moderation's share of those | 3,000 (ADR) | `classifier.ts` |
| Assumed cost per classify call | 10 neurons | `classifier.ts`, unverified |
| Calls per day under that budget | 300 | `AI_CALLS_PER_DAY` |
| Heuristic cost | about 0.1 ms per 1,000 characters | CPU test |
| Hold / block thresholds | 0.4 / 0.8 | `SAFETY_THRESHOLDS` |
| New account posts and replies | 3 a day, links held | ADR |
| Held and unreviewed content kept | 14 days | ADR |

## Alternatives considered

- **Classify every message with an AI model.** At 10 to 20 neurons a call, 10,000 neurons covers 500 to 1,000 messages a day for everything. A busy room passes that in an hour. Rejected. AI is a second opinion on items the rules already found borderline.
- **A hosted spam API (Akismet-style).** Usually needs a key and a card at scale. Breaks the $0 rule.
- **Allow-listing only. No links at all.** Strong, but it kills legitimate explorer and chart links. We hold links for new accounts only.
- **Deny-list of known scam domains.** Useful, but lists go stale and cost storage. Our known-domain list is the inverse: unknown means a small penalty.
- **Delete on first hit.** Rejected, see "Why we hold".
- **A CAPTCHA on every message.** Turnstile on sign-up and faucet is enough. On every message it hurts play.
- **Probabilistic hashes like SimHash.** Catch near-duplicates, but are costlier and harder to explain. Exact hashing of the normalised text is enough for now.

## How it fits Safecrack

- The score, labels and thresholds are decision 3 of `docs/adr/0013-safety-model.md`.
- `workers/platform/src/safety/heuristics.ts` holds the weights above. `classifier.ts` holds the AI hook and its budget. `index.ts` has `checkContent`, which calls them and applies the thresholds.
- Budget is spent via `spendBudget` in `src/lib/rate-limit.ts`, the same Durable Object counters described in the Turnstile note.
- The guidelines page tells players the rules will sometimes be wrong and that held items can be approved.

## Sources (read 2026-12-04)

- Cloudflare, Workers AI pricing (10,000 free neurons a day, per-model neuron costs): https://developers.cloudflare.com/workers-ai/platform/pricing/
- Cloudflare, `llama-guard-3-8b` model page: https://developers.cloudflare.com/workers-ai/models/llama-guard-3-8b/
- Cloudflare, Workers limits (10 ms CPU, 50 subrequests): https://developers.cloudflare.com/workers/platform/limits/
- OWASP, Regular expression Denial of Service: https://community.owasp.org/attacks/Regular_expression_Denial_of_Service_-_ReDoS
- Discord, AutoMod FAQ (mention-spam limit up to 50, block, alert, timeout): https://support.discord.com/hc/en-us/articles/4421269296535-AutoMod-FAQ
- Not checked: any published list of crypto scam phrases. The 14 patterns come from the workstream's own experience of common scam wording, not from a cited study.
