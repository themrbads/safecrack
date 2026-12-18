# UI audit, 2026-12-06

What the app looks like today, screen by screen, against `UI-STANDARDS.md`. Taken with `app/e2e/ui-audit.spec.ts` (every route at 1440 and 400 px, light and dark, flags on, every non-game API answering 503 so each screen shows its failed-load state). Re-run it with
`UI_AUDIT=/some/folder wt run npx playwright test ui-audit --workers=2 --project=desktop`.
It writes screenshots plus `audit-1440.json` and `audit-400.json` (h1 count, small tap targets, sideways scroll, distinct button and input looks per screen).

## What is already good
- Tokens are solid: OKLCH, light and dark, a real type and space scale. Nothing sideways-scrolls on any screen at 400 px.
- The header, the bottom tab bar on phones, the vault door and the pins are consistent and distinctive.

## Inconsistencies found (and the PR that fixes each)

| # | Finding | Where | Fix |
|---|---|---|---|
| 1 | **No h1 on 20 of 21 screens.** Page titles are h2; only Modes has an h1. Screen readers get no page title. | every routed screen | `PageHeader` per screen (each PR) |
| 2 | **Raw error text reaches people** ("down", "Couldn't load the board: down"). | Discuss, Leaderboard, others | `ErrorState` with plain words; no `error.message` on screen |
| 3 | **Failed loads look different on every screen**: a red note with an underlined "Try again" link (Notifications, Discuss, Chat), a plain line, or nothing. | all data screens | `ErrorState` / `Notice` + a real Try again button |
| 4 | **Loading is a blank, a bare "Loading…", or a local grey block** (`.dz-skeleton`, `.sk`). | Chat gate, Discuss, shell | `SkeletonGroup` |
| 5 | **Tap targets under 44 px** on every screen at 400 px: text links (17 to 23 px tall), small buttons (36 px), switches (26 px), checkboxes (13 px), tabs (39 px). | all | shared parts are 44 px on touch; migrations replace the raw ones |
| 6 | **Four looks for a text field**: bg-2 plus 1px line (Discuss), bg-3 inset ring (Communities), raw native (Leaderboard select, Insights date inputs), 32 px tall (You, Leaderboard). Radios and checkboxes are the browser's default. | Discuss, Communities, Leaderboard, Insights, You | `Field` + `Input` / `Select` / `Checkbox` |
| 7 | **Tabs built three ways**: `.tab` (header), `.dz-tab` (Discuss), `.chat-tab`, `.cm-modes`, `.seg` radios (You, Leaderboard). | Discuss, Chat, Communities, You, Leaderboard | `Tabs` |
| 8 | **Cards built five ways** (`.cm-card`, `.mod-card`, `.ins-card`, `.mode-card`, `.shared`), each with its own border, radius and padding. | Communities, Safety, Insights, Modes, Tail | `Card` |
| 9 | **At 1440 every screen is a left-aligned 880 px column with the right 40 % empty.** The site reads as a phone screen on a desktop. | all but Vault | `Page` widths; two columns and grids where content allows |
| 10 | **Buttons**: chips used as buttons (community topics, 40+ px tall pill-ish rectangles), `btn-link` used for actions ("Try again", "Open", "Bookmarks"), ghost vs. primary used without a rule. | Communities, You, Discuss, Safety | `Button` variants; links only navigate |
| 11 | **"Coming soon" pages are three different layouts** (placeholder, chat gate, flag-off notes). | Placeholder, Chat, Insights, Communities | `EmptyState` (done in PR 2) |
| 12 | **Hand-made modals and sheets**: the reveal, the report dialog, the chat sheet, the guidelines gate each have their own overlay CSS, z-index and focus handling. | Reveal, Safety, Chat | `Sheet` |
| 13 | **Colour used loosely**: the You page's Communities button floats against the ledger; red banners used for non-errors; toast styles split between `.toast` and `.unlock-toast`. | You, Modes, Progression | `Notice` tones, `Toast` |
| 14 | **Z-index and radius and size literals** in feature CSS (`z-index: 10/20/30/40/50`, raw px for fonts and gaps). | styles.css, feature CSS | tokens (shell done in PR 2; features follow) |
| 15 | **Header gets crowded on a phone**: logo, bell, theme, sound, level chip, balance. | shell | check in the shell PR after the level chip migrates |

## Bug found on the way
With the `progression` flag on and the progression server unreachable (not just 503: an unexpected body), the whole app shows React Router's "Unexpected Application Error" (`Cannot destructure property 'level' of 'e.level'`) from the header's level chip. The chip sits outside the screen error boundary. Flagged to the progression owner; the shell PR will wrap the chip.

## Plan (small PRs, one area each)
1. **Shell and states** (PR 2): toasts, error and loading states, banners, placeholders, chat gate; z-index tokens.
2. **You and Settings**: PageHeader, ledger as `StatGrid`, `Switch`, `Tabs` for appearance.
3. **Notifications and Safety**: inbox as `List`, prefs as `Switch`, report dialog as `Sheet`.
4. **Discussions and Chat**, 5. **Communities and Modes**, 6. **Leaderboards and Insights**, 7. **Progression, Reveal, Ticket builder, Vault, Tail, Live** (last: the game's own surfaces, most care).
Each PR deletes the CSS it makes unused and attaches the screenshots from the checklist.
