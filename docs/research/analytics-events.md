# Analytics events (PostHog)

Researched 2026-12-04 for the app-foundation workstream. The code is in `app/src/lib/analytics.ts`, `flags.ts` and `errors.ts`. PostHog was chosen in [ADR 0001](../adr/0001-free-platform-choices.md) (free: 1M events, 5k session recordings, 1M flag requests and 100k exceptions a month).

## What it answers

1. **Does the landing page convert?** landing → practice → app → first ticket.
2. **Where do buys fail, and why?** submitted vs confirmed vs failed, by reason and wallet kind.
3. **Does tailing spread?** shares → tails.
4. **Do players come back for the reveal?**

## Switches and privacy

- **No key, no PostHog.** Without `VITE_POSTHOG_KEY` at build time, `posthog-js` is never loaded, and every `track` call is a no-op. Forks and local builds send nothing.
- **Do Not Track and Global Privacy Control are respected.** If `navigator.doNotTrack === "1"` or `navigator.globalPrivacyControl === true`, nothing loads (`doNotTrack()`), and PostHog's own `respect_dnt` is also on.
- **Loaded on demand.** `posthog-js` is a dynamic `import()`, so it's a separate file that downloads after the page is up. Calls made before it arrives are queued (at most 100) and sent once it loads.
- **Session replay masks inputs** (`maskAllInputs: true`). Every element that shows a wallet address carries `data-addr` (and most also `.mono`), and `maskTextSelector: ".mono, [data-addr]"` masks their text. The explorer link, whose URL holds the address, carries `data-addr-link` and is blocked from replay (`blockSelector`). Labels for screen readers name "the player you tail" rather than the address. New screens that show an address should add `data-addr`.
- **Person profiles only for identified players** (`person_profiles: "identified_only"`). Anonymous landing visits don't create people.
- `autocapture` is off. Only the events below are sent, plus page views on route changes (`capture_pageview: "history_change"`).

## Identity

`identify(walletAddress, { wallet_kind })` runs when the app knows which wallet is in use (the burner, or a connected Phantom or Solflare). It runs again when the player switches wallets. A wallet address is public on chain and holds only devnet play money. We never send names, emails or IP-derived data ourselves.

## Events

All names are `object_verb` in snake case, matching the roadmap. Properties are small and flat.

| Event | When | Properties |
|---|---|---|
| `landing_viewed` | the landing page loads | `referrer` (host only) |
| `practice_started` | the first call is set in the practice vault | |
| `practice_completed` | the practice vault finishes opening | `hits` (0–5), `skipped` |
| `wallet_connected` | the app starts with the burner, or a wallet connects | `kind` (`burner`/`standard`), `new` (burner just made), `wallet` (name) |
| `faucet_claimed` | play-USDC arrives | `auto` (first-visit top-up or a tap) |
| `ticket_built` | the fifth call is set | `picks` (0–31), `round` |
| `ticket_submitted` | the relayer accepted the ticket | `round`, `tail`, `wallet` |
| `ticket_confirmed` | the round server shows the ticket | `sig` |
| `ticket_failed` | the buy failed, or the ticket wasn't seen within a minute | `reason`: `round_locked`, `wallet_rejected`, `wallet_changed_tx`, `not_seen`, `error`; plus `round`, `tail`, `wallet` |
| `ticket_tailed` | a tail was submitted | `round`, `wallet` |
| `reveal_viewed` | a reveal finished | `round`, `won`, `best`, `voided` |
| `share_clicked` | Share on a receipt or ticket; with the `sharing` flag, a channel in the share sheet | `method` (`sheet`/`copy`), `round`; share sheet: `kind` (ticket, vault_result, profile, invite…), `channel` (`x`/`telegram`/`discord`/`native`/`copy`) |
| `install_prompted` | the player tapped Install | |
| `installed` | the browser reports the app installed | |
| `insights_viewed` | `/insights` opens (flag `insights`) | |
| `insights_searched` | a vault history search is submitted | `has_dates`, `has_result`, `crowd`, `market`, `has_keyword` (no search text, so nothing personal is sent) |
| `round_viewed` | a `/vault/:roundId` page opens with insights on | `round_id` |
| `export_clicked` | an export button on `/insights` | `dataset` (`rounds`/`crowd`/`prices`), `format` (`csv`/`json`) |
| `quest_claimed` | a player claims a finished challenge's XP on /quests (progression flag) | `quest` (challenge id), `xp`, `again` (a repeat claim) |

The list lives in `EVENTS` in `analytics.ts`. `track()` only accepts those names, so a typo fails the typecheck. When the server-side event envelope (`packages/shared/src/events.ts`) grows client events, these names should be reused there.

### The main funnel

`landing_viewed → practice_started → practice_completed → wallet_connected → faucet_claimed → ticket_built → ticket_submitted → ticket_confirmed`

## Feature flags

`useFlag(name)` reads a flag in a component and re-renders when flags arrive. The order is:

1. A local override from a link: `?flags=wallet-connect,wallet-link` turns them on in this browser, `?flags=-wallet-connect` turns one off. Overrides are saved in `safecrack.flags.v1`.
2. PostHog's value.
3. Off.

| Flag | Gates |
|---|---|
| `wallet-connect` | Phantom, Solflare and other wallets on the You tab |
| `wallet-link` | linking the burner to a connected wallet |
| `sign-in` | Sign In With Solana with the wallet in use (works where the Worker serves the app) |
| `turnstile` | reserved for Turnstile on the faucet (platform-core accepts `turnstileToken`) |
| `realtime_vaults` | live vault counts over the VaultRoom socket (`useVaultRoom`); `/state` keeps polling as the fallback |
| `insights` | `/insights`, the Insights tab and the new `/vault/:roundId` page; the Worker side also needs `FEATURE_INSIGHTS=on` ([ADR 0008](../adr/0008-insights-exports.md)) |

Unfinished work ships behind a flag that is off, so `main` is always demoable.

## Errors

- PostHog captures uncaught errors and rejections (`capture_exceptions: true`).
- If `VITE_SENTRY_DSN` is set, errors also go to Sentry. We POST Sentry's envelope format straight to its endpoint, without loading the SDK, and send at most 20 per page load.
- The screen error boundary and unexpected buy failures call `reportError(err, where)`.

## Limits

- 1M events a month free. At about 15 events per player session, that's around 65k sessions a month before the cap. PostHog stops ingesting rather than billing when there's no card.
- Session replay is 5k recordings a month free. Sampling can be set in PostHog's project settings without a deploy.

## Sources (read 2026-12-04)

- PostHog JS config options (`person_profiles`, `respect_dnt`, `capture_pageview`, `capture_exceptions`, `defaults`): https://posthog.com/docs/libraries/js/config
- Session replay privacy (`maskAllInputs`, `maskTextSelector`): https://posthog.com/docs/session-replay/privacy
- Feature flags in JS (`isFeatureEnabled`, `onFeatureFlags`): https://posthog.com/docs/libraries/js/features
- Error tracking: https://posthog.com/docs/error-tracking/installation
- PostHog pricing and free tier: https://posthog.com/pricing
- Sentry envelope format: https://develop.sentry.dev/sdk/data-model/envelopes/
- Global Privacy Control: https://globalprivacycontrol.org/
