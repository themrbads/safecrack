# chain-v2 canary on devnet

Run by the chain-v2 workstream on 2026-12-04, 12:12–13:37 UTC, against the upgraded program `67nwVm5dXGVisTGkMoNLTa1wNu8uPeciFGuCe8mF7S9n`. Script: `ops/canary.mjs`. Every step's signature and decoded events: `deployments/canary-devnet.json` (110 steps).

## Result

**Every flow in the brief worked on devnet, and the money balanced to the last unit.** After the run the canary vault held 0 and the pool's carry was 0 (`vaultEqualsCarry: true`), and every player's balance matches a hand count:

| Player | Start | End | Why |
|---|---:|---:|---|
| alice | 200 | 220 | all tickets refunded (voided rounds), duel refunded, +20 tournament prize |
| bob | 200 | 210 | refunds, +10 tournament prize |
| carol | 200 | 200 | 8 tickets in a voided round, all refunded |
| dave5 | 100 | 130 | −40 (8 tickets) −10 (duel stake) +60 (the whole pot, incl. 15 rolled over) +20 (duel won) |
| erin5 | 100 | 80 | two losing tickets, lost the duel |

## What was covered

| Brief item | Where it happened | Key signature |
|---|---|---|
| Beginner pool (3 live calls, 2 off, 5-min rounds) | pool 4 `6RUhY41uwTDhvkEFhfxzgSGNEpK9i3japHnQhkkW6LP7` | `2HEgLJ5iSr5zVaYkNeuVENUJjoDxxe2vChHAbfZKk92gjquTrCCxYSJCLbdg8oh6aVsboN8uCTPDRi9HqY5gJeRF` |
| Pick on a switched-off call rejected | before any money moved | `BadPicks` |
| `fund_pot` (sponsor adds 10), zero rejected | carry 0 → 10 | `ZeroAmount` for 0 |
| **Void** + refund claims | rounds 0–4 (prices missed their windows, see below) | round 0 `28sGgySBK2Q6RSYu5D7bBT6Nfn6NiiBxP1gyw7F1zMuvwj1efCh7uqn5qPiWEatGcVqeWPi7obPLzqPgRcrR7rQV` |
| **Settle with no winner → rollover** | round 13 (result `00010`, ticket `00101`), carry 10 → 15 | `QLfQ9QM2MzRduMBsjDXDNyPorHJMGYjUsWprb7TQkwm6wytA1A7SBrtnW9M7E2LiozVUpK3ifYxo8ES6XxfUM2E` |
| **Settle with a winner + claim** | round 14 (result `00111`), 1 winner takes 60 (9 tickets + 15 carry), carry → 0 | `MfScwPn31f6LnpGpRvWyRzusMyVEBN9FKhB1m5WS2zywfSzWeB3x3aMMxWjvLvd4vrxQR69fb1C7NSufrHsc3Dn` |
| Claim of a losing ticket (closes it, rent back) | round 13 | `23gqZFMifse19ESYetZXtZJDdbGcZx3uS3iZh8mwKKJGHDv3KVfx4rmBYcea8dEcDw8LEfDuiHrWStGy3D5NFBRo` |
| Duel: create, wrong wallet can't accept, accept, link | duel A on round 1 | `NotInvited` for carol |
| Duel: cancel before lock | duel B | `5Bdfu3W2stSkqfG6EttQmzForwb97weQZmoztqBc8ynriJQWiKRFSF9UtERg7keSaJzBdAREDRwj1QDfnN3bHmhj` |
| Duel: settle on a voided round → both refunded | duels A and C | A `AsV8XyWr4zCPmEC5NERMjb7YyXapc3LV5DACseXLwRM1wr9t9QSZS3PdiF2uhyU2pB7C3aDivgasBEnFZdZaGZ8` |
| Duel: settle on a real result → winner takes 20 | duel D5 on round 14, scores 5 vs 4 | `3dA9fNXNmN8akUXWPQ5bvixRei1aXvKAUDc42jY1hqCzD9c4N51A6vuFAg21E1ZE7yQHjqSUm2237HBaXQssfdkq` |
| Tournament: create, fund 30, root refused before the end | `5jQBKVYUEEzNJi68yPDrNGxmJ8MyguWRmCimYerP8sBR` | `TournamentNotEnded` |
| Tournament: post merkle root (alice 20, bob 10) | built with `ops/merkle.mjs` | `3T89LwyaW15hefp292hoM63sXxdxKqJpMv6s5EghBMWRRGnz6f6Lf8BQbp4tJrpdncv2NXaD9YkNSfjfp23VwMJi` |
| Tournament: claim with proof; double claim and stolen proof rejected | alice, bob | alice `2z5rMMbAUENUFRdBTZL189fR26tE95Vcy8tz4z5jhXYv7aPYdQ5oPE4BheA3hqPz9gE1jASfqvuQLDr9XSPJwoqm`; `AlreadyInUse`, `BadProof` |
| Tournament: reclaim after the 1-hour deadline | vault closed | `65hRS3TySFZ8117s4qRqkNtt5dLQ4szvYUaCchv2gxr31q8PGRkAKzn683Jn7pUEB1TvUAHVFBQYRFVY3zHiFDwN` |
| Every new instruction emits its event | all of the above | see `events` per step in the JSON |

