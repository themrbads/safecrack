# 0032. Partner analytics privacy

- Status: accepted (2026-12-06)
- Decides: roadmap 8.6.13, 8.6.14, 9.6.05

## Decision

- Partners see **counts only**: views, embed views, link clicks, sign-ups, tickets, unique players, pot added, per campaign per day. No per-player row exists in any partner table.
- Any player count under 5 is shown as "fewer than 5" (the API returns `null`), and the derived ticket count of that day is hidden with it, so a single player can't be picked out.
- Link clicks come from a tiny redirect that increments an in-isolate counter, flushed once a minute. No cookies, no IP stored.
- Pages and the dashboard never show a wallet, a hidden player's handle or pick data. The competition page uses `getProfileCards` and never serialises the wallet map keys.
- The rollup writes at most one upsert per campaign per minute and uses at most 2 D1 calls per tick.
