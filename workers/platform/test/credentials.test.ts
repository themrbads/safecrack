// Token-2022 credentials (workstream: solana-extras): byte layouts, the mint transaction, the
// claim flow's safety rules, and the public metadata.
import { env } from "cloudflare:test";
import { AccountRole, type KeyPairSigner, generateKeyPairSigner } from "@solana/kit";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildMintTransaction } from "../src/solana-extras/chain";
import {
  CREDENTIALS_PER_DAY,
  type ChainPort,
  claimCredential,
  claimMessage,
  credentialDef,
  deriveMint,
  HIDDEN_WALLET_LINE,
} from "../src/solana-extras/credentials";
import { chainFactory } from "../src/solana-extras/credential-routes";
import {
  createAccountIx,
  credentialCostLamports,
  dropMintAuthorityIx,
  initializeMetadataIx,
  initializeMint2Ix,
  initMetadataPointerIx,
  initNonTransferableIx,
  METADATA_INITIALIZE,
  metadataExtensionSize,
  mintRentLamports,
  mintToCheckedIx,
  TOKEN_2022_PROGRAM,
} from "../src/solana-extras/token2022";
import { refundLimit, resetLocalLimits, spendBudget } from "../src/lib/rate-limit";
import { apiWith } from "./extras-helpers";
import { newWallet, randomAddress, signText } from "./helpers";
import { sessionFor } from "./insights-helpers";

const ACH = "perfect-1";
const text = {
  name: "First perfect ticket",
  symbol: "SAFE",
  uri: "https://x.test/api/v1/credentials/MINT.json",
};
const b64ToBytes = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const NOW = () => Math.floor(Date.now() / 1000);

describe("token-2022 byte layouts", () => {
  it("uses the real metadata discriminator: sha256('spl_token_metadata_interface:initialize_account')[..8]", async () => {
    const h = new Uint8Array(
      await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode("spl_token_metadata_interface:initialize_account"),
      ),
    );
    expect([...METADATA_INITIALIZE]).toEqual([...h.slice(0, 8)]);
  });
  it("encodes each instruction as the research note says", async () => {
    const mint = (await generateKeyPairSigner()) as KeyPairSigner;
    const hot = (await generateKeyPairSigner()) as KeyPairSigner;
    expect([...(initNonTransferableIx(mint.address).data as Uint8Array)]).toEqual([32]);
    const ptr = initMetadataPointerIx(mint.address).data as Uint8Array;
    expect([...ptr.slice(0, 2)]).toEqual([39, 0]);
    expect(ptr.length).toBe(2 + 32 + 32);
    expect([...ptr.slice(2, 34)]).toEqual(new Array(32).fill(0)); // no authority: immutable
    const init = initializeMint2Ix(mint.address, hot.address).data as Uint8Array;
    expect([init[0], init[1], init.length, init[init.length - 1]]).toEqual([20, 0, 2 + 32 + 1, 0]);
    expect([...(mintToCheckedIx(mint.address, hot.address, hot).data as Uint8Array)]).toEqual([
      14, 1, 0, 0, 0, 0, 0, 0, 0, 0,
    ]);
    expect([...(dropMintAuthorityIx(mint.address, hot).data as Uint8Array)]).toEqual([6, 0, 0]);
    const md = initializeMetadataIx(mint.address, hot.address, hot, text);
    const data = md.data as Uint8Array;
    expect([...data.slice(0, 8)]).toEqual([...METADATA_INITIALIZE]);
    expect(new DataView(data.buffer, data.byteOffset).getUint32(8, true)).toBe(text.name.length);
    expect(md.accounts?.map((a) => a.role)).toEqual([
      AccountRole.WRITABLE,
      AccountRole.READONLY,
      AccountRole.READONLY,
      AccountRole.READONLY_SIGNER,
    ]);
    const ca = createAccountIx(hot, mint, 1n, 238).data as Uint8Array;
    expect(ca.length).toBe(4 + 8 + 8 + 32);
  });
  it("funds the mint for its final size and costs about 0.006 SOL per credential", () => {
    expect(metadataExtensionSize(text)).toBe(
      4 + 32 + 32 + (4 + text.name.length) + (4 + 4) + (4 + text.uri.length) + 4,
    );
    const size = 238 + metadataExtensionSize(text) + 8;
    expect(mintRentLamports(text)).toBe(BigInt(size + 128) * 6960n);
    expect(Number(credentialCostLamports(text))).toBeGreaterThan(5_000_000);
    expect(Number(credentialCostLamports(text))).toBeLessThan(7_500_000);
  });
});

