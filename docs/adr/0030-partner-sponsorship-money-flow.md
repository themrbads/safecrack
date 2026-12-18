# 0030. Partners: the sponsorship money flow, approval and API permissions

- Status: accepted (2026-12-06)
- Decides: roadmap Parts 8.6, 9.6 and 16 (tracker rows F8.6.*, F9.6.*, P16.*)
- Deciders: partners workstream, under ADR 0001 (free tiers only) and ADR 0002 (chain owns money, D1 is a read model)
- Research: [partner-sponsorship-models.md](../research/partner-sponsorship-models.md), [partner-abuse-and-impersonation.md](../research/partner-abuse-and-impersonation.md)

## Context

Partners want to put their own prize in a vault and see what it did. Roadmap 17.1 says the program owns money. The Worker has a hot key for the faucet and must never become a partner's custodian.

## Decision

1. **The Worker never holds or moves partner money.** A sponsored prize is the partner's wallet signing `fund_pot` on the sponsored pool. The proof is a `PotFunded` row in `chain_events` (pool, funder, amount, signature). The dashboard lists those and links the signature to an explorer. A `PotFunded` counts only when the funder is the partner's **owner** wallet. Editors do not count: an owner can add any wallet without its consent, so counting them would let a partner claim someone else's gift. Any other funder is **not credited**.
2. **Approval first.** A partner is `pending` until an admin (`ADMIN_WALLETS`) approves; `suspended` takes it down at once. Every decision is written to `partner_audit` (who, when, what, note). At most 20 approvals a day.
3. **Sponsored vaults are an admin step.** A partner files a campaign request (`partner_campaigns`, status `requested`): theme, start, length, funding plan. An admin approves it and creates the pool with `scripts/partner-vault.mjs` (vault-modes' pool tooling, canary first), then records the pool address on the campaign (`active`). At most 3 campaigns open per partner. Devnet play-USDC only.
4. **Rewards are XP and a badge**, sent as progression external events with ids `partner:<campaign>:<wallet>:<played|won>`. Replays are no-ops.
5. **API permissions are key scopes, not a second system.** public-api checks scopes and tier. The admin records a grant in `partner_key_grants` (key id, scopes such as `partner:campaign:read` and `partner:analytics:read`, tier `partner`); public-api's middleware reads it. The dashboard only shows what was granted. A suspended partner's grants are ignored. Until public-api's foundation merges, the grant is stored and shown but not enforced.
6. **No custom domains** (they cost money). Branding is a theme layer (accent, tagline, logo) on the shared UI components, served at `/p/:slug`.
7. **Flag:** `FEATURE_PARTNERS`; anything but `"on"` gives 404 on every partner route and renders no partner branding.

## Consequences

Slower than self-serve, but a mistake can't lose money and a fake partner can't appear. When real money arrives, this ADR must be reopened: funding proof by event is still the right shape, but the approval and audit steps become legal controls.
