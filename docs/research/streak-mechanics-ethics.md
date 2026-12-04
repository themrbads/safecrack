# Streak mechanics and their ethics

Workstream: progression · Written 2026-12-04 · Used by `workers/platform/src/progression/fold.ts`, `app/src/features/progression/`, [ADR 0009](../adr/0009-streaks-and-xp-rules.md)

## The problem

Streaks are one of the strongest habit tools in apps: Duolingo credits its streak with much of its daily retention. In a game where each ticket costs play-USDC, the same tool can push people to play when they don't want to, or to chase losses. Safecrack is on devnet with play money today, but the roadmap grows it, so the design has to be safe now.

## How streaks work

A streak counts consecutive units (days, rounds) where something happened. What matters is:

1. **What counts as a unit**, and what breaks it.
2. **Forgiveness**: can one slip be repaired?
3. **How it's shown**: neutral numbers, or warnings and countdowns.

### Research on forgiveness

Silverman and Barasch found that when a streak breaks, people often give up on the goal entirely ("what the hell" effect), and that letting people *repair* a broken streak keeps them going. Duolingo's "streak freeze" is the best-known version: a saved day that covers one miss automatically.

### Where streaks become harmful

The UK Gambling Commission's online games design rules (2023) target features that speed play or make it harder to stop: auto-play, celebrating losses as wins, and pressure to keep playing. Its guidance names features that "encourage or prompt" more play. Streak warnings ("your streak ends in 2 hours!") and loss-chasing prompts ("win it back") are exactly that kind of pressure. Red, urgent styling makes it worse.

## Safecrack's rules

- **Two streaks**:
  - *Good rounds in a row*: rounds where the player's best ticket got at least 3 of 5 right. Skipped rounds don't break it, so there's no reason to play every 15 minutes to protect it. A round under 3 ends it, calmly.
  - *Days played in a row*: UTC days with any played vault.
- **Rest day**: one per week played, held at most one, used automatically for a single missed day.
- **Voided rounds are neutral**: the player did nothing wrong when an oracle or crank failed.
- **Calm display**: the app shows the current number, the best and "1 rest day saved". No countdowns, no red, no notifications about streaks ending, no prompt to buy more after a miss. Unit tests check the streak text never contains words like "lose" or "hurry".
- **Responsible play line** on the challenges page: XP and badges have no cash value and never change a payout; take a break whenever you like.
- **Ticket XP is capped per day** (20 tickets), so grinding more tickets doesn't keep paying in XP.
- **Claims close with the period** (a claim after it ends is refused, a repeat of an earlier one is still a no-op), so a claim can't be farmed late. To keep this from feeling like pressure, the page shows only "New set in 4 h" and the challenge's own progress, nothing about what could be missed.

## Limits

- Streak "breaks" are computed at read time (`liveStreaks`), so nothing has to run at midnight and no streak can be lost to a failed job.
- The rules are versioned (`RULES_VERSION`); changing them refolds history.

## Alternatives

- **Break on any losing round**: punishes luck in a prediction game; rejected.
- **Buyable freezes**: turns a habit tool into a sales tool; rejected.
- **Streak notifications**: out of scope; if notifications add them, they must stay informational (no urgency).

## Sources

- Duolingo blog, "How Duolingo's streak builds habit", read 2026-12-04: https://blog.duolingo.com/how-duolingo-streak-builds-habit/
- UK Gambling Commission, "Online games design and reverse withdrawals" consultation response (2023), read 2026-12-04: https://www.gamblingcommission.gov.uk/consultation-response/online-games-design-and-reverse-withdrawals/ogdrw-introduction
- J. Silverman and A. Barasch, "On or Off Track: How (Broken) Streaks Affect Consumer Decisions", Journal of Consumer Research, 2023.
- Mobbin, streak pattern survey across apps (UI patterns for streak displays), read 2026-12-04: https://mobbin.com/
