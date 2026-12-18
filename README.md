# Safecrack

**Every 15 minutes a vault locks on Solana. Make five yes/no calls on SOL and BTC. Get all five right and you crack the pot. Nobody cracks it? It rolls over and grows.**

- **Play now (devnet, play money):** https://safecrack.playsafecrack.workers.dev/play/ (no sign-up: a burner wallet and 50 play-USDC are made for you, and we pay the network fees)
- **Demo video (2:32):** https://youtu.be/Up4UjDsVO7w
- **Technical walkthrough (2:13):** https://youtu.be/zDBbAUrBpfo
- **Landing page:** https://safecrack.playsafecrack.workers.dev/
- **Program (devnet):** [`67nwVm5dXGVisTGkMoNLTa1wNu8uPeciFGuCe8mF7S9n`](https://explorer.solana.com/address/67nwVm5dXGVisTGkMoNLTa1wNu8uPeciFGuCe8mF7S9n?cluster=devnet)
- **Status page:** https://safecrack.playsafecrack.workers.dev/play/status

Built for the Solana *Perps and Prediction Markets* hackathon (3 to 8 Dec 2026). Everything in this repo was written during the hackathon.

## What it is

A carryover combo pot, like horse racing's Pick 6, for five quick calls:

- Every 15 minutes a **vault** asks five **calls**: SOL ends higher? BTC ends higher? SOL beats BTC? SOL moves more than 0.17%? BTC moves more than 0.13%?
- A **ticket** is five picks and costs 5 play-USDC. Tickets that get all five right split the **pot**.
- If nobody gets all five, the **whole pot rolls into the next vault**. There is no house cut on the pot. After 8 held vaults a safety valve pays the best score.
- **Call prices (PREDICT pm-AMM).** Every other vault opens a [pm-AMM](https://predict-pm-amm.dev) market for each of its five calls. The price is the crowd's chance of YES; use it to build your ticket, or trade a single call. Markets resolve from the same on-chain Pyth result the vault settles with. See [docs/research/pm-amm.md](docs/research/pm-amm.md) and [ADR 0038](docs/adr/0038-call-markets-pm-amm.md).
- Around the game: tail someone's ticket in one tap (the poster earns 5%), head-to-head duels with on-chain escrow, teams, tournaments, communities and chat, Blinks to buy a ticket from a post, an AI assistant and AI market briefs.

## Why it's fair

No server decides who wins. The program reads Pyth's price accounts on chain (owner, discriminator, full verification, feed id, confidence within 0.5%), stores the first price in each window, scores every ticket and pays winners from the vault. Anyone can check any vault in the explorer, and the app's indexer rebuilds its read model from chain and verifies it round by round (`scripts/reindex.mjs`).

## Stack

| Part | What |
|---|---|
| `programs/safecrack` | Anchor 1.2 program: pools, rounds, tickets, Pyth reader, carry and valve maths, duel and tournament escrows. LiteSVM tests. |
| `workers/platform` | Cloudflare Worker (free tier): API, fee relayer, indexer, Durable Objects for live vaults and chat, D1 read model, Queues, Workers AI. |
| `app` | React PWA, light and dark, 400 px to 1440 px, one shared UI system. |
| `ops` | Node crank (opens, prices, settles and pays every vault) and the pm-AMM call-market keeper. |
| `packages/shared` | Types, zod schemas, event names and leg maths shared by all of the above. |

Tests: 93 on-chain (LiteSVM), 1,800+ Worker, 300+ app unit, 560+ end-to-end (Playwright). Everything runs on free tiers.

**Devnet and play money only.** Play-USDC has no cash value. Still to do: an audit, mainnet with real USDC, and moving the call-market keeper off a laptop.

## How a round settles

1. The crank opens each round shortly before it starts taking tickets. Rounds overlap: one takes tickets while the previous one runs.
2. At the round's lock time, and again at its end time, anyone can call `record_price`. The first Pyth price published inside the next 60 s window is stored, and later prices are ignored.
3. `settle` works out which answers came true. This produces a 5-bit result. The pot is split between tickets whose picks match the result. Rounds settle strictly in order, so the carry moves forward exactly once.
4. `claim` can be called by anyone, so the crank pays winners automatically. It pays the winner (and the poster's cut, if any), then closes the ticket.

If a price never arrives inside its window, anyone can void the round. Every ticket then gets its stake back, and the carry is left untouched.

A second pool kind, **manual**, runs sports slates. A disclosed resolver key posts the result along with a hash of its source. If the resolver never posts, anyone can void the round after 3 days.

## Prices

Prices come from the Pyth sponsored push feeds on devnet. The program reads the `PriceUpdateV2` accounts directly, without the receiver crate, and checks all of the following:

- The account's owner is the receiver program (`rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ`).
- The account discriminator.
- Full verification.
- The feed id.
- The price is positive.
- The confidence interval is within the pool's limit (0.5%).

| Feed    | Push account                                   |
|---------|------------------------------------------------|
| SOL/USD | `7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE` |
| BTC/USD | `4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo` |

## Layout

```
programs/safecrack/src/
  lib.rs      instructions and account checks
  state.rs    Pool, Round, Ticket, legs, pool settings
  math.rs     leg results, scoring, splits (host unit tests)
  oracle.rs   PriceUpdateV2 reader
  error.rs
programs/safecrack/tests/
  rounds.rs   LiteSVM end-to-end tests
app/
  index.html        landing page (live pot board, how it works, verify links)
  play/index.html   the web app (Play, Tail, Live, You), installable as a PWA
  src/tokens.css    shared design tokens: colours, type, spacing, motion
ops/
  setup.mjs   mint, pools   crank.mjs  opens, prices, settles, pays
  server.mjs  reads, faucet, fee relay, feedback   resolve.mjs  sports results
```

## Build and test

You need Rust 1.89, Solana CLI 4.4.x (the version devnet runs) and Anchor 1.2.2.

```
anchor build --ignore-keys
cargo test
```

The build targets SBPF v3, which is Anchor 1.2's default. Since SIMD-0500, the cluster only accepts v3 for new deploys. Use a 4.4.x CLI to deploy, because a 3.x CLI misreads which versions the cluster allows.

CI runs the same two commands on every push (see `.github/workflows/ci.yml`). It also runs a gitleaks secret scan.

Program id (devnet): `67nwVm5dXGVisTGkMoNLTa1wNu8uPeciFGuCe8mF7S9n`. [View on explorer](https://explorer.solana.com/address/67nwVm5dXGVisTGkMoNLTa1wNu8uPeciFGuCe8mF7S9n?cluster=devnet)

## Play it

The landing page is at https://themrbads.github.io/safecrack/ and the app at https://themrbads.github.io/safecrack/play/. It works in any browser, and on a phone you can install it to your home screen. The app makes a throwaway wallet in your browser, so you don't need a wallet app or SOL. A new wallet gets 50 play-USDC on its first visit, so you can make five calls and buy a ticket straight away. The server pays the network fees.

The app talks to the ops server for reads, the faucet and fee relaying. To point it at a server, open the app with `?api=https://your-server` once, and it remembers that address. Or set the `API_URL` repo variable before the Pages build.

## Run the ops side

```
cd ops && npm ci
npm run setup     # once: ops + resolver keys, play-USDC mint, both pools
npm run crank     # opens rounds, records Pyth prices, settles, pays winners
npm run server    # read API, faucet and fee relayer on :8787
node smoke.mjs    # three fresh wallets buy and tail tickets through the relayer
```

Set `RPC_URL` to a devnet RPC that allows `getProgramAccounts`. The public endpoint rate-limits quickly. Keys stay in `~/.config/solana/`, and nothing secret is in this repo or the app bundle.

The relayer only co-signs a transaction holding one Safecrack `enter` instruction on a known pool, where the relayer is just the fee and rent payer. The faucet only tops up wallets holding less than 25 play-USDC.

To run the app locally: `cd app && npm ci && npm run dev`. It uses `http://localhost:8787` by default.

To host it, the root `Dockerfile` runs `ops/start.mjs`, which is the server and the crank in one process. Set `RPC_URL` and `SAFECRACK_OPS_KEY` (the ops keypair as its JSON array) as host variables; the host sets `PORT`. Then build the app with `VITE_API_URL` pointing at the hosted server. Run only one crank at a time.

## License

MIT
