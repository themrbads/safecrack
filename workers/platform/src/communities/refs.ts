// Owned by workstream: communities. Opaque member refs: the team needs a handle on every member
// (accept a request, ban, change a role), but a member who hid their wallet must not have it in
// any response (contract 6). A ref is the wallet sealed with AES-GCM under a key derived from
// NONCE_SECRET, bound to the community id, so it is useless anywhere else and can't be read.
// Endpoints accept a plain wallet only while its profile exposes that address.
import { isAddress } from "@solana/kit";
import type { ProfileCard } from "@safecrack/shared";
import type { Env } from "../lib/env";
import { getProfileCards } from "../profiles/cards";

const PREFIX = "m_";
let cached: { secret: string; key: Promise<CryptoKey> } | null = null;

function keyFor(env: Pick<Env, "NONCE_SECRET">): Promise<CryptoKey> {
  // Fail closed: no built-in fallback key, so refs can never be forged from the public repo.
  const secret = env.NONCE_SECRET;
  if (!secret) throw new Error("NONCE_SECRET is not set");
  if (cached?.secret !== secret) {
    const key = crypto.subtle
      .digest("SHA-256", new TextEncoder().encode(`community-member-ref:${secret}`))
      .then((raw) => crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]));
    cached = { secret, key };
  }
  return cached.key;
}

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

function fromB64url(text: string): Uint8Array | null {
  try {
    const bin = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
  } catch {
    return null;
  }
}

export async function memberRef(
  env: Pick<Env, "NONCE_SECRET">,
  communityId: string,
  wallet: string,
): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(communityId) },
    await keyFor(env),
    new TextEncoder().encode(wallet),
  );
  const out = new Uint8Array(12 + sealed.byteLength);
  out.set(iv);
  out.set(new Uint8Array(sealed), 12);
  return PREFIX + b64url(out);
}

async function decodeMember(
  env: Pick<Env, "NONCE_SECRET">,
  communityId: string,
  value: string,
): Promise<string | null> {
  if (!value.startsWith(PREFIX)) return isAddress(value) ? value : null;
  const bytes = fromB64url(value.slice(PREFIX.length));
  if (!bytes || bytes.length < 12 + 16 + 32) return null;
  try {
    const plain = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: bytes.slice(0, 12),
        additionalData: new TextEncoder().encode(communityId),
      },
      await keyFor(env),
      bytes.slice(12),
    );
    const wallet = new TextDecoder().decode(plain);
    return isAddress(wallet) ? wallet : null;
  } catch {
    return null;
  }
}

type MemberEnv = Pick<Env, "DB" | "NONCE_SECRET">;

/** A raw wallet selector works only while the profile shows that wallet and isn't private. */
const exposed = (card: ProfileCard | undefined, wallet: string) =>
  card?.wallet === wallet && !card.private;

/** Decode refs and check public wallet selectors in one profile batch. */
export async function resolveMembers(
  env: MemberEnv,
  communityId: string,
  values: readonly string[],
): Promise<(string | null)[]> {
  const wallets = await Promise.all(values.map((value) => decodeMember(env, communityId, value)));
  const raw = wallets.flatMap((wallet, index) =>
    wallet && !values[index]?.startsWith(PREFIX) ? [wallet] : [],
  );
  const cards = await getProfileCards(env, raw);
  return wallets.map((wallet, index) =>
    wallet && (values[index]?.startsWith(PREFIX) || exposed(cards.get(wallet), wallet))
      ? wallet
      : null,
  );
}

export async function resolveMember(
  env: MemberEnv,
  communityId: string,
  value: string,
): Promise<string | null> {
  return (await resolveMembers(env, communityId, [value]))[0] ?? null;
}
