# Safecrack roadmap tracker

Generated from `docs/vision/master-roadmap.md` by `scripts/gen_tracker.py`. One row per roadmap line item.
Agents update **Status**, **PR** and **Notes** on their own rows only. Never delete a row; mark it `dropped` with a reason only if Heris says so.

Status values: `todo` · `research` · `building` · `review` · `shipped` · `partial` · `blocked-human` (see HUMAN-NEEDED.md) · `evaluate` (Part 12 platform, settled by an ADR).
Parts 1, 16, 18, 19 and 20 have no rows: principles, stack notes, links and rollups of items tracked here.
Part 13 (curriculum) is tracked in `docs/learn/CURRICULUM.md`.

| ID | Section | Item | Wave | Workstream | Status | PR | Notes |
|---|---|---|---|---|---|---|---|
| F2.1.01 | Core Game Mechanics | A new vault opens every 15 minutes | — | existing | shipped |  |  |
| F2.1.02 | Core Game Mechanics | Each round contains five YES/NO predictions | — | existing | shipped |  |  |
| F2.1.03 | Core Game Mechanics | Predictions concern SOL and BTC price movements | — | existing | shipped |  |  |
| F2.1.04 | Core Game Mechanics | A ticket costs 5 play-USDC | — | existing | shipped |  |  |
| F2.1.05 | Core Game Mechanics | Transactions take place on Solana devnet | — | existing | shipped |  |  |
| F2.1.06 | Core Game Mechanics | Players who correctly predict all five calls share the pot | — | existing | shipped |  |  |
| F2.1.07 | Core Game Mechanics | If nobody predicts all five correctly, the pot rolls over | — | existing | shipped |  |  |
| F2.1.08 | Core Game Mechanics | The pot increases as tickets enter subsequent rounds | — | existing | shipped |  |  |
| F2.2.01 | Vault Visual Experience | Main vault door visual | — | existing | shipped |  |  |
| F2.2.02 | Vault Visual Experience | Dial with 60 ticks | — | existing | shipped |  |  |
| F2.2.03 | Vault Visual Experience | Five prediction tumbler windows | — | existing | shipped |  |  |
| F2.2.04 | Vault Visual Experience | Twelve vault bolts | — | existing | shipped |  |  |
| F2.2.05 | Vault Visual Experience | Brass pointer | W1 | app-foundation | review | #12 | brass index pointer, larger with an engraved edge (`lib/vault.ts`) |
| F2.2.06 | Vault Visual Experience | Animated dial progression | — | existing | shipped |  |  |
| F2.2.07 | Vault Visual Experience | Tumbler results | — | existing | shipped |  |  |
| F2.2.08 | Vault Visual Experience | Responsive visual detail | — | existing | shipped |  |  |
| F2.2.09 | Vault Visual Experience | Reduced detail at smaller screen sizes | — | existing | shipped |  |  |
| F2.3.01 | Ticket Builder | Five YES/NO prediction selections | — | existing | shipped |  |  |
| F2.3.02 | Ticket Builder | Pin and key selection controls | W1 | app-foundation | review | #12 | pins in the dock + Yes/No keys; e2e and unit tests cover them |
| F2.3.03 | Ticket Builder | Ticket purchase flow | — | existing | shipped |  |  |
| F2.3.04 | Ticket Builder | Three-second undo period | — | existing | shipped |  |  |
| F2.3.05 | Ticket Builder | Shorter undo period near the lock | — | existing | shipped |  |  |
| F2.3.06 | Ticket Builder | Escape key cancellation | — | existing | shipped |  |  |
| F2.3.07 | Ticket Builder | Preparing transaction state | — | existing | shipped |  |  |
| F2.3.08 | Ticket Builder | Sending transaction state | — | existing | shipped |  |  |
| F2.3.09 | Ticket Builder | Locked-in receipt | — | existing | shipped |  |  |
| F2.3.10 | Ticket Builder | Not-seen-yet receipt for unconfirmed transactions | — | existing | shipped |  |  |
| F2.4.01 | Live Pot | Real-time pot display | — | existing | shipped |  |  |
| F2.4.02 | Live Pot | Pot increment animations | — | existing | shipped |  |  |
| F2.4.03 | Live Pot | New ticket indicators | W1 | app-foundation | review | #12 | "New" marker on tickets that arrive while Tail is open (`features/tail/useFresh.ts`) |
| F2.4.04 | Live Pot | Screen reader announcements | — | existing | shipped |  |  |
| F2.4.05 | Live Pot | Controlled accessibility update frequency | — | existing | shipped |  |  |
| F2.5.01 | Round Management | Round countdown | — | existing | shipped |  |  |
| F2.5.02 | Round Management | Round status rail | — | existing | shipped |  |  |
| F2.5.03 | Round Management | Round transitions | — | existing | shipped |  |  |
| F2.5.04 | Round Management | Handoff animation | W1 | app-foundation | review | #12 | vault number slides in and the head flashes when the target rolls to the next vault |
| F2.5.05 | Round Management | Locking state | W1 | app-foundation | review | #12 | "Locking" chip and timer once a vault is past its lock time |
| F2.5.06 | Round Management | Round history | — | existing | shipped |  |  |
| F2.6.01 | Social And Crowd Features | Crowd prediction distribution | — | existing | shipped |  |  |
| F2.6.02 | Social And Crowd Features | YES/NO participation percentages | W1 | app-foundation | review | #12 | Yes N% · No M% per call on Tail (`features/tail/Crowd.tsx`) |
| F2.6.03 | Social And Crowd Features | Ticket tailing | — | existing | shipped |  |  |
| F2.6.04 | Social And Crowd Features | Copying another player's ticket | — | existing | shipped |  |  |
| F2.7.01 | Player Experience | Current tickets | — | existing | shipped |  |  |
| F2.7.02 | Player Experience | Historical tickets | — | existing | shipped |  |  |
| F2.7.03 | Player Experience | Previous vault results | — | existing | shipped |  |  |
| F2.7.04 | Player Experience | Mobile-friendly ticket history | — | existing | shipped |  |  |
| F2.7.05 | Player Experience | Player milestones | — | existing | shipped |  |  |
| F2.8.01 | Reveal Experience | Sequential prediction reveal | — | existing | shipped |  |  |
| F2.8.02 | Reveal Experience | Approximately 0.7-second reveal intervals | — | existing | shipped |  |  |
| F2.8.03 | Reveal Experience | Longer final reveal | — | existing | shipped |  |  |
| F2.8.04 | Reveal Experience | Miss notification | — | existing | shipped |  |  |
| F2.8.05 | Reveal Experience | Faster reveal after the first incorrect prediction | — | existing | shipped |  |  |
| F2.8.06 | Reveal Experience | No unnecessary celebration when the player merely gets their stake back | — | existing | shipped |  |  |
| F2.9.01 | Sound And Haptics | Interactive sound effects | — | existing | shipped |  |  |
| F2.9.02 | Sound And Haptics | Mobile vibration | — | existing | shipped |  |  |
| F2.9.03 | Sound And Haptics | Sound activation after first user interaction | — | existing | shipped |  |  |
| F2.9.04 | Sound And Haptics | Sound and haptic settings | W1 | app-foundation | review | #12 | separate Sound and Vibration switches on the You tab |
| F2.10.01 | Visual Design | Light theme | — | existing | shipped |  |  |
| F2.10.02 | Visual Design | Dark theme | — | existing | shipped |  |  |
| F2.10.03 | Visual Design | System theme | — | existing | shipped |  |  |
| F2.10.04 | Visual Design | Steel and brass visual identity | — | existing | shipped |  |  |
| F2.10.05 | Visual Design | IBM Plex typography | — | existing | shipped |  |  |
| F2.11.01 | Responsive Experiences | Desktop side rail | — | existing | shipped |  |  |
| F2.11.02 | Responsive Experiences | Tablet stacked layout | — | existing | shipped |  |  |
| F2.11.03 | Responsive Experiences | Tablet status strip | — | existing | shipped |  |  |
| F2.11.04 | Responsive Experiences | Mobile bottom navigation | — | existing | shipped |  |  |
| F2.11.05 | Responsive Experiences | Mobile sticky purchase dock | — | existing | shipped |  |  |
| F2.12.01 | Pwa | Web app manifest | — | existing | shipped |  |  |
| F2.12.02 | Pwa | Application icons | — | existing | shipped |  |  |
| F2.12.03 | Pwa | Service worker | — | existing | shipped |  |  |
| F2.12.04 | Pwa | Installable application experience | — | existing | shipped |  |  |
| F2.13.01 | Landing Page | Redesigned marketing website | — | existing | shipped |  |  |
| F2.13.02 | Landing Page | Game explanation | — | existing | shipped |  |  |
| F2.13.03 | Landing Page | Practice mode | — | existing | shipped |  |  |
| F2.13.04 | Landing Page | Practice rounds without requiring a wallet | — | existing | shipped |  |  |
| F3.1.01 | Special Vault Modes | SOL-only vaults | W2 | vault-modes | review | #36 | `sol_only` preset: SOL up + 4 nested move bands at the 25/50/75/90% marks (the builder sets implied bands, ADR 0012 I); crank feeds fixed for 1-feed pools; canary: `docs/research/vault-modes-canary.md` (needs the ops key) |
| F3.1.02 | Special Vault Modes | BTC-only vaults | W2 | vault-modes | review | #36 | `btc_only` preset, same shape on BTC; game API names the pool's feeds (`assets`) so the calls read right; canary: `docs/research/vault-modes-canary.md` (needs the ops key) |
| F3.1.03 | Special Vault Modes | Multi-asset vaults | W2 | vault-modes | review | #36 | `multi_asset` = SOL+BTC with even calls; 3+ coins need `MAX_FEEDS > 2` (chain-v2b, ADR 0012 A); canary: `docs/research/vault-modes-canary.md` (needs the ops key) |
| F3.1.04 | Special Vault Modes | High-difficulty vaults | W2 | vault-modes | review | #36 | `high_difficulty`: move calls at the median move, valve 12 (game-mode-design.md); canary: `docs/research/vault-modes-canary.md` (needs the ops key) |
| F3.1.05 | Special Vault Modes | Beginner vaults | W2 | vault-modes | review | #36 | 3 live calls + 2 LEG_OFF; builder dims and skips off calls, e2e buy at 400/1280 px; chain proven by chain-v2 pool 4; canary: `docs/research/vault-modes-canary.md` (needs the ops key) |
| F3.1.06 | Special Vault Modes | Weekend mega vaults | W2 | vault-modes | review | #36 | weekly UTC schedule Fri 18:00 to Sun 23:59 enforced by the crank (`ops/mode-schedule.mjs`), 1 h rounds, `--fund` seeds the pot; config ready |
| F3.1.07 | Special Vault Modes | Special event vaults | W2 | vault-modes | review | #36 | pool with `startsAt`/`endsAt`; crank stops opening after the end, last round settles normally |
| F3.1.08 | Special Vault Modes | Themed vaults | W2 | vault-modes | review | #36 | theme = one token accent + plain-text tagline, shown on the card and the vault header |
| F3.1.09 | Special Vault Modes | Limited-time vaults | W2 | vault-modes | review | #36 | same window rules as events; card counts down to open/close |
| F3.1.10 | Special Vault Modes | Community vaults | W2 | vault-modes | review | #36 | `tag` + `owner` on the row, `GET /modes?tag=`, badge; communities (Wave 3) create pools with the same script |
| F3.1.11 | Special Vault Modes | Sponsored vaults | W2 | vault-modes | review | #36 | sponsor name shows only with an indexed `PotFunded` from that wallet (test covers other funders); canary: `docs/research/vault-modes-canary.md` (needs the ops key) |
| F3.1.12 | Special Vault Modes | Tournament vaults | W2 | vault-modes | review | #36 | `tag` = tournament id, same filter and badge; tournaments (Wave 4) create pools with the same script |
| F3.2.01 | Tournament Mode | Daily tournaments | W4 | tournaments | review | #51 | daily-YYYY-MM-DD created by the job (ADR 0020) |
| F3.2.02 | Tournament Mode | Weekly tournaments | W4 | tournaments | review | #51 | weekly, Monday start |
| F3.2.03 | Tournament Mode | Monthly championships | W4 | tournaments | review | #51 | monthly, calendar month |
| F3.2.04 | Tournament Mode | Seasonal tournaments | W4 | tournaments | review | #51 | 8-week seasons |
| F3.2.05 | Tournament Mode | Tournament registration | W4 | tournaments | review | #51 | idempotent sign-up, capacity enforced in the insert |
| F3.2.06 | Tournament Mode | Tournament entry requirements | W4 | tournaments | review | #51 | level, tickets, community, invite, cap; rules shown before trying |
| F3.2.07 | Tournament Mode | Tournament leaderboards | W4 | tournaments | review | #51 | ranked with RANK(), bestRounds via shared standingsFrom, late tickets rescored, hidden players anonymous |
| F3.2.08 | Tournament Mode | Tournament history | W4 | tournaments | review | #51 | GET /tournaments (finished list) and /tournaments/mine |
| F3.2.09 | Tournament Mode | Tournament standings | W4 | tournaments | review | #51 | live standings, your row pinned, friends marked |
| F3.2.10 | Tournament Mode | Tournament scoring | W4 | tournaments | review | #51 | one scoring file shared by Worker and ops script, rules_hash |
| F3.2.11 | Tournament Mode | Tournament rewards | W4 | tournaments | review | #51 | Merkle prize list bound to (tournament, wallet, amount), frozen after root; hidden players redacted; relayer submit is HUMAN-NEEDED H-TOUR |
| F3.2.12 | Tournament Mode | Tournament participation statistics | W4 | tournaments | review | #51 | stats written once at close |
| F3.2.13 | Tournament Mode | Tournament announcements | W4 | tournaments | review | #51 | organizer announcements, notify entrants once |
| F3.2.14 | Tournament Mode | Tournament-specific achievements | W4 | tournaments | partial | #51 | completion events feed progression; badge definitions not added |
| F3.2.15 | Tournament Mode | Tournament finals | W4 | tournaments | review | #51 | series qualifiers seed the final |
| F3.2.16 | Tournament Mode | Tournament spectator mode | W4 | tournaments | partial | #51 | public standings and prize pages are readable signed out; no live commentary |
| F3.3.01 | Daily And Weekly Challenges | Get five consecutive predictions correct | W2 | progression | review | #19 |  |
| F3.3.02 | Daily And Weekly Challenges | Participate in three vaults | W2 | progression | review | #19 |  |
| F3.3.03 | Daily And Weekly Challenges | Improve your historical accuracy | W2 | progression | review | #19 |  |
| F3.3.04 | Daily And Weekly Challenges | Complete a certain number of rounds | W2 | progression | review | #19 |  |
| F3.3.05 | Daily And Weekly Challenges | Participate in a special vault | W2 | progression | review | #19 | counts any non-classic vault via modeForPool; live once vault modes register pools |
| F3.3.06 | Daily And Weekly Challenges | Beat your previous performance | W2 | progression | review | #19 |  |
| F3.3.07 | Daily And Weekly Challenges | Participate in a community challenge | W2 | progression | review | #19 | engine done, events from W3/W4 (communities) |
| F3.3.08 | Daily And Weekly Challenges | Complete a tournament | W2 | progression | review | #19 | engine done, events from W3/W4 (tournaments) |
| F3.3.09 | Daily And Weekly Challenges | Challenge tracking | W2 | progression | review | #19 |  |
| F3.3.10 | Daily And Weekly Challenges | Challenge progress | W2 | progression | review | #19 |  |
| F3.3.11 | Daily And Weekly Challenges | Challenge completion states | W2 | progression | review | #19 |  |
| F3.3.12 | Daily And Weekly Challenges | Achievement rewards | W2 | progression | review | #19 |  |
| F3.3.13 | Daily And Weekly Challenges | Challenge history | W2 | progression | review | #19 |  |
| F3.3.14 | Daily And Weekly Challenges | Daily resets | W2 | progression | review | #19 |  |
| F3.3.15 | Daily And Weekly Challenges | Weekly resets | W2 | progression | review | #19 |  |
| F3.4.01 | Streak And Mastery System | Consecutive winning streaks | W2 | progression | review | #19 |  |
| F3.4.02 | Streak And Mastery System | Participation streaks | W2 | progression | review | #19 |  |
| F3.4.03 | Streak And Mastery System | Prediction accuracy milestones | W2 | progression | review | #19 |  |
| F3.4.04 | Streak And Mastery System | SOL prediction mastery | W2 | progression | review | #19 |  |
| F3.4.05 | Streak And Mastery System | BTC prediction mastery | W2 | progression | review | #19 |  |
| F3.4.06 | Streak And Mastery System | Total vault milestones | W2 | progression | review | #19 |  |
| F3.4.07 | Streak And Mastery System | Experience points | W2 | progression | review | #19 |  |
| F3.4.08 | Streak And Mastery System | Player levels | W2 | progression | review | #19 |  |
| F3.4.09 | Streak And Mastery System | Achievement badges | W2 | progression | review | #19 |  |
| F3.4.10 | Streak And Mastery System | Mastery progression | W2 | progression | review | #19 |  |
| F3.4.11 | Streak And Mastery System | Seasonal achievements | W2 | progression | review | #19 |  |
| F3.4.12 | Streak And Mastery System | Historical records | W2 | progression | review | #19 |  |
| F3.7.01 | Spectator Mode | Live vault viewing | W4 | spectator-events | review | #64 | snapshot + /watch page; friends-watching not built |
| F3.7.02 | Spectator Mode | Tournament spectators | W4 | spectator-events | partial | #64 | tournament standings read behind TODO(tournaments-stub); live page ready |
| F3.7.03 | Spectator Mode | Live player participation counts | W4 | spectator-events | review | #64 |  |
| F3.7.04 | Spectator Mode | Crowd sentiment | W4 | spectator-events | review | #64 |  |
| F3.7.05 | Spectator Mode | Live result reveals | W4 | spectator-events | review | #64 |  |
| F3.7.06 | Spectator Mode | Spectator comments | W4 | spectator-events | review | #64 |  |
| F3.7.07 | Spectator Mode | Community reactions | W4 | spectator-events | review | #64 |  |
| F3.7.08 | Spectator Mode | Tournament standings | W4 | spectator-events | partial | #64 | standings list behind TODO(tournaments-stub) until tournaments merges |
| F3.7.09 | Spectator Mode | Shareable spectator links | W4 | spectator-events | review | #64 | link works signed out; OG rewrite waits for sharing-growth |
| F3.5.01 | Team Vaults | Create a team | W4 | teams | review | #57 | Teams API, job, tests and screens behind FEATURE_TEAMS and the teams flag (off) |
| F3.5.02 | Team Vaults | Team name and branding | W4 | teams | review | #57 | Teams API, job, tests and screens behind FEATURE_TEAMS and the teams flag (off) |
| F3.5.03 | Team Vaults | Team profile | W4 | teams | review | #57 | Teams API, job, tests and screens behind FEATURE_TEAMS and the teams flag (off) |
| F3.5.04 | Team Vaults | Team invitations | W4 | teams | review | #57 | Teams API, job, tests and screens behind FEATURE_TEAMS and the teams flag (off) |
| F3.5.05 | Team Vaults | Team membership management | W4 | teams | review | #57 | Teams API, job, tests and screens behind FEATURE_TEAMS and the teams flag (off) |
| F3.5.06 | Team Vaults | Team prediction competitions | W4 | teams | review | #57 | Teams API, job, tests and screens behind FEATURE_TEAMS and the teams flag (off) |
| F3.5.07 | Team Vaults | Team accuracy | W4 | teams | review | #57 | Teams API, job, tests and screens behind FEATURE_TEAMS and the teams flag (off) |
| F3.5.08 | Team Vaults | Team rankings | W4 | teams | review | #57 | Teams API, job, tests and screens behind FEATURE_TEAMS and the teams flag (off) |
| F3.5.09 | Team Vaults | Team leaderboards | W4 | teams | review | #57 | Teams API, job, tests and screens behind FEATURE_TEAMS and the teams flag (off) |
| F3.5.10 | Team Vaults | Team challenges | W4 | teams | review | #57 | Teams API, job, tests and screens behind FEATURE_TEAMS and the teams flag (off) |
| F3.5.11 | Team Vaults | Team achievements | W4 | teams | review | #57 | Teams API, job, tests and screens behind FEATURE_TEAMS and the teams flag (off) |
| F3.5.12 | Team Vaults | Team history | W4 | teams | review | #57 | Teams API, job, tests and screens behind FEATURE_TEAMS and the teams flag (off) |
| F3.5.13 | Team Vaults | Team versus team competitions | W4 | teams | review | #57 | Teams API, job, tests and screens behind FEATURE_TEAMS and the teams flag (off) |
| F3.6.01 | Head-To-Head Challenges | Challenge another player | W4 | head-to-head | review | #46, #49, #58 | Backend (#46 registry, #49 rules and read model) and the duel screens (#58). Flag head_to_head, off by default. Canary run is H-H2H. |
| F3.6.02 | Head-To-Head Challenges | Accept or reject challenges | W4 | head-to-head | review | #46, #49, #58 | Backend (#46 registry, #49 rules and read model) and the duel screens (#58). Flag head_to_head, off by default. Canary run is H-H2H. |
| F3.6.03 | Head-To-Head Challenges | Compete in the same vault | W4 | head-to-head | review | #46, #49, #58 | Backend (#46 registry, #49 rules and read model) and the duel screens (#58). Flag head_to_head, off by default. Canary run is H-H2H. |
| F3.6.04 | Head-To-Head Challenges | Compare prediction accuracy | W4 | head-to-head | review | #46, #49, #58 | Backend (#46 registry, #49 rules and read model) and the duel screens (#58). Flag head_to_head, off by default. Canary run is H-H2H. |
| F3.6.05 | Head-To-Head Challenges | Challenge history | W4 | head-to-head | review | #46, #49, #58 | Backend (#46 registry, #49 rules and read model) and the duel screens (#58). Flag head_to_head, off by default. Canary run is H-H2H. |
| F3.6.06 | Head-To-Head Challenges | Head-to-head records | W4 | head-to-head | review | #46, #49, #58 | Backend (#46 registry, #49 rules and read model) and the duel screens (#58). Flag head_to_head, off by default. Canary run is H-H2H. |
| F3.6.07 | Head-To-Head Challenges | Player rivalries | W4 | head-to-head | review | #46, #49, #58 | Backend (#46 registry, #49 rules and read model) and the duel screens (#58). Flag head_to_head, off by default. Canary run is H-H2H. |
| F3.6.08 | Head-To-Head Challenges | Rematch functionality | W4 | head-to-head | review | #46, #49, #58 | Backend (#46 registry, #49 rules and read model) and the duel screens (#58). Flag head_to_head, off by default. Canary run is H-H2H. |
| F3.6.09 | Head-To-Head Challenges | Public challenge sharing | W4 | head-to-head | review | #46, #49, #58 | Backend (#46 registry, #49 rules and read model) and the duel screens (#58). Flag head_to_head, off by default. Canary run is H-H2H. |
| F3.6.10 | Head-To-Head Challenges | Challenge leaderboards | W4 | head-to-head | review | #46, #49, #58 | Backend (#46 registry, #49 rules and read model) and the duel screens (#58). Flag head_to_head, off by default. Canary run is H-H2H. |
| F4.1.01 | Public Player Profiles | Username | W2 | profiles-stats | review | #21 | Shipped in #28 (profiles core), reviewed with #21: handle rules, 30 day hold, once a week |
| F4.1.02 | Public Player Profiles | Display name | W2 | profiles-stats | review | #21 | Shipped in #28 (profiles core), reviewed with #21: checked like handles |
| F4.1.03 | Public Player Profiles | Profile picture | W2 | profiles-stats | review | #21 | Shipped in #28 (profiles core), reviewed with #21: 12 preset rings, no uploads (ADR 0010) |
| F4.1.04 | Public Player Profiles | Player biography | W2 | profiles-stats | review | #21 | Shipped in #28 (profiles core), reviewed with #21 |
| F4.1.05 | Public Player Profiles | Wallet address or privacy-controlled wallet display | W2 | profiles-stats | review | #21 | Shipped in #28 (profiles core), reviewed with #21: hidden wallet and its chain activity are owner-only |
| F4.1.06 | Public Player Profiles | Account creation date | W2 | profiles-stats | review | #21 | Profile `createdAt` |
| F4.1.07 | Public Player Profiles | Total vaults participated in | W2 | profiles-stats | review | #21 | Rollup totals |
| F4.1.08 | Public Player Profiles | Total correct predictions | W2 | profiles-stats | review | #21 | Rollup totals |
| F4.1.09 | Public Player Profiles | Overall prediction accuracy | W2 | profiles-stats | review | #21 | Rollup totals, Wilson for ranking |
| F4.1.10 | Public Player Profiles | SOL prediction accuracy | W2 | profiles-stats | review | #21 | By asset |
| F4.1.11 | Public Player Profiles | BTC prediction accuracy | W2 | profiles-stats | review | #21 | By asset |
| F4.1.12 | Public Player Profiles | Winning streak | W2 | profiles-stats | review | #21 | Current and best streak, in vaults |
| F4.1.13 | Public Player Profiles | Best historical performance | W2 | profiles-stats | review | #21 | Best round by score then payout |
| F4.1.14 | Public Player Profiles | Achievements | W2 | profiles-stats | review | #21 | Section slot with empty state. Verified achievements come from the progression provider (`sectionProviders`) |
| F4.1.15 | Public Player Profiles | Player level | W2 | profiles-stats | review | #21 | Section slot (level, xp). Filled by the progression provider |
| F4.1.16 | Public Player Profiles | Tournament history | W2 | profiles-stats | review | #21 | Section slot with empty state. Filled by the tournaments provider |
| F4.1.17 | Public Player Profiles | Competition history | W2 | profiles-stats | review | #21 | Section slot with empty state. Filled by the competitions provider |
| F4.1.18 | Public Player Profiles | Favourite game modes | W2 | profiles-stats | review | #21 | Counted by the vault registry mode |
| F4.2.01 | Player Statistics | Total tickets | W2 | profiles-stats | review | #21 | Rollup, stats route and `/me/stats` |
| F4.2.02 | Player Statistics | Total predictions | W2 | profiles-stats | review | #21 | Rollup, stats route and `/me/stats` |
| F4.2.03 | Player Statistics | Correct predictions | W2 | profiles-stats | review | #21 | Rollup, stats route and `/me/stats` |
| F4.2.04 | Player Statistics | Incorrect predictions | W2 | profiles-stats | review | #21 | Rollup, stats route and `/me/stats` |
| F4.2.05 | Player Statistics | Overall accuracy | W2 | profiles-stats | review | #21 | Rollup, stats route and `/me/stats` |
| F4.2.06 | Player Statistics | Accuracy by asset | W2 | profiles-stats | review | #21 | Rollup, stats route and `/me/stats` |
| F4.2.07 | Player Statistics | Accuracy over time | W2 | profiles-stats | review | #21 | Weekly and daily series count active calls |
| F4.2.08 | Player Statistics | Historical performance | W2 | profiles-stats | review | #21 | Rollup, stats route and `/me/stats` |
| F4.2.09 | Player Statistics | Performance by vault type | W2 | profiles-stats | review | #21 | By mode |
| F4.2.10 | Player Statistics | Performance across market conditions | W2 | profiles-stats | review | #21 | Calm, normal, wild from the price move |
| F4.2.11 | Player Statistics | Participation frequency | W2 | profiles-stats | review | #21 | Active weeks and vaults per active week |
| F4.2.12 | Player Statistics | Streak history | W2 | profiles-stats | review | #21 | Last 50 runs kept |
| F4.2.13 | Player Statistics | Tournament performance | W2 | profiles-stats | review | #21 | Section slot with empty state. Filled by the tournaments provider |
| F4.3.01 | Player Reputation | Historical prediction accuracy | W2 | profiles-stats | review | #21 | Rollup, stats route and `/me/stats` |
| F4.3.02 | Player Reputation | Consistency | W2 | profiles-stats | review | #21 | Spread of weekly accuracy, after 20 tickets |
| F4.3.03 | Player Reputation | Tournament achievements | W2 | profiles-stats | review | #21 | Section slot with empty state. Filled by the tournaments provider |
| F4.3.04 | Player Reputation | Community contributions | W2 | profiles-stats | review | #21 | Section slot with empty state. Filled by the communities provider |
| F4.3.05 | Player Reputation | Challenge performance | W2 | profiles-stats | review | #21 | Section slot with empty state. Filled by the challenges provider |
| F4.3.06 | Player Reputation | Participation history | W2 | profiles-stats | review | #21 | Rollup, stats route and `/me/stats` |
| F4.3.07 | Player Reputation | Verified achievements | W2 | profiles-stats | review | #21 | Verified chip and evidence signatures in the profile; the achievements are written by the progression provider |
| F4.4.01 | Player Following System | Follow players | W3 | social-graph | review | #32 | flag FEATURE_SOCIAL_GRAPH, off by default |
| F4.4.02 | Player Following System | Unfollow players | W3 | social-graph | review | #32 | flag FEATURE_SOCIAL_GRAPH, off by default |
| F4.4.03 | Player Following System | Followers list | W3 | social-graph | review | #32 | flag FEATURE_SOCIAL_GRAPH, off by default |
| F4.4.04 | Player Following System | Following list | W3 | social-graph | review | #32 | flag FEATURE_SOCIAL_GRAPH, off by default |
| F4.4.05 | Player Following System | Player activity feed | W3 | social-graph | review | #32 | flag FEATURE_SOCIAL_GRAPH, off by default |
| F4.4.06 | Player Following System | Follow notifications | W3 | social-graph | review | #32 | flag FEATURE_SOCIAL_GRAPH, off by default |
| F4.4.07 | Player Following System | Popular player discovery | W3 | social-graph | review | #32 | flag FEATURE_SOCIAL_GRAPH, off by default |
| F4.4.08 | Player Following System | Suggested players | W3 | social-graph | review | #32 | flag FEATURE_SOCIAL_GRAPH, off by default |
| F4.4.09 | Player Following System | Follow-based community feeds | W3 | social-graph | review | #32 | flag FEATURE_SOCIAL_GRAPH, off by default |
| F4.4.10 | Player Following System | Privacy controls | W3 | social-graph | review | #32 | flag FEATURE_SOCIAL_GRAPH, off by default |
| F4.4.11 | Player Following System | Block and mute functionality | W3 | social-graph | review | #32 | flag FEATURE_SOCIAL_GRAPH, off by default |
| F5.1.01 | Community Discussion System | Public discussion feed | W3 | discussions | review | #34 | Behind FEATURE_DISCUSSIONS and the discussions flag |
| F5.1.02 | Community Discussion System | Community posts | W3 | discussions | review | #34 | Behind FEATURE_DISCUSSIONS and the discussions flag |
| F5.1.03 | Community Discussion System | Text-based discussions | W3 | discussions | review | #34 | Behind FEATURE_DISCUSSIONS and the discussions flag |
| F5.1.04 | Community Discussion System | Image sharing | W3 | discussions | review | #34 | Also needs R2 (HUMAN-NEEDED H-W3): off until then, text and links work without it |
| F5.1.05 | Community Discussion System | Link sharing | W3 | discussions | review | #34 | Behind FEATURE_DISCUSSIONS and the discussions flag |
| F5.1.06 | Community Discussion System | Comments | W3 | discussions | review | #34 | Behind FEATURE_DISCUSSIONS and the discussions flag |
| F5.1.07 | Community Discussion System | Nested replies | W3 | discussions | review | #34 | Behind FEATURE_DISCUSSIONS and the discussions flag |
| F5.1.08 | Community Discussion System | Likes and reactions | W3 | discussions | review | #34 | Behind FEATURE_DISCUSSIONS and the discussions flag |
| F5.1.09 | Community Discussion System | Reposts | W3 | discussions | review | #34 | Behind FEATURE_DISCUSSIONS and the discussions flag |
| F5.1.10 | Community Discussion System | Bookmarks | W3 | discussions | review | #34 | Behind FEATURE_DISCUSSIONS and the discussions flag |
| F5.1.11 | Community Discussion System | Trending discussions | W3 | discussions | review | #34 | Behind FEATURE_DISCUSSIONS and the discussions flag |
| F5.1.12 | Community Discussion System | Recent discussions | W3 | discussions | review | #34 | Behind FEATURE_DISCUSSIONS and the discussions flag |
| F5.1.13 | Community Discussion System | Popular posts | W3 | discussions | review | #34 | Behind FEATURE_DISCUSSIONS and the discussions flag |
| F5.1.14 | Community Discussion System | Searchable discussions | W3 | discussions | review | #34 | Behind FEATURE_DISCUSSIONS and the discussions flag |
| F5.1.15 | Community Discussion System | Post reporting | W3 | discussions | review | #34 | Wired to the real safety module (#31): canPostIn, canInteract, blockedSet, checkContent, reportHeld, post content adapter |
| F5.1.16 | Community Discussion System | Content moderation | W3 | discussions | review | #34 | Wired to the real safety module (#31): canPostIn, canInteract, blockedSet, checkContent, reportHeld, post content adapter |
| F5.1.17 | Community Discussion System | User blocking | W3 | discussions | review | #34 | Wired to the real safety module (#31): canPostIn, canInteract, blockedSet, checkContent, reportHeld, post content adapter |
| F5.1.18 | Community Discussion System | Community guidelines | W3 | discussions | review | #34 | Wired to the real safety module (#31): canPostIn, canInteract, blockedSet, checkContent, reportHeld, post content adapter |
| F5.2.01 | Real-Time Community Chat / Global Chat | General Safecrack discussion | W3 | chat | review | #37 | global room; `ChatRoom` DO, ring of 500 ([ADR 0015](../adr/0015-chat-room-protocol-persistence-dm-rules.md)); /chat/global |
| F5.2.02 | Real-Time Community Chat / Global Chat | Public player conversations | W3 | chat | review | #37 | public rooms readable signed out, write needs a session |
| F5.2.03 | Real-Time Community Chat / Global Chat | Live community activity | W3 | chat | review | #37 | presence count and typing in every room |
| F5.2.04 | Real-Time Community Chat / Global Chat | General announcements | W3 | chat | review | #37 | pinned announcements: POST /chat/rooms/:id/announce |
| F5.2.05 | Real-Time Community Chat / Vault-Specific Chat | Each active vault can have its own discussion room | W3 | chat | review | #37 | one room per round (`vault:<roundAddress>`), made by the `chat-vault-rooms` job |
| F5.2.06 | Real-Time Community Chat / Vault-Specific Chat | Players discuss predictions before lock | W3 | chat | review | #37 | open until lock; dock on the vault page |
| F5.2.07 | Real-Time Community Chat / Vault-Specific Chat | Players share opinions | W3 | chat | review | #37 | dock on the vault page |
| F5.2.08 | Real-Time Community Chat / Vault-Specific Chat | Players react to incoming results | W3 | chat | review | #37 | read-only at lock, open 10 min after settle or void |
| F5.2.09 | Real-Time Community Chat / Vault-Specific Chat | Chat closes or transitions after settlement according to the room rules | W3 | chat | review | #37 | cleared and closed after the cooldown (`vault.ts`) |
| F5.2.10 | Real-Time Community Chat / Asset-Specific Chat | SOL discussion room | W3 | chat | review | #37 | asset:SOL room |
| F5.2.11 | Real-Time Community Chat / Asset-Specific Chat | BTC discussion room | W3 | chat | review | #37 | asset:BTC room |
| F5.2.12 | Real-Time Community Chat / Asset-Specific Chat | Additional supported asset rooms | W3 | chat | review | #37 | `ASSET_ROOMS` list; adding an asset is one entry |
| F5.2.13 | Real-Time Community Chat / Tournament Chat | Tournament-specific discussions | W3 | chat | review | #37 | tournament rooms work (policy via moderation scope); room creation comes with tournaments |
| F5.2.14 | Real-Time Community Chat / Tournament Chat | Player interaction | W3 | chat | review | #37 | same room code as the rest |
| F5.2.15 | Real-Time Community Chat / Tournament Chat | Live spectator conversations | W3 | chat | review | #37 | spectators read signed out |
| F5.2.16 | Real-Time Community Chat / Tournament Chat | Tournament announcements | W3 | chat | review | #37 | announce route works for any room kind with a staff check |
| F5.2.17 | Real-Time Community Chat / Private Messaging | Direct messages | W3 | chat | review | #37 | DM rooms with opaque ids (`dm:<24 hex>`, pair in D1), /messages; flag `chat_dms`; hidden wallets never leave the server |
| F5.2.18 | Real-Time Community Chat / Private Messaging | Private conversations | W3 | chat | review | #37 | members-only history, never indexed |
| F5.2.19 | Real-Time Community Chat / Private Messaging | Message requests | W3 | chat | review | #37 | request: one 300-char message, accept or silent decline; /messages/requests. The #40 follow-up retries a failed first send on the same attempt |
| F5.2.20 | Real-Time Community Chat / Private Messaging | Message notifications | W3 | chat | review | #37 | `dm_request` and `dm` notifications carry no text |
| F5.2.21 | Real-Time Community Chat / Private Messaging | Blocking and reporting | W3 | chat | review | #37 | block removes the room, wipes it and closes sockets; moderation's `canReport` (participant of the room holding the message) and `roleOf` are on the dm and group policies; report is a shim until moderation's `ReportButton` (PR #31) |
| F5.2.22 | Real-Time Community Chat / Private Messaging | Privacy settings | W3 | chat | review | #37 | recipient's `dm` privacy and read-receipt setting decide |
| F5.2.23 | Real-Time Community Chat / Group Chat | Create private groups | W3 | chat | review | #37 | POST /chat/groups, 5 owned per player; flag `chat_groups` |
| F5.2.24 | Real-Time Community Chat / Group Chat | Invite players | W3 | chat | review | #37 | invite by wallet or handle, 20 a day |
| F5.2.25 | Real-Time Community Chat / Group Chat | Group membership management | W3 | chat | review | #37 | members sheet: remove, roles, transfer, leave |
| F5.2.26 | Real-Time Community Chat / Group Chat | Group messages | W3 | chat | review | #37 | /groups/:id room view |
| F5.2.27 | Real-Time Community Chat / Group Chat | Group announcements | W3 | chat | review | #37 | group announce route |
| F5.2.28 | Real-Time Community Chat / Group Chat | Group administrators | W3 | chat | review | #37 | owner, admin, member roles |
| F5.2.29 | Real-Time Community Chat / Group Chat | Group moderation | W3 | chat | review | #37 | group scope policy registered with moderation (shim until PR #31 merges) |
| F5.2.30 | Real-Time Community Chat / Group Chat | Group-specific competitions | W3 | chat | review | #37 | partial: group rooms are ready, competitions come with tournaments |
| F5.3.01 | Community Groups | SOL Community | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.3.02 | Community Groups | BTC Community | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.3.03 | Community Groups | Safecrack Beginners | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.3.04 | Community Groups | Technical Analysis Community | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.3.05 | Community Groups | Competitive Prediction Players | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.3.06 | Community Groups | Nigerian Safecrack Community | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.3.07 | Community Groups | DeFi Community | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.3.08 | Community Groups | Solana Ecosystem Community | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.3.09 | Community Groups | Tournament Players | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.3.10 | Community Groups | Creator Communities | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.3.11 | Community Groups | Community name | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.3.12 | Community Groups | Community description | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.3.13 | Community Groups | Community image | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.3.14 | Community Groups | Public or private visibility | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.3.15 | Community Groups | Community membership | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.3.16 | Community Groups | Community administrators | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.3.17 | Community Groups | Moderators | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.3.18 | Community Groups | Community rules | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.3.19 | Community Groups | Community posts | W3 | communities | partial | #35 | Posts tab shows announcements; member posts arrive with discussions (scope policy and stats hooks are ready) |
| F5.3.20 | Community Groups | Community chat | W3 | communities | partial | #35 | Chat room per community is created and announcements are pinned in it; the chat UI tab opens when chat ships |
| F5.3.21 | Community Groups | Community announcements | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.3.22 | Community Groups | Community events | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.3.23 | Community Groups | Community tournaments | W3 | communities | partial | #35 | Tournament event kind is refused until Wave 4 (tournament_id column is ready) |
| F5.3.24 | Community Groups | Community leaderboard | W3 | communities | partial | #35 | Weekly board feeder is built (50 rebuilds a day cap); the rebuild call is a stub until leaderboards merges |
| F5.3.25 | Community Groups | Community statistics | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.3.26 | Community Groups | Member discovery | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.3.27 | Community Groups | Community invitations | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.3.28 | Community Groups | Community reporting | W3 | communities | partial | #35 | Community content adapter registered; reports flow through moderation once it merges |
| F5.3.29 | Community Groups | Community moderation tools | W3 | communities | partial | #35 | Role-based team tools are built; remove, mute and warn come from moderation once it merges |
| F5.4.01 | Community Leaderboards | Global leaderboard | W2 | leaderboards | review | #24 | global boards: day/week/month/all, 7 metrics, Wilson + 20-call minimum, wash-tail flags with appeal, privacy via profile cards, review fixes |
| F5.4.02 | Community Leaderboards | Community leaderboard | W2 | leaderboards | review | #24 | engine done, scope data comes from W3/W4 |
| F5.4.03 | Community Leaderboards | Weekly community rankings | W2 | leaderboards | review | #24 | engine done, scope data comes from W3/W4 |
| F5.4.04 | Community Leaderboards | Monthly community rankings | W2 | leaderboards | review | #24 | engine done, scope data comes from W3/W4 |
| F5.4.05 | Community Leaderboards | Tournament rankings | W2 | leaderboards | review | #24 | engine done, scope data comes from W3/W4 |
| F5.4.06 | Community Leaderboards | Team rankings | W2 | leaderboards | review | #24 | engine done, scope data comes from W3/W4 |
| F5.4.07 | Community Leaderboards | Individual player rankings | W2 | leaderboards | review | #24 | individual rankings: rows link to /u/:handle, my rank pinned, rank chip |
| F5.4.08 | Community Leaderboards | Community participation statistics | W2 | leaderboards | review | #24 | engine done, scope data comes from W3/W4 |
| F5.4.09 | Community Leaderboards | Community accuracy statistics | W2 | leaderboards | review | #24 | engine done, scope data comes from W3/W4 |
| F5.5.01 | Community Challenges | SOL community versus BTC community | W4 | spectator-events | review | #64 |  |
| F5.5.02 | Community Challenges | Community A versus Community B | W4 | spectator-events | review | #64 |  |
| F5.5.03 | Community Challenges | Weekly prediction challenge | W4 | spectator-events | review | #64 |  |
| F5.5.04 | Community Challenges | Five-vault accuracy challenge | W4 | spectator-events | review | #64 |  |
| F5.5.05 | Community Challenges | Community tournament | W4 | spectator-events | partial | #64 | preset listed as coming soon; createCommunityTournament call waits for tournaments |
| F5.5.06 | Community Challenges | New-member participation challenge | W4 | spectator-events | review | #64 |  |
| F5.5.07 | Community Challenges | Challenge creation | W4 | spectator-events | review | #64 |  |
| F5.5.08 | Community Challenges | Challenge invitations | W4 | spectator-events | review | #64 |  |
| F5.5.09 | Community Challenges | Challenge rules | W4 | spectator-events | review | #64 |  |
| F5.5.10 | Community Challenges | Challenge duration | W4 | spectator-events | review | #64 |  |
| F5.5.11 | Community Challenges | Participation tracking | W4 | spectator-events | review | #64 |  |
| F5.5.12 | Community Challenges | Community standings | W4 | spectator-events | review | #64 |  |
| F5.5.13 | Community Challenges | Final results | W4 | spectator-events | review | #64 |  |
| F5.5.14 | Community Challenges | Challenge history | W4 | spectator-events | review | #64 | per-community history done; profile challenges section not wired |
| F5.6.01 | Community Events | Scheduled community tournaments | W3 | communities | partial | #35 | Needs Wave 4 tournaments; kind is reserved and refused for now |
| F5.6.02 | Community Events | Special prediction events | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.6.03 | Community Events | Live discussion events | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.6.04 | Community Events | Community competitions | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.6.05 | Community Events | Sponsored community events | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.6.06 | Community Events | Creator-hosted events | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.6.07 | Community Events | Special vault announcements | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.6.08 | Community Events | Community participation campaigns | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.7.01 | Community Discovery | Discover communities | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.7.02 | Community Discovery | Trending communities | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.7.03 | Community Discovery | Recommended communities | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.7.04 | Community Discovery | Popular communities | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.7.05 | Community Discovery | Communities based on interests | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.7.06 | Community Discovery | Communities based on followed players | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.7.07 | Community Discovery | Search communities | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.7.08 | Community Discovery | Join and leave communities | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| F5.8.01 | Community Moderation | Community administrator roles | W3 | moderation | review | #38 | roles in scope-policy registry + moderators table (PUT /admin/moderation/moderators) |
| F5.8.02 | Community Moderation | Moderator permissions | W3 | moderation | review | #38 | permissionsFor role table, checked server side |
| F5.8.03 | Community Moderation | Message deletion | W3 | moderation | review | #38 | removeContent via "message" adapter; chat registers it |
| F5.8.04 | Community Moderation | Post removal | W3 | moderation | review | #38 | removeContent via "post" adapter, tombstone, 10-minute undo |
| F5.8.05 | Community Moderation | User warnings | W3 | moderation | review | #38 | warn sanction + notice via notify() |
| F5.8.06 | Community Moderation | Temporary mutes | W3 | moderation | review | #38 | mute 15m/1h/24h/7d, enforced in canPostIn |
| F5.8.07 | Community Moderation | User bans | W3 | moderation | review | #38 | ban with optional end, appealable |
| F5.8.08 | Community Moderation | Reporting | W3 | moderation | review | #38 | POST /reports, dedupe, caps, snapshots, brigading hold, reporter weight |
| F5.8.09 | Community Moderation | Spam detection | W3 | moderation | review | #38 | heuristic scoreText, 87 tests |
| F5.8.10 | Community Moderation | Anti-bot mechanisms | W3 | moderation | review | #38 | new-account limits, repeat-text and cross-room checks, mass-removal pause |
| F5.8.11 | Community Moderation | Community moderation logs | W3 | moderation | review | #38 | append-only mod_log, GET /admin/moderation/log, /mod log tab |
| F5.8.12 | Community Moderation | Appeals and moderation review | W3 | moderation | review | #38 | appeals, second moderator rule, reversal restores content |
| F5.8.13 | Community Moderation | Automated content moderation | W3 | moderation | review | #38 | classifier hook (heuristic now, Wave 5 AI can only raise to hold, daily budget) |
| F5.9.01 | Community Notifications | New community posts | W3 | notifications | review | #33 | needs discussions to call notify() (kinds `community_post`, `comment`) |
| F5.9.02 | Community Notifications | New comments | W3 | notifications | review | #33 | needs discussions to call notify() |
| F5.9.03 | Community Notifications | Replies | W3 | notifications | review | #33 | needs discussions to call notify() (kind `reply`) |
| F5.9.04 | Community Notifications | Direct messages | W3 | notifications | review | #33 | needs chat to call notify() (kind `dm`) |
| F5.9.05 | Community Notifications | Group invitations | W3 | notifications | review | #33 | kind `group_invite`; the caller is chat |
| F5.9.06 | Community Notifications | Community announcements | W3 | notifications | review | #33 | kind `community_announcement`; the caller is communities |
| F5.9.07 | Community Notifications | Tournament invitations | W3 | notifications | review | #33 | kind `tournament_invite`; the caller is tournaments (Wave 4) |
| F5.9.08 | Community Notifications | Friend activity | W3 | notifications | review | #33 | 
| F5.9.09 | Community Notifications | Followed player activity | W3 | notifications | review | #33 | 
| F5.9.10 | Community Notifications | Challenge invitations | W3 | notifications | review | #33 | kind `challenge_invite`; the caller is Wave 4 |
| F5.10.01 | Social Sharing | Share prediction tickets | W2 | sharing-growth | review | [#23](https://github.com/themrbads/safecrack/pull/23) | ticket card + OG tags, share sheet on the receipt (flag `sharing`) |
| F5.10.02 | Social Sharing | Share winning tickets | W2 | sharing-growth | review | [#23](https://github.com/themrbads/safecrack/pull/23) | win card (ticket card with result), `/play/vault/N?t=` |
| F5.10.03 | Social Sharing | Share vault results | W2 | sharing-growth | review | [#23](https://github.com/themrbads/safecrack/pull/23) | vault card + tags on `/play/vault/N`, Share this vault |
| F5.10.04 | Social Sharing | Share player profiles | W2 | sharing-growth | review | [#23](https://github.com/themrbads/safecrack/pull/23) | profile card on `/play/u/:handle`; hides private profiles and hidden wallets; reads `profiles` when profiles ships |
| F5.10.05 | Social Sharing | Share tournament standings | W2 | sharing-growth | review | [#23](https://github.com/themrbads/safecrack/pull/23) | card kind and tags ready with sample data; wired when the tournaments workstream ships its tables |
| F5.10.06 | Social Sharing | Share achievements | W2 | sharing-growth | review | [#23](https://github.com/themrbads/safecrack/pull/23) | achievement card `/play/u/:handle/:id`; wired to real badges when progression ships |
| F5.10.07 | Social Sharing | Share community competitions | W2 | sharing-growth | review | [#23](https://github.com/themrbads/safecrack/pull/23) | card kind and tags ready with sample data; wired when the communities workstream ships |
| F5.10.08 | Social Sharing | Generate branded social cards | W2 | sharing-growth | review | [#23](https://github.com/themrbads/safecrack/pull/23) | own rasterizer + PNG, rendered once into D1, capped, static fallback (ADR 0007) |
| F5.10.09 | Social Sharing | Open Graph metadata | W2 | sharing-growth | review | [#23](https://github.com/themrbads/safecrack/pull/23) | HTMLRewriter tags on `/play/*` share paths, escaped |
| F5.10.10 | Social Sharing | Deep links | W2 | sharing-growth | review | [#23](https://github.com/themrbads/safecrack/pull/23) | `sharePath()` in shared; `/play/vault`, `/u`, `/t`, `/c`, `/r`; Blinks `actions.json` |
| F5.10.11 | Social Sharing | X sharing | W2 | sharing-growth | review | [#23](https://github.com/themrbads/safecrack/pull/23) | X intent from the share sheet |
| F5.10.12 | Social Sharing | Telegram sharing | W2 | sharing-growth | review | [#23](https://github.com/themrbads/safecrack/pull/23) | Telegram share URL from the share sheet |
| F5.10.13 | Social Sharing | Discord sharing | W2 | sharing-growth | review | [#23](https://github.com/themrbads/safecrack/pull/23) | copy text + link for Discord (no Discord intent exists); bot is Wave 6 |
| F6.1.01 | Crowd Sentiment | YES/NO distribution | W2 | insights | review | #22 | split per call: `/api/v1/rounds/:id` crowd, `/insights` open vault |
| F6.1.02 | Crowd Sentiment | Percentage of participants selecting each option | W2 | insights | review | #22 | yes/no % per call; hidden under 3 tickets in the app |
| F6.1.03 | Crowd Sentiment | Crowd sentiment over time | W2 | insights | review | #22 | 2-minute buckets before lock, curve on `/vault/:roundId` |
| F6.1.04 | Crowd Sentiment | Sentiment changes before lock | W2 | insights | review | #22 | shift: late (last 15 min) vs early yes share |
| F6.1.05 | Crowd Sentiment | Historical crowd consensus | W2 | insights | review | #22 | consensus = 70%+; record in `/api/v1/insights/crowd` |
| F6.1.06 | Crowd Sentiment | Majority versus minority positioning | W2 | insights | review | #22 | majority vs minority, ties counted apart |
| F6.1.07 | Crowd Sentiment | Crowd prediction accuracy | W2 | insights | review | #22 | majority right per call, per day sparkline, crowd ticket hits |
| F6.1.08 | Crowd Sentiment | Crowd performance by asset | W2 | insights | review | #22 | SOL, BTC, SOL vs BTC (`legAsset`) |
| F6.1.09 | Crowd Sentiment | Crowd performance by vault type | W2 | insights | review | #22 | by mode via `modeForPool` (all classic until the registry lands) |
| F6.2.01 | Player Prediction Intelligence | Personal prediction dashboard | W2 | profiles-stats | review | #21 | `/me/stats` |
| F6.2.02 | Player Prediction Intelligence | Prediction accuracy over time | W2 | profiles-stats | review | #21 | Rollup, stats route and `/me/stats` |
| F6.2.03 | Player Prediction Intelligence | SOL versus BTC performance | W2 | profiles-stats | review | #21 | Rollup, stats route and `/me/stats` |
| F6.2.04 | Player Prediction Intelligence | YES versus NO tendencies | W2 | profiles-stats | review | #21 | Rollup, stats route and `/me/stats` |
| F6.2.05 | Player Prediction Intelligence | Performance by market condition | W2 | profiles-stats | review | #21 | Rollup, stats route and `/me/stats` |
| F6.2.06 | Player Prediction Intelligence | Performance by time period | W2 | profiles-stats | review | #21 | Rollup, stats route and `/me/stats` |
| F6.2.07 | Player Prediction Intelligence | Historical performance charts | W2 | profiles-stats | review | #21 | Rollup, stats route and `/me/stats` |
| F6.2.08 | Player Prediction Intelligence | Consistency analysis | W2 | profiles-stats | review | #21 | Rollup, stats route and `/me/stats` |
| F6.2.09 | Player Prediction Intelligence | Personal strengths | W2 | profiles-stats | review | #21 | Plain rules, after 10 calls in a group |
| F6.2.10 | Player Prediction Intelligence | Areas for improvement | W2 | profiles-stats | review | #21 | Plain rules, after 10 calls in a group |
| F6.3.01 | Prediction Comparison | Compare personal predictions against the crowd | W2 | insights | review | #22 | `/api/v1/insights/compare?wallet=me` (session) or a public wallet |
| F6.3.02 | Prediction Comparison | Compare personal predictions against followed players | W2 | insights | review | #22 | coming soon: `against=scope` answers comingSoon until social-graph follows are wired |
| F6.3.03 | Prediction Comparison | Compare community predictions | W2 | insights | review | #22 | coming soon: needs communities |
| F6.3.04 | Prediction Comparison | Compare tournament participants | W2 | insights | review | #22 | coming soon: needs tournaments |
| F6.3.05 | Prediction Comparison | Track consensus accuracy | W2 | insights | review | #22 | consensus calls and how often they were right |
| F6.3.06 | Prediction Comparison | Analyze majority and minority outcomes | W2 | insights | review | #22 | with vs against the majority, per player and overall |
| F6.4.01 | Historical Data Explorer | Historical vaults | W2 | insights | review | #22 | `GET /api/v1/rounds` with filters and cursor |
| F6.4.02 | Historical Data Explorer | Historical prediction questions | W2 | insights | review | #22 | questions from pool leg config on `/rounds/:id` |
| F6.4.03 | Historical Data Explorer | Historical crowd distributions | W2 | insights | review | #22 | final split + curve per vault; crowd export |
| F6.4.04 | Historical Data Explorer | Historical price movements | W2 | insights | review | #22 | start/end price and move per feed; prices export |
| F6.4.05 | Historical Data Explorer | Historical outcomes | W2 | insights | review | #22 | result pattern, winners, pot; outcome filter `Y?N??` |
| F6.4.06 | Historical Data Explorer | Player performance history | W2 | insights | review | #22 | lives in profiles-stats; insights shows your ticket per vault and links, no copy |
| F6.4.07 | Historical Data Explorer | Searchable historical rounds | W2 | insights | review | #22 | filters: dates, asset, keyword, outcome, crowd wrong, market |
| F6.4.08 | Historical Data Explorer | Exportable historical datasets | W2 | insights | review | #22 | CSV/JSON exports, 5,000 rows, cursor, CC0, ADR 0008 |
| F7.2.01 | Ai Market Analyst | Market summaries | W5 | ai-market-community | review | #66 | market_summaries: one row per asset per vault, template first, AI replaces it (`aimarket/`) |
| F7.2.02 | Ai Market Analyst | SOL market summaries | W5 | ai-market-community | review | #66 | SOL brief from `market_facts` |
| F7.2.03 | Ai Market Analyst | BTC market summaries | W5 | ai-market-community | review | #66 | BTC brief from `market_facts` |
| F7.2.04 | Ai Market Analyst | Historical price comparisons | W5 | ai-market-community | review | #66 | 7 and 30 day history from CoinGecko daily closes in `market_history` |
| F7.2.05 | Ai Market Analyst | Market volatility explanations | W5 | ai-market-community | review | #66 | volatility label from realised volatility (RMS of 15 min returns), never from the model |
| F7.2.06 | Ai Market Analyst | Relevant market information | W5 | ai-market-community | review | #66 | facts: price, 15m/1h/24h/7d change, range, vault result, crowd |
| F7.2.07 | Ai Market Analyst | Data-based market summaries | W5 | ai-market-community | review | #66 | validator rejects any number not in the facts; fixed disclaimer line |
| F7.2.08 | Ai Market Analyst | Historical market context | W5 | ai-market-community | review | #66 | best and worst day of the last 30 in the facts |
| F7.4.01 | Ai Community Features | Community discussion summaries | W5 | ai-market-community | review | #66 | daily digest per public community (`aicommunity/digest.ts`), flag `FEATURE_AI_COMMUNITY` |
| F7.4.02 | Ai Community Features | Tournament summaries | W5 | ai-market-community | partial | #66 | shared types and `ai_digests.kind = tournament` are ready; the close hook waits for the tournaments tables to merge (not built yet) |
| F7.4.03 | Ai Community Features | Trending topic identification | W5 | ai-market-community | review | #66 | top terms counted in code (`topic_trends`), model names the top 3 when budget allows |
| F7.4.04 | Ai Community Features | Community activity summaries | W5 | ai-market-community | review | #66 | digest carries new members, events and announcements counts |
| F7.4.05 | Ai Community Features | Moderation assistance | W5 | ai-market-community | review | #66 | classifier raises to hold only, never block; moderator row with why-held and right/wrong marks (`ai_feedback`); `MODERATION_CLASSIFIER=ai` |
| F7.4.06 | Ai Community Features | Spam detection | W5 | ai-market-community | review | #66 | heuristic signals first, model only in the grey band or for new accounts, 150 calls a day |
| F7.4.07 | Ai Community Features | Search across community discussions | W5 | ai-market-community | review | #66 | Vectorize `safecrack-posts` (needs HUMAN-NEEDED H-AIMC); keyword fallback until then; 20 searches a day per player |
| F7.5.01 | Ai Engineering Concepts | Large language models | W5 | analytics-data | review |  | ADR 0037; docs/research/ notes; docs/analytics/ |
| F7.5.02 | Ai Engineering Concepts | Prompt engineering | W5 | analytics-data | review |  | ADR 0037; docs/research/ notes; docs/analytics/ |
| F7.5.03 | Ai Engineering Concepts | Structured outputs | W5 | analytics-data | review |  | ADR 0037; docs/research/ notes; docs/analytics/ |
| F7.5.04 | Ai Engineering Concepts | Function calling | W5 | analytics-data | review |  | ADR 0037; docs/research/ notes; docs/analytics/ |
| F7.5.05 | Ai Engineering Concepts | Tool calling | W5 | analytics-data | review |  | ADR 0037; docs/research/ notes; docs/analytics/ |
| F7.5.06 | Ai Engineering Concepts | Embeddings | W5 | analytics-data | review |  | ADR 0037; docs/research/ notes; docs/analytics/ |
| F7.5.07 | Ai Engineering Concepts | Vector databases | W5 | analytics-data | review |  | ADR 0037; docs/research/ notes; docs/analytics/ |
| F7.5.08 | Ai Engineering Concepts | Retrieval-Augmented Generation | W5 | analytics-data | review |  | ADR 0037; docs/research/ notes; docs/analytics/ |
| F7.5.09 | Ai Engineering Concepts | AI evaluation | W5 | analytics-data | review |  | eval harness scripts/ai-eval.mjs built and tested; first run is a dry run (assistant not on main), see docs/analytics/ai-eval-results.md |
| F7.5.10 | Ai Engineering Concepts | Hallucination prevention | W5 | analytics-data | review |  | grounded-number check in the harness and the validator toggle on /assistant/how-it-works |
| F7.5.11 | Ai Engineering Concepts | Model inference | W5 | analytics-data | review |  | ADR 0037; docs/research/ notes; docs/analytics/ |
| F7.5.12 | Ai Engineering Concepts | AI security | W5 | analytics-data | review |  | ADR 0037; docs/research/ notes; docs/analytics/ |
| F7.5.13 | Ai Engineering Concepts | Data privacy | W5 | analytics-data | review |  | ADR 0037; docs/research/ notes; docs/analytics/ |
| F7.1.01 | Ai Player Assistant | Explain player statistics | W5 | ai-assistant | review | #48 | gateway, tools, guard, FAQ, /assistant routes, 58-case replay eval, /assistant page; all behind FEATURE_AI and ai_assistant (off). Live neuron measurement needs H-AI |
| F7.1.02 | Ai Player Assistant | Summarize prediction history | W5 | ai-assistant | review | #48 | gateway, tools, guard, FAQ, /assistant routes, 58-case replay eval, /assistant page; all behind FEATURE_AI and ai_assistant (off). Live neuron measurement needs H-AI |
| F7.1.03 | Ai Player Assistant | Explain performance trends | W5 | ai-assistant | review | #48 | gateway, tools, guard, FAQ, /assistant routes, 58-case replay eval, /assistant page; all behind FEATURE_AI and ai_assistant (off). Live neuron measurement needs H-AI |
| F7.1.04 | Ai Player Assistant | Answer questions about historical vaults | W5 | ai-assistant | review | #48 | gateway, tools, guard, FAQ, /assistant routes, 58-case replay eval, /assistant page; all behind FEATURE_AI and ai_assistant (off). Live neuron measurement needs H-AI |
| F7.1.05 | Ai Player Assistant | Explain game mechanics | W5 | ai-assistant | review | #48 | gateway, tools, guard, FAQ, /assistant routes, 58-case replay eval, /assistant page; all behind FEATURE_AI and ai_assistant (off). Live neuron measurement needs H-AI |
| F7.1.06 | Ai Player Assistant | Assist with onboarding | W5 | ai-assistant | review | #48 | gateway, tools, guard, FAQ, /assistant routes, 58-case replay eval, /assistant page; all behind FEATURE_AI and ai_assistant (off). Live neuron measurement needs H-AI |
| F7.1.07 | Ai Player Assistant | Summarize community discussions | W5 | ai-assistant | todo | #48 | not done here: the assistant tool only returns "not available"; the summaries belong to ai-market-community |
| F7.3.01 | Ai Player Intelligence | How accurate have my SOL predictions been? | W5 | ai-assistant | review | #48 | gateway, tools, guard, FAQ, /assistant routes, 58-case replay eval, /assistant page; all behind FEATURE_AI and ai_assistant (off). Live neuron measurement needs H-AI |
| F7.3.02 | Ai Player Intelligence | What is my longest winning streak? | W5 | ai-assistant | review | #48 | gateway, tools, guard, FAQ, /assistant routes, 58-case replay eval, /assistant page; all behind FEATURE_AI and ai_assistant (off). Live neuron measurement needs H-AI |
| F7.3.03 | Ai Player Intelligence | How has my performance changed this month? | W5 | ai-assistant | review | #48 | gateway, tools, guard, FAQ, /assistant routes, 58-case replay eval, /assistant page; all behind FEATURE_AI and ai_assistant (off). Live neuron measurement needs H-AI |
| F7.3.04 | Ai Player Intelligence | How often do I disagree with the crowd? | W5 | ai-assistant | review | #48 | gateway, tools, guard, FAQ, /assistant routes, 58-case replay eval, /assistant page; all behind FEATURE_AI and ai_assistant (off). Live neuron measurement needs H-AI |
| F7.3.05 | Ai Player Intelligence | What are my strongest prediction categories? | W5 | ai-assistant | review | #48 | gateway, tools, guard, FAQ, /assistant routes, 58-case replay eval, /assistant page; all behind FEATURE_AI and ai_assistant (off). Live neuron measurement needs H-AI |
| F8.1.01 | Wallet Integrations | Phantom | W1 | app-foundation | review | #12 | Wallet Standard; behind `wallet-connect` flag; Lighthouse checks allowed |
| F8.1.02 | Wallet Integrations | Solflare | W1 | app-foundation | review | #12 | Wallet Standard; behind `wallet-connect` flag |
| F8.1.03 | Wallet Integrations | Wallet Standard | W1 | app-foundation | review | #12 | `lib/wallets/standard.ts`; docs/research/wallet-standard.md |
| F8.1.04 | Wallet Integrations | Solana Wallet Adapter | W1 | app-foundation | review | #12 | covered by the Wallet Standard (the old per-wallet adapters are deprecated); see research note |
| F8.1.05 | Wallet Integrations | Multiple wallet support | W1 | app-foundation | review | #12 | any registered Standard wallet + the burner; switch on the You tab |
| F8.1.06 | Wallet Integrations | Wallet authentication | W1 | app-foundation | review | #12 | SIWS against /api/v1/auth (`lib/auth.ts`), behind `sign-in` flag |
| F8.1.07 | Wallet Integrations | Wallet ownership verification | W1 | app-foundation | review | #12 | server verifies the SIWS signature; burner link verified with two ed25519 checks |
| F8.1.08 | Wallet Integrations | Wallet-linked player profiles | W1 | app-foundation | review | #12 | burner ↔ wallet link signed by both, local for now (`wallet-link` flag); server link endpoint later |
| F8.1.09 | Wallet Integrations | Wallet transaction history | W1 | app-foundation | review | #12 | "View on explorer" link for the wallet in use |
| F8.1.10 | Wallet Integrations | Optional embedded wallets | W1 | app-foundation | review | #12 | the burner is the embedded wallet (default) |
| F8.1.11 | Wallet Integrations | Wallet session management | W1 | app-foundation | review | #12 | silent reconnect of the last wallet; HttpOnly session via /me and logout |
| F8.2.01 | Solana Payment Infrastructure | SOL transaction handling | W1 | platform-core | review | #11 | relayer (platform hot key) pays fees and ticket rent; ADR 0002 |
| F8.2.02 | Solana Payment Infrastructure | SPL token support | W1 | platform-core | review | #11 | faucet sends play-USDC with transferChecked, never mints |
| F8.2.03 | Solana Payment Infrastructure | USDC integration | W1 | platform-core | review | #11 | play-USDC faucet and balance in /state `me.usdc` |
| F8.2.04 | Solana Payment Infrastructure | Associated token accounts | W1 | platform-core | review | #11 | faucet creates the player's ATA idempotently; /state derives it from mint+owner |
| F8.2.05 | Solana Payment Infrastructure | Token account validation | W1 | platform-core | review | #11 | ATAs derived server-side, not taken from the client; balance check before faucet |
| F8.2.06 | Solana Payment Infrastructure | Transaction simulation | W1 | platform-core | review | #11 | preflight simulation on send; program errors passed through as readable messages |
| F8.2.07 | Solana Payment Infrastructure | Transaction signing | W1 | platform-core | review | #11 | server co-signs only after checkRelayTx and verifying every signature |
| F8.2.08 | Solana Payment Infrastructure | Transaction confirmation | W1 | platform-core | review | #11 | confirmSignature polls to confirmed (20 s) |
| F8.2.09 | Solana Payment Infrastructure | Transaction status monitoring | W1 | platform-core | partial | #11 | confirmation polling only; history and status views come from the indexer |
| F8.2.10 | Solana Payment Infrastructure | Failed transaction handling | W1 | platform-core | review | #11 | simulation and program errors returned in the shared error shape; tests cover RPC down |
| F8.2.11 | Solana Payment Infrastructure | Priority fees | W1 | platform-core | review | #11 | 20k µlamports on our txs; relayed priority fee capped at 200k |
| F8.2.12 | Solana Payment Infrastructure | Compute budget | W1 | platform-core | review | #11 | SetComputeUnitLimit ≤ 400k enforced by the relayer |
| F8.2.13 | Solana Payment Infrastructure | Transaction history | W1 | platform-core | todo |  | indexer workstream's ticket history API |
| F8.3.01 | Oracle Integrations | Pyth Network | W6 | solana-extras | review | #56 | Pyth accounts read by oracleJob (D1). [ADR 0034](../adr/0034-solana-extras.md); behind FEATURE_ORACLE_PANEL |
| F8.3.02 | Oracle Integrations | Switchboard | W6 | solana-extras | partial |  | Researched, not built: Crossbar is dev-only rate limited and unreachable from here. [ADR 0034](../adr/0034-solana-extras.md) D2 |
| F8.3.03 | Oracle Integrations | SOL/USD price feeds | W6 | solana-extras | review | #56 | SOL/USD in /api/v1/oracle/status |
| F8.3.04 | Oracle Integrations | BTC/USD price feeds | W6 | solana-extras | review | #56 | BTC/USD in /api/v1/oracle/status |
| F8.3.05 | Oracle Integrations | Price confidence intervals | W6 | solana-extras | review | #56 | confidence in bps and too-wide flag in /oracle/status |
| F8.3.06 | Oracle Integrations | Price timestamps | W6 | solana-extras | review | #56 | publishTime and ageSecs in /oracle/status |
| F8.3.07 | Oracle Integrations | Price freshness checks | W6 | solana-extras | review | #56 | fresh | stale | missing verdict using the program's 180 s window |
| F8.3.08 | Oracle Integrations | Oracle update monitoring | W6 | solana-extras | review | #56 | oracle_health row per feed, gaps logged and gapSince shown |
| F8.3.09 | Oracle Integrations | Historical price information | W6 | solana-extras | review | #56 | GET /api/v1/oracle/history from price_snapshots (7 days, 200 points) |
| F8.3.10 | Oracle Integrations | Price settlement verification | W6 | solana-extras | partial | #56 | Blocked: public-api's verify route is not on main yet. `oracleStatus` and `price_snapshots` already hold what the oracle block needs (price, confidence, publish time, age); wiring is one call once the route exists |
| F8.4.01 | Blockchain Infrastructure | Helius | W1 | indexer | review | #13 | Helius free: RPC_URL secret + rawDevnet webhook (setup is H5). ADR 0003 |
| F8.4.02 | Blockchain Infrastructure | QuickNode | W1 | indexer | partial | #13 | Not used: ADR 0001 picked Helius free; the Rpc interface takes any URL |
| F8.4.03 | Blockchain Infrastructure | Solana RPC | W1 | indexer | review | #13 | rpc.ts: getSignaturesForAddress, getTransaction, getMultipleAccounts, 429 backoff |
| F8.4.04 | Blockchain Infrastructure | WebSocket subscriptions | W1 | indexer | review | #13 | Webhook + 1-min poll instead of logsSubscribe (Workers can't hold sockets); see research note |
| F8.4.05 | Blockchain Infrastructure | Transaction monitoring | W1 | indexer | review | #13 | Forward poll + webhook; reconcile every 10 min logs drift; /indexer/status per source |
| F8.4.06 | Blockchain Infrastructure | Transaction indexing | W1 | indexer | review | #13 | D1 read model (migration 0003); live devnet rebuild matched chain: 247 txs, 34 rounds, 35 tickets |
| F8.4.07 | Blockchain Infrastructure | Blockchain event processing | W1 | indexer | review | #13 | IDL-driven decoder + order-free apply; events → safecrack-events queue + VaultRoom |
| F8.4.08 | Blockchain Infrastructure | Historical transaction retrieval | W1 | indexer | review | #13 | Cursor backfill in the cron + scripts/reindex.mjs (full rebuild + verify) |
| F8.4.09 | Blockchain Infrastructure | Webhook integrations | W1 | indexer | review | #13 | POST /api/v1/internal/helius, constant-time secret check, dedupe by signature |
| F8.5.01 | Additional Ecosystem Opportunities | Solana Pay | W6 | solana-extras | partial | #56 | QR code on /connect opens the vault (hand-written encoder, no network). Ticket purchase by wallet scan needs the sharing-growth Actions endpoint. FEATURE_SOLANA_PAY. [ADR 0034](../adr/0034-solana-extras.md) D3 |
| F8.5.02 | Additional Ecosystem Opportunities | Token-2022 fundamentals | W6 | solana-extras | review | #56 | Non-transferable Token-2022 mint, metadata in the mint. Backend done, devnet smoke pending ([HUMAN-NEEDED](HUMAN-NEEDED.md)). [ADR 0034](../adr/0034-solana-extras.md) D4; FEATURE_CREDENTIALS |
| F8.5.03 | Additional Ecosystem Opportunities | NFT achievement credentials | W6 | solana-extras | review | #56 | Claim needs the player's signed message; hidden wallets must confirm the public link. Gallery UI next. FEATURE_CREDENTIALS |
| F8.5.04 | Additional Ecosystem Opportunities | On-chain identity | W6 | solana-extras | partial | #56 | Researched, not built: no free resolver without a key or card was confirmed. [ADR 0034](../adr/0034-solana-extras.md) D5 |
| F8.5.05 | Additional Ecosystem Opportunities | Digital collectibles | W6 | solana-extras | review | #56 | Season badges use the same claim flow (`id@season`); gallery at /play/me/credentials. FEATURE_CREDENTIALS |
| F8.5.06 | Additional Ecosystem Opportunities | Ecosystem quests | W6 | solana-extras | partial | #56 | A mint writes one `ecosystem.credential.claimed` progression event (deterministic id, verified by the chain mint). The quest definition that counts it belongs to progression. Wallet-connect and partner-vault quests need chain evidence, so not built |
| F8.5.07 | Additional Ecosystem Opportunities | DeFi partnerships | W6 | solana-extras | review | #56 | DeFi partner one-pager drafted in docs/partnerships/partners-one-pager.md. Outreach is Heris's |
| F8.5.08 | Additional Ecosystem Opportunities | Wallet partnerships | W6 | solana-extras | review | #56 | Wallet partner one-pager drafted in docs/partnerships/partners-one-pager.md. Outreach is Heris's |
| F8.5.09 | Additional Ecosystem Opportunities | Solana mobile experiences | W6 | solana-extras | partial | #56 | MWA check not run: it needs a package download and an Android device. Steps are in docs/research/dialect-and-wallet-reach.md and HUMAN-NEEDED |
| F8.5.10 | Additional Ecosystem Opportunities | Third-party application integrations | W6 | solana-extras | review | #56 | Covered by the public API and widget once they ship; linked from docs/partnerships/partners-one-pager.md |
| F8.6.01 | Partner-Sponsored Vaults | DeFi protocols | W6 | partners | review | #65 | apply form with `kind` defi; admin approves (`/partners/apply`, `/partners/admin`) |
| F8.6.02 | Partner-Sponsored Vaults | NFT communities | W6 | partners | review | #65 | kind nft |
| F8.6.03 | Partner-Sponsored Vaults | Solana infrastructure providers | W6 | partners | review | #65 | kind infra |
| F8.6.04 | Partner-Sponsored Vaults | Wallet providers | W6 | partners | review | #65 | kind wallet |
| F8.6.05 | Partner-Sponsored Vaults | Token ecosystems | W6 | partners | review | #65 | kind token |
| F8.6.06 | Partner-Sponsored Vaults | Developer communities | W6 | partners | review | #65 | kind dev_community |
| F8.6.07 | Partner-Sponsored Vaults | Solana ecosystem organizations | W6 | partners | review | #65 | kind ecosystem_org |
| F8.6.08 | Partner-Sponsored Vaults | Sponsored vault creation | W6 | partners | review | #65 | campaign request, then admin builds the vault with `scripts/partner-vault.mjs` (canary first); ADR 0030 |
| F8.6.09 | Partner-Sponsored Vaults | Partner branding | W6 | partners | review | #65 | accent, tagline, logo as a theme layer with a contrast fallback; ADR 0031 |
| F8.6.10 | Partner-Sponsored Vaults | Custom descriptions | W6 | partners | review | #65 | description up to 600 chars, escaped everywhere |
| F8.6.11 | Partner-Sponsored Vaults | Sponsored prize pools | W6 | partners | review | #65 | partner wallet calls `fund_pot`; `PotFunded` from team wallets is the proof with explorer link; Worker never moves money |
| F8.6.12 | Partner-Sponsored Vaults | Partner announcements | W6 | partners | review | #65 | 1 a day, content check, admin approval, then `notify()` to followers only (`partner_announcement`) |
| F8.6.13 | Partner-Sponsored Vaults | Campaign tracking | W6 | partners | review | #65 | `partner_campaigns` and `partner_campaign_daily`, `partnersJob` rollup at minute % 10 |
| F8.6.14 | Partner-Sponsored Vaults | Partner analytics | W6 | partners | review | #65 | counts only, cells under 5 players hidden; ADR 0032 |
| F8.6.15 | Partner-Sponsored Vaults | Co-branded competitions | W6 | partners | partial | #65 | partial: the co-branded campaign cards ship on `/p/:slug`; competition standings (`/p/:slug/c/:id`) wait for `tournaments` |
| F8.6.16 | Partner-Sponsored Vaults | Partner dashboards | W6 | partners | review | #65 | `/partners/:slug` dashboard: campaigns, analytics, announcements, rewards, settings |
| F9.1.01 | Public Safecrack Api | Retrieve active vaults | W6 | public-api | todo |  |  |
| F9.1.02 | Public Safecrack Api | Retrieve upcoming vaults | W6 | public-api | todo |  |  |
| F9.1.03 | Public Safecrack Api | Retrieve historical vaults | W6 | public-api | todo |  |  |
| F9.1.04 | Public Safecrack Api | Retrieve vault results | W6 | public-api | todo |  |  |
| F9.1.05 | Public Safecrack Api | Retrieve crowd sentiment | W6 | public-api | todo |  |  |
| F9.1.06 | Public Safecrack Api | Retrieve player profiles | W6 | public-api | review | #52 | GET /public/profiles/:handle: handle lookup only, getProfileCards (anonymous viewer), private profile is 404 |
| F9.1.07 | Public Safecrack Api | Retrieve player statistics | W6 | public-api | review | #52 | GET /public/profiles/:handle/stats: null stats when the wallet is hidden |
| F9.1.08 | Public Safecrack Api | Retrieve leaderboards | W6 | public-api | review | #52 | GET /public/leaderboards/:board: global and public community boards, hide_from_boards players left out, cursor |
| F9.1.09 | Public Safecrack Api | Retrieve tournament information | W6 | public-api | review | #52 | GET /public/tournaments, /tournaments/:id: route, schemas and sandbox data done; live rows wired when tournaments (#51) ships |
| F9.1.10 | Public Safecrack Api | Retrieve community information | W6 | public-api | review | #52 | GET /public/communities, /communities/:slug: public communities only, owner through getProfileCards |
| F9.1.11 | Public Safecrack Api | Verify settlement results | W6 | public-api | review | #52 | GET /public/rounds/:roundId/verify: prices, picks per pattern, program numbers and recompute() from packages/shared |
| F9.1.12 | Public Safecrack Api | Access historical datasets | W6 | public-api | review | #52 | GET /public/datasets, /datasets/:name.csv or .jsonl: reuses insights exports, 30 days and 2,000 rows a request, cursor in x-next-cursor |
| F9.2.01 | Safecrack Sdk | Fetch vault information | W6 | sdk-webhooks | partial | #62 | client built, data routes not merged yet. `vaults.list/all/get` in packages/sdk; answers once public-api serves `/vaults` (#public-api) |
| F9.2.02 | Safecrack Sdk | Retrieve player statistics | W6 | sdk-webhooks | partial | #62 | client built, data routes not merged yet. `profiles.get/stats`; hidden wallet gives `stats: null` |
| F9.2.03 | Safecrack Sdk | Subscribe to vault events | W6 | sdk-webhooks | review | #62 | `events.poll` (cursor, ETag, backoff), `GET /public/events`, and webhooks with `verifyWebhook` |
| F9.2.04 | Safecrack Sdk | Retrieve crowd sentiment | W6 | sdk-webhooks | partial | #62 | client built, data routes not merged yet. `vaults.crowd` |
| F9.2.05 | Safecrack Sdk | Retrieve tournament information | W6 | sdk-webhooks | partial | #62 | client built, data routes not merged yet. `tournaments.list/get`; data wired when tournaments ships |
| F9.2.06 | Safecrack Sdk | Access historical results | W6 | sdk-webhooks | partial | #62 | client built, data routes not merged yet. `vaults.all`, `vaults.result`, `datasets.stream` |
| F9.2.07 | Safecrack Sdk | Verify round information | W6 | sdk-webhooks | partial | #62 | client built, data routes not merged yet. `rounds.verify` re-computes winners locally; proof shape in sdk/src/verify.ts, wired when public-api serves `/rounds/:id/verify` |
| F9.2.08 | Safecrack Sdk | Integrate prediction experiences | W6 | sdk-webhooks | review | #62 | `PredictionCard` builds the embed URL and snippet; the widget itself is embed-portal |
| F9.3.01 | Webhook Infrastructure | Vault created | W6 | sdk-webhooks | review | #62 | VaultCreated webhook, flag `FEATURE_WEBHOOKS` (off) |
| F9.3.02 | Webhook Infrastructure | Vault opened | W6 | sdk-webhooks | review | #62 | VaultOpened webhook |
| F9.3.03 | Webhook Infrastructure | Vault locked | W6 | sdk-webhooks | review | #62 | VaultLocked webhook |
| F9.3.04 | Webhook Infrastructure | Ticket submitted | W6 | sdk-webhooks | review | #62 | TicketSubmitted webhook; ticket address withheld for hidden players |
| F9.3.05 | Webhook Infrastructure | Ticket confirmed | W6 | sdk-webhooks | review | #62 | TicketConfirmed webhook |
| F9.3.06 | Webhook Infrastructure | Vault settled | W6 | sdk-webhooks | review | #62 | VaultSettled webhook |
| F9.3.07 | Webhook Infrastructure | Winner identified | W6 | sdk-webhooks | review | #62 | WinnerIdentified webhook; hidden-wallet winner is "Hidden player" |
| F9.3.08 | Webhook Infrastructure | Prize pool updated | W6 | sdk-webhooks | review | #62 | PrizePoolUpdated webhook, coalesced to one per pool per 30 s |
| F9.3.09 | Webhook Infrastructure | Tournament started | W6 | sdk-webhooks | partial | #62 | mapping and fixtures built; wired when tournaments ships |
| F9.3.10 | Webhook Infrastructure | Tournament completed | W6 | sdk-webhooks | partial | #62 | mapping and fixtures built; wired when tournaments ships |
| F9.3.11 | Webhook Infrastructure | Player achievement unlocked | W6 | sdk-webhooks | review | #62 | AchievementUnlocked webhook; a private profile sends none |
| F9.4.01 | Embeddable Vault Widget | Mini vault display | W6 | embed-portal | review | #55 |  |
| F9.4.02 | Embeddable Vault Widget | Live countdown | W6 | embed-portal | review | #55 |  |
| F9.4.03 | Embeddable Vault Widget | Crowd sentiment | W6 | embed-portal | review | #55 |  |
| F9.4.04 | Embeddable Vault Widget | Current pot | W6 | embed-portal | review | #55 |  |
| F9.4.05 | Embeddable Vault Widget | Vault information | W6 | embed-portal | review | #55 |  |
| F9.4.06 | Embeddable Vault Widget | Tournament information | W6 | embed-portal | building |  | Seam in place (`runningTournament`); card shows when tournaments ship |
| F9.4.07 | Embeddable Vault Widget | External application branding | W6 | embed-portal | review | #55 |  |
| F9.4.08 | Embeddable Vault Widget | Configurable themes | W6 | embed-portal | review | #55 |  |
| F9.4.09 | Embeddable Vault Widget | Responsive layout | W6 | embed-portal | review | #55 |  |
| F9.4.10 | Embeddable Vault Widget | Deep links to Safecrack | W6 | embed-portal | review | #55 |  |
| F9.5.01 | Developer Portal | Developer registration | W6 | embed-portal | review | #55 | Sends a Turnstile token (action developer_register, via lib/turnstile) when the build has VITE_TURNSTILE_SITE_KEY; needs public-api (#50) on main to work end to end |
| F9.5.02 | Developer Portal | API key management | W6 | embed-portal | review | #55 | Needs public-api (#50) on main to work end to end |
| F9.5.03 | Developer Portal | API documentation | W6 | embed-portal | review | #55 | Reads the server OpenAPI; shows a not-live state until #50 is on main |
| F9.5.04 | Developer Portal | SDK documentation | W6 | embed-portal | planned |  |  |
| F9.5.05 | Developer Portal | Integration guides | W6 | embed-portal | building |  | Start page only; per-language guides still to write |
| F9.5.06 | Developer Portal | Webhook configuration | W6 | embed-portal | planned |  |  |
| F9.5.07 | Developer Portal | API usage dashboard | W6 | embed-portal | planned |  |  |
| F9.5.08 | Developer Portal | Rate limit information | W6 | embed-portal | review | #55 | Limits page |
| F9.5.09 | Developer Portal | Developer sandbox | W6 | embed-portal | planned |  |  |
| F9.5.10 | Developer Portal | Example applications | W6 | embed-portal | review | #55 | examples/node-vault-watcher, examples/static-embed |
| F9.5.11 | Developer Portal | Integration troubleshooting | W6 | embed-portal | review | #55 | Help page |
| F9.6.01 | White-Label Experiences | Partner-specific vaults | W6 | partners | review | #65 | a sponsored vault is the partner-specific vault (vault-modes theme, partner branding) |
| F9.6.02 | White-Label Experiences | Partner-specific competitions | W6 | partners | partial | #65 | partial: waits for `tournaments`; the partner page and campaign cards are ready for it |
| F9.6.03 | White-Label Experiences | Custom branding | W6 | partners | review | #65 | same as F8.6.09 |
| F9.6.04 | White-Label Experiences | Configurable game experiences | W6 | partners | review | #65 | partner picks from vault-modes themes and call sets, no new rules |
| F9.6.05 | White-Label Experiences | Partner analytics | W6 | partners | review | #65 | same as F8.6.14 |
| F9.6.06 | White-Label Experiences | Partner API permissions | W6 | partners | partial | #65 | partial: scopes are stored and shown (`partner_key_grants`, `scopesForKey`); public-api middleware reads them when it lands |
| F9.6.07 | White-Label Experiences | Reward configuration | W6 | partners | review | #65 | XP and a badge for played and won, events `partner:<campaign>:<wallet>:<kind>`, no money |
| F10.1.01 | Retention Features | Daily challenges | W2 | progression | review | #19 |  |
| F10.1.02 | Retention Features | Weekly challenges | W2 | progression | review | #19 |  |
| F10.1.03 | Retention Features | Streaks | W2 | progression | review | #19 |  |
| F10.1.04 | Retention Features | Player progression | W2 | progression | review | #19 |  |
| F10.1.05 | Retention Features | Achievements | W2 | progression | review | #19 |  |
| F10.1.06 | Retention Features | Personal statistics | W2 | progression | review | #19 | totals and records in /progress; full stats in profiles |
| F10.1.07 | Retention Features | Community participation | W2 | progression | review | #19 | engine done, events from W3/W4 |
| F10.1.08 | Retention Features | Tournament participation | W2 | progression | review | #19 | engine done, events from W3/W4 |
| F10.1.09 | Retention Features | Friend activity | W2 | progression | review | #19 | engine done, events from W3/W4 |
| F10.1.10 | Retention Features | Followed-player activity | W2 | progression | review | #19 | engine done, events from W3/W4 |
| F10.1.11 | Retention Features | Relevant notifications | W2 | progression | review | #19 | engine done, events from W3/W4 |
| F10.1.12 | Retention Features | Seasonal competitions | W2 | progression | review | #19 |  |
| F10.2.01 | Referral System | Referral links | W2 | sharing-growth | review | [#23](https://github.com/themrbads/safecrack/pull/23) | `/play/r/:code`, cookie + localStorage 30 days, first touch |
| F10.2.02 | Referral System | Referral codes | W2 | sharing-growth | review | [#23](https://github.com/themrbads/safecrack/pull/23) | 8-char codes, one per wallet per campaign |
| F10.2.03 | Referral System | Invitation tracking | W2 | sharing-growth | review | [#23](https://github.com/themrbads/safecrack/pull/23) | `/me/invites`: pending, played, didn't count (totals only; reasons stay private) |
| F10.2.04 | Referral System | Referral attribution | W2 | sharing-growth | review | [#23](https://github.com/themrbads/safecrack/pull/23) | once at first sign-in, never overwritten; qualifies on an indexed ticket |
| F10.2.05 | Referral System | Referral analytics | W2 | sharing-growth | review | [#23](https://github.com/themrbads/safecrack/pull/23) | `/referrals/me` counts + `share_clicked` in PostHog |
| F10.2.06 | Referral System | Referral campaigns | W2 | sharing-growth | review | [#23](https://github.com/themrbads/safecrack/pull/23) | campaign table, caps and dates; `scripts/referral-campaign.mjs` |
| F10.2.07 | Referral System | Abuse prevention | W2 | sharing-growth | review | [#23](https://github.com/themrbads/safecrack/pull/23) | self/linked/existing/IP-bucket rejects, per-referrer caps, Turnstile, admin flags. Prod needs the Turnstile widget (HUMAN-NEEDED) |
| F10.2.08 | Referral System | Referral achievements | W2 | sharing-growth | review | [#23](https://github.com/themrbads/safecrack/pull/23) | `ReferralQualified` event; the queue consumer pays the referrer 50 XP once per referred wallet (max 20), keyed in progression's ledger. No badge yet (progression derives badges from play) |
| F10.3.01 | Notification System | Browser notifications | W3 | notifications | review | #33 | 
| F10.3.02 | Notification System | PWA push notifications | W3 | notifications | review | #33 | 
| F10.3.03 | Notification System | New vault notifications | W3 | notifications | review | #33 | 
| F10.3.04 | Notification System | Tournament announcements | W3 | notifications | review | #33 | kind `tournament_announcement`; the caller is Wave 4 |
| F10.3.05 | Notification System | Friend activity | W3 | notifications | review | #33 | 
| F10.3.06 | Notification System | Followed-player activity | W3 | notifications | review | #33 | 
| F10.3.07 | Notification System | Community messages | W3 | notifications | review | #33 | kind `community_post`; caller is discussions/communities |
| F10.3.08 | Notification System | Direct messages | W3 | notifications | review | #33 | kind `dm`; the caller is chat |
| F10.3.09 | Notification System | Challenge invitations | W3 | notifications | review | #33 | kind `challenge_invite`; the caller is Wave 4 |
| F10.3.10 | Notification System | Weekly performance summaries | W3 | notifications | review | #33 | 
| F10.3.11 | Notification System | Notification preferences | W3 | notifications | review | #33 | 
| F10.4.01 | Distribution Channels | X | W6 | solana-extras | review | #56 | X: no free posting API, so share-intent links only. Plan in docs/partnerships/distribution.md. Outreach is Heris's |
| F10.4.02 | Distribution Channels | Telegram | W6 | solana-extras | review | #56 | POST /api/v1/bots/telegram, commands and result posts; needs TELEGRAM_BOT_TOKEN and secret (HUMAN-NEEDED). [ADR 0034](../adr/0034-solana-extras.md) D7 |
| F10.4.03 | Distribution Channels | Discord | W6 | solana-extras | review | #56 | Discord interactions and channel-webhook formatter; needs DISCORD_PUBLIC_KEY (HUMAN-NEEDED). [ADR 0034](../adr/0034-solana-extras.md) D6 |
| F10.4.04 | Distribution Channels | Solana communities | W6 | solana-extras | review | #56 | Outreach plan in docs/partnerships/distribution.md. Outreach is Heris's |
| F10.4.05 | Distribution Channels | Partner websites | W6 | solana-extras | review | #56 | Outreach plan in docs/partnerships/distribution.md. Outreach is Heris's |
| F10.4.06 | Distribution Channels | Embedded widgets | W6 | solana-extras | review | #56 | Widget ships with the public API; plan in docs/partnerships/distribution.md |
| F10.4.07 | Distribution Channels | Community campaigns | W6 | solana-extras | review | #56 | Outreach plan in docs/partnerships/distribution.md. Outreach is Heris's |
| F10.4.08 | Distribution Channels | Creator partnerships | W6 | solana-extras | review | #56 | Outreach plan in docs/partnerships/distribution.md. Outreach is Heris's |
| F10.4.09 | Distribution Channels | Referral campaigns | W6 | solana-extras | review | #56 | Referral links come from sharing-growth; plan in docs/partnerships/distribution.md |
| F10.4.10 | Distribution Channels | Ecosystem events | W6 | solana-extras | review | #56 | Outreach plan in docs/partnerships/distribution.md. Outreach is Heris's |
| F10.5.01 | Product Analytics | Landing page visits | W1 | app-foundation | review | #12 | `landing_viewed`; event + funnel defined in docs/research/analytics-events.md; insight built in PostHog once the key is set (H1) |
| F10.5.02 | Product Analytics | Practice mode usage | W1 | app-foundation | review | #12 | `practice_started`/`practice_completed`; event + funnel defined in docs/research/analytics-events.md; insight built in PostHog once the key is set (H1) |
| F10.5.03 | Product Analytics | Wallet connection rate | W1 | app-foundation | review | #12 | `wallet_connected`; event + funnel defined in docs/research/analytics-events.md; insight built in PostHog once the key is set (H1) |
| F10.5.04 | Product Analytics | First ticket completion | W1 | app-foundation | review | #12 | `ticket_built` → `ticket_confirmed`; event + funnel defined in docs/research/analytics-events.md; insight built in PostHog once the key is set (H1) |
| F10.5.05 | Product Analytics | Ticket submission conversion | W1 | app-foundation | review | #12 | `ticket_submitted`/`ticket_confirmed`/`ticket_failed(reason)`; event + funnel defined in docs/research/analytics-events.md; insight built in PostHog once the key is set (H1) |
| F10.5.06 | Product Analytics | Repeat participation | W1 | app-foundation | review | #12 | identify by wallet; repeat `ticket_submitted`; event + funnel defined in docs/research/analytics-events.md; insight built in PostHog once the key is set (H1) |
| F10.5.07 | Product Analytics | Vault participation frequency | W1 | app-foundation | review | #12 | `ticket_submitted.round` per player; event + funnel defined in docs/research/analytics-events.md; insight built in PostHog once the key is set (H1) |
| F10.5.08 | Product Analytics | Daily active users | W1 | app-foundation | review | #12 | identified persons per day; event + funnel defined in docs/research/analytics-events.md; insight built in PostHog once the key is set (H1) |
| F10.5.09 | Product Analytics | Weekly active users | W1 | app-foundation | review | #12 | identified persons per week; event + funnel defined in docs/research/analytics-events.md; insight built in PostHog once the key is set (H1) |
| F10.5.10 | Product Analytics | Monthly active users | W1 | app-foundation | review | #12 | identified persons per month; event + funnel defined in docs/research/analytics-events.md; insight built in PostHog once the key is set (H1) |
| F10.5.11 | Product Analytics | Retention | W1 | app-foundation | review | #12 | PostHog retention on `ticket_submitted`; event + funnel defined in docs/research/analytics-events.md; insight built in PostHog once the key is set (H1) |
| F10.5.12 | Product Analytics | Churn | W1 | app-foundation | review | #12 | inverse of retention on `ticket_submitted`; event + funnel defined in docs/research/analytics-events.md; insight built in PostHog once the key is set (H1) |
| F10.5.13 | Product Analytics | Community engagement | W1 | app-foundation | review |  | fires `community_joined` and `community_post_created` |
| F10.5.14 | Product Analytics | Tournament participation | W1 | app-foundation | todo |  | event `tournament_joined` is defined and tested (packages/shared/src/analytics.ts) but nothing fires it: tournaments don't exist yet |
| F10.5.15 | Product Analytics | Referral conversion | W1 | app-foundation | review | #12 | `share_clicked` → `ticket_tailed`; event + funnel defined in docs/research/analytics-events.md; insight built in PostHog once the key is set (H1) |
| F11.1.01 | Cloudflare Workers | Backend APIs | W1 | platform-core | review | #11 | Hono /api/v1 |
| F11.1.02 | Cloudflare Workers | Request handling | W1 | platform-core | review | #11 | request ids, body limit, JSON logs |
| F11.1.03 | Cloudflare Workers | Authentication checks | W1 | platform-core | review | #11 | SIWS + requireSession |
| F11.1.04 | Cloudflare Workers | API middleware | W1 | platform-core | review | #11 | log, CORS on /game only, validation, errors |
| F11.1.05 | Cloudflare Workers | Business logic | W1 | platform-core | review | #11 | src/lib/game (reads, tickets, faucet) |
| F11.1.06 | Cloudflare Workers | Data processing | W1 | platform-core | review | #11 | chain account decoders in packages/shared |
| F11.1.07 | Cloudflare Workers | Third-party API integration | W1 | platform-core | review | #11 | Solana RPC (RPC_URL required), Turnstile siteverify |
| F11.1.08 | Cloudflare Workers | Partner API endpoints | W1 | platform-core | todo |  | Wave 6 developer platform |
| F11.1.09 | Cloudflare Workers | Scheduled operations | W1 | platform-core | review | #11 | indexer-first cron, shared outbound budget and staggered background jobs (ADR 0019) |
| F11.2.01 | Cloudflare Durable Objects | Real-time vault coordination | W1 | realtime | review | https://github.com/themrbads/safecrack/pull/10 | VaultRoom DO, one per pool (ADR 0005) |
| F11.2.02 | Cloudflare Durable Objects | Vault-specific state | W1 | realtime | review | https://github.com/themrbads/safecrack/pull/10 | pot, rounds, tickets, crowd kept in DO SQLite; replay ring of 256 |
| F11.2.03 | Cloudflare Durable Objects | WebSocket connections | W1 | realtime | review | https://github.com/themrbads/safecrack/pull/10 | hibernating WebSockets at /api/v1/vaults/:pool/live |
| F11.2.04 | Cloudflare Durable Objects | Live participant tracking | W1 | realtime | review | https://github.com/themrbads/safecrack/pull/10 | presence (watcher count), throttled to 5 s |
| F11.2.05 | Cloudflare Durable Objects | Crowd updates | W1 | realtime | review | https://github.com/themrbads/safecrack/pull/10 | crowd messages: pick counts per round; yesPercents() on client |
| F11.2.06 | Cloudflare Durable Objects | Real-time broadcasting | W1 | realtime | review | https://github.com/themrbads/safecrack/pull/10 | seq-ordered broadcast to all watchers; indexer + relay publish via publishVaultEvent |
| F11.2.07 | Cloudflare Durable Objects | Chat rooms | W1 | realtime | partial | https://github.com/themrbads/safecrack/pull/10 | room template ready (ADR 0005); ChatRoom is Wave 3 chat |
| F11.2.08 | Cloudflare Durable Objects | Multiplayer state | W1 | realtime | partial | https://github.com/themrbads/safecrack/pull/10 | room template ready (ADR 0005); multiplayer state comes with Wave 4 rooms |
| F11.2.09 | Cloudflare Durable Objects | Tournament coordination | W1 | realtime | partial | https://github.com/themrbads/safecrack/pull/10 | room template ready (ADR 0005); TournamentRoom is Wave 4 tournaments |
| F11.3.01 | Cloudflare D1 | Player records | W1 | platform-core | review | #11 | players table |
| F11.3.02 | Cloudflare D1 | Application metadata | W1 | platform-core | review | #11 | sessions, auth_nonces, feedback |
| F11.3.03 | Cloudflare D1 | Tournament information | W1 | platform-core | todo |  | tables come with their wave; conventions in ADR 0002 |
| F11.3.04 | Cloudflare D1 | Achievement records | W1 | platform-core | todo |  | tables come with their wave; conventions in ADR 0002 |
| F11.3.05 | Cloudflare D1 | Community information | W1 | platform-core | todo |  | tables come with their wave; conventions in ADR 0002 |
| F11.3.06 | Cloudflare D1 | Partner information | W1 | platform-core | todo |  | tables come with their wave; conventions in ADR 0002 |
| F11.4.01 | Cloudflare Kv | Cached application information | W1 | platform-core | todo |  | CACHE binding declared, unused: 1k writes/day can't hold a 3 s /state refresh (ADR 0002 §6) |
| F11.4.02 | Cloudflare Kv | Frequently accessed configuration | W1 | platform-core | todo |  | CACHE binding declared; first user is likely flags/config |
| F11.4.03 | Cloudflare Kv | Lightweight key-value storage | W1 | platform-core | todo |  | CACHE binding declared, unused so far |
| F11.4.04 | Cloudflare Kv | Temporary lookup information | W1 | platform-core | todo |  | CACHE binding declared, unused so far |
| F11.5.01 | Cloudflare R2 | Profile images | W1 | platform-core | todo |  | R2 needs a payment method on file even for the free tier; see HUMAN-NEEDED 'Not possible at $0' |
| F11.5.02 | Cloudflare R2 | Achievement graphics | W1 | platform-core | todo |  | R2 needs a payment method on file even for the free tier; see HUMAN-NEEDED 'Not possible at $0' |
| F11.5.03 | Cloudflare R2 | Social sharing cards | W1 | platform-core | todo |  | R2 needs a payment method on file even for the free tier; see HUMAN-NEEDED 'Not possible at $0' |
| F11.5.04 | Cloudflare R2 | Community images | W1 | platform-core | todo |  | R2 needs a payment method on file even for the free tier; see HUMAN-NEEDED 'Not possible at $0' |
| F11.5.05 | Cloudflare R2 | Tournament artwork | W1 | platform-core | todo |  | R2 needs a payment method on file even for the free tier; see HUMAN-NEEDED 'Not possible at $0' |
| F11.5.06 | Cloudflare R2 | Data exports | W1 | platform-core | todo |  | R2 needs a payment method on file even for the free tier; see HUMAN-NEEDED 'Not possible at $0' |
| F11.6.01 | Cloudflare Queues | Ticket processing events | W1 | platform-core | todo |  | afterTicketRelayed hook is the seam; Queues not needed in W1 |
| F11.6.02 | Cloudflare Queues | Statistics updates | W1 | platform-core | todo |  | no queue needed in W1; later waves add it |
| F11.6.03 | Cloudflare Queues | Notification jobs | W1 | platform-core | todo |  | no queue needed in W1; later waves add it |
| F11.6.04 | Cloudflare Queues | Analytics events | W1 | platform-core | todo |  | no queue needed in W1; later waves add it |
| F11.6.05 | Cloudflare Queues | Webhook delivery | W1 | platform-core | todo |  | no queue needed in W1; later waves add it |
| F11.6.06 | Cloudflare Queues | Background processing | W1 | platform-core | todo |  | no queue needed in W1; later waves add it |
| F11.9.01 | Additional Cloudflare Services | Cloudflare Pages | W7 | observability-reliability | review | #63 | Not used: Workers static assets serve the app (ADR 0035 d6, cloudflare-extras.md) |
| F11.9.02 | Additional Cloudflare Services | Cloudflare CDN | W7 | observability-reliability | review | #63 | Used as it comes with workers.dev; nothing to configure (cloudflare-extras.md) |
| F11.9.03 | Additional Cloudflare Services | DNS | W7 | observability-reliability | review | #63 | Used as it comes with workers.dev; Terraform manages no DNS yet (cloudflare-extras.md) |
| F11.9.04 | Additional Cloudflare Services | Turnstile | W7 | observability-reliability | review | #63 | Used (faucet); widget now declared in infra/terraform |
| F11.9.05 | Additional Cloudflare Services | Cloudflare Access | W7 | observability-reliability | review | #63 | Not used: Zero Trust sign-up asks for payment details; admin pages use ADMIN_WALLETS + session |
| F11.9.06 | Additional Cloudflare Services | Browser Rendering | W7 | observability-reliability | review | #63 | Decided: later (Wave 5 share cards), within the free allowance; nothing built here |
| F11.9.07 | Additional Cloudflare Services | Vectorize | W7 | observability-reliability | review | #63 | Decided: later (Wave 5); nothing built here |
| F11.9.08 | Additional Cloudflare Services | Hyperdrive | W7 | observability-reliability | review | #63 | Not needed: no external Postgres |
| F11.9.09 | Additional Cloudflare Services | Analytics | W7 | observability-reliability | review | #63 | GraphQL Analytics API feeds the quota meter (needs a read token, HUMAN-NEEDED); meter reads "unknown" without it |
| F11.9.10 | Additional Cloudflare Services | Wrangler CLI | W7 | observability-reliability | review | #63 | Used; deploys by hand with the repo-local login, never in agent sessions |
| F11.8.01 | Cloudflare Workers Ai | Player intelligence | W5 | ai-assistant | review | #48 | gateway, tools, guard, FAQ, /assistant routes, 58-case replay eval, /assistant page; all behind FEATURE_AI and ai_assistant (off). Live neuron measurement needs H-AI |
| F11.8.02 | Cloudflare Workers Ai | Market summaries | W5 | ai-assistant | todo | #48 | not done here: the assistant tool only returns "not available"; the summaries belong to ai-market-community |
| F11.8.03 | Cloudflare Workers Ai | AI assistants | W5 | ai-assistant | review | #48 | gateway, tools, guard, FAQ, /assistant routes, 58-case replay eval, /assistant page; all behind FEATURE_AI and ai_assistant (off). Live neuron measurement needs H-AI |
| F11.8.04 | Cloudflare Workers Ai | Historical performance explanations | W5 | ai-assistant | review | #48 | gateway, tools, guard, FAQ, /assistant routes, 58-case replay eval, /assistant page; all behind FEATURE_AI and ai_assistant (off). Live neuron measurement needs H-AI |
| F11.8.05 | Cloudflare Workers Ai | Community summaries | W5 | ai-assistant | todo | #48 | not done here: the assistant tool only returns "not available"; the summaries belong to ai-market-community |
| F11.7.01 | Cloudflare Workflows | Vault lifecycle orchestration | W7 | crank-cloudflare | review | #47 | `RoundLifecycle` Workflow per round (`workers/crank/src/lifecycle.ts`) (shadow and live flags off) |
| F11.7.02 | Cloudflare Workflows | Multi-step background processes | W7 | crank-cloudflare | review | #47 | steps: lock, start price, end price, close, pay in batches (shadow and live flags off) |
| F11.7.03 | Cloudflare Workflows | Scheduled operations | W7 | crank-cloudflare | review | #47 | `step.sleepUntil` lock and end; loop alarm from `nextDueAt` (shadow and live flags off) |
| F11.7.04 | Cloudflare Workflows | Retry handling | W7 | crank-cloudflare | review | #47 | step retries (5, exponential), fatal errors do not retry (shadow and live flags off) |
| F11.7.05 | Cloudflare Workflows | Settlement workflow coordination | W7 | crank-cloudflare | review | #47 | close and pay steps, loop backstop after 40 s (shadow and live flags off) |
| F11.7.06 | Cloudflare Workflows | Failure recovery | W7 | crank-cloudflare | review | #47 | replay-safe steps, cron revives the loop; tests cover it (shadow and live flags off) |
| F12.1.01 | Core Infrastructure | Workers | W0 | adr | evaluate |  |  |
| F12.1.02 | Core Infrastructure | Durable Objects | W0 | adr | evaluate |  |  |
| F12.1.03 | Core Infrastructure | D1 | W0 | adr | evaluate |  |  |
| F12.1.04 | Core Infrastructure | KV | W0 | adr | evaluate |  |  |
| F12.1.05 | Core Infrastructure | R2 | W0 | adr | evaluate |  |  |
| F12.1.06 | Core Infrastructure | Queues | W0 | adr | evaluate |  |  |
| F12.1.07 | Core Infrastructure | Workflows | W0 | adr | evaluate |  |  |
| F12.1.08 | Core Infrastructure | Workers AI | W0 | adr | evaluate |  |  |
| F12.1.09 | Core Infrastructure | Vectorize | W0 | adr | evaluate |  |  |
| F12.1.10 | Core Infrastructure | Pages | W0 | adr | evaluate |  |  |
| F12.1.11 | Core Infrastructure | Turnstile | W0 | adr | evaluate |  |  |
| F12.1.12 | Core Infrastructure | Wrangler | W0 | adr | evaluate |  |  |
| F12.2.01 | Solana Infrastructure | Solana RPC | W0 | adr | evaluate |  |  |
| F12.2.02 | Solana Infrastructure | Enhanced transaction information | W0 | adr | evaluate |  |  |
| F12.2.03 | Solana Infrastructure | Webhooks | W0 | adr | evaluate |  |  |
| F12.2.04 | Solana Infrastructure | Transaction monitoring | W0 | adr | evaluate |  |  |
| F12.2.05 | Solana Infrastructure | Blockchain data | W0 | adr | evaluate |  |  |
| F12.2.06 | Solana Infrastructure | Solana RPC | W0 | adr | evaluate |  |  |
| F12.2.07 | Solana Infrastructure | WebSocket subscriptions | W0 | adr | evaluate |  |  |
| F12.2.08 | Solana Infrastructure | Blockchain infrastructure | W0 | adr | evaluate |  |  |
| F12.2.09 | Solana Infrastructure | Transaction monitoring | W0 | adr | evaluate |  |  |
| F12.2.10 | Solana Infrastructure | Solana CLI | W0 | adr | evaluate |  |  |
| F12.2.11 | Solana Infrastructure | Anchor | W0 | adr | evaluate |  |  |
| F12.2.12 | Solana Infrastructure | Solana Kit | W0 | adr | evaluate |  |  |
| F12.2.13 | Solana Infrastructure | Wallet Standard | W0 | adr | evaluate |  |  |
| F12.2.14 | Solana Infrastructure | Wallet Adapter | W0 | adr | evaluate |  |  |
| F12.2.15 | Solana Infrastructure | LiteSVM | W0 | adr | evaluate |  |  |
| F12.2.16 | Solana Infrastructure | Mollusk | W0 | adr | evaluate |  |  |
| F12.2.17 | Solana Infrastructure | Surfpool | W0 | adr | evaluate |  |  |
| F12.3.01 | Oracle And Market Data | Pyth Network | W0 | adr | evaluate |  |  |
| F12.3.02 | Oracle And Market Data | Switchboard | W0 | adr | evaluate |  |  |
| F12.3.03 | Oracle And Market Data | CoinGecko API | W0 | adr | evaluate |  |  |
| F12.3.04 | Oracle And Market Data | Other reputable market data providers | W0 | adr | evaluate |  |  |
| F12.4.01 | Database And Backend | PostgreSQL | W0 | adr | evaluate |  |  |
| F12.4.02 | Database And Backend | Authentication | W0 | adr | evaluate |  |  |
| F12.4.03 | Database And Backend | Realtime | W0 | adr | evaluate |  |  |
| F12.4.04 | Database And Backend | Storage | W0 | adr | evaluate |  |  |
| F12.4.05 | Database And Backend | Edge Functions | W0 | adr | evaluate |  |  |
| F12.4.06 | Database And Backend | Cloudflare D1 | W0 | adr | evaluate |  |  |
| F12.4.07 | Database And Backend | PostgreSQL | W0 | adr | evaluate |  |  |
| F12.4.08 | Database And Backend | Redis | W0 | adr | evaluate |  |  |
| F12.4.09 | Database And Backend | Turso | W0 | adr | evaluate |  |  |
| F12.4.10 | Database And Backend | Drizzle ORM | W0 | adr | evaluate |  |  |
| F12.4.11 | Database And Backend | Prisma ORM | W0 | adr | evaluate |  |  |
| F12.5.01 | Wallet And Authentication | Privy | W0 | adr | evaluate |  |  |
| F12.5.02 | Wallet And Authentication | Dynamic | W0 | adr | evaluate |  |  |
| F12.5.03 | Wallet And Authentication | Phantom | W0 | adr | evaluate |  |  |
| F12.5.04 | Wallet And Authentication | Solflare | W0 | adr | evaluate |  |  |
| F12.5.05 | Wallet And Authentication | Solana Wallet Standard | W0 | adr | evaluate |  |  |
| F12.5.06 | Wallet And Authentication | Solana Wallet Adapter | W0 | adr | evaluate |  |  |
| F12.6.01 | Analytics And Observability | Product analytics | W0 | adr | evaluate |  |  |
| F12.6.02 | Analytics And Observability | Session replay | W0 | adr | evaluate |  |  |
| F12.6.03 | Analytics And Observability | Funnels | W0 | adr | evaluate |  |  |
| F12.6.04 | Analytics And Observability | Feature flags | W0 | adr | evaluate |  |  |
| F12.6.05 | Analytics And Observability | Experiments | W0 | adr | evaluate |  |  |
| F12.6.06 | Analytics And Observability | Error monitoring | W0 | adr | review | #63 | Settled by ADR 0035 d1: Sentry only if DSN, else PostHog $exception, else logs |
| F12.6.07 | Analytics And Observability | Performance monitoring | W0 | adr | review | #63 | Settled by ADR 0035 d2: SLIs from the minute sampler; no per-request tracing |
| F12.6.08 | Analytics And Observability | Application tracing | W0 | adr | evaluate |  |  |
| F12.6.09 | Analytics And Observability | Infrastructure dashboards | W0 | adr | evaluate |  |  |
| F12.6.10 | Analytics And Observability | Metrics visualization | W0 | adr | evaluate |  |  |
| F12.6.11 | Analytics And Observability | Monitoring | W0 | adr | review | #63 | Settled by ADR 0035 d2-d3: sampler + UptimeRobot + GitHub probe |
| F12.6.12 | Analytics And Observability | Distributed tracing | W0 | adr | evaluate |  |  |
| F12.6.13 | Analytics And Observability | Metrics | W0 | adr | evaluate |  |  |
| F12.6.14 | Analytics And Observability | Logs | W0 | adr | evaluate |  |  |
| F12.6.15 | Analytics And Observability | Observability instrumentation | W0 | adr | evaluate |  |  |
| F12.7.01 | Communication And Notifications | Transactional email | W0 | adr | evaluate |  |  |
| F12.7.02 | Communication And Notifications | Welcome messages | W0 | adr | evaluate |  |  |
| F12.7.03 | Communication And Notifications | Announcements | W0 | adr | evaluate |  |  |
| F12.7.04 | Communication And Notifications | Performance summaries | W0 | adr | evaluate |  |  |
| F12.7.05 | Communication And Notifications | Browser notifications | W0 | adr | evaluate |  |  |
| F12.7.06 | Communication And Notifications | PWA push notifications | W0 | adr | evaluate |  |  |
| F12.7.07 | Communication And Notifications | User messaging | W0 | adr | evaluate |  |  |
| F12.7.08 | Communication And Notifications | Solana ecosystem messaging and notifications | W0 | adr | evaluate |  | Decided: [ADR 0034](../adr/0034-solana-extras.md) D8 (no free channel confirmed; registry email drafted for Heris) |
| F12.7.09 | Communication And Notifications | Discord API | W0 | adr | evaluate |  | Decided: [ADR 0034](../adr/0034-solana-extras.md) D6 (webhooks plus HTTP interactions, no gateway) |
| F12.7.10 | Communication And Notifications | Telegram Bot API | W0 | adr | evaluate |  | Decided: [ADR 0034](../adr/0034-solana-extras.md) D7 (webhook secret header, replies in the response) |
| F12.7.11 | Communication And Notifications | X API | W0 | adr | evaluate |  |  |
| F12.8.01 | Ai And Data Intelligence | OpenAI API | W0 | adr | evaluate |  |  |
| F12.8.02 | Ai And Data Intelligence | Cloudflare Workers AI | W0 | adr | evaluate |  |  |
| F12.8.03 | Ai And Data Intelligence | Vectorize | W0 | adr | evaluate |  |  |
| F12.8.04 | Ai And Data Intelligence | pgvector | W0 | adr | evaluate |  |  |
| F12.8.05 | Ai And Data Intelligence | Python | W0 | adr | evaluate |  |  |
| F12.8.06 | Ai And Data Intelligence | Pandas | W0 | adr | evaluate |  |  |
| F12.8.07 | Ai And Data Intelligence | Scikit-learn | W0 | adr | evaluate |  |  |
| F12.9.01 | Deployment And Developer Infrastructure | GitHub Actions | W0 | adr | review | #63 | Settled by ADR 0035 d5: manual deploy with approval, probes, backups |
| F12.9.02 | Deployment And Developer Infrastructure | Docker | W0 | adr | evaluate |  |  |
| F12.9.03 | Deployment And Developer Infrastructure | Terraform | W0 | adr | partial | #63 | ADR decision made; infra/terraform written but never planned (no terraform here, needs H-OBS token) |
| F12.9.04 | Deployment And Developer Infrastructure | Vercel | W0 | adr | evaluate |  |  |
| F12.9.05 | Deployment And Developer Infrastructure | Cloudflare Pages | W0 | adr | evaluate |  |  |
| F12.9.06 | Deployment And Developer Infrastructure | OpenAPI | W0 | adr | evaluate |  |  |
| F12.9.07 | Deployment And Developer Infrastructure | npm | W0 | adr | evaluate |  |  |
| F12.9.08 | Deployment And Developer Infrastructure | Playwright | W0 | adr | evaluate |  |  |
| F12.9.09 | Deployment And Developer Infrastructure | Vitest | W0 | adr | evaluate |  |  |
| F12.10.01 | Important Platform Selection Decisions | Cloudflare D1 versus Supabase | W0 | adr | evaluate |  |  |
| F12.10.02 | Important Platform Selection Decisions | Helius versus QuickNode | W0 | adr | evaluate |  |  |
| F12.10.03 | Important Platform Selection Decisions | Workers AI versus OpenAI API | W0 | adr | evaluate |  |  |
| F12.10.04 | Important Platform Selection Decisions | Cloudflare Queues versus other queue systems | W0 | adr | evaluate |  |  |
| F12.10.05 | Important Platform Selection Decisions | Durable Objects versus Supabase Realtime or Redis | W0 | adr | evaluate |  |  |
| F12.10.06 | Important Platform Selection Decisions | Cloudflare Pages versus Vercel | W0 | adr | evaluate |  |  |
| F12.10.07 | Important Platform Selection Decisions | Privy versus Dynamic | W0 | adr | evaluate |  |  |
| P01.01 | Safecrack Backend Foundation | Backend application | W1 | platform-core | review | #11 | Hono Worker |
| P01.02 | Safecrack Backend Foundation | REST APIs | W1 | platform-core | review | #11 | /api/v1 + OpenAPI |
| P01.03 | Safecrack Backend Foundation | Authentication | W1 | platform-core | review | #11 | SIWS cookie sessions |
| P01.04 | Safecrack Backend Foundation | Database connection | W1 | platform-core | review | #11 | D1 + Drizzle |
| P01.05 | Safecrack Backend Foundation | Request validation | W1 | platform-core | review | #11 | zod validators |
| P01.06 | Safecrack Backend Foundation | Error handling | W1 | platform-core | review | #11 | shared error shape with request ids |
| P01.07 | Safecrack Backend Foundation | Logging | W1 | platform-core | review | #11 | one JSON line per request |
| P01.08 | Safecrack Backend Foundation | API documentation | W1 | platform-core | review | #11 | /api/v1/openapi.json |
| P02.01 | Player Identity System | Wallet authentication | W2 | profiles-stats | review | #21 | Existing sign-in (SIWS); profiles read the same session |
| P02.02 | Player Identity System | Player profiles | W2 | profiles-stats | review | #21 | Profile page `/u/:handle`, by-wallet and cards |
| P02.03 | Player Identity System | Profile customization | W2 | profiles-stats | review | #21 | Edit sheet: handle, name, bio, avatar |
| P02.04 | Player Identity System | Player statistics | W2 | profiles-stats | review | #21 | Rollup into `player_stats`; stats routes and page |
| P02.05 | Player Identity System | Historical activity | W2 | profiles-stats | review | #21 | Ticket history with entry and claim signatures |
| P02.06 | Player Identity System | Profile privacy controls | W2 | profiles-stats | review | #21 | Shipped in #28 (profiles core), reviewed with #21: private profile, hidden wallet, boards |
| P03.01 | Real-Time Vault Infrastructure | WebSocket infrastructure | W1 | realtime | review | https://github.com/themrbads/safecrack/pull/10 | WebSocket + polling fallback (/snapshot, edge-cached) |
| P03.02 | Real-Time Vault Infrastructure | Vault-specific rooms | W1 | realtime | review | https://github.com/themrbads/safecrack/pull/10 | one VaultRoom per pool; only deployed pools get rooms |
| P03.03 | Real-Time Vault Infrastructure | Live participants | W1 | realtime | review | https://github.com/themrbads/safecrack/pull/10 | presence; 2,000 sockets max per room |
| P03.04 | Real-Time Vault Infrastructure | Real-time events | W1 | realtime | review | https://github.com/themrbads/safecrack/pull/10 | ticket / pot / crowd / round messages; pending tickets from /relay |
| P03.05 | Real-Time Vault Infrastructure | Crowd updates | W1 | realtime | review | https://github.com/themrbads/safecrack/pull/10 | crowd messages with pick counts |
| P03.06 | Real-Time Vault Infrastructure | Live pot updates | W1 | realtime | review | https://github.com/themrbads/safecrack/pull/10 | pot messages (carry + stakes, delta); app wiring of useVaultRoom is app-foundation |
| P03.07 | Real-Time Vault Infrastructure | Reconnection handling | W1 | realtime | review | https://github.com/themrbads/safecrack/pull/10 | lastSeq replay, epoch, jittered backoff, heartbeats, offline, onStale |
| P04.01 | Solana Transaction Infrastructure | Solana wallet integration | W1 | indexer | review | #13 | Indexer side only: reads wallets' tickets (/players/:wallet/*). Wallet connect is in the app |
| P04.02 | Solana Transaction Infrastructure | Transaction construction | W1 | indexer | partial | #13 | Not indexer work: construction is the relay/app's job; the indexer reads what lands |
| P04.03 | Solana Transaction Infrastructure | Transaction simulation | W1 | indexer | partial | #13 | Not indexer work: simulation belongs to the relay |
| P04.04 | Solana Transaction Infrastructure | Transaction submission | W1 | indexer | partial | #13 | Not indexer work: submission belongs to the relay |
| P04.05 | Solana Transaction Infrastructure | Transaction confirmation | W1 | indexer | review | #13 | Live reads at confirmed; backfill, reconcile and rebuilds at finalized; reconcile never moves a round backwards (ADR 0003) |
| P04.06 | Solana Transaction Infrastructure | Helius integration | W1 | indexer | review | #13 | Helius RPC + webhook, within free credits (~50k/month) |
| P04.07 | Solana Transaction Infrastructure | Transaction monitoring | W1 | indexer | review | #13 | Webhook + poll + reconcile; drift report in /indexer/status |
| P04.08 | Solana Transaction Infrastructure | Idempotent event processing | W1 | indexer | review | #13 | Signature dedupe, column-owned upserts, recomputed counts; duplicate/out-of-order tests |
| P05.01 | Price Oracle Infrastructure | Pyth integration | W1 | chain-v2 | review | #9 | Pyth push feeds read in `record_price`; unchanged by chain-v2, rerun on the canary pool (docs/research/chain-v2-canary.md) |
| P05.02 | Price Oracle Infrastructure | SOL price feed | W1 | chain-v2 | review | #9 | SOL/USD feed account in ops/lib.mjs; beginner canary pool uses it |
| P05.03 | Price Oracle Infrastructure | BTC price feed | W1 | chain-v2 | review | #9 | BTC/USD feed account in ops/lib.mjs; beginner canary pool uses it |
| P05.04 | Price Oracle Infrastructure | Price freshness validation | W1 | chain-v2 | review | #9 | publish time must fall inside `price_window_secs` after the boundary, conf ≤ `max_conf_bps`; tests rounds.rs `oracle_checks` |
| P05.05 | Price Oracle Infrastructure | Price snapshots | W1 | chain-v2 | review | #9 | start/end snapshots stored on Round; `PriceRecorded` event kept by name (ADR 0004 D) |
| P05.06 | Price Oracle Infrastructure | Settlement calculations | W1 | chain-v2 | review | #9 | result mask in math.rs (now with switched-off legs); fuzz tests vs reference; money conservation test |
| P05.07 | Price Oracle Infrastructure | Oracle failure handling | W1 | chain-v2 | review | #9 | missing price after the window → anyone can void, tickets refunded, carry kept; void exercised on devnet canary round 2 |
| P06.01 | Vault Lifecycle Engine | Round creation | W7 | crank-cloudflare | review | #47 | `open_round` by the loop (`tick.ts`, `exec.ts`) (shadow and live flags off) |
| P06.02 | Vault Lifecycle Engine | Round scheduling | W7 | crank-cloudflare | review | #47 | planner `crank-plan.ts` and `nextDueAt` (shadow and live flags off) |
| P06.03 | Vault Lifecycle Engine | Ticket locking | W7 | crank-cloudflare | review | #47 | lock price recorded at lock time (Workflow step) (shadow and live flags off) |
| P06.04 | Vault Lifecycle Engine | Round transitions | W7 | crank-cloudflare | review | #47 | oldest round closes first, others wait (shadow and live flags off) |
| P06.05 | Vault Lifecycle Engine | Outcome verification | W7 | crank-cloudflare | review | #47 | settle only with both prices on chain; void after the window (shadow and live flags off) |
| P06.06 | Vault Lifecycle Engine | Settlement | W7 | crank-cloudflare | review | #47 | `settle` and claims (`exec.ts`) (shadow and live flags off) |
| P06.07 | Vault Lifecycle Engine | Results recording | W7 | crank-cloudflare | review | #47 | `crank_runs`, `crank_shadow_log`, `/status` (shadow and live flags off) |
| P06.08 | Vault Lifecycle Engine | Failure recovery | W7 | crank-cloudflare | review | #47 | retry, backstop, sweep, single-writer guard (shadow and live flags off) |
| P06.09 | Vault Lifecycle Engine | Event notifications | W7 | crank-cloudflare | review | #47 | indexer emits the events from the crank's transactions (ADR 0022 decision 6) (shadow and live flags off) |
| P07.01 | Player Performance System | Prediction history | W2 | profiles-stats | review | #21 | Rollup, stats route and `/me/stats` |
| P07.02 | Player Performance System | Accuracy calculations | W2 | profiles-stats | review | #21 | Rollup, stats route and `/me/stats` |
| P07.03 | Player Performance System | Player statistics | W2 | profiles-stats | review | #21 | Rollup, stats route and `/me/stats` |
| P07.04 | Player Performance System | Performance charts | W2 | profiles-stats | review | #21 | Rollup, stats route and `/me/stats` |
| P07.05 | Player Performance System | Streak tracking | W2 | profiles-stats | review | #21 | Rollup, stats route and `/me/stats` |
| P07.06 | Player Performance System | Player profiles | W2 | profiles-stats | review | #21 | Rollup, stats route and `/me/stats` |
| P07.07 | Player Performance System | Personal analytics | W2 | profiles-stats | review | #21 | Rollup, stats route and `/me/stats` |
| P08.01 | Competitive System | Global leaderboard | W4 | tournaments | todo |  |  |
| P08.02 | Competitive System | Weekly leaderboard | W4 | tournaments | todo |  |  |
| P08.03 | Competitive System | Tournaments | W4 | tournaments | todo |  |  |
| P08.04 | Competitive System | Tournament scoring | W4 | tournaments | todo |  |  |
| P08.05 | Competitive System | Head-to-head challenges | W4 | tournaments | todo |  |  |
| P08.06 | Competitive System | Team competitions | W4 | tournaments | todo |  |  |
| P08.07 | Competitive System | Achievements | W4 | tournaments | todo |  |  |
| P09.01 | Social System | Follow players | W3 | social-graph | review | #32 | flag FEATURE_SOCIAL_GRAPH, off by default |
| P09.02 | Social System | Activity feeds | W3 | social-graph | review | #32 | flag FEATURE_SOCIAL_GRAPH, off by default |
| P09.03 | Social System | Comments | W3 | social-graph | todo |  |  |
| P09.04 | Social System | Reactions | W3 | social-graph | todo |  |  |
| P09.05 | Social System | Direct messages | W3 | social-graph | review | #37 | built by chat: DMs and requests (see F5.2.17 to 22) |
| P09.06 | Social System | Notifications | W3 | social-graph | todo |  |  |
| P09.07 | Social System | Shareable prediction cards | W3 | social-graph | todo |  |  |
| P10.01 | Community Platform | Community creation | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| P10.02 | Community Platform | Community discovery | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| P10.03 | Community Platform | Public communities | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| P10.04 | Community Platform | Private communities | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| P10.05 | Community Platform | Community memberships | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| P10.06 | Community Platform | Community roles | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| P10.07 | Community Platform | Community discussion feed | W3 | communities | partial | #35 | Needs discussions; scope policy and stats hooks are ready |
| P10.08 | Community Platform | Community chat | W3 | communities | partial | #35 | Room and pinned announcements done; chat UI tab opens when chat ships |
| P10.09 | Community Platform | Group chat | W3 | communities | partial | #35 | Group chat is the chat workstream; communities link to it by room id |
| P10.10 | Community Platform | Vault-specific chat | W3 | communities | partial | #35 | SOL and BTC starters expose assetRoomId; the vault chat UI is chat's |
| P10.11 | Community Platform | Community announcements | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| P10.12 | Community Platform | Community tournaments | W3 | communities | partial | #35 | Needs Wave 4 tournaments |
| P10.13 | Community Platform | Community leaderboards | W3 | communities | partial | #35 | Feeder built; rebuild is a stub until leaderboards merges |
| P10.14 | Community Platform | Community events | W3 | communities | review | #35 | Communities API, app and tests in PR #35 (behind FEATURE_COMMUNITIES and the communities flag) |
| P10.15 | Community Platform | Moderation tools | W3 | communities | partial | #35 | Role tools built; remove, mute and warn come from moderation once it merges |
| P10.16 | Community Platform | Reporting and blocking | W3 | communities | partial | #35 | Reporting through the content adapter; blocking is the social graph's |
| P11.01 | Notification Infrastructure | In-app notifications | W3 | notifications | review | #33 | 
| P11.02 | Notification Infrastructure | Browser push notifications | W3 | notifications | review | #33 | 
| P11.03 | Notification Infrastructure | PWA notifications | W3 | notifications | review | #33 | 
| P11.04 | Notification Infrastructure | Email notifications | W3 | notifications | partial | #33 | email is a stub until we own a domain (ADR 0014) |
| P11.05 | Notification Infrastructure | User notification preferences | W3 | notifications | review | #33 | 
| P11.06 | Notification Infrastructure | Event-triggered notifications | W3 | notifications | review | #33 | 
| P11.07 | Notification Infrastructure | Notification history | W3 | notifications | review | #33 | 
| P12.01 | Analytics Platform | Event tracking | W5 | analytics-data | partial |  | `community_joined`, `community_post_created` fire; `assistant_asked`, `ai_answer_rated`, `tournament_joined` are defined and tested but fired by features not on main yet |
| P12.02 | Analytics Platform | Conversion funnels | W5 | analytics-data | review |  | ADR 0037; /admin/analytics, flag off |
| P12.03 | Analytics Platform | Retention analytics | W5 | analytics-data | review |  | ADR 0037; /admin/analytics, flag off |
| P12.04 | Analytics Platform | Player analytics | W5 | analytics-data | review |  | ADR 0037; /admin/analytics, flag off |
| P12.05 | Analytics Platform | Crowd sentiment analytics | W5 | analytics-data | review |  | ADR 0037; /admin/analytics, flag off |
| P12.06 | Analytics Platform | Historical performance | W5 | analytics-data | review |  | ADR 0037; /admin/analytics, flag off |
| P12.07 | Analytics Platform | Product dashboards | W5 | analytics-data | review |  | /admin/analytics behind `analytics_admin` and FEATURE_ANALYTICS (both off); ADR 0037 |
| P13.01 | Ai Player Intelligence | AI assistant | W5 | ai-assistant | todo |  |  |
| P13.02 | Ai Player Intelligence | Historical statistics analysis | W5 | ai-assistant | todo |  |  |
| P13.03 | Ai Player Intelligence | Natural-language queries | W5 | ai-assistant | todo |  |  |
| P13.04 | Ai Player Intelligence | Player performance summaries | W5 | ai-assistant | todo |  |  |
| P13.05 | Ai Player Intelligence | Market summaries | W5 | ai-assistant | todo |  |  |
| P13.06 | Ai Player Intelligence | Community discussion summaries | W5 | ai-assistant | todo |  |  |
| P14.01 | Safecrack Developer Platform | Public REST API | W6 | public-api | review | #52 | foundation (#50) plus every data route (#52); behind FEATURE_PUBLIC_API |
| P14.02 | Safecrack Developer Platform | OpenAPI documentation | W6 | public-api | review | #52 | GET /api/v1/public/openapi.json: every route has an example; test checks refs and size |
| P13.01 | Ai Player Intelligence | AI assistant | W5 | ai-assistant | review | #48 | gateway, tools, guard, FAQ, /assistant routes, 58-case replay eval, /assistant page; all behind FEATURE_AI and ai_assistant (off). Live neuron measurement needs H-AI |
| P13.02 | Ai Player Intelligence | Historical statistics analysis | W5 | ai-assistant | review | #48 | gateway, tools, guard, FAQ, /assistant routes, 58-case replay eval, /assistant page; all behind FEATURE_AI and ai_assistant (off). Live neuron measurement needs H-AI |
| P13.03 | Ai Player Intelligence | Natural-language queries | W5 | ai-assistant | review | #48 | gateway, tools, guard, FAQ, /assistant routes, 58-case replay eval, /assistant page; all behind FEATURE_AI and ai_assistant (off). Live neuron measurement needs H-AI |
| P13.04 | Ai Player Intelligence | Player performance summaries | W5 | ai-assistant | review | #48 | gateway, tools, guard, FAQ, /assistant routes, 58-case replay eval, /assistant page; all behind FEATURE_AI and ai_assistant (off). Live neuron measurement needs H-AI |
| P13.05 | Ai Player Intelligence | Market summaries | W5 | ai-assistant | todo | #48 | not done here: the assistant tool only returns "not available"; the summaries belong to ai-market-community |
| P13.06 | Ai Player Intelligence | Community discussion summaries | W5 | ai-assistant | todo | #48 | not done here: the assistant tool only returns "not available"; the summaries belong to ai-market-community |
| P14.03 | Safecrack Developer Platform | TypeScript SDK | W6 | public-api | todo |  |  |
| P14.03 | Safecrack Developer Platform | TypeScript SDK | W6 | public-api | partial | #62 | built by sdk-webhooks: packages/sdk, tarball via GitHub release until npm publish (HUMAN-NEEDED) |
| P14.04 | Safecrack Developer Platform | API authentication | W6 | public-api | review |  | API keys in Authorization or X-API-Key, scopes, checksum, 30 s revoke cache (foundation PR) |
| P14.05 | Safecrack Developer Platform | API keys | W6 | public-api | review |  | developer register, keys (shown once, SHA-256 stored), rotate, revoke, usage (foundation PR). Portal screens are embed-portal |
| P14.06 | Safecrack Developer Platform | Rate limiting | W6 | public-api | review |  | tiers sandbox/free/partner, minute limit in isolate, day cap via DO blocks, RateLimit headers, usage flush (foundation PR) |
| P14.07 | Safecrack Developer Platform | Webhook subscriptions | W6 | public-api | review | #62 | built by sdk-webhooks: /developer/webhooks/*, signing, retries, dead letters (ADR 0028) |
| P14.08 | Safecrack Developer Platform | Developer portal | W6 | public-api | todo |  |  |
| P14.09 | Safecrack Developer Platform | Sandbox environment | W6 | public-api | review | #52 | sk_test_ keys answer all routes from packages/shared fixtures with no D1 reads |
=======
| P15.01 | Embeddable Vault Widget | JavaScript embed | W6 | embed-portal | review | #55 |  |
| P15.02 | Embeddable Vault Widget | Iframe integration | W6 | embed-portal | review | #55 |  |
| P15.03 | Embeddable Vault Widget | Live vault information | W6 | embed-portal | review | #55 |  |
| P15.04 | Embeddable Vault Widget | Crowd sentiment | W6 | embed-portal | review | #55 |  |
| P15.05 | Embeddable Vault Widget | Countdown | W6 | embed-portal | review | #55 |  |
| P15.06 | Embeddable Vault Widget | Theme configuration | W6 | embed-portal | review | #55 |  |
| P15.07 | Embeddable Vault Widget | Responsive widget | W6 | embed-portal | review | #55 |  |
| P15.08 | Embeddable Vault Widget | External integration | W6 | embed-portal | review | #55 |  |
| P16.01 | Partner Ecosystem | Partner registration | W6 | partners | review | #65 | registration, slug rules, Turnstile (needs site key, H-PARTNERS), admin approval log |
| P16.02 | Partner Ecosystem | Partner dashboards | W6 | partners | review | #65 | dashboard |
| P16.03 | Partner Ecosystem | Sponsored vaults | W6 | partners | review | #65 | sponsored vaults (admin step plus partner funding) |
| P16.04 | Partner Ecosystem | Campaign management | W6 | partners | review | #65 | campaign request, cancel, open cap of 3 |
| P16.05 | Partner Ecosystem | Custom branding | W6 | partners | review | #65 | branding |
| P16.06 | Partner Ecosystem | Partner analytics | W6 | partners | review | #65 | analytics |
| P16.07 | Partner Ecosystem | Reward configuration | W6 | partners | review | #65 | reward configuration |
| P16.08 | Partner Ecosystem | Integration permissions | W6 | partners | partial | #65 | partial: same as F9.6.06 |
| P17.01 | Production Infrastructure | CI/CD | W7 | observability-reliability | todo |  |  |
| P17.02 | Production Infrastructure | Automated testing | W7 | observability-reliability | todo |  |  |
| P17.03 | Production Infrastructure | Security testing | W7 | observability-reliability | todo |  |  |
| P17.04 | Production Infrastructure | Monitoring | W7 | observability-reliability | todo |  |  |
| P17.05 | Production Infrastructure | Logging | W7 | observability-reliability | todo |  |  |
| P17.06 | Production Infrastructure | Error tracking | W7 | observability-reliability | todo |  |  |
| P17.07 | Production Infrastructure | Load testing | W7 | observability-reliability | todo |  |  |
| P17.08 | Production Infrastructure | Backups | W7 | observability-reliability | todo |  |  |
| P17.09 | Production Infrastructure | Disaster recovery | W7 | observability-reliability | todo |  |  |
| P17.10 | Production Infrastructure | Production deployment | W7 | observability-reliability | todo |  |  |
| P17.01 | Production Infrastructure | CI/CD | W7 | observability-reliability | partial | #63 | Workflows written (deploy, uptime, backup, terraform-plan) but none has run on GitHub yet; needs the environments and secrets in H-OBS |
| P17.02 | Production Infrastructure | Automated testing | W7 | observability-reliability | review | #63 | Worker, app and e2e tests run in ci.yml; deploy.yml runs them again before db:migrate |
| P17.03 | Production Infrastructure | Security testing | W7 | observability-reliability | partial | #63 | Waits for security-compliance: its scan jobs join deploy.yml once they land |
| P17.04 | Production Infrastructure | Monitoring | W7 | observability-reliability | review | #63 | Behind FEATURE_STATUS: /health/deep, minute sampler, /status, quota meter and shedding, burn alerts; docs/ops/slos.md |
| P17.05 | Production Infrastructure | Logging | W7 | observability-reliability | review | #63 | One JSON log shape with requestId; request id on every error response and the app error screen. OTLP export not wired (needs Grafana secrets) |
| P17.06 | Production Infrastructure | Error tracking | W7 | observability-reliability | review | #63 | Behind FEATURE_ERROR_REPORTING: redacting, capped reporter to Sentry (if DSN) or PostHog; wired into onError, cron, queue, indexer |
| P17.07 | Production Infrastructure | Load testing | W7 | observability-reliability | partial | #63 | Load scripts exist; only dry-run and the target guard were exercised. No measured run; capacity.md is estimates (H-OBS) |
| P17.08 | Production Infrastructure | Backups | W7 | observability-reliability | partial | #63 | backup-d1.mjs and backup.yml written; the age and remote paths are untested. D1 Time Travel is the only backup until H-OBS is done |
| P17.09 | Production Infrastructure | Disaster recovery | W7 | observability-reliability | partial | #63 | Runbooks and a local restore drill (2026-12-07) only; no remote drill (H-OBS) |
| P17.10 | Production Infrastructure | Production deployment | W7 | observability-reliability | partial | #63 | deploy.yml and docs/ops/release.md written; never run (needs H-OBS environments) |
| F17.1.01 | Source Of Truth | On-chain authoritative game state | W1 | platform-core | review | #11 | chain decides tickets and money; API only reads and relays |
| F17.1.02 | Source Of Truth | Off-chain application state | W1 | platform-core | review | #11 | D1 holds players, sessions, feedback only |
| F17.1.03 | Source Of Truth | Cached information | W1 | platform-core | review | #11 | /state 3 s per-isolate cache behind the GameReads seam |
| F17.1.04 | Source Of Truth | Analytics data | W1 | platform-core | todo |  | app-foundation's PostHog work |
| F17.1.05 | Source Of Truth | Temporary real-time state | W1 | platform-core | todo |  | realtime's VaultRoom |
| F17.2.01 | Event-Driven Architecture | TicketSubmitted | W1 | indexer | partial | #13 | Not chain-derived: a submit is a client/relay event. Envelope ready in shared |
| F17.2.02 | Event-Driven Architecture | TicketConfirmed | W1 | indexer | review | #13 | Emitted on enter, with picks and poster (optional fields added to shared) |
| F17.2.03 | Event-Driven Architecture | VaultOpened | W1 | indexer | review | #13 | Emitted on open_round |
| F17.2.04 | Event-Driven Architecture | VaultLocked | W1 | indexer | review | #13 | Emitted by the cron when lock time passes; id <round>:lock:VaultLocked |
| F17.2.05 | Event-Driven Architecture | PriceSnapshotRecorded | W1 | indexer | review | #13 | Emitted on record_price per feed |
| F17.2.06 | Event-Driven Architecture | VaultSettled | W1 | indexer | review | #13 | Emitted on settle (+ PrizePoolUpdated); VaultVoided on void_round |
| F17.2.07 | Event-Driven Architecture | WinnerIdentified | W1 | indexer | review | #13 | Emitted on claim of a settled ticket with payout > 0 (none on devnet yet) |
| F17.2.08 | Event-Driven Architecture | AchievementUnlocked | W1 | indexer | partial | #13 | Envelope + queue path ready; achievements workstream produces it |
| F17.2.09 | Event-Driven Architecture | TournamentCompleted | W1 | indexer | partial | #13 | Envelope + queue path ready; tournaments workstream produces it |
| F17.3.01 | Idempotency | Ticket registration | W1 | indexer | review | #13 | Ticket rows keyed by PDA; enter and claim own separate columns |
| F17.3.02 | Idempotency | Prize distribution | W1 | indexer | review | #13 | Claim payout from event or token deltas; COALESCE, never double counted |
| F17.3.03 | Idempotency | Statistics | W1 | indexer | review | #13 | Counts and outcomes recomputed from rows, never incremented; writes guarded so unchanged rows cost nothing; stakes computed on read |
| F17.3.04 | Idempotency | Notifications | W1 | indexer | review | #13 | chain_events ON CONFLICT DO NOTHING RETURNING: only new events published; consumers dedupe on id |
| F17.3.05 | Idempotency | Webhooks | W1 | indexer | review | #13 | Helius retries are no-ops (indexed_txs); tested |
| F17.3.06 | Idempotency | Settlement | W1 | indexer | review | #13 | Settle upsert + derived outcome; reconcile repairs from the Round account |
| F17.4.01 | Security | Private keys | W7 | security-compliance | review | #68 | program audit + invariants/fuzz tests; secrets.md inventory; scripts/check-secrets |
| F17.4.02 | Security | Signing secrets | W7 | security-compliance | review | #68 | rotation via *_PREVIOUS secrets (nonce, helius webhook); rotate-secrets.mjs; docs/security/secrets.md |
| F17.4.03 | Security | API secrets | W7 | security-compliance | review | #68 | gitleaks rules, check-secrets, security.yml; IP_HASH_SECRET falls back to NONCE_SECRET |
| F17.4.04 | Security | Administrative credentials | W7 | security-compliance | review | #68 | admin fresh sign-in + admin_audit (FEATURE_ADMIN_FRESH_SIGNIN, off) |
| F17.4.05 | Security | Secure environment variables | W7 | security-compliance | review | #68 | env inventory + check-secrets; app/public/_headers; CSP report-only (FEATURE_CSP_ENFORCE, off) |
| F17.4.06 | Security | Server-side validation | W7 | security-compliance | review | #68 | CSRF origin check, SSRF helper, SQL lint, XSS corpus tests; legal + 18+ gate (FEATURE_AGE_GATE, off) |
| F17.4.07 | Security | Access control | W7 | security-compliance | review | #68 | authz matrix test over every route; abuse holds admin routes (FEATURE_ABUSE_RULES, off) |
| F17.4.08 | Security | Signature verification | W7 | security-compliance | review | #68 | relay tamper tests; rotation helper tests |
| F17.4.09 | Security | Rate limiting | W7 | security-compliance | review | #68 | rate-limit table test, write backstop, faucet/referral abuse rules, play limits + cool-off (FEATURE_PLAY_LIMITS, off) |
| F17.4.10 | Security | Transaction verification | W7 | security-compliance | review | #68 | relay tamper tests; ADR 0036; research notes |
| F17.5.01 | Reliability | What happens when an API fails? | W7 | observability-reliability | partial | #63 | Existing offline screen + degraded banner + runbook. No retry-then-cached-view behaviour was built |
| F17.5.02 | Reliability | What happens when a transaction is delayed? | W7 | observability-reliability | partial | #63 | Runbook only; relies on existing pending-ticket and relay behaviour, no new test |
| F17.5.03 | Reliability | What happens when an oracle becomes stale? | W7 | observability-reliability | review | #63 | Health degraded, degraded banner, rounds void; test + oracle-stale runbook |
| F17.5.04 | Reliability | What happens when a WebSocket disconnects? | W7 | observability-reliability | review | #63 | Reconnect then /state polling (e2e); runbook websocket-disconnect |
| F17.5.05 | Reliability | What happens when a background job fails? | W7 | observability-reliability | review | #63 | job_runs rows + dead-letter view in /admin/ops; test + runbook job-failing |
| F17.5.06 | Reliability | What happens when a user submits the same request twice? | W7 | observability-reliability | review | #63 | Idempotency keys on relay, faucet, posts; double-click e2e; runbook duplicate-requests |
| F17.5.07 | Reliability | What happens when a service becomes unavailable? | W7 | observability-reliability | review | #63 | Helius, Pyth, PostHog, Turnstile down: app still plays (e2e); runbook dependency-down |
| F17.6.01 | Data Integrity | Blockchain transactions | W1 | indexer | review | #13 | indexed_txs + chain_events with deterministic ids; full rebuild from chain |
| F17.6.02 | Data Integrity | Ticket records | W1 | indexer | review | #13 | Tickets survive account close (claim closes them); verify vs chain counts |
| F17.6.03 | Data Integrity | Player records | W1 | indexer | review | #13 | /players/:wallet/tickets and /summary from tickets; profiles workstream adds the rest |
| F17.6.04 | Data Integrity | Vault records | W1 | indexer | review | #13 | pools + rounds checked against live accounts by reconcile |
| F17.6.05 | Data Integrity | Settlement records | W1 | indexer | review | #13 | result_mask, pot, winners, carry checked by reconcile; drift repaired and logged |
| F17.6.06 | Data Integrity | Tournament records | W1 | indexer | partial | #13 | Not built: no tournament accounts yet (Wave 3+) |
| F17.6.07 | Data Integrity | Community records | W1 | indexer | partial | #13 | Not built: communities are off-chain app data (Wave 3+) |
| F17.6.08 | Data Integrity | Analytics records | W1 | indexer | partial | #13 | Not built: PostHog is analytics only; stats read model is a later workstream |
| F17.7.01 | Privacy And Community Safety | Privacy controls | W3 | moderation | review | #38 | sessions list + sign out everywhere, data export, blocks, guidelines; DM/follow privacy toggles come from social-graph |
| F17.7.02 | Privacy And Community Safety | Secure messaging | W3 | moderation | review | #38 | ADR 0013 decision 5: server-side protected, not end-to-end; blocked pair answers 404 |
| F17.7.03 | Privacy And Community Safety | User blocking | W3 | moderation | review | #38 | blocks both ways, hooks sever follows |
| F17.7.04 | Privacy And Community Safety | Community moderation | W3 | moderation | partial | #38 | partial: scope policy registry is live; communities registers its policy |
| F17.7.05 | Privacy And Community Safety | Reporting | W3 | moderation | review | #38 | report flow end to end (UI, API, queue, e2e) |
| F17.7.06 | Privacy And Community Safety | Spam prevention | W3 | moderation | review | #38 | rate limits, new-account limits, heuristics, link checks |
| F17.7.07 | Privacy And Community Safety | Data retention policies | W3 | moderation | review | #38 | retention job (reports 180d, removed text 30d, log 1y), data export |
| F17.7.08 | Privacy And Community Safety | Account security | W3 | moderation | review | #38 | sessions page, sign out everywhere, rate limits, guidelines |
