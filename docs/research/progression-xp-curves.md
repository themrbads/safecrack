# Progression systems and XP curves

Workstream: progression · Written 2026-12-04 · Used by `packages/shared/src/progression.ts`, `workers/platform/src/progression/fold.ts`, [ADR 0009](../adr/0009-streaks-and-xp-rules.md)

## The problem

Players want to see that time spent in Safecrack adds up to something. A level, a bar that fills and badges for real milestones do that. The hard parts: picking a curve that feels fast early and fair later, deciding what earns XP without rewarding spending, and making the numbers verifiable.

## How progression systems work

A **game loop** is the small cycle a player repeats (make five calls, wait, see the result). A **progression system** sits on top and turns many loops into long-term goals: XP (experience points) is the running score, a **level** is XP bucketed into steps, **achievements** (badges) mark specific feats, and **challenges** give a short-term target for today or this week.

### XP curves

The curve says how much total XP each level needs. Common shapes (Aversa, 2017):

- **Linear** (`100 × L`): every level costs the same. Players hit levels constantly at first, then it feels like a treadmill with no change in pace.
- **Quadratic** (`a × (L − 1)²`): each level costs a fixed amount more than the last. Early levels arrive in minutes, later ones over weeks. Easy to invert (`L = floor(sqrt(xp / a)) + 1`), so anyone can check it.
- **Exponential** (`a × b^L`): each level costs a percentage more. Good for RPGs with exponential power growth; for a habit game it creates a wall where a level takes months.

Safecrack uses quadratic: `100 × (L − 1)²`, max 100. Level 2 at 100 XP (about one session of tickets), level 5 at 1,600, level 10 at 8,100. Each level costs 200 more XP than the previous one. Tests check the curve is strictly increasing and that `levelForXp` is its exact inverse at every boundary.

### What earns XP

Rules that reward *playing well and regularly* rather than *spending more*:

- A base amount per ticket plus per correct call, so skill counts.
- A daily cap on ticket XP (20 tickets), so buying 200 tickets isn't 10× the progress.
- Streak steps that grow and then flatten (`min(n, 5)`), so long streaks feel good without becoming the only thing that matters.
- Badges in bronze/silver/gold ladders with clear thresholds and minimum sample sizes (accuracy needs 50 calls; SOL/BTC mastery needs 100 calls on that asset), so one lucky round doesn't earn "65% caller".

### Achievement design

Good badges are specific, visible before they're earned ("Next to aim for"), and provable. Each earned badge stores the round and the entry/settle signatures, so a profile can link to the transaction. Seasonal badges exist once per season (`id@season`), and the season dates live in a `seasons` table so they can change without a deploy.

## Limits and costs

- All of this is computed by a cron fold in the Worker (10 ms CPU shared). The fold is plain arithmetic over a few rows; the budget test measures about 300 D1 rows written per 30-player round.
- XP must never affect payouts. It's stored off-chain in D1 and rebuilt from chain data.

## Alternatives

- **Exponential curve**: rejected (late-game wall).
- **XP for money in the pot**: rejected (rewards spending, conflicts with responsible play).
- **On-chain XP** (a program account per player): costs rent and transactions for something that is derivable; may come later as a credential (the `credential_ref` column is reserved).

## Sources

- Davide Aversa, "Gamedesign math: RPG level-based progression", 2017, read 2026-12-04: https://www.davideaversa.it/blog/gamedesign-math-rpg-level-based-progression/
- Duolingo blog, "How Duolingo's streak builds habit", read 2026-12-04: https://blog.duolingo.com/how-duolingo-streak-builds-habit/
- Roadmap Part 3.3, 3.4 and 10.1 (`docs/vision/master-roadmap.md`).
