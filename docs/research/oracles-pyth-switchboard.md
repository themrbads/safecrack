# Oracles: Pyth and Switchboard (read side)

Written 2026-12-06 by the solana-extras workstream. Plain words, because Heris learns from this.

## The problem

Safecrack settles each vault from two prices, SOL/USD and BTC/USD, at the lock and at the end. The Solana program already reads them from Pyth. Players cannot see that today. The oracle panel shows the same prices the program will use, how sure the oracle is, and whether the feed is alive, so nobody has to trust us about "what price settled the vault".

## How a Pyth price gets onto Solana

Pyth publishers send prices to Pythnet. Two ways to get one onto Solana:

- **Pull feed.** Someone downloads a signed price update from Hermes (Pyth's REST service) and posts it to a `PriceUpdateV2` account in the same transaction that uses it. The price is as fresh as the poster makes it.
- **Push feed.** A bot posts updates into a fixed account on a schedule. Anyone can read that account for free. Our program's pool stores the feed's account (`feed_accounts`) and its 32-byte feed id (`feed_ids`).

A `PriceUpdateV2` account holds, at fixed byte offsets (the program reads them by hand, `programs/safecrack/src/oracle.rs`): the verification level (must be Full), the feed id, `price` (i64), `conf` (u64, the plus-or-minus band), `expo` (i32, price = price x 10^expo) and `publish_time` (i64, unix seconds, set by the oracle, not by Solana).

What the program enforces at settle (`record_prices`): the owner is the Pyth receiver, the feed id matches, `conf * 10,000 <= max_conf_bps * price` (classic pool: 50 bps), and `publish_time` is inside `[boundary, boundary + price_window_secs]` (classic: 180 s). So "fresh" here means "published inside the window after the boundary".

## What we measured (2026-12-06, public devnet RPC)

- Both accounts are owned by `rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ`, 134 bytes, discriminator `22f123639d7ef4cd`, level 1. SOL/USD age 29 s, BTC/USD age 61 s when read. So a push feed updates about once a minute here, well inside 180 s.
- **Hermes price endpoints now answer `401 unauthorized`** from the public host (`/v2/updates/price/latest`, the stream, and the legacy `/api/latest_price_feeds`). Only the metadata endpoint `/v2/price_feeds` still answers without a key. The roadmap and brief assumed Hermes was free and open. It is not, today, from our machine. Whether a free key exists was not verified (no signup was made, nothing needing a card or an account is allowed here).
- Pyth Benchmarks `history` shim answers 404 at the path we tried.

## Decision: read the chain, not Hermes

We read the **same two accounts the program reads**, with one `getMultipleAccounts` call through the Helius RPC we already pay nothing for (see ADR 0034, D1). Advantages: no new service, no key, one subrequest for both feeds, and the panel shows the exact bytes settlement uses. Disadvantage: it only shows the push feed we use, not Pyth's latest unreleased tick. That is fine, because the program can only use what is on chain.

## Free-limit math

- One RPC call and one D1 batch (2 rows) per run, every 5 minutes: 288 runs a day, 576 D1 writes a day (limit 100,000), 2 of the cron tick's 50 subrequests.
- `GET /oracle/status` reads 2 rows from D1 and is cached 15 s at the edge. `GET /oracle/history` is bounded to 7 days and 200 points and uses a new index `price_snapshots(feed, publish_ts)`.

## Switchboard

Switchboard On-Demand feeds are fetched through **Crossbar** (`https://crossbar.switchboard.xyz`, simulate a feed by its hash). Its docs say the public simulation endpoint is heavily rate limited and for development only; production is meant to run your own Crossbar. From this machine the host did not answer at all (connection failed), so its free behaviour could not be verified. There is also no Switchboard account on devnet that our program reads, so a comparison would be "another oracle's opinion", not a check of settlement.

Decision (ADR 0034, D2): do not build the Switchboard read now. The oracle code has one `OracleFeed` list and one parser; a second source can add a `source` column later. F8.3.02 is `partial`: researched, decided, not built.

## Alternatives we did not take

- Pull Hermes with a key: needs a secret and maybe a plan; adds a service for no extra truth.
- Pyth Benchmarks for history: unverified path; our own `price_snapshots` already hold the settled prices.
- Poll on every page view: burns the RPC key for nothing; the cron write plus edge cache is cheaper.

## How it fits Safecrack

Source of truth stays the program. This is a read model: D1 `oracle_health` (2 rows) can be thrown away and rebuilt by the next run. The verdict is judged by the program's own rules (window 180 s, confidence 50 bps) so the panel never says "fresh" for a price the program would refuse.

## Sources

- Pyth docs, "How Pyth works" and "Price feeds on Solana" (push vs pull, `PriceUpdateV2`): https://docs.pyth.network (read 2026-12-06 via search; the page layout moved, details confirmed against `oracle.rs`).
- Hermes: https://hermes.pyth.network/v2/price_feeds answered 200, `/v2/updates/price/latest` answered 401 (curl, 2026-12-06).
- Switchboard Crossbar docs: https://docs.switchboard.xyz/tooling/crossbar (2026-12-06, rate limit warning).
- Switchboard basic price feed tutorial: https://docs.switchboard.xyz/docs-by-chain/solana-svm/price-feeds/basic-price-feed (2026-12-06).
- Live accounts via `getMultipleAccounts` on api.devnet.solana.com, 2026-12-06.
