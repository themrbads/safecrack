# Legal notes for a play-money prediction game (DRAFT, not legal advice)

Written 2026-12-07 by workstream security-compliance, an AI agent. **This is not legal advice and no lawyer has read it.** It is a plain-language first pass so the Terms, Privacy Policy, Cookie note and Responsible Play page (`app/src/features/legal/content/`) can be drafted, and so a human can see what to ask a professional. **Nothing here ships to production until Heris or Isaac has read it** (`docs/roadmap/HUMAN-NEEDED.md`, H-SEC). The legal pages and `FEATURE_AGE_GATE` stay off in production until then.

## The problem

Safecrack asks people to predict whether SOL and BTC go up or down, buy tickets and share a pot. In many places, "pay to enter, win a pot based on chance or skill" is gambling or a regulated market. What keeps Safecrack out of that is that **play-USDC has no cash value and cannot be withdrawn**, and it runs on Solana devnet, a test network whose tokens are worthless by design. The words we use, and the real behaviour, have to match that. We also handle some personal data (wallet addresses, handles, chat text), which brings privacy law into it even for a game.

## Facts the texts must say (and the code must make true)

1. Safecrack is a play-money game on Solana devnet. Play-USDC has no cash value and cannot be withdrawn or sold by us.
2. Players must be 18 or older. This is a self-declaration. We do not check ID, we do not do KYC.
3. We keep: wallet address, handle and profile text a player chose, posts and messages, tickets and results (these are public on chain anyway), the time a player accepted the Terms, play limits they set, and safety records (reports, sanctions). We **do not** store IP addresses. Rate limits and abuse rules use a daily salted hash of the network address (and, when leaderboards are on, a salted hash of the network prefix kept for up to 14 days, ADR 0011). No ID documents.
4. One cookie: the session cookie `__Host-sc_session` (strictly necessary: it keeps you signed in). Analytics (PostHog) is optional, loads only when a key is set, and does not load when the browser says Do Not Track. PostHog events carry no wallet address.
5. Players can download their data (`GET /api/v1/me/data-export`), delete their own posts and messages, and sign out everywhere. **There is no one-click "delete my account" route yet**: until one exists, the privacy page must say deletion requests go to the contact address and are done by hand within 30 days (a gap to close; it is listed in `docs/security/threat-notes.md`). Retention periods are fixed in code (`workers/platform/src/safety/retention.ts`: closed reports 180 days, removed text 30 days, moderation log 365 days, held content 14 days, deleted bodies 30 days). The privacy page must quote these numbers from the code, not invent them.
6. Chain data is public and permanent. Deleting our copy does not remove a transaction from Solana.
7. Responsible play: players can set a daily ticket limit, a session reminder (30, 60 or 90 minutes) and a cool-off (24 hours, 7 days or 30 days) that cannot be ended early. Honest boundary: these apply to our app and API. A transaction sent straight to the program by other tools is not blocked.

## Topic by topic (general terms)

### Gambling and prediction-market rules
- Most gambling definitions need three things: a **prize of value**, **consideration** (you pay), and **chance**. Remove the prize of value and the thing is usually not gambling. Play-USDC with no cash-out is the central fact, so we never describe it as money, never offer a cash or token swap, and never let a partner give real prizes without a legal review.
- Prediction markets (US CFTC rules, UK and EU gambling law) apply when there is real money or a tradable contract. Same reasoning.
- Risk to watch: someone selling play-USDC or devnet tokens for money on a side market. We cannot stop that on chain; the Terms should say it is not allowed and not supported.
- Changing any of these facts (mainnet, real USDC, cash prizes) is a new legal project, not a copy edit.

### Nigeria: NDPA 2023
Heris is in Lagos. The Nigeria Data Protection Act 2023 applies to processing personal data of people in Nigeria and is supervised by the Nigeria Data Protection Commission. In plain terms: have a lawful basis (consent, or what is needed to run the service), tell people what you collect and why, keep it only as long as needed, secure it, let people see, correct and delete it, report a serious breach within 72 hours, and consider registration and a data-protection officer once you cross size thresholds. Wallet addresses and chat text tied to a person are personal data.

