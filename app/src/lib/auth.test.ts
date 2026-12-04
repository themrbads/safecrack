import { afterEach, describe, expect, it, vi } from "vitest";
import { accountBase, currentAccount, signInWithServer } from "./auth";

const BASE = "https://safecrack.example/api/v1";
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

afterEach(() => vi.unstubAllGlobals());

describe("accountBase", () => {
  it("finds the account API next to the game API, and none for the old server", () => {
    expect(accountBase(`${BASE}/game`)).toBe(BASE);
    expect(accountBase("http://localhost:8787")).toBeNull();
  });
});

describe("signInWithServer", () => {
  it("signs the server's message when the wallet has no solana:signIn", async () => {
    const calls: { url: string; body: unknown }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
        return url.endsWith("/nonce") ? json({ nonce: "n1", message: "Sign in to Safecrack\nNonce: n1", input: {} }) : json({ ok: true });
      }),
    );
    const sign = vi.fn((_m: Uint8Array) => new Uint8Array([1, 2, 3]));
    await expect(signInWithServer({ address: "Addr1", sign }, BASE)).resolves.toBe("Addr1");
    expect(new TextDecoder().decode(sign.mock.calls[0]![0])).toBe("Sign in to Safecrack\nNonce: n1");
    expect(calls[1]).toEqual({
      url: `${BASE}/auth/verify`,
      body: { address: "Addr1", message: "Sign in to Safecrack\nNonce: n1", signature: "AQID" },
    });
  });

  it("sends what solana:signIn signed, as text", async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        bodies.push(init?.body ? JSON.parse(String(init.body)) : null);
        return url.endsWith("/nonce") ? json({ nonce: "n1", message: "server text", input: { nonce: "n1" } }) : json({ ok: true });
      }),
    );
    const siws = vi.fn(async () => ({
      address: "Addr1",
      message: new TextEncoder().encode("wallet text"),
      signature: new Uint8Array([9]),
    }));
    await signInWithServer({ address: "Addr1", sign: () => new Uint8Array(), siws }, BASE);
    expect(siws).toHaveBeenCalledWith({ nonce: "n1" });
    expect(bodies[1]).toEqual({ address: "Addr1", message: "wallet text", signature: "CQ==" });
  });

  it("passes the server's refusal on", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.endsWith("/nonce")
          ? json({ nonce: "n", message: "m", input: {} })
          : json({ error: { code: "bad_signature", message: "Signature didn't check out" } }, 401),
      ),
    );
    await expect(signInWithServer({ address: "A", sign: () => new Uint8Array([1]) }, BASE)).rejects.toThrow("Signature didn't check out");
  });
});

describe("currentAccount", () => {
  it("is null when signed out or the server is down", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json({}, 401)),
    );
    await expect(currentAccount(BASE)).resolves.toBeNull();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Promise.reject(new Error("offline"))),
    );
    await expect(currentAccount(BASE)).resolves.toBeNull();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json({ wallet: "Addr1", createdAt: 0, lastSeen: 0 })),
    );
    await expect(currentAccount(BASE)).resolves.toBe("Addr1");
  });
});
