// Web Push with WebCrypto only (no Node library). docs/research/web-push-vapid.md explains it.
//   RFC 8030: the push protocol (POST the encrypted body to the subscription endpoint).
//   RFC 8291: message encryption (ECDH P-256 + HKDF + AES-128-GCM, "aes128gcm" coding, RFC 8188).
//   RFC 8292: VAPID (a short ES256 JWT that proves which server sends).

const enc = new TextEncoder();

export function b64urlEncode(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function b64urlDecode(s: string): Uint8Array {
  const clean = s.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
  const padded = clean + "=".repeat((4 - (clean.length % 4)) % 4);
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

async function hmac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, data));
}

/** JWK for a P-256 key from its 65-byte uncompressed public point (and optional 32-byte d). */
function p256Jwk(publicRaw: Uint8Array, d?: Uint8Array): JsonWebKey {
  if (publicRaw.length !== 65 || publicRaw[0] !== 4) throw new Error("bad P-256 public key");
  return {
    kty: "EC",
    crv: "P-256",
    x: b64urlEncode(publicRaw.slice(1, 33)),
    y: b64urlEncode(publicRaw.slice(33, 65)),
    ...(d ? { d: b64urlEncode(d) } : {}),
    ext: true,
  };
}

export interface EncryptOptions {
  /** Test hook: fixed salt (16 bytes). Default random. */
  salt?: Uint8Array;
  /** Test hook: fixed sender key pair. Default a fresh ECDH key per message. */
  asKeys?: { publicRaw: Uint8Array; privateD: Uint8Array };
}

const RECORD_SIZE = 4096;

/**
 * Encrypts `plaintext` for one subscription (RFC 8291 section 3.4). Returns the aes128gcm body:
 * header (salt | rs | idlen | as_public) followed by one record.
 */
export async function encryptPayload(
  plaintext: Uint8Array,
  uaPublic: Uint8Array,
  authSecret: Uint8Array,
  opts: EncryptOptions = {},
): Promise<Uint8Array> {
  if (plaintext.length > 3993) throw new Error("push payload too large");
  const salt = opts.salt ?? crypto.getRandomValues(new Uint8Array(16));
  let asPublic: Uint8Array;
  let asPrivate: CryptoKey;
  if (opts.asKeys) {
    asPublic = opts.asKeys.publicRaw;
    asPrivate = await crypto.subtle.importKey(
      "jwk",
      p256Jwk(asPublic, opts.asKeys.privateD),
      { name: "ECDH", namedCurve: "P-256" },
      false,
      ["deriveBits"],
    );
  } else {
    const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
      "deriveBits",
    ])) as CryptoKeyPair;
    asPublic = new Uint8Array(
      (await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer,
    );
    asPrivate = pair.privateKey;
  }
  const uaKey = await crypto.subtle.importKey(
    "raw",
    uaPublic,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const ecdhSecret = new Uint8Array(
    // workers-types spells the field `$public`; the runtime (WebCrypto) reads `public`.
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: uaKey } as unknown as SubtleCryptoDeriveKeyAlgorithm,
      asPrivate,
      256,
    ),
  );
  // HKDF written out as HMACs, exactly as the RFC's pseudocode.
  const prkKey = await hmac(authSecret, ecdhSecret);
  const keyInfo = concat(enc.encode("WebPush: info\0"), uaPublic, asPublic);
  const ikm = await hmac(prkKey, concat(keyInfo, Uint8Array.of(1)));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, enc.encode("Content-Encoding: aes128gcm\0\x01"))).slice(0, 16);
  const nonce = (await hmac(prk, enc.encode("Content-Encoding: nonce\0\x01"))).slice(0, 12);

  const aes = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const padded = concat(plaintext, Uint8Array.of(2)); // 0x02: last (only) record, no padding
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aes, padded),
  );
  const header = new Uint8Array(16 + 4 + 1 + asPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE);
  header[20] = asPublic.length;
  header.set(asPublic, 21);
  return concat(header, ciphertext);
}

export interface VapidKeys {
  /** base64url of the 65-byte uncompressed P-256 public key (the app's applicationServerKey). */
  publicKey: string;
  /** base64url of the 32-byte private scalar d. */
  privateKey: string;
  /** "mailto:..." or an https URL the push service can contact. */
  subject: string;
}

/** VAPID tokens live 12 h (RFC 8292 allows up to 24 h); reuse one per audience for an hour. */
export const VAPID_TTL_SECS = 12 * 3600;
const REUSE_SECS = 3600;
const tokenCache = new Map<string, { token: string; at: number }>();
let signingKey: { pub: string; key: CryptoKey } | null = null;