describe("the mint transaction", () => {
  it("has the eight instructions in order, signed by the hot key and the mint, and nobody else", async () => {
    const hot = (await generateKeyPairSigner()) as KeyPairSigner;
    const mint = (await generateKeyPairSigner()) as KeyPairSigner;
    const built = await buildMintTransaction({
      rpc: {} as never,
      hot,
      mint,
      wallet: (await generateKeyPairSigner()).address,
      text,
      blockhash: {
        blockhash: "11111111111111111111111111111111" as never,
        lastValidBlockHeight: 1n,
      },
    });
    const programs = built.message.instructions.map((i) => i.programAddress);
    expect(programs).toHaveLength(9); // compute price + 8
    expect(programs.filter((p) => p === TOKEN_2022_PROGRAM).length).toBe(6); // pointer, non-transferable, mint init, metadata, mint-to, drop authority
    const signed = await built.signed();
    expect(Object.keys(signed.signatures).sort()).toEqual([hot.address, mint.address].sort());
  });
});

// ---------------------------------------------------------------------------------------------
// Claim flow

const SECRET = "test-nonce-secret";
function fakeChain(over: Partial<ChainPort> = {}) {
  const minted: string[] = [];
  const chain: ChainPort = {
    accountExists: async () => false,
    hotLamports: async () => 1_000_000_000n,
    mint: vi.fn(async ({ mint }) => {
      minted.push(mint.address);
      return `sig-${minted.length}`;
    }),
    ...over,
  };
  return { chain, minted };
}

async function earn(wallet: string, id = ACH) {
  await env.DB.prepare(
    "INSERT OR REPLACE INTO achievements_earned (wallet, achievement_id, tier, earned_at, evidence) VALUES (?, ?, 'bronze', 1, '[]')",
  )
    .bind(wallet, id)
    .run();
}
async function claimInput(
  wallet: KeyPairSigner,
  over: {
    hidden?: boolean;
    issuedAt?: number;
    achievement?: string;
    confirmHidden?: boolean;
    signAs?: KeyPairSigner;
    message?: string;
  } = {},
) {
  const issuedAt = over.issuedAt ?? NOW();
  const achievement = over.achievement ?? ACH;
  const message =
    over.message ??
    claimMessage({ achievement, wallet: wallet.address, issuedAt, hidden: over.hidden ?? false });
  return {
    wallet: wallet.address as string,
    achievement,
    issuedAt,
    signature: b64ToBytes(await signText(over.signAs ?? wallet, message)),
    confirmHidden: over.confirmHidden ?? false,
    origin: "https://safecrack.test",
  };
}
const deps = (chain: ChainPort) => ({
  env: { DB: env.DB, NONCE_SECRET: SECRET, RATE_LIMITER: env.RATE_LIMITER },
  chain,
});

beforeEach(async () => {
  vi.restoreAllMocks();
  resetLocalLimits();
  // the daily budget lives in a Durable Object that outlives a test; hand every hit back
  for (let i = 0; i < CREDENTIALS_PER_DAY + 5; i++)
    await refundLimit(env as never, "budget:credential");
  await env.DB.batch([
    env.DB.prepare("DELETE FROM credential_claims"),
    env.DB.prepare("DELETE FROM achievements_earned"),
    env.DB.prepare("DELETE FROM profiles"),
    env.DB.prepare("DELETE FROM progression_events"),
  ]);
});

