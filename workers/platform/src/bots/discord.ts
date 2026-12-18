// Owned by workstream: solana-extras. Discord HTTP interactions (no gateway, no server): verify
// the Ed25519 signature over timestamp + raw body, answer PING, run /vault, /pot, /leaders from
// cached data. ADR 0034 D6. Nothing here reads D1 before the signature has been checked.
import type { BotData } from "./data";
import { type Command, discordEmbed } from "./format";

/** A timestamp further from now than this is a replay (Discord itself does not require this). */
export const MAX_SKEW_SECS = 300;

const hexToBytes = (hex: string): Uint8Array | null =>
  /^(?:[0-9a-f]{2})+$/i.test(hex)
    ? Uint8Array.from(hex.match(/../g) as string[], (h) => Number.parseInt(h, 16))
    : null;

const keys = new Map<string, Promise<CryptoKey>>();
function importKey(publicKeyHex: string): Promise<CryptoKey> | null {
  const raw = hexToBytes(publicKeyHex);
  if (!raw || raw.length !== 32) return null;
  let k = keys.get(publicKeyHex);
  if (!k) {
    k = crypto.subtle.importKey("raw", raw, { name: "Ed25519" }, false, ["verify"]);
    k.catch(() => keys.delete(publicKeyHex));
    keys.set(publicKeyHex, k);
  }
  return k;
}

export type VerifyResult = "ok" | "bad_signature" | "stale";

export async function verifyDiscordRequest(
  publicKeyHex: string,
  signatureHex: string | undefined,
  timestamp: string | undefined,
  body: string,
  nowSecs: number,
): Promise<VerifyResult> {
  if (!signatureHex || !timestamp) return "bad_signature";
  const sig = hexToBytes(signatureHex);
  const key = importKey(publicKeyHex);
  if (!sig || sig.length !== 64 || !key) return "bad_signature";
  let ok = false;
  try {
    ok = await crypto.subtle.verify(
      { name: "Ed25519" },
      await key,
      sig,
      new TextEncoder().encode(timestamp + body),
    );
  } catch {
    ok = false;
  }
  if (!ok) return "bad_signature";
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(nowSecs - ts) > MAX_SKEW_SECS) return "stale";
  return "ok";
}

const PING = 1;
const APPLICATION_COMMAND = 2;
const PONG = { type: 1 };
const EPHEMERAL = 64;
const COMMANDS: readonly string[] = ["vault", "pot", "leaders"];

interface Interaction {
  type?: number;
  guild_id?: string;
  channel_id?: string;
  data?: { name?: string };
}

export interface DiscordDeps {
  data: () => Promise<BotData>;
  /** False when this guild is asking too fast. */
  allow: (guildKey: string) => boolean;
  link: string;
  nowSecs: number;
}

/** The JSON body of the reply to an already-verified interaction. */
export async function handleInteraction(raw: string, deps: DiscordDeps): Promise<unknown> {
  let i: Interaction;
  try {
    i = JSON.parse(raw) as Interaction;
  } catch {
    return { type: 4, data: { content: "That request was not understood.", flags: EPHEMERAL } };
  }
  if (i.type === PING) return PONG;
  if (i.type !== APPLICATION_COMMAND || !i.data?.name || !COMMANDS.includes(i.data.name)) {
    return { type: 4, data: { content: "I know /vault, /pot and /leaders.", flags: EPHEMERAL } };
  }
  if (!deps.allow(`discord:${i.guild_id ?? i.channel_id ?? "dm"}`)) {
    return {
      type: 4,
      data: { content: "Slow down a little, try again in a minute.", flags: EPHEMERAL },
    };
  }
  const data = await deps.data();
  return {
    type: 4,
    data: { embeds: [discordEmbed(i.data.name as Command, data, deps.link, deps.nowSecs)] },
  };
}

/** Only discord.com webhook URLs of the right shape may be saved as `discord` endpoints. */
export const DISCORD_WEBHOOK_RE =
  /^https:\/\/(?:discord\.com|discordapp\.com)\/api\/webhooks\/\d{15,25}\/[\w-]{20,100}$/;
export const isDiscordWebhookUrl = (url: string) => DISCORD_WEBHOOK_RE.test(url);
