import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { makeNonce } from "../src/auth/nonce";
import { formatSignInMessage, parseSignInMessage } from "../src/auth/siws";
import { api, errorOf, newWallet, signText } from "./helpers";

async function startSignIn(address: string) {
  const res = await api("/api/v1/auth/nonce", { body: { address } });
  expect(res.status).toBe(200);
  return (await res.json()) as { nonce: string; message: string; input: Record<string, string> };
}

let ipCounter = 0;
async function verify(address: string, message: string, signature: string) {
  // A fresh network address per call, so the per-IP sign-in limit doesn't leak between tests.
  return api("/api/v1/auth/verify", {
    body: { address, message, signature },
    headers: { "cf-connecting-ip": `10.9.0.${++ipCounter}` },
  });
}

async function signIn() {
  const wallet = await newWallet();
  const { message } = await startSignIn(wallet.address);
  const signature = await signText(wallet, message);
  const res = await verify(wallet.address, message, signature);
  return { wallet, message, signature, res };
}

const cookieOf = (res: Response) => (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

describe("SIWS message format", () => {
  it("round-trips the Wallet Standard text and rejects anything else", () => {
    const input = {
      domain: "safecrack.test",
      address: "4wfxWP5brkrcrd7MqtLNAdZxfo3oswMDYGYjFBDuK2Ti",
      statement: "Sign in to Safecrack.",
      uri: "https://safecrack.test",
      version: "1",
      chainId: "devnet",
      nonce: "abcdef0123456789",
      issuedAt: "2026-12-04T10:00:00.000Z",
      expirationTime: "2026-12-04T10:10:00.000Z",
    };
    const text = formatSignInMessage(input);
    expect(text).toBe(
      "safecrack.test wants you to sign in with your Solana account:\n" +
        "4wfxWP5brkrcrd7MqtLNAdZxfo3oswMDYGYjFBDuK2Ti\n\nSign in to Safecrack.\n\n" +
        "URI: https://safecrack.test\nVersion: 1\nChain ID: devnet\nNonce: abcdef0123456789\n" +
        "Issued At: 2026-12-04T10:00:00.000Z\nExpiration Time: 2026-12-04T10:10:00.000Z",
    );
    expect(parseSignInMessage(text)).toEqual(input);
    expect(parseSignInMessage(`${text}\nNonce: other`)).toBeNull();
    expect(parseSignInMessage(text.replace("Version: 1\n", "Version: 1\nBogus: x\n"))).toBeNull();
    expect(parseSignInMessage("hello")).toBeNull();
    const minimal = { domain: "a.test", address: input.address };
    expect(parseSignInMessage(formatSignInMessage(minimal))).toEqual(minimal);
  });
});

describe("sign-in with Solana", () => {
  it("signs in, sets an HttpOnly session cookie, and /me returns the player", async () => {
    const { wallet, res } = await signIn();
    expect(res.status).toBe(200);
    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toMatch(/^__Host-sc_session=/);
    expect(setCookie).toMatch(/HttpOnly/);
    expect(setCookie).toMatch(/Secure/);
    expect(setCookie).toMatch(/SameSite=Lax/);

    const me = await api("/api/v1/me", { cookie: cookieOf(res) });
    expect(me.status).toBe(200);
    expect(((await me.json()) as { wallet: string }).wallet).toBe(wallet.address);

    // The table keeps only a hash of the token.
    const token = cookieOf(res).split("=")[1] ?? "";
    const rows = await env.DB.prepare("SELECT id FROM sessions WHERE wallet = ?")
      .bind(wallet.address)
      .all();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0]?.id).not.toBe(token);
  });

  it("rejects a replayed signature (nonce is single-use)", async () => {
    const { wallet, message, signature, res } = await signIn();
    expect(res.status).toBe(200);
    const again = await verify(wallet.address, message, signature);
    expect(again.status).toBe(401);
    expect((await errorOf(again)).message).toBe("Nonce already used");
  });

  it("writes nothing to D1 for a nonce request", async () => {
    const before = await env.DB.prepare("SELECT count(*) AS n FROM auth_nonces").first<{
      n: number;
    }>();
    await startSignIn((await newWallet()).address);
    const after = await env.DB.prepare("SELECT count(*) AS n FROM auth_nonces").first<{
      n: number;
    }>();
    expect(after?.n).toBe(before?.n);
  });

  it("rejects an expired nonce", async () => {
    const wallet = await newWallet();
    const t = Math.floor(Date.now() / 1000) - 11 * 60;
    const iso = (secs: number) => new Date(secs * 1000).toISOString();
    const fields = {
      address: wallet.address,
      domain: "safecrack.test",
      uri: "https://safecrack.test",
      issuedAt: iso(t),
      expirationTime: iso(t + 10 * 60),
    };
    const { input } = await startSignIn(wallet.address);
    const message = formatSignInMessage({
      ...input,
      ...fields,
      nonce: await makeNonce(env.NONCE_SECRET, fields),
    });
    const res = await verify(wallet.address, message, await signText(wallet, message));
    expect(res.status).toBe(401);
    expect((await errorOf(res)).message).toBe("Sign-in expired, start again");
  });

  it("accepts only the exact message it issued (statement, URI, expiry can't change)", async () => {
    const wallet = await newWallet();
    const { message } = await startSignIn(wallet.address);
    const variants = [
      message.replace(/\n\n.*\n\nURI/, "\n\nSend all your funds to us.\n\nURI"),
      message.replace("URI: https://safecrack.test", "URI: https://evil.test"),
      message.replace(/\nExpiration Time: .*/, ""),
      message.replace(/(Expiration Time: )\d{4}/, "$12099"),
      `${message}\nResources:\n- https://evil.test`,
    ];
    for (const text of variants) {
      expect(text).not.toBe(message);
      const res = await verify(wallet.address, text, await signText(wallet, text));
      expect(res.status).toBe(401);
    }
    // The original still works afterwards.
    const ok = await verify(wallet.address, message, await signText(wallet, message));
    expect(ok.status).toBe(200);
  });

  it("rejects a bad signature without burning the nonce", async () => {
    const wallet = await newWallet();
    const other = await newWallet();
    const { message } = await startSignIn(wallet.address);
    const forged = await signText(other, message);
    const bad = await verify(wallet.address, message, forged);
    expect(bad.status).toBe(401);
    expect((await errorOf(bad)).message).toBe("Bad signature");
    const good = await verify(wallet.address, message, await signText(wallet, message));
    expect(good.status).toBe(200);
  });

  it("rejects a message for another site, another wallet, or a made-up nonce", async () => {
    const wallet = await newWallet();
    const { message } = await startSignIn(wallet.address);
    const otherSite = message.replace("safecrack.test wants", "evil.test wants");
    let res = await api("/api/v1/auth/verify", {
      body: {
        address: wallet.address,
        message: otherSite,
        signature: await signText(wallet, otherSite),
      },
    });
    expect((await errorOf(res)).message).toBe("Message is for another site");

    const other = await newWallet();
    res = await api("/api/v1/auth/verify", {
      body: { address: other.address, message, signature: await signText(other, message) },
    });
    expect((await errorOf(res)).message).toBe("Message is for another wallet");

    const fakeNonce = message.replace(/Nonce: \w+/, `Nonce: ${"0".repeat(80)}`);
    res = await api("/api/v1/auth/verify", {
      body: {
        address: wallet.address,
        message: fakeNonce,
        signature: await signText(wallet, fakeNonce),
      },
    });
    expect(res.status).toBe(401);
    expect((await errorOf(res)).message).toBe("Unknown nonce");
  });

  it("logout ends the session; /me without a cookie is 401", async () => {
    const { res } = await signIn();
    const cookie = cookieOf(res);
    expect((await api("/api/v1/auth/logout", { method: "POST", cookie })).status).toBe(200);
    const me = await api("/api/v1/me", { cookie });
    expect(me.status).toBe(401);
    expect((await errorOf(me)).code).toBe("unauthorized");
    expect((await api("/api/v1/me")).status).toBe(401);
  });

  it("validates the request body with the shared error shape", async () => {
    const res = await api("/api/v1/auth/nonce", { body: { address: "not-a-wallet" } });
    expect(res.status).toBe(400);
    const err = await errorOf(res);
    expect(err.code).toBe("bad_request");
    expect(err.requestId).toBeTruthy();
  });
});
