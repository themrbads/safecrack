# Safecrack

A carryover combo pot on Solana. It works like horse racing's Pick 6, but for five quick yes/no calls.

- Every 15 minutes a round asks five questions about SOL and BTC. For example: "Does SOL beat BTC?" or "Does BTC move more than 0.13%?"
- A ticket is five picks and costs 5 play-USDC.
- Tickets that get all five right split the pot.
- If nobody gets all five, the **whole pot rolls into the next round**. There is no house cut on the pot.
- You can tail someone else's ticket in one tap. If the tail wins, the original poster gets 5% of its share.
- After 8 rounds in a row with no perfect ticket, a safety valve pays the round's best score.

**Devnet and play money only.** There is no real-money betting.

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
