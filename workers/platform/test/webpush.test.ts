// Web Push crypto: RFC 8291 Appendix A test vector, a decrypt round trip, VAPID token claims,
// and the CPU cost of one push (encryption + signature), written into ADR 0014.
import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  b64urlDecode,
  b64urlEncode,
  clearVapidCache,
  isAllowedPushEndpoint,
  opaqueLabel,
  sendPush,
  encryptPayload,
  VAPID_TTL_SECS,
  vapidToken,
} from "../src/notifications/webpush";

// RFC 8291 Appendix A (whitespace removed). Public test vectors, not secrets: the lines with
// private or auth values carry gitleaks:allow.
const V = {
  plaintext: "V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24",
  asPublic:
    "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  asPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw", // gitleaks:allow
  uaPublic:
    "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  uaPrivate: "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94", // gitleaks:allow
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  auth: "BTBZMqHH6r4Tts7J_aSIgg", // gitleaks:allow
  header:
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  ciphertext: "8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ",
};

const enc = new TextEncoder();

async function hmac(key: Uint8Array, data: Uint8Array) {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, data));
}

/** The browser's side: decrypt an aes128gcm push body with the subscription's private key. */
async function decrypt(
  body: Uint8Array,
  uaPublic: Uint8Array,
  uaPrivate: CryptoKey,
  auth: Uint8Array,
) {
  const salt = body.slice(0, 16);
  const idlen = body[20] as number;
  const asPublic = body.slice(21, 21 + idlen);
  const asKey = await crypto.subtle.importKey(
    "raw",
    asPublic,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const ecdh = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: asKey } as unknown as SubtleCryptoDeriveKeyAlgorithm,
      uaPrivate,
      256,
    ),
  );
  const prkKey = await hmac(auth, ecdh);
  const info = new Uint8Array([...enc.encode("WebPush: info\0"), ...uaPublic, ...asPublic, 1]);
  const ikm = await hmac(prkKey, info);
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, enc.encode("Content-Encoding: aes128gcm\0\x01"))).slice(0, 16);
  const nonce = (await hmac(prk, enc.encode("Content-Encoding: nonce\0\x01"))).slice(0, 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]);
  const padded = new Uint8Array(
    await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, key, body.slice(21 + idlen)),
  );
  expect(padded[padded.length - 1]).toBe(2);
  return new TextDecoder().decode(padded.slice(0, -1));
}

async function newSubscriptionKeys() {
  const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  const publicRaw = new Uint8Array(
    (await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer,
  );
  return {
    publicRaw,
    privateKey: pair.privateKey,
    auth: crypto.getRandomValues(new Uint8Array(16)),
  };
}

async function vapidPair() {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
  const pub = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  return {
    keys: {
      publicKey: b64urlEncode(pub),
      privateKey: jwk.d as string,
      subject: "https://safecrack.test",
    },
    verifyKey: pair.publicKey,
  };
}

describe("RFC 8291 payload encryption", () => {
  it("matches the RFC's Appendix A test vector byte for byte", async () => {
    const body = await encryptPayload(
      b64urlDecode(V.plaintext),
      b64urlDecode(V.uaPublic),
      b64urlDecode(V.auth),
      {
        salt: b64urlDecode(V.salt),
        asKeys: { publicRaw: b64urlDecode(V.asPublic), privateD: b64urlDecode(V.asPrivate) },
      },
    );
    expect(b64urlEncode(body.slice(0, 86))).toBe(V.header);
    expect(b64urlEncode(body.slice(86))).toBe(V.ciphertext);
  });

  it("round-trips with fresh keys, as a browser would decrypt it", async () => {
    const sub = await newSubscriptionKeys();
    const msg = JSON.stringify({
      title: "Your vault settled",
      body: "3 of 5",
      url: "/play/",
      tag: "t",
    });
    const body = await encryptPayload(enc.encode(msg), sub.publicRaw, sub.auth);
    expect(await decrypt(body, sub.publicRaw, sub.privateKey, sub.auth)).toBe(msg);
  });

  it("refuses payloads that don't fit one record", async () => {
    const sub = await newSubscriptionKeys();
    await expect(encryptPayload(new Uint8Array(4000), sub.publicRaw, sub.auth)).rejects.toThrow();
  });
});

describe("VAPID (RFC 8292)", () => {
  it("signs an ES256 JWT with aud, sub and an exp within 24 h", async () => {
    clearVapidCache();
    const { keys, verifyKey } = await vapidPair();
    const now = 1_780_000_000;
    const token = await vapidToken(keys, "https://fcm.googleapis.com", now);
    const [h, c, sig] = token.split(".") as [string, string, string];
    expect(JSON.parse(new TextDecoder().decode(b64urlDecode(h)))).toEqual({
      typ: "JWT",
      alg: "ES256",
    });
    const claims = JSON.parse(new TextDecoder().decode(b64urlDecode(c)));
    expect(claims.aud).toBe("https://fcm.googleapis.com");
    expect(claims.sub).toBe("https://safecrack.test");
    expect(claims.exp).toBe(now + VAPID_TTL_SECS);
    expect(claims.exp - now).toBeLessThanOrEqual(24 * 3600);
    const ok = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      verifyKey,
      b64urlDecode(sig),
      enc.encode(`${h}.${c}`),
    );
    expect(ok).toBe(true);
  });

  it("reuses a token for an hour, then signs a fresh one", async () => {
    clearVapidCache();
    const { keys } = await vapidPair();
    const a = await vapidToken(keys, "https://web.push.apple.com", 1000);
    expect(await vapidToken(keys, "https://web.push.apple.com", 1000 + 3599)).toBe(a);
    expect(await vapidToken(keys, "https://web.push.apple.com", 1000 + 3600)).not.toBe(a);
  });
});

