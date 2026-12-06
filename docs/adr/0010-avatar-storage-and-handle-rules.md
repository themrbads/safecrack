# 0010. Profiles: handle rules, privacy fields, preset avatars (no uploads yet)

- Status: accepted (2026-12-04)
- Decides: roadmap Part 4.1 and 4.2 (tracker rows F4.1.*, F4.2.*, P02.*), avatar storage from the profiles-stats brief, and the profile card that Wave 3 uses (wave3-contracts.md, contract 6)
- Deciders: profiles-stats workstream, under ADR 0001 (free tiers only) and ADR 0002 (D1, SIWS sessions)
- Research: [profile-privacy-public-chains.md](../research/profile-privacy-public-chains.md)

## Context

Players need a name other than a wallet address, a way to hide the address, and a picture. Every later feature (chat, discussions, communities, notifications, boards) shows people, so all of them need one way to turn a wallet into "how this person is shown". Uploading pictures needs object storage. Cloudflare R2 has a free allowance, but turning R2 on asks for a payment method on the account, and AGENTS.md rules out anything that needs a card.

## Decision

1. **Profiles are off-chain app data** in the D1 table `profiles` (migration 0007), one row per wallet, created on first use after Sign In With Solana. Nothing in it decides money.
2. **Handles** (`packages/shared/src/handles.ts`, the same code on the Worker and in the app):
   - lowercase `a-z 0-9 _`, 3 to 20 characters, at least one letter, no `_` at the ends and no `__`;
   - a reserved list (app routes, authority words such as admin and support, partner brands) and a "looks official" substring check;
   - refused if it looks like a wallet or signature prefix (14+ base58 characters with a digit), so nobody can pose as an address;
   - the reserved and "looks official" checks run on a look-alike key (`handleKey`: lowercase letters and digits only, with 0 1 3 4 5 7 read as o i e a s t), so `safe_crack`, `adm1n` and `s4fecrack` are caught;
   - unique by that key as well as by the handle (D1 `UNIQUE` on both; a clash is `409 {problem: "taken"}`), so `her1s` can't sit next to `heris`;
   - optional, and changeable once every 7 days;
   - a released handle is held for its previous owner for 30 days (`handle_history`), so old `/u/<handle>` links and @mentions can't be taken over. Anyone else gets `409 {problem: "recently_used"}`.
3. **Text fields** are plain text: display name up to 32, bio up to 160. Control, zero-width, text-direction (including U+2066–2069), U+2060, U+FEFF and soft-hyphen characters are stripped on write. The app escapes on render. A display name is checked too, because it shows before the handle: it may not be empty after stripping, contain @, be reserved or look official, or read as another player's current or held handle.
4. **Privacy fields**: `wallet_visibility` public or hidden, `profile_visibility` public or private, `hide_from_boards`.
   - Private profile: a 404 to everyone but the owner.
   - Hidden wallet: never in any response to others, a lookup by that address is a 404, and a card fetched by that address comes back blank, so the handle and the address are never tied together. History, stats, and chain-derived sections are visible only to the owner, since exact timestamps, amounts, signatures, and pagination can link the handle back to the wallet.
   - The app says plainly that tickets stay public on chain whatever these settings say.
5. **Profile card** (`ProfileCard` in shared, `getProfileCard(env, wallet, viewer?)` and `getProfileCards(env, wallets, viewer?)` in `workers/platform/src/profiles/cards.ts`, `GET /api/v1/profiles/cards?wallets=` for the app). It applies the privacy fields for the viewer. One D1 round trip for up to 90 wallets per statement. The isolate cache is 5 s (`PRIVACY_LAG_MS`) because it holds the privacy columns: after an edit, other isolates serve the old setting for at most 5 s. Public reads have a per-IP isolate rate limit, and a handle that doesn't fit `^[a-z0-9_]{3,20}$` is a 404 without a lookup.
6. **Avatars are presets**: `ring-0` to `ring-11`, the five-arc Safecrack ring in brand colours, drawn by the app from the id. No file storage, nothing to moderate, nothing to pay for. Uploads wait for R2 (HUMAN-NEEDED: turning R2 on needs a card on the Cloudflare account). If that's ever done, uploads add an `avatar_url` column and go through moderation's content adapter for `profile`.
7. **Feature flag**: the Worker enables `/api/v1/profiles` routes only when `FEATURE_PROFILES=on` (production starts off, staging on). The app hides the pages behind the PostHog flag `profiles`.

## Consequences

- A handle is a name, not an identity proof. Anything that matters (money, results, verified achievements) still points at a wallet or a transaction signature.
- Wave 3 features keep the wallet server-side and send clients the card. Sending both would undo a hidden wallet.
- A private profile still shows its handle and avatar in chat and discussions, because the person chose to post there. Only the profile page and its stats are hidden.
- Twelve presets are enough to tell people apart in a list, not enough to express much. Uploads are the first thing to add if R2 is ever turned on.