async function vapidSigner(keys: VapidKeys): Promise<CryptoKey> {
  if (signingKey?.pub === keys.publicKey) return signingKey.key;
  const key = await crypto.subtle.importKey(
    "jwk",
    p256Jwk(b64urlDecode(keys.publicKey), b64urlDecode(keys.privateKey)),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  signingKey = { pub: keys.publicKey, key };
  return key;
}

/** The ES256 JWT for one push service origin (`aud`). */
export async function vapidToken(keys: VapidKeys, audience: string, now: number): Promise<string> {
  const cacheKey = `${keys.publicKey}|${audience}`;
  const hit = tokenCache.get(cacheKey);
  if (hit && now - hit.at < REUSE_SECS) return hit.token;
  const header = b64urlEncode(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64urlEncode(
    enc.encode(JSON.stringify({ aud: audience, exp: now + VAPID_TTL_SECS, sub: keys.subject })),
  );
  const input = `${header}.${claims}`;
  // WebCrypto ECDSA returns r||s (64 bytes), which is the JWS ES256 format already.
  const sig = new Uint8Array(
    await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      await vapidSigner(keys),
      enc.encode(input),
    ),
  );
  const token = `${input}.${b64urlEncode(sig)}`;
  if (tokenCache.size > 50) tokenCache.clear();
  tokenCache.set(cacheKey, { token, at: now });
  return token;
}

export const clearVapidCache = () => {
  tokenCache.clear();
  signingKey = null;
};

/**
 * The push services we send to. An endpoint is a URL the browser gave us, so without this list
 * anyone could register an address on our network (or a tarpit that holds the sender) as theirs.
 * Chrome and Android use FCM, Firefox autopush, Safari and iOS web apps Apple, Edge WNS.
 */
export function isAllowedPushEndpoint(endpoint: string): boolean {
  let u: URL;
  try {
    u = new URL(endpoint);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return false;
  const h = u.hostname;
  return (
    h === "fcm.googleapis.com" ||
    h === "updates.push.services.mozilla.com" ||
    h === "push.apple.com" ||
    h.endsWith(".push.apple.com") ||
    h.endsWith(".notify.windows.com")
  );
}

/** A push service answers in well under a second; a slower one must not hold the sender. */
export const PUSH_TIMEOUT_MS = 10_000;

/**
 * A stable, unguessable label for a group of notifications, used as the push `tag` and the
 * `Topic` header. The raw group key can hold a wallet (a followed player's), and a tag is
 * readable on the device with `registration.getNotifications()`, so the label is an HMAC of the
 * key. The HMAC key is a sub-key derived from the server secret with HKDF (the private VAPID
 * scalar itself is never used as a key here). Same group, same label; nobody can reverse it.
 */
const labelKeys = new Map<string, CryptoKey>();
export async function opaqueLabel(secret: string, value: string): Promise<string> {
  if (!secret) throw new Error("opaqueLabel needs a secret");
  let key = labelKeys.get(secret);
  if (!key) {
    const ikm = await crypto.subtle.importKey("raw", enc.encode(secret), "HKDF", false, [
      "deriveBits",
    ]);
    const bits = await crypto.subtle.deriveBits(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: enc.encode("safecrack.push"),
        info: enc.encode("label-hmac-v1"),
      },
      ikm,
      256,
    );
    key = await crypto.subtle.importKey("raw", bits, { name: "HMAC", hash: "SHA-256" }, false, [
      "sign",
    ]);
    if (labelKeys.size > 4) labelKeys.clear();
    labelKeys.set(secret, key);
  }
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(value)));
  return b64urlEncode(mac).slice(0, 24);
}

export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export type SendResult = "sent" | "gone" | "retry" | "drop";

/**
 * Sends one encrypted push. 2xx sent; 404/410 (or an endpoint outside the allowlist) the
 * subscription is gone; 429/5xx/network/timeout retry; any other status, redirects included, is
 * dropped and logged by the caller.
 */
export async function sendPush(
  keys: VapidKeys,
  target: PushTarget,
  payload: string,
  opts: {
    ttl: number;
    urgency: "high" | "normal" | "low";
    topic?: string;
    now: number;
    fetch?: typeof fetch;
  },
): Promise<{ result: SendResult; status: number }> {
  // Refuse before any work: a registered endpoint that isn't a known push service is bad data.
  if (!isAllowedPushEndpoint(target.endpoint)) return { result: "gone", status: 0 };
  const url = new URL(target.endpoint);
  const body = await encryptPayload(
    enc.encode(payload),
    b64urlDecode(target.p256dh),
    b64urlDecode(target.auth),
  );
  const token = await vapidToken(keys, url.origin, opts.now);
  const headers: Record<string, string> = {
    authorization: `vapid t=${token}, k=${keys.publicKey}`,
    "content-encoding": "aes128gcm",
    "content-type": "application/octet-stream",
    ttl: String(opts.ttl),
    urgency: opts.urgency,
  };
  // Topic: a newer push with the same topic replaces an undelivered older one (RFC 8030 5.4).
  if (opts.topic) headers.topic = opts.topic.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32);
  let res: Response;
  try {
    // No redirects (a push service never redirects a POST) and a hard timeout.
    res = await (opts.fetch ?? fetch)(target.endpoint, {
      method: "POST",
      headers,
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
    });
  } catch {
    return { result: "retry", status: 0 };
  }
  // Read nothing back: push services send small bodies and we don't need them.
  await res.body?.cancel().catch(() => {});
  const s = res.status;
  if (s >= 200 && s < 300) return { result: "sent", status: s };
  if (s === 404 || s === 410) return { result: "gone", status: s };
  if (s === 429 || s >= 500) return { result: "retry", status: s };
  return { result: "drop", status: s };
}
