// Owned by workstream: platform-core. Sign-In With Solana (SIWS, Phantom's spec, CAIP-122 style).
// The message text matches createSignInMessageText in @solana/wallet-standard-util, so a wallet's
// own `solana:signIn` and a plain `signMessage` of our text verify the same way.
import {
  type Address,
  getPublicKeyFromAddress,
  type SignatureBytes,
  verifySignature,
} from "@solana/kit";

/** Wallet Standard SolanaSignInInput (all strings, optional fields omitted when absent). */
export interface SignInInput {
  domain: string;
  address: string;
  statement?: string;
  uri?: string;
  version?: string;
  chainId?: string;
  nonce?: string;
  issuedAt?: string;
  expirationTime?: string;
  notBefore?: string;
  requestId?: string;
  resources?: string[];
}

const FIELDS = [
  ["uri", "URI"],
  ["version", "Version"],
  ["chainId", "Chain ID"],
  ["nonce", "Nonce"],
  ["issuedAt", "Issued At"],
  ["expirationTime", "Expiration Time"],
  ["notBefore", "Not Before"],
  ["requestId", "Request ID"],
] as const;

const HEADER = " wants you to sign in with your Solana account:\n";

export function formatSignInMessage(input: SignInInput): string {
  let message = `${input.domain}${HEADER}${input.address}`;
  if (input.statement) message += `\n\n${input.statement}`;
  const lines: string[] = [];
  for (const [key, label] of FIELDS) {
    const v = input[key];
    if (v) lines.push(`${label}: ${v}`);
  }
  if (input.resources?.length) {
    lines.push("Resources:");
    for (const r of input.resources) lines.push(`- ${r}`);
  }
  if (lines.length) message += `\n\n${lines.join("\n")}`;
  return message;
}

/** Parse SIWS text back into fields; null when it isn't a well-formed SIWS message. */
export function parseSignInMessage(text: string): SignInInput | null {
  const headerAt = text.indexOf(HEADER);
  if (headerAt <= 0) return null;
  const domain = text.slice(0, headerAt);
  if (/\s/.test(domain)) return null;
  const rest = text.slice(headerAt + HEADER.length).split("\n\n");
  const address = rest.shift();
  if (!address || address.includes("\n")) return null;
  const out: SignInInput = { domain, address };
  const last = rest[rest.length - 1];
  const isFields = (block: string | undefined) =>
    !!block &&
    FIELDS.some(([, label]) => block.startsWith(`${label}: `) || block.startsWith("Resources:"));
  if (rest.length && !isFields(rest[0])) out.statement = rest.shift();
  if (rest.length > 1 || (rest.length === 1 && !isFields(last))) return null;
  if (rest.length === 1) {
    const lines = (rest[0] as string).split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] as string;
      if (line === "Resources:") {
        out.resources = lines.slice(i + 1).map((l) => (l.startsWith("- ") ? l.slice(2) : "\0"));
        if (out.resources.includes("\0")) return null;
        break;
      }
      const field = FIELDS.find(([, label]) => line.startsWith(`${label}: `));
      if (!field || out[field[0]] !== undefined) return null;
      out[field[0]] = line.slice(field[1].length + 2);
    }
  }
  // Round-trip: only accept text we would have produced ourselves.
  return formatSignInMessage(out) === text ? out : null;
}

export async function verifyEd25519(
  address: Address,
  signature: Uint8Array,
  message: Uint8Array,
): Promise<boolean> {
  if (signature.length !== 64) return false;
  try {
    const key = await getPublicKeyFromAddress(address);
    return await verifySignature(key, signature as SignatureBytes, message);
  } catch {
    return false;
  }
}