### GDPR basics (EU and UK users)
Applies if we offer the service to people in the EU or UK. The ideas above plus: a named controller, a record of what we process, a way to complain, and rules for sending data outside the EU (Cloudflare and PostHog servers sit in the US; their standard contract terms cover that). A privacy page with the purposes, the retention table and the rights (access, correction, deletion, export, objection) is the minimum.

### CCPA / CPRA (California)
Applies to businesses over certain size or data thresholds. A small free game is probably under them, but the privacy page can still say what we collect, that we do not sell personal data, and how to ask for deletion.

### Children's privacy
COPPA (US, under 13) and GDPR Article 8 (EU, 13 to 16 depending on country) restrict collecting children's data. Our rule is 18+, self-declared, and the age gate comes before wallet connect. A self-declaration reduces risk but does not prove age. If we learn that a player is under 18 we stop that wallet's access to the game screens (support path in the Terms).

### Analytics consent and cookies
- The session cookie is strictly necessary: no consent needed in most rules, but the cookie note must mention it.
- PostHog is optional analytics. It is off without a key and without consent signals (Do Not Track). If it ever sets cookies or persistent identifiers, EU rules (ePrivacy) need a consent banner. Today `posthog-js` runs with the settings in `src/lib/analytics.ts`; the cookie note must match whatever those settings really do, so re-check when they change.
- No advertising cookies, no third-party trackers.

### Terms of Service content
Who we are, what the game is, play-money statement, eligibility (18+), account is a wallet, acceptable use (no cheating, farming, harassment; link to the guidelines), our right to hold or remove rewards and content, no warranty (it is a test network that can reset), changes to the Terms (new version, asked again), contact. Version string: `LEGAL_VERSION` in `packages/shared/src/security.ts`.

## Questions only a lawyer can answer

1. Does a play-money game with a pot split among winners, on a test network, fall outside gambling rules in Nigeria, the US states, the UK and the EU? Does it matter that tickets cost "5 play-USDC" and a faucet gives the play-USDC for free?
2. Does the answer change if a partner funds a prize in real money or goods (tournaments, partners workstream)?
3. Is a self-declared 18+ gate enough for our risk in each place, or do any markets need more?
4. Do we have to register with the Nigeria Data Protection Commission, appoint a data-protection officer, or file anything at our size?
5. Who is the legal "controller": Heris, Isaac, or a company? What name and address goes on the Terms?
6. Is a wallet address personal data when it is already public on chain, and does that change our deletion promise?
7. Do PostHog (analytics, no wallet in events) and Cloudflare (hosting, Turnstile) need a data-processing agreement beyond their standard terms?
8. Is the cookie note enough without a consent banner, given the session cookie and Do Not Track handling for PostHog?
9. Can we say "not available in your region" for countries where the answer to (1) is no, and how would we enforce it without collecting more data?
10. What liability wording is safe for "devnet can reset and your tokens can disappear"?
11. If we later add real tokens or mainnet, what licences or registrations come first?

## Limits of this note

Written from general knowledge of these laws and checked against nothing in force today. Laws change and differ by place. Treat every statement above as a question to confirm.

## Alternatives

- **Generic template generators** (free Terms and Privacy generators): quick, but they don't know our code and often promise things we don't do. Fine as a comparison for the draft, not as the text.
- **A free legal clinic or a lawyer friend**: best next step, optional (`HUMAN-NEEDED.md`).

## Sources (general reading, 2026-12-07; none replace a lawyer)

- Nigeria Data Protection Act 2023, Nigeria Data Protection Commission: https://ndpc.gov.ng
- GDPR text: https://gdpr-info.eu (Articles 5, 6, 8, 13 to 22, 33)
- California Consumer Privacy Act: https://oag.ca.gov/privacy/ccpa
- FTC, Complying with COPPA: https://www.ftc.gov/business-guidance/resources/complying-coppa-frequently-asked-questions
- In-repo facts: `workers/platform/src/safety/retention.ts`, `safety/export.ts`, `src/lib/analytics.ts`, `docs/adr/0013-safety-model.md`, `docs/adr/0011-leaderboard-ranking-and-wash-tails.md`
