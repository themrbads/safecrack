# Anti-cheat and sybil resistance for leaderboards

Written 2026-12-04 by workstream leaderboards. Code: `workers/platform/src/leaderboards/flags.ts`, the exclusion in `aggregate.ts`, the review routes in `routes/leaderboards.ts`. Decision: `docs/adr/0011-leaderboard-ranking-and-wash-tails.md`. Builds on chain-v2's threat model (`docs/research/program-security-checklist.md`, "Threat model: wash-tailing").

## The problem

A **sybil** is one person with many identities. On a blockchain a new identity is a new key pair: free, instant, and looks like a stranger. Safecrack's cheap tricks:

1. **Wash-tailing.** Buy with wallet A, name your own wallet B as the poster. The program can't tell A and B apart. It moves no one else's money (the poster cut comes out of the tailing ticket's own winnings), but B now looks like a poster other people follow, and A copies B's picks, so it gets the same accuracy and takes a second spot on the board.
2. **Lucky-ticket farming.** Many wallets with one ticket each; one of them gets 5 of 5. Plain accuracy would rank it first.
3. **Reward farming.** If ranks ever paid out, every trick above becomes worth money.

## What other systems do

- Airdrops (Hop, Arbitrum, Optimism, 2022 to 2023) found sybils by **clustering the funding graph**: wallets funded by the same source, in a burst, doing the same things. They published the rules and an appeal path, because the rules also catch real people.
- Gitcoin Passport scores a person by stamps (accounts, proofs) instead of trying to catch sybils.
- Games keep rankings and rewards apart, and use review queues rather than automatic bans, since false bans cost trust.

There is no perfect detector. The aim is to make cheating not worth it, and to keep a wrong guess cheap.

## Signals we can actually see (free, today)

| Signal | Where it comes from | False-positive risk |
|---|---|---|
| Burner link | Both keys signed the same "link" statement (app-foundation). Strong: it's an admission. | **Not built.** The link lives in the browser and nothing stores it server-side, so a rule on it could never fire. Add it together with a server endpoint. |
| Same faucet network, same day | The faucet records an HMAC of the /24 (IPv4) or /48 (IPv6) prefix plus the day. Never the IP. | **High alone**: mobile carriers put many people behind one address (CGNAT), very common in Nigeria. So it only counts together with a tail between the two wallets. |
| Tails only one poster | 5+ tickets, every one a tail of the same wallet | Medium: a real fan who only copies one favourite. They lose only those tails' rank. |
| Mirror check (chain-v2's rule) | A tail counts for the poster's "Tailed" score only if the poster had the same picks in that vault, entered first | Low. A poster who "posts" picks they never played gets no credit. |
| Funding graph (first SOL/USDC transfer) | Would need extra RPC reads per wallet | Not built: costs RPC calls and Helius credits per new wallet. Listed as a later step. |

## What we do with a match

- The pair goes into `board_flags` with the reason and evidence. **The tailer's tails of that poster stop counting for rank.** Their other tickets still count, and nothing is removed from stats or from chain.
- An admin (wallets in `ADMIN_WALLETS`) sees the list at `GET /api/v1/admin/leaderboards/flags` and confirms or clears each one. Clearing puts the tails back on the next rebuild. **No automatic bans.**
- Other defences: the 20-call minimum and Wilson (lucky tickets), one row per wallet, and boards that never pay. If tournaments ever pay by rank, they use their own public, deterministic script (roadmap Part 17.1), not these tables.
- Players can hide their own row (`hide_from_boards` on the profile). The page says that tickets stay public on chain anyway.

## Sources (read 2026-12-04)

- J. Douceur, "The Sybil Attack" (IPTPS 2002): https://www.microsoft.com/en-us/research/publication/the-sybil-attack/
- Hop Protocol airdrop sybil hunting (2022): https://github.com/hop-protocol/hop-airdrop
- Arbitrum airdrop sybil detection (Offchain Labs, 2023): https://github.com/ArbitrumFoundation/sybil-detection
- Gitcoin Passport: https://docs.passport.xyz/
- Carrier-grade NAT, RFC 6598 (shared address space): https://www.rfc-editor.org/rfc/rfc6598
- chain-v2 threat model: `docs/research/program-security-checklist.md`
