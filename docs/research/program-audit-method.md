# How we audit the Safecrack program (method, tools, free options)

Written 2026-12-06 by workstream security-compliance. Result of the audit: `docs/security/program-audit.md`. Decision: `docs/adr/0036-security-abuse-limits-legal.md`.

## The problem

The program holds all the money (play-USDC, but we treat it as real). A bug there cannot be patched by a Worker deploy. We have no auditor and no budget, so the audit has to be a method we can repeat, with tools that cost nothing and need no card.

## What a Solana program audit covers

Solana programs fail in a handful of ways. Every one is a row in `docs/research/program-security-checklist.md` (chain-v2 wrote it): missing signer check, account owner check, PDA substitution, token account substitution, arithmetic overflow, re-initialisation, closing accounts and revival, CPI to the wrong program, remaining-accounts abuse, clock and oracle trust, rent and lamport leaks, upgrade authority, and economic attacks (wash tails, sybil).

An audit pass does four things:
1. **Walk the checklist row by row**, find the instruction and the test that proves each row, and write "verified", "fixed" or "accepted" with the reason.
2. **Read every instruction for what the checklist does not name**, in particular who can call it, which accounts are `mut`, and where tokens leave a PDA.
3. **State the invariants** (rules that must hold after any sequence of calls) and test them with random sequences, not just the scripted happy path.
4. **Scan dependencies** for known vulnerabilities.

## How property and fuzz testing works here

A fuzzer feeds random inputs and checks rules. Options, all free:

| Option | What it is | Needs | Verdict |
|---|---|---|---|
| **Seeded random sequences on LiteSVM** (our choice) | A small xorshift generator plays honest and hostile calls on the same in-process SVM the existing tests use, and a `check()` runs after every step | nothing new in `Cargo.lock` | **Used.** `programs/safecrack/tests/invariants.rs`. A failing seed prints and replays exactly |
| **Seeded property tests on the pure functions** | The same generator over `math.rs`, `merkle.rs`, `oracle::parse` | nothing | **Used.** `programs/safecrack/tests/fuzz.rs` |
| `proptest` / `quickcheck` | Property testing with shrinking | a new dev-dependency; `Cargo.lock` is pinned to a Rust 1.89 graph, adding crates risks the lockfile | Not now. Shrinking is nice, but a printed seed is enough for 5 instructions |
| `cargo-fuzz` (libFuzzer) | Coverage-guided fuzzing of Rust functions | nightly Rust and a fuzz crate | Possible later for `oracle::parse` and the Borsh decoders. The seeded test already covers random bytes |
| **Trident** (Ackee, MIT) | Stateful fuzzing for Anchor programs, generated from the IDL, runs on an SVM client | `cargo install trident-cli`, Anchor versions it supports (docs list 0.29 up to 0.32 era), a few minutes per run | Not in CI: Safecrack is on Anchor 1.2.x and the supported range lags. Worth a manual run before any mainnet plan |
| Sec3 X-Ray and similar scanners | Static analysis that looks for the checklist patterns | usually a GitHub app sign-up; terms vary | Not used (sign-up, unknown limits). Listed in `HUMAN-NEEDED.md` as optional |

Why seeded sequences are enough here: the program is small (five pool instructions, five duel, four tournament), amounts are integers, and the rules are accounting rules a sum can check. The value is in checking the sum after **every** step, including after hostile calls that must fail without moving anything.

## Free scanners that run in CI

| Tool | Checks | Cost | In `security.yml` |
|---|---|---|---|
| `cargo audit` | RustSec advisory database against `Cargo.lock` | free, no sign-up | yes, weekly and on PR |
| `cargo deny` | advisories, licences, banned and duplicate crates | free | yes (advisories and bans; licences as warnings) |
| `npm audit --omit=dev` | npm advisories for what ships to the Worker and the app | free | yes |
| OSV-Scanner (Google) | Open Source Vulnerabilities database for npm and Cargo lockfiles | free | yes (second opinion on both lockfiles) |
| gitleaks | secrets in git history | free | yes, with Solana key rules in `.gitleaks.toml` |
| GitHub Dependabot alerts | advisories on the repo | free but a repo setting | `HUMAN-NEEDED.md` entry (Heris turns it on) |

Anchor, Solana and `solana-*` crates carry many transitive advisories that are not reachable from a program running on-chain (host-only code paths). The waiver file `docs/security/waivers.md` records each one with a date, the reason it is not reachable, and when to look again. A waiver without a date fails review.

## CI budget

GitHub free minutes for a private repo are limited, so: the Rust invariant and fuzz tests run inside the existing `program` job (the `.so` is already built there, so they cost seconds, not a new build), and `security.yml` runs on pull requests only for the files it scans (`paths` filter) plus one weekly schedule. `cargo audit` and `cargo deny` install from prebuilt binaries (`taiki-e/install-action`) to avoid compiling them.

## How it fits Safecrack

- The audit report is `docs/security/program-audit.md`: every checklist row, its result and its proving test.
- The invariants file runs after **the last program change**. The program freeze for the hackathon is Tue 8 Dec 6 pm Lagos. If a later wave changes the program, rerun and extend `invariants.rs` in that PR.
- Findings that need a program change get the smallest fix, a canary pool first, and `Pool`/`Round`/`Ticket` layouts untouched (`AGENTS.md`).

## Sources (read 2026-12-06)

- Ackee Blockchain, Trident: https://github.com/Ackee-Blockchain/trident and https://ackee.xyz/trident/docs/latest/basics/installation/
- RustSec advisory database and `cargo audit`: https://rustsec.org
- `cargo deny`: https://embarkstudios.github.io/cargo-deny/
- OSV-Scanner: https://google.github.io/osv-scanner/
- Chain-v2 checklist in this repo: `docs/research/program-security-checklist.md`
