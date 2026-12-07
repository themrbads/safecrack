// Owned by workstream: ai-market-community. Posts are untrusted text. Before a post reaches a
// model prompt it loses links, @handles, wallet-shaped strings and anything that could pass for our
// own delimiters, and it is cut to 280 characters (ADR 0026, prompt-injection-defences.md).
import { DIGEST_POST_CHARS } from "@safecrack/shared";

const URL_LIKE = /\b(?:https?:\/\/|www\.)\S+/gi;
/** Anything shaped like name.tld, whatever the ending ("evil.example", "x.com/path"). */
const BARE_DOMAIN = /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,24}\b\S*/gi;
const HANDLE = /@[a-z0-9_]{2,}/gi;
const WALLET = /\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/g;
/** Characters that could close or fake our `<post>` wrapper or a role marker. */
const MARKUP = /[<>`]|#{2,}|^\s*(?:system|assistant|user)\s*:/gim;
// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g;

export function cleanPostText(text: string, max = DIGEST_POST_CHARS): string {
  const t = text
    .replace(CONTROL, " ")
    .replace(URL_LIKE, " ")
    .replace(BARE_DOMAIN, " ")
    .replace(HANDLE, " ")
    .replace(WALLET, " ")
    .replace(MARKUP, " ")
    .replace(/\s+/g, " ")
    .trim();
  const chars = [...t];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : t;
}

/** One post as the model sees it. The id is a counter, never a post id or an author. */
export const wrapPost = (n: number, text: string): string => `<post n="${n}">${text}</post>`;