describe("claimCredential", () => {
  it("mints once for a signed claim and records the credential on the achievement", async () => {
    const w = await newWallet();
    await earn(w.address);
    const { chain, minted } = fakeChain();
    const r = await claimCredential(deps(chain), await claimInput(w));
    expect(r).toMatchObject({ state: "minted", signature: "sig-1", already: false });
    expect(minted).toEqual([r.mint]);
    // Quests see the mint as one deterministic progression event.
    const ev = await env.DB.prepare(
      "SELECT id, type, data FROM progression_events WHERE wallet = ?",
    )
      .bind(w.address)
      .all<{ id: string; type: string; data: string }>();
    expect(ev.results.map((e) => [e.id, e.type])).toEqual([
      [`credential:${ACH}:${w.address}`, "ecosystem.credential.claimed"],
    ]);
    expect(JSON.parse(ev.results[0]?.data ?? "{}")).toMatchObject({
      achievement: ACH,
      mint: r.mint,
    });
    expect(
      (
        await env.DB.prepare("SELECT credential_ref FROM achievements_earned WHERE wallet = ?")
          .bind(w.address)
          .first<{ credential_ref: string }>()
      )?.credential_ref,
    ).toBe(r.mint);
  });

  it("claiming twice mints once", async () => {
    const w = await newWallet();
    await earn(w.address);
    const { chain, minted } = fakeChain();
    const a = await claimCredential(deps(chain), await claimInput(w));
    const b = await claimCredential(deps(chain), await claimInput(w));
    expect(b).toMatchObject({ already: true, mint: a.mint });
    expect(minted).toHaveLength(1);
  });

  it("a retry after a failed send uses the same mint address and mints once on chain", async () => {
    const w = await newWallet();
    await earn(w.address);
    let fail = true;
    const { chain, minted } = fakeChain({
      mint: vi.fn(async ({ mint }) => {
        if (fail) throw new Error("not confirmed in time");
        minted.push(mint.address);
        return "sig";
      }),
    });
    await expect(claimCredential(deps(chain), await claimInput(w))).rejects.toThrow(
      "not confirmed",
    );
    expect(
      (await env.DB.prepare("SELECT state FROM credential_claims").first<{ state: string }>())
        ?.state,
    ).toBe("failed");
    fail = false;
    const r = await claimCredential(deps(chain), await claimInput(w));
    expect(minted).toEqual([r.mint]);
    expect(r.mint).toBe((await deriveMint(SECRET, ACH, w.address)).address);
  });

  it("finds the mint already on chain (the first send landed) and does not send again", async () => {
    const w = await newWallet();
    await earn(w.address);
    const { chain } = fakeChain({ accountExists: async () => true });
    const r = await claimCredential(deps(chain), await claimInput(w));
    expect(r.state).toBe("minted");
    expect(chain.mint).not.toHaveBeenCalled();
  });

  it("never mints without the player's signature over the exact text", async () => {
    const w = await newWallet();
    const other = await newWallet();
    await earn(w.address);
    const { chain } = fakeChain();
    // signed by someone else
    await expect(
      claimCredential(deps(chain), await claimInput(w, { signAs: other })),
    ).rejects.toMatchObject({ code: "unauthorized" });
    // signed a different achievement's text
    await expect(
      claimCredential(
        deps(chain),
        await claimInput(w, {
          message: claimMessage({
            achievement: "perfect-3",
            wallet: w.address,
            issuedAt: NOW(),
            hidden: false,
          }),
        }),
      ),
    ).rejects.toMatchObject({ code: "unauthorized" });
    // empty signature
    await expect(
      claimCredential(deps(chain), { ...(await claimInput(w)), signature: new Uint8Array(64) }),
    ).rejects.toMatchObject({ code: "unauthorized" });
    expect(chain.mint).not.toHaveBeenCalled();
    expect(
      (await env.DB.prepare("SELECT COUNT(*) n FROM credential_claims").first<{ n: number }>())?.n,
    ).toBe(0);
  });

  it("refuses an achievement the wallet has not earned, an unknown one, and an old message", async () => {
    const w = await newWallet();
    const { chain } = fakeChain();
    await expect(claimCredential(deps(chain), await claimInput(w))).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(
      claimCredential(deps(chain), await claimInput(w, { achievement: "nope" })),
    ).rejects.toMatchObject({ code: "bad_request" });
    await earn(w.address);
    await expect(
      claimCredential(deps(chain), await claimInput(w, { issuedAt: NOW() - 3600 })),
    ).rejects.toMatchObject({ code: "bad_request" });
    expect(chain.mint).not.toHaveBeenCalled();
  });

  it("a hidden-wallet player is told first and nothing is minted until they confirm and sign the warning", async () => {
    const w = await newWallet();
    await earn(w.address);
    await env.DB.prepare(
      "INSERT INTO profiles (wallet, wallet_visibility, created_at, updated_at) VALUES (?, 'hidden', 1, 1)",
    )
      .bind(w.address)
      .run();
    const { chain } = fakeChain();
    // no confirmation: 409 with the code the app looks for
    await expect(
      claimCredential(deps(chain), await claimInput(w, { hidden: true })),
    ).rejects.toMatchObject({
      code: "conflict",
      details: { code: "hidden_wallet_confirm_required" },
    });
    // confirmed, but signed the text without the hidden-wallet sentence
    await expect(
      claimCredential(deps(chain), await claimInput(w, { hidden: false, confirmHidden: true })),
    ).rejects.toMatchObject({ code: "unauthorized" });
    expect(chain.mint).not.toHaveBeenCalled();
    expect(
      claimMessage({ achievement: ACH, wallet: w.address, issuedAt: 1, hidden: true }),
    ).toContain(HIDDEN_WALLET_LINE);
    const ok = await claimCredential(
      deps(chain),
      await claimInput(w, { hidden: true, confirmHidden: true }),
    );
    expect(ok.state).toBe("minted");
    expect(chain.mint).toHaveBeenCalledTimes(1);
  });

  it("stops at the daily cap and below the SOL floor, without sending", async () => {
    const w = await newWallet();
    await earn(w.address);
    const poor = fakeChain({ hotLamports: async () => 10_000_000n });
    await expect(claimCredential(deps(poor.chain), await claimInput(w))).rejects.toMatchObject({
      code: "upstream_unavailable",
    });
    expect(poor.chain.mint).not.toHaveBeenCalled();
    // use up today's budget
    for (let i = 0; i < CREDENTIALS_PER_DAY; i++)
      await spendBudget(env as never, "credential", CREDENTIALS_PER_DAY);
    const { chain } = fakeChain();
    await expect(claimCredential(deps(chain), await claimInput(w))).rejects.toMatchObject({
      code: "upstream_unavailable",
    });
    expect(chain.mint).not.toHaveBeenCalled();
  });

  it("refuses a second request while the first is still pending", async () => {
    const w = await newWallet();
    await earn(w.address);
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const { chain } = fakeChain({
      mint: vi.fn(async () => {
        await gate;
        return "sig";
      }),
    });
    const first = claimCredential(deps(chain), await claimInput(w));
    await vi.waitFor(async () =>
      expect(
        (await env.DB.prepare("SELECT COUNT(*) n FROM credential_claims").first<{ n: number }>())
          ?.n,
      ).toBe(1),
    );
    await expect(claimCredential(deps(chain), await claimInput(w))).rejects.toMatchObject({
      code: "conflict",
    });
    release();
    await first;
    expect(chain.mint).toHaveBeenCalledTimes(1);
  });
});

