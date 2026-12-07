// The privacy test of the public API (brief "Done when"): seed a player whose wallet is hidden and
// a player whose profile is private, call every public route, and fail if either wallet appears
// anywhere in any body, header or error. Each data PR adds its routes to PUBLIC_PATHS, so a new
// route cannot ship without passing through here.
import { beforeEach, describe, expect, it } from "vitest";
import { developerWith, makeKey, pubGet, resetPublicApi } from "./public-helpers";
import { type PublicSeed, seedVaults, T0 } from "./public-seed";

let seed: PublicSeed;
let key: string;
let n = 0;

beforeEach(async () => {
  await resetPublicApi();
  seed = await seedVaults(8);
  key = (await makeKey((await developerWith()).cookie)).key;
});

/** Every public route with a seeded id filled in. Add the routes of each new data PR here. */
const PUBLIC_PATHS = (s: PublicSeed): string[] => {
  const settled = s.rounds.find((r) => r.state === 1)?.address as string;
  const open = s.rounds[s.rounds.length - 1]?.address as string;
  return [
    "/health",
    "/vaults",
    "/vaults?status=active",
    "/vaults?status=settled&limit=100",
    "/vaults?status=upcoming",
    `/vaults/${settled}`,
    `/vaults/${settled}/result`,
    `/vaults/${settled}/crowd`,
    `/vaults/${open}`,
    `/vaults/${open}/crowd`,
    "/profiles/ghost_h",
    "/profiles/ghost_h/stats",
    "/profiles/closed_h",
    "/profiles/closed_h/stats",
    "/profiles/plain_h",
    `/profiles/${s.hiddenWallet}`,
    `/profiles/${s.privateWallet}/stats`,
    "/leaderboards/global?period=weekly&limit=100",
    "/leaderboards/global?period=weekly&metric=perfect",
    "/communities",
    "/communities/ghost-room",
    "/tournaments",
    `/rounds/${settled}/verify`,
    `/rounds/${open}/verify`,
    "/datasets",
    `/datasets/rounds.csv?from=${T0}&to=${T0 + 14 * 900}&limit=2000`,
    `/datasets/crowd.jsonl?from=${T0}&to=${T0 + 14 * 900}&limit=2000`,
    `/datasets/prices.csv?from=${T0}&to=${T0 + 14 * 900}&limit=2000`,
    // Errors must not echo the caller's input or any wallet either.
    `/vaults/${s.hiddenWallet}`,
    `/vaults/${s.privateWallet}/crowd`,
    `/rounds/${s.hiddenWallet}/verify`,
  ];
};

describe("public API privacy", () => {
  it("never shows a hidden wallet or a private profile's wallet, in any body or header", async () => {
    const secrets = [seed.hiddenWallet, seed.privateWallet];
    for (const path of PUBLIC_PATHS(seed)) {
      for (const k of [key, undefined]) {
        // A fresh IP each call keeps the anonymous per-IP limit out of the way.
        const res = await pubGet(path, k, {
          "cf-connecting-ip": `10.50.${Math.floor(++n / 250)}.${n % 250}`,
        });
        const dump = `${[...res.headers].map(([h, v]) => `${h}: ${v}`).join("\n")}\n${await res.text()}`;
        for (const w of secrets) {
          expect(dump, `${path} leaked ${w}`).not.toContain(w);
        }
        // A wallet-shaped answer to a wallet-shaped question must be a plain 404, not a hint.
        if (path.includes(seed.hiddenWallet) || path.includes(seed.privateWallet)) {
          expect(res.status).toBe(404);
        }
      }
    }
  });

  it("does not echo query strings back", async () => {
    const res = await pubGet(`/vaults?status=settled&pool=${seed.hiddenWallet}`, key);
    expect(await res.text()).not.toContain(seed.hiddenWallet);
    const bad = await pubGet(
      `/datasets/rounds.csv?from=${seed.hiddenWallet}&to=${seed.privateWallet}&cursor=${seed.hiddenWallet}`,
      key,
    );
    expect(bad.status).toBe(400);
    const dump = await bad.text();
    expect(dump).not.toContain(seed.hiddenWallet);
    expect(dump).not.toContain(seed.privateWallet);
  });
});
