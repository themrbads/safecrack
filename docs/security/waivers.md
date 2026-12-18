# Dependency waivers

A high or critical advisory in a production dependency fails `.github/workflows/security.yml`. If the fix is not available yet, or the code path is not reachable, add one dated line here. The check (`scripts/check-audit-waivers.mjs`) ignores a line after its `expires` date, so a waiver has to be renewed on purpose.

- `advisory`: the GHSA id for npm (`GHSA-xxxx-xxxx-xxxx`), or `*` to cover every advisory of one package. For Rust, use the RUSTSEC id and add the same id to `ignore` in `deny.toml` and `.cargo/audit.toml`.
- `expires`: `YYYY-MM-DD`, at most 90 days ahead.
- `approved by`: Heris or Isaac.

| id | advisory | package | reason | expires | approved by |
|---|---|---|---|---|---|
| W1 | * | react-router | The app is a client-side SPA (no SSR, no RSC, no `turbo-stream`), so the high findings that need a server render are not reachable. The two reachable ones (ReDoS in `matchPath`, open redirect in `<Link>`) run in the visitor's own browser. Fix is a non-major bump to 7.18.7 or later; it needs a lockfile change that this session's permissions did not allow. | 2026-12-21 | pending: Heris (HUMAN-NEEDED H-SEC-DEPS) |
| W2 | GHSA-37g9-w4hg-h9qr | ws | `ws` comes in through `@solana/web3.js` (`rpc-websockets`), used by Node-side scripts. No Worker or browser bundle opens a `ws` server, so unbounded pong memory use can't be triggered from outside. Fix: `npm update ws` to 8.22.3 or later. | 2026-12-21 | pending: Heris (HUMAN-NEEDED H-SEC-DEPS) |