Duel scores count the switched-off calls as right (every ticket gets them right), so a beginner duel score is out of 5, and 5 means all three live calls right. Display code should subtract the off calls (ADR 0004 A).

## What went wrong, and what we learned

1. **First try (pool 3) stopped at its first ticket.** The script forgot that `enter` needs the ticket owner's signature. Pool 3 still has rounds 0–1 open with no tickets and 10 play-USDC of sponsor money in its vault. It's recorded under `abandonedCanaryPools` in `deployments/devnet.json`. Harmless, and nothing cranks it.
2. **`record_price` can store one feed and miss the other.** On round 0 the end price stored SOL but not BTC, and the script took one success as "both stored". The devnet BTC feed often lags SOL by about 60–80 s (rounds 13 and 14 both needed two calls a minute apart). The script now retries until both feeds are stored. The program was right: `settle` refused with `PricesMissing`, and the round was voided after the window.
3. **Network drop.** A DNS failure (`EAI_AGAIN` for the Helius host) killed the resumed run at 12:32, so rounds 2–4 missed their price windows and voided. That's the designed behaviour, and every ticket was refunded. The script now retries RPC calls for up to 2 minutes, and `node canary.mjs resume` closes whatever is left.
4. **The Railway crank pays canary tickets too.** Its `sweep()` claims every ticket of any finished round, program-wide. On round 14 it paid all 9 tickets 15 s after the settle, before the canary script got to them. That's correct (claims are permissionless and money only goes to the ticket owner), and the script now treats "already closed" as paid.

Three of these four are exactly the failure paths roadmap 17.5 asks us to survive (stale oracle, API down, job fails), and the program handled each one safely.

## Re-running

```
cd ops
node canary.mjs                    # new beginner pool (CANARY_POOL_ID, default 4; use 5+ next time)
node canary.mjs resume             # close what a dead run left open, add two rounds with a sure winner and a duel
node canary.mjs finish <round ids> # pay listed rounds, settle open duels, print the final balances
node canary.mjs reclaim            # after the tournament's claim deadline
node canary.mjs followup           # the review fixes on the existing pool (after the follow-up upgrade)
node canary.mjs followup-reclaim   # start any time after; waits ~2 h: late root refused, late funding refused, reclaim
```

The full run's tournament now has its deadline two hours after its end, because `create_tournament` now requires an hour to post plus an hour to claim (ADR 0004 C). Every settle, cancel and claim step creates the payee ATAs first (`payeeAtas()`).

**Tight deadlines on devnet.** On 2026-12-04 there was exactly one tournament on devnet: this canary's `5jQBKVYUEEzNJi68yPDrNGxmJ8MyguWRmCimYerP8sBR`, made under the first upgrade with its deadline exactly one hour after its end. Its root was posted two seconds after the end (allowed then), both prizes were claimed (30 of 30) and it was reclaimed, so nothing is left in it. The new create rule stops any new tournament with a deadline that tight. Results of the `followup` run go in a section below once the follow-up upgrade is live.

Cost: the ops key went from about 1.90 to 1.62 SOL between 11:57 and 13:40 UTC. That number includes the live Railway crank's own fees over the same 100 minutes, so the canary's share is lower. The canary's rent that stays locked is two pools with vaults, 17 round accounts and seven token accounts; tickets, duels, escrows and the tournament vault gave their rent back. Play-USDC is minted by the ops key.


## Follow-up upgrade and interrupted canary

The upgrade finalized on Dec 4 at slot 529531928. All 405,264 deployed bytes match the build from CI run 47357347543. The upload buffer was closed. The classic staging smoke then bought three tickets in round 109, including a tail, and rejected a non-ticket transaction.

