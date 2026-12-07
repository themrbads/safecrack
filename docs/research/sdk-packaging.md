# Packaging a TypeScript SDK (npm, tarball, exports map, provenance)

Written 2026-12-07 for `packages/sdk` (`@safecrack/sdk`). Companion to [webhook-delivery.md](webhook-delivery.md).

## The problem
Developers should be able to `npm i` one small, typed package and call the API. It must work in Node (ESM and CJS), Deno, Bun, Workers and browsers, add no dependencies (each one is a supply-chain risk and weight), and install before we have an npm account.

## How a package is resolved
- `exports` in `package.json` is the contract. Node 12.7+ and every bundler read it; `main`, `module` and `types` are fallbacks for old tools. Conditions are tried in order, so `types` goes first inside each of `import` and `require`.
- Dual output: `dist/esm` (`"type": "module"`) and `dist/cjs` (`"type": "commonjs"`), each with its own tiny `package.json` marking the format. Relative imports in source end in `.js` so Node ESM can resolve the emitted files. `"sideEffects": false` lets bundlers drop what is unused.
- The "dual package hazard" (a library loaded once as ESM and once as CJS has two copies of its classes, so `instanceof` fails) applies to our error classes. We keep no module state, and `SafecrackError` subclasses also carry `name`, `status` and `code`, so code can check those.
- Build with the TypeScript compiler alone (two `tsc` runs from one script). A bundler would add a dev dependency and a config for 30 KB of code.

## Distribution without npm
- `npm pack` makes `safecrack-sdk-X.Y.Z.tgz`. `npm i <url-to-tgz>` and `npm i github:org/repo#semver` both work; a tarball attached to a GitHub release is immutable and needs no build on the user's side (a `github:` dependency runs `prepare`, so needs the build tools).
- CI builds the tarball on every push (size gate: 30 KB), and a tag `sdk-v*` attaches it to a GitHub release with `gh release create`.
- npm publish needs a login (HUMAN-NEEDED). When it is done: `npm publish --access public` from `packages/sdk`. With `--provenance` from a GitHub Actions run (OIDC, `id-token: write`), npm shows a signed link from the package to the exact commit and workflow; it needs a public repo. We set `publishConfig.provenance` so it is on by default in CI.

## Versioning
Semantic versioning. `0.x` while the API is in beta (a breaking change bumps the minor). The SDK version is independent of the API version (`/api/v1/...`); the SDK targets one API major.

## Types
Response types are written by hand (the SDK cannot depend on a private workspace package at runtime) and a test compares them to the zod schemas in `packages/shared`, so drift fails CI. Generating types from the OpenAPI document is the alternative; it was not chosen because the public OpenAPI file is built from the same zod schemas and the hand-written types are readable and small.

## Realtime: socket or poll?
A read-only WebSocket to `VaultRoom` would feel instant. Rejected for the SDK: each client would hold a Durable Object connection, and the free plan has 100,000 DO requests and a duration allowance a day shared with the game itself; incoming WebSocket messages are billed 20 to 1, but a connection per developer is not capped by anything we control. Polling `GET /public/events?after=` with an ETag costs one cheap request per interval and a 304 does no D1 read. The route says "no faster than every 20 seconds". Webhooks are the push option.

## Sources (read 2026-12-07)
- https://nodejs.org/api/packages.html (exports, conditions, dual packages)
- https://docs.npmjs.com/generating-provenance-statements
- https://docs.npmjs.com/cli/v10/commands/npm-pack
- https://www.typescriptlang.org/docs/handbook/modules/reference.html
- https://developers.cloudflare.com/durable-objects/platform/pricing/ (WebSocket billing, free limits)
- https://semver.org/