describe("CPU budget", () => {
  it("one push (encrypt + fresh VAPID signature) costs a few ms", async () => {
    const { keys } = await vapidPair();
    const sub = await newSubscriptionKeys();
    const payload = enc.encode(
      JSON.stringify({ title: "x".repeat(60), body: "y".repeat(120), url: "/play/", tag: "t" }),
    );
    const N = 40;
    // workerd's clock only moves across I/O, so fence the loop with two tiny D1 reads.
    await env.DB.prepare("SELECT 1").first();
    const t0 = Date.now();
    for (let i = 0; i < N; i++) {
      clearVapidCache();
      await encryptPayload(payload, sub.publicRaw, sub.auth);
      await vapidToken(keys, `https://push${i}.test`, 1_780_000_000);
    }
    await env.DB.prepare("SELECT 1").first();
    const perPush = (Date.now() - t0) / N;
    console.log(`webpush cpu per push (worst case, cold signer): ${perPush.toFixed(2)} ms`);
    expect(perPush).toBeLessThan(10);
  });
});

describe("push endpoint allowlist", () => {
  afterEach(() => vi.restoreAllMocks());

  it("accepts the big push services and nothing else", () => {
    for (const ok of [
      "https://fcm.googleapis.com/fcm/send/abc",
      "https://updates.push.services.mozilla.com/wpush/v2/abc",
      "https://web.push.apple.com/abc",
      "https://push.apple.com/abc",
      "https://par02p.notify.windows.com/w/?token=abc",
    ])
      expect(isAllowedPushEndpoint(ok), ok).toBe(true);
    for (const bad of [
      "http://fcm.googleapis.com/x",
      "https://fcm.googleapis.com.evil.example/x",
      "https://evilfcm.googleapis.com/x",
      "https://notpush.apple.com.evil/x",
      "https://evilpush.apple.com/x",
      "https://x@fcm.googleapis.com/x",
      "https://fcm.googleapis.com:444/x",
      "https://127.0.0.1/x",
      "https://localhost/x",
      "ftp://fcm.googleapis.com/x",
      "not a url",
      "",
    ])
      expect(isAllowedPushEndpoint(bad), bad).toBe(false);
  });

  const target = (endpoint: string) => ({ endpoint, p256dh: "", auth: "" });
  const keys = { publicKey: "k", privateKey: "k", subject: "mailto:a@b.co" };

  it("never fetches an endpoint outside the list; the subscription is reported gone", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const r = await sendPush(keys, target("https://169.254.169.254/latest"), "{}", {
      ttl: 60,
      urgency: "normal",
      now: 1,
    });
    expect(r).toEqual({ result: "gone", status: 0 });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("opaque labels", () => {
  it("are stable per secret and value, short, and don't contain the value", async () => {
    const w = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
    const a = await opaqueLabel("secret-one", w);
    expect(a).toBe(await opaqueLabel("secret-one", w));
    expect(a).not.toBe(await opaqueLabel("secret-two", w));
    expect(a).not.toBe(await opaqueLabel("secret-one", `${w}x`));
    expect(a).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect(a).not.toContain(w.slice(0, 8));
  });

  it("refuses an empty secret instead of making guessable tags", async () => {
    await expect(opaqueLabel("", "x")).rejects.toThrow();
  });
});
