# Profile privacy when every ticket is public on chain

Written 2026-12-04 by the profiles-stats workstream. Used by [ADR 0010](../adr/0010-avatar-storage-and-handle-rules.md).

## The problem

Every Safecrack ticket is a Solana account owned by the player's wallet, and every buy and claim is a public transaction. Anyone with an explorer can list a wallet's tickets, its picks, and what it won. A profile adds a name, a picture and a bio on top of that. The question is what "private" can honestly mean when the base data is public by design.

## How the leaks happen

- **The address is the join key.** Once a handle is shown next to an address, anyone can paste the address into an explorer and see the wallet's whole history: other apps, other tokens, other games. Hiding the address only helps if no response ever puts the two side by side.
- **Lookups by address undo hiding.** If `/profiles/by-wallet/<address>` returns the profile of a hidden wallet, anyone who knows the address learns the handle. The same goes for a card lookup keyed by address.
- **Explorer links carry the address.** A ticket account or transaction signature leads straight to the wallet in one click, so history must stay owner-only for a hidden wallet. Its pagination can expose the same identifiers.
- **Timing and amounts.** Even without addresses, "bought a ticket in vault 1234 at 14:02 with picks YNYNY" can be matched against chain data. Amounts, exact stats, and participation timelines can also identify a wallet. Other viewers see the profile identity without its history, chain-derived sections, stat details, or time series.

## What we do

| Setting | Effect for other people | What it cannot do |
|---|---|---|
| Wallet hidden | No address in any response; by-address profile lookup is a 404; a card fetched by address comes back blank; history, stats, and their pagination are owner-only | Hide tickets from the chain |
| Profile private | Profile page, stats and history are a 404 | Hide the person's name in chat or discussions where they posted |
| Hide from boards | Leaderboards skip the wallet (read by the leaderboards workstream) | Hide tickets from the chain |

Every check runs on the server with the viewer's session wallet. The owner always sees everything.

## Alternatives considered

- **Fresh wallets per player** (privacy by rotation): works, but it's the player's choice, and the burner wallet already gives new players a fresh address. We mention it in the app copy.
- **Zero-knowledge or shielded tickets**: out of scope for a devnet game and would change the program, which owns money.
- **Hashing addresses in responses**: a hash of a public key is still a stable id that can be matched, so it gives a false sense of privacy.

## How it fits Safecrack

The program stays the source of truth. Profiles are off-chain app data that can only add a name, never change a result. Privacy settings shape what our API shows, and the app tells the player plainly that the chain shows their tickets anyway.

## Sources (read 2026-12-04)

- Solana docs, accounts and transactions: https://solana.com/docs/core/accounts
- Solana Explorer (what anyone can see for an address): https://explorer.solana.com
- Cloudflare R2 pricing and the payment-method requirement: https://developers.cloudflare.com/r2/pricing/
- Cloudflare D1 limits (bound parameters per query): https://developers.cloudflare.com/d1/platform/limits/
- OWASP, Insecure Direct Object Reference (lookups by id that skip an access check): https://cheatsheetseries.owasp.org/cheatsheets/Insecure_Direct_Object_Reference_Prevention_Cheat_Sheet.html


## Blocking an author without learning their wallet

The settings list and data export use the current wallet visibility directly in a D1 join, so the five-second profile card cache cannot reveal a wallet that has just been hidden. Hidden blocks show a neutral label. Each block row gets a random 16-byte reference. Unblocking matches that reference and the session wallet. The same index scopes and pages exports without disclosing wallet addresses in cursors. This adds one field and an index to the existing blocks table and uses the existing request and D1 limits. References cost no per-row cryptographic work in the Worker. Public rooms still hide blocked authors in the client. A block created from chat stores the room’s existing alias beside its reference so the saved filter stops when that block is removed.

Sources checked 2026-12-05. [SQLite random identifiers](https://sqlite.org/lang_corefunc.html#randomblob) · [SQLite ALTER TABLE](https://sqlite.org/lang_altertable.html) · [D1 SQL statements](https://developers.cloudflare.com/d1/sql-api/sql-statements/).
