# Abuse economics: what a farmer gains, and the cheapest counter

Written 2026-12-07 by workstream security-compliance. Builds on `anti-cheat-sybil.md`, `spam-and-bot-heuristics.md`, `turnstile-rate-limits.md`, `streak-mechanics-ethics.md` and ADR 0011 (wash tails). Decision: `docs/adr/0036-security-abuse-limits-legal.md` section A. Code: `workers/platform/src/security/abuse.ts`. Tests: `workers/platform/test/security/abuse-sim.test.ts`.

## The problem

Everything a player can win here is play money, XP or rank. Farmers still come, because rank and XP are what the game hands out, and because future prizes (tournaments, partners) may carry real value. If we only think about attackers after something has value, we find out from a leaderboard full of bots. So: for each thing worth farming, write down what the farmer gets, what it costs them, and the cheapest counter that costs us nothing.

Rule that shapes every counter: **hold, don't ban.** A false positive on a shared mobile network (many players behind one carrier address) must delay a reward, not delete a person. Holds are visible to admins (`GET /api/v1/admin/abuse/holds`) and release on a timer or by a person. Nothing here blocks a wallet from playing.

## What a farmer gains and what stops them

| Target | What the farmer gains | Cost to the farmer today | Cheapest counter (free) | Built in |
|---|---|---|---|---|
| **Faucet play-USDC** | 50 play-USDC per claim: more tickets, a bigger share of a pot | A wallet is free to create | Turnstile (already), per-wallet cooldown (10 min), per-network cap per hour (already), plus a **global daily send cap** (2,000 sends a day, so one attacker cannot drain the float) and a **distinct-wallets-per-network cap** (10 a day by daily salted hash) | `faucetGuard` |
| **Many wallets for one pot** | If only perfect tickets win, 200 wallets cover 200 different guesses | 5 play-USDC each, plus a faucet claim each | The network cap above limits how many wallets one network can fund. On-chain play can't be blocked (accepted); pot shares are the program's rule | `faucet_many_wallets` signal |
| **Referral rewards** | A reward per "new player" | New wallets are free | Reward counts only after the new player plays on **3 different days**, then waits **24 h** (clawback flag possible). Caps: 3 rewards a day per network hash, 5 per referrer per cluster. Rings (A refers B refers A) and self-referral are denied outright | `judgeReferral` (pure rules; `sharing-growth` calls them when it lands) |
| **XP and achievements** | Rank and levels | Time | XP and achievements already dedupe on `signature:ixIndex:type` (event ids are deterministic, ADR 0009). Reward bursts feed a signal; no new write path | existing + `reward_burst` |
| **Leaderboard rank** | Status; later prizes | Wash tails (copying the same picks from a second wallet) | ADR 0011 detectors already flag tails and faucet-network pairs; those tails stop counting for rank until an admin clears them | existing |
| **Tournament prizes** | Real value if a partner funds one | Many entries | Entry rules per tournament (owned by `tournaments`); abuse risk score is available to hold a payout for review | `riskOf` |
| **Chat and discussion spam** | Reach, link drops | Free | New-account limits, content checks, reports (moderation workstream, ADR 0013) | existing |
| **Relay and prepare** (cost to us) | Free transactions, using our SOL for fees | Nothing | Per-wallet and per-network limits, a daily relay budget (existing), and the play limits | existing |

## How `riskOf` works

Each fact is a row in `abuse_signals` with a small weight (a faucet claim by a brand-new wallet 1; many wallets from one network 5; referral ring 10; reward burst 6). `riskOf(wallet)` adds the weights from the last 7 days. 10 or more is a **hold**: the faucet answers "paused for this wallet while we take a look, try again tomorrow", and a reward is added to `abuse_holds` instead of being paid. Below that, nothing changes. Old rows expire from the score by themselves.

The network key is `HMAC(secret, utcDay + ip)`: a different value every day, so it can count a network inside one day and cannot follow anyone across days. The IP itself is never stored.

## Limits

- Anyone with several mobile data plans and a phone per wallet beats network caps. We accept that: the prize is play money.
- Mobile carriers put thousands of people behind one address, so the network cap is generous (10 wallets a day) and only holds, never bans.
- Holding is only as good as the reviewer. Holds release by timer for faucet and referrals, so an unreviewed queue never traps an honest player for long.
- Sybil resistance for real-money prizes needs identity (proof of personhood or KYC). That is out of scope and not free; it goes in `HUMAN-NEEDED.md` if a prize ever has cash value.

## Alternatives considered

| Option | Why not |
|---|---|
| Ban on first suspicion | A shared network would ban honest players; hard to undo |
| Device fingerprinting | Collects more data than we want and is easy to evade; conflicts with "never collect more" |
| Proof-of-personhood services (Worldcoin and similar) | Third-party sign-up, sensitive data, not needed for play money |
| Captcha on every action | Poor experience; Turnstile on the faucet is enough |
| Wallet balance or age on chain as a gate | Needs extra RPC calls per request; we use our own first-seen time and "new account" rule instead |

## Sources

- `docs/research/anti-cheat-sybil.md` and `spam-and-bot-heuristics.md` (read 2026-12-04)
- Cloudflare Turnstile and Durable Objects limits, as recorded in `turnstile-rate-limits.md` (2026-12-04)
- OWASP Automated Threats to Web Applications (OAT-012 Cashing Out, OAT-019 Account Creation): https://owasp.org/www-project-automated-threats-to-web-applications/ (read 2026-12-07)
