# Deterministic scoring scripts

Written by the tournaments workstream, 2026-12-06. Covers F3.2.10. Decision: [ADR 0020](../adr/0020-tournaments-scoring-entry-series-indexing.md) section A.

## The problem

"Anyone can recompute the result" is only true if two honest programs given the same inputs return the same bytes, years from now. The Worker and the ops script must not drift, and the on-chain `rules_hash` has to point at exactly what ran.

## What breaks determinism

| Source | Example | Our answer |
|---|---|---|
| Time | `Date.now()` | Never read it; pass window and entry times in |
| Order | `Map` and `Set` iteration, `Object.keys` order, DB row order | Sort every input and output explicitly; ties end in wallet order |
| Floats | `0.1 + 0.2`, division | Integers only; bigint for money |
| Hidden inputs | an off-chain flag list | Passed in and published with the result (zeroed tickets list) |
| Platform | locale compare, Node vs Workers | Plain `<` string compare, no `localeCompare` |
| Dependencies | a library update changes a result | The file imports nothing at runtime |

## One file for both runtimes

`packages/shared/src/tournament-scoring.ts` has no imports and uses only syntax Node strips (no enums, no parameter properties). Node 22.18 and later runs `.ts` directly, so `ops/tournament-score.mjs` imports the same file the Worker bundles. A shared test fixture proves both give the same rows (`ops/tournament-score.test.mjs`).

## The hash

`rules_hash = sha256("safecrack-tournament-v1" | sha256(bytes of tournament-scoring.ts) | sha256(canonicalRules(rules)))`, stored on chain by `create_tournament` and in the registry. Changing a comment changes the hash, which is the point: a live tournament cannot be re-scored by a different file. Fixing a scoring bug means adding `version: 2` to the file with a new branch, never editing what version 1 does; the file keeps old versions.

The hash of the file at the time a tournament is created is recorded in `docs/research/tournaments-canary.md` for the canary run, so a reader can fetch that git revision.

## Golden vectors

`tournament-scoring.test.ts` pins results for hand-computed inputs (best ticket per round, perfect bonus, calls switched off, window and registration filters, tie-breaks, shared ranks, prize splitting). Any future version must keep these passing for version 1 rules.

## Limits

A reader still has to trust that the git revision matches the hash: `sha256sum` of the file at that revision is the check, and the script prints it.

## Sources (read 2026-12-06)

General practice for reproducible computation; the ECMAScript sort stability guarantee (stable since ES2019); Node 22 release notes on built-in TypeScript type stripping (enabled by default from 22.18); the repo's [idempotent-event-processing](idempotent-event-processing.md). Not re-fetched in this session.
