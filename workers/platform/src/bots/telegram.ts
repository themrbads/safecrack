// Owned by workstream: solana-extras. Telegram webhook: check the secret header (constant time,
// before any D1 read), parse one command, answer in the webhook response itself (so a reply costs
// no subrequest and needs no bot token). ADR 0034 D7.
import type { BotData } from "./data";
import { type Command, telegramText } from "./format";

export function secretMatches(
  expected: string | undefined,
  given: string | null | undefined,
): boolean {
  if (!expected || !given) return false;
  const a = new TextEncoder().encode(expected);
  const b = new TextEncoder().encode(given);
  // Constant time over the longer length so the length itself is not a timing oracle.
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

interface Update {
  update_id?: number;
  message?: {
    text?: string;
    entities?: { type: string; offset: number; length: number }[];
    chat?: { id?: number; type?: string };
  };
}

export type ParsedCommand = { kind: "command"; chatId: string; name: string } | { kind: "ignore" };

/** The first /command in the message, without any @botname, lowercased. */
export function parseUpdate(raw: string, botName?: string): ParsedCommand {
  let u: Update;
  try {
    u = JSON.parse(raw) as Update;
  } catch {
    return { kind: "ignore" };
  }
  const m = u.message;
  const chatId = m?.chat?.id;
  if (!m?.text || typeof chatId !== "number") return { kind: "ignore" };
  const e = m.entities?.find((x) => x.type === "bot_command" && x.offset === 0);
  if (!e) return { kind: "ignore" };
  // offset and length count UTF-16 units, which is what JS string indexes use.
  const word = m.text.slice(e.offset + 1, e.offset + e.length);
  const [name = "", target] = word.split("@");
  if (target && botName && target.toLowerCase() !== botName.toLowerCase())
    return { kind: "ignore" };
  return { kind: "command", chatId: String(chatId), name: name.toLowerCase() };
}

export interface TelegramDeps {
  data: () => Promise<BotData>;
  allow: (chatKey: string) => boolean;
  /** Stores the chat's subscription; returns false when nothing could be saved. */
  setSubscribed: (chatId: string, on: boolean) => Promise<boolean>;
  link: string;
  nowSecs: number;
}

const HELP =
  "Safecrack bot\n/vault the current vault\n/pot the pot\n/leaders top players this week\n/subscribe results in this chat\n/stop stop results";

/** A webhook-response body (`sendMessage`), or null to say nothing. */
export async function handleCommand(
  cmd: ParsedCommand,
  deps: TelegramDeps,
): Promise<Record<string, unknown> | null> {
  if (cmd.kind !== "command") return null;
  if (!deps.allow(`telegram:${cmd.chatId}`)) return null;
  const reply = (text: string) => ({
    method: "sendMessage",
    chat_id: Number(cmd.chatId),
    text,
    disable_web_page_preview: true,
  });
  switch (cmd.name) {
    case "start":
    case "help":
      return reply(HELP);
    case "vault":
    case "pot":
    case "leaders":
      return reply(telegramText(cmd.name as Command, await deps.data(), deps.link, deps.nowSecs));
    case "subscribe":
      return reply(
        (await deps.setSubscribed(cmd.chatId, true))
          ? "Done. This chat gets a post when a vault settles, at most one per vault. On the free tier we send to about 9 chats per vault, so a busy bot can miss some. /stop turns it off."
          : "Could not save that, try again in a minute.",
      );
    case "stop":
      return reply(
        (await deps.setSubscribed(cmd.chatId, false))
          ? "Stopped. /subscribe turns it back on."
          : "Could not save that, try again in a minute.",
      );
    default:
      return null;
  }
}