The first follow-up run started on canary pool 4. It confirmed that the program rejects a tournament with a claim deadline under two hours, a duel stake of 0.5, and relinking a duel ticket. RPC connectivity failed before the tournament root could be posted. On Dec 5, round 122 voided after its missing oracle window and refunded all three tickets. The duel rejected a payout to the player's stray token account and returned 10 play-USDC to each side’s proper token account. The canary vault balance and carry both returned to zero.

After the tournament deadline, root posting and funding returned `ClaimsClosed`. The organizer reclaimed 5 and 30 play-USDC from the two expired tournaments and both vault accounts closed. The follow-up runner now distinguishes the posting grace from the hard deadline and has a recovery command for the interrupted round.

| Check | Devnet transaction |
|---|---|
| Program upgrade | `3mPpvmYxAQX27AqeD62mtfkpBmtiN4JL7u5hVSBgM2KvKQ7jy5p2mhmmmXnZoZfkvWfdPkVyaA8RkA9heufG5mA4` |
| Round 122 void | `2rHAJKTyf474NjfrYGWXupXFpKh84JWFuF9XYYXutA1y6UmxE8KPCABCLed5qNnDnzDfXQPZp6dK1q3Vv5wLcnkD` |
| Duel refunds | `4aAswrwG55T9zbKFPtPZULfshMjA1rrnbYuCxcW9BHgpjVYeG5qRhNtpHvdB8b4ZqhA9fnjf881pHvwdrewrGuX8` |
| Tournament T1 reclaim | `4aYfWsx5Ns5nN5YArhQF6HTRnCy3KNXVKcBuzrcGbypf6aNz3hP1yEKtMTdn5fVp3cipQx9GTE42osvnmNqiP7kn` |
| Tournament T2 reclaim | `5R4SDdrW7zCcNNmSQkGvKqytpeUV6FLeGT1wC6cZsP5WgjoDCBfda7mMngTgFEJgvqVX8STS2ty39mhKE4x1AQk4` |

`node ops/canary.mjs followup-recover 122` uses the saved test round and duel. `node ops/canary.mjs followup-reclaim` reclaims past-deadline tournaments only after confirming their current state.

### Fresh follow-up on Dec 5

Round 227 recorded both oracle prices and settled with result `00111`. None of the three tickets matched all calls, so the 15 play-USDC pot carried over. All three tickets closed. The duel rejected the stray token account and then refunded 10 play-USDC to each side after one participant did not link a ticket. The canary vault and carry matched at 15.

The organizer's tournament prize list of 20 and 10 play-USDC was checked before posting. A claim to a stray token account was refused. Both winners claimed to their associated token accounts. The follow-up ran after the claim deadline. Root posting and funding were refused with `ClaimsClosed`. T1 returned its unclaimed 5 play-USDC and T2 had nothing left after both prizes were paid. Both vaults closed. The grace-only boundary was not re-run live. The existing LiteSVM tournament tests cover `ClaimWindowTooShort`.

| Check | Devnet transaction |
|---|---|
| Prize root posted | `2nRKe8i8ZXoHuu2Up3W8R8fbSCPoHkSTtisqgy9Eq553LREvQCshoTRRekuhDu3vsEzgzP82k4BNutP5zqQT2yRC` |
| Both prizes paid | `3VatPYnzN5b4X7unDFJdP1XAG4bsR3Av9uKvb4Qw99Re48Swfa9u9yQqMPo5kQevgFsENMSCtJUsjkhNGvAG5QJ3` |
| Round 227 settled | `2DUwUWzxbWKuCSjHUzB3iMmxYLLnw8KsDeDrgqTet8AJR4mH5vfugkT9YiDzXhSeyvN14qJQJxsSLaDmqgb5Mbkh` |
| Duel refunds after settlement | `62xchGSD53R5xyqx9WiG6MtmnCJ3X5BWWWTXQZ3KPMFi4opsV2sNNvGoRpWYP5UwKb1Tnq5MbqAW68gChhn2dU7L` |

| T1 prize funds returned after the deadline | `3pA7zXwP2KRpLffVnVX6EpWfydxWKEZEGKwzwVvrCzVJqwFH3yvP9DnHm6TbequpxqEY1TbLuu2ALaL1DmzraPKB` |
| Fully paid T2 vault closed | `4b1dM79nHSWNiuYSwETciLNDkwmGBKFTSHFTXK9MC7JxmGMWJr34zCnch1uneYjCf9HGLMY2ZZH4zyaeQLgbDo9b` |