describe("credential routes", () => {
  const ON = { FEATURE_CREDENTIALS: "on" };
  it("answer 404 with the flag off", async () => {
    for (const p of [
      "/api/v1/credentials/mine",
      "/api/v1/credentials/message?achievement=x",
      "/api/v1/credentials/abc.json",
    ]) {
      expect((await apiWith(p, { FEATURE_CREDENTIALS: "off" })).status).toBe(404);
    }
  });
  it("need a session, list achievements, hand out the exact text, claim, and serve public metadata with no wallet", async () => {
    const w = await newWallet();
    await earn(w.address);
    const cookie = await sessionFor(w.address);
    expect((await apiWith("/api/v1/credentials/mine", ON)).status).toBe(401);
    const fake = fakeChain();
    const orig = chainFactory.make;
    chainFactory.make = () => fake.chain;
    try {
      const mine = (await (
        await apiWith("/api/v1/credentials/mine", ON, { headers: { cookie } })
      ).json()) as { walletHidden: boolean; items: { id: string; state: string }[] };
      expect(mine.walletHidden).toBe(false);
      expect(mine.items.map((i) => [i.id, i.state])).toEqual([[ACH, "unclaimed"]]);
      const m = (await (
        await apiWith(`/api/v1/credentials/message?achievement=${ACH}`, ON, { headers: { cookie } })
      ).json()) as { message: string; issuedAt: number };
      expect(m.message).toContain("publicly links my wallet");
      const claim = await apiWith("/api/v1/credentials/claim", ON, {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({
          achievement: ACH,
          issuedAt: m.issuedAt,
          signature: await signText(w, m.message),
        }),
      });
      expect(claim.status).toBe(200);
      const { mint } = (await claim.json()) as { mint: string };
      const meta = await apiWith(`/api/v1/credentials/${mint}.json`, ON);
      expect(meta.status).toBe(200);
      const txt = await meta.text();
      expect(txt).not.toContain(w.address);
      expect(JSON.parse(txt).name).toBe(credentialDef(ACH)?.name);
      expect(
        (await apiWith(`/api/v1/credentials/${mint}.svg`, ON)).headers.get("content-type"),
      ).toContain("image/svg+xml");
      expect((await apiWith(`/api/v1/credentials/${randomAddress()}.json`, ON)).status).toBe(404);
    } finally {
      chainFactory.make = orig;
    }
  });
});
