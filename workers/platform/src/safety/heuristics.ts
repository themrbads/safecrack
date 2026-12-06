// Owned by workstream: moderation. The free spam and scam classifier: pure functions, no I/O.
// Weights are tuned against test/safety-heuristics.test.ts (50 normal chat lines must stay
// "allow", 30 spam samples must be "hold" or "block"). Thresholds live in
// packages/shared/src/safety.ts (SAFETY_THRESHOLDS). Every regex is linear: no nested quantifiers.
import type { ContentLabel } from "@safecrack/shared/safety";

export interface HeuristicContext {
  /** Account under 1 hour old, or no indexed ticket yet. */
  isNewAccount: boolean;
  /** Links sent outside the text. */
  links?: string[];
  /** How many times this wallet sent the same normalised text in the last hour (not counting this one). */
  repeatsBySelf?: number;
  /** How many other wallets sent the same normalised text in the last hour. */
  repeatsByOthers?: number;
}

export interface HeuristicResult {
  score: number;
  labels: ContentLabel[];
}

/** Domains people share in normal Safecrack chat. Anything else counts as unknown. */
export const KNOWN_DOMAINS = [
  "safecrack.app",
  "playsafecrack.workers.dev",
  "solana.com",
  "solscan.io",
  "solana.fm",
  "explorer.solana.com",
  "pyth.network",
  "coingecko.com",
  "coinmarketcap.com",
  "tradingview.com",
  "github.com",
  "x.com",
  "twitter.com",
  "youtube.com",
  "youtu.be",
  "phantom.com",
  "phantom.app",
  "solflare.com",
  "helius.dev",
  "binance.com",
  "coinbase.com",
];

export const SHORTENERS = [
  "bit.ly",
  "tinyurl.com",
  "t.co",
  "goo.gl",
  "cutt.ly",
  "is.gd",
  "rb.gy",
  "ow.ly",
  "shorturl.at",
  "tiny.cc",
  "t.ly",
  "buff.ly",
  "rebrand.ly",
];

/** Phrases that almost only appear in wallet-drainer and giveaway scams. */
const SCAM_PATTERNS: RegExp[] = [
  /\bseed ?phrase\b/,
  /\b(?:secret )?recovery phrase\b/,
  /\bprivate key\b/,
  /\b12 words\b/,
  /\bairdrop claim\b/,
  /\bclaim (?:your|the|free) (?:airdrop|tokens?|reward|sol|usdc|nft)/,
  /\bdouble your\b/,
  /\bsend \d+(?:\.\d+)? ?(?:sol|usdc)\b.{0,80}\b(?:get|receive|return)s? (?:back )?\d+/,
  /\bguaranteed (?:profit|returns?|win|gains?)\b/,
  /\b(?:connect|validate|verify|sync) (?:your )?wallet\b/,
  /\bfree (?:sol|usdc|nfts?|crypto|money)\b/,
  /\bgiveaway\b.{0,40}\b(?:dm|claim|send|connect)\b/,
  /\b(?:dm|message|inbox) me (?:for|to get)\b.{0,20}\b(?:signals?|profit|pump|calls?)\b/,
  /\bwallet ?(?:support|recovery) (?:team|agent)\b/,
];

const URL_RE = /\bhttps?:\/\/[^\s<>"']+|\bwww\.[^\s<>"']+/g;
// A bare domain like "free-sol.xyz/claim"; the TLD keeps plain words ("e.g.", "lol.") out.
const BARE_DOMAIN_RE =
  /\b[a-z0-9-]{2,63}\.(?:com|net|org|io|xyz|app|gg|me|co|link|site|online|top|click|info|ly|to|fun|live|pro|dev)\b(?:\/[^\s]*)?/g;
const MENTION_RE = /(?:^|\s)@[a-zA-Z0-9_]{2,32}/g;
// Base58, 32 to 44 chars: a Solana address or a signature fragment.
const ADDRESS_RE = /\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/g;
const ZERO_WIDTH_RE = /[\u200B-\u200D\u2060\uFEFF]/g;

/** Lowercase, NFKC (folds full-width and styled letters), no zero-width chars, single spaces. */
export function normalise(text: string): string {
  return text
    .normalize("NFKC")
    .replace(ZERO_WIDTH_RE, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 53-bit hash of the normalised text (cyrb53): cheap, synchronous, and wide enough that two
 * different messages practically never share a value.
 */
export function textHash(text: string): string {
  const s = normalise(text);
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** Hostname of a link, lowercased, without "www.". Null when it doesn't parse. */
export function hostOf(link: string): string | null {
  try {
    const url = new URL(/^https?:\/\//i.test(link) ? link : `https://${link}`);
    return url.hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

const matchesDomain = (host: string, list: readonly string[]) =>
  list.some((d) => host === d || host.endsWith(`.${d}`));

/** A link with scheme, "www." and trailing slashes dropped, so one link written twice is one link. */
const linkKey = (link: string) =>
  link
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/+$/, "");

/**
 * The hostname of every distinct link in the text plus the extra links. The same link given
 * twice (in the text and in `extra`) counts once; two different links to one host count twice.
 */
export function linkHosts(text: string, extra: readonly string[] = []): string[] {
  const lower = text.toLowerCase();
  const seen = new Set<string>();
  const hosts: string[] = [];
  const take = (link: string) => {
    const key = linkKey(link);
    if (seen.has(key)) return;
    const h = hostOf(link);
    if (!h) return;
    seen.add(key);
    hosts.push(h);
  };
  for (const m of lower.matchAll(URL_RE)) take(m[0]);
  for (const m of lower.matchAll(BARE_DOMAIN_RE)) {
    // Skip the domain part of a URL already counted above.
    const before = lower.slice(Math.max(0, m.index - 12), m.index);
    if (/(?:https?:\/\/|www\.)$/.test(before) || /[/.@]$/.test(before)) continue;
    take(m[0]);
  }
  for (const l of extra) take(l);
  return hosts;
}

const add = (labels: ContentLabel[], label: ContentLabel) => {
  if (!labels.includes(label)) labels.push(label);
};

/** Score one piece of text. About 0.1 ms for 1,000 characters (see the CPU test). */
export function scoreText(text: string, ctx: HeuristicContext): HeuristicResult {
  const labels: ContentLabel[] = [];
  let score = 0;
  const norm = normalise(text);

  // Links.
  const hosts = linkHosts(text, ctx.links);
  if (hosts.length > 0) {
    if (ctx.isNewAccount) {
      score += 0.45;
      add(labels, "link_new_account");
    }
    if (hosts.length > 2) {
      score += 0.25;
      add(labels, "many_links");
    }
    let unknown = 0;
    for (const h of hosts) {
      if (matchesDomain(h, SHORTENERS)) {
        score += 0.4;
        add(labels, "shortener");
      } else if (!matchesDomain(h, KNOWN_DOMAINS)) unknown++;
    }
    if (unknown > 0) {
      score += Math.min(0.3, 0.15 * unknown);
      add(labels, "unknown_domain");
    }
  }

  // Scam phrases: one is a hold, two are a block.
  let scams = 0;
  for (const re of SCAM_PATTERNS) if (re.test(norm)) scams++;
  if (scams > 0) {
    score += 0.5 * scams;
    add(labels, "scam_phrase");
  }

  // Pasted wallet addresses: fine once in normal chat, suspicious in bulk or with a scam phrase.
  const addresses = text.match(ADDRESS_RE)?.length ?? 0;
  if (addresses > 0) {
    score += 0.15 + 0.15 * Math.min(addresses - 1, 3);
    add(labels, "wallet_address");
  }

  // Shouting and symbol floods.
  const letters = text.replace(/[^\p{L}]/gu, "");
  if (letters.length >= 12) {
    const upper = letters.replace(/[^\p{Lu}]/gu, "").length;
    const ratio = upper / letters.length;
    if (ratio > 0.7) {
      // A long shout is spam; a short "LFG GOOD CALL" is just excitement.
      score += letters.length >= 24 && ratio > 0.8 ? 0.45 : 0.25;
      add(labels, "caps");
    }
  }
  const compact = text.replace(/\s/g, "");
  if (compact.length >= 12) {
    const symbols = compact.replace(/[\p{L}\p{N}]/gu, "").length / compact.length;
    const run = /(.)\1{9}/u.test(compact);
    if (symbols > 0.5 || run) {
      // Nothing but symbols or one character repeated: a flood. Mixed in with words: noise.
      score += symbols > 0.8 || (run && compact.length >= 16) ? 0.45 : 0.25;
      add(labels, "flood");
    }
  }

  // Mass mentions.
  const mentions = text.match(MENTION_RE)?.length ?? 0;
  if (mentions > 5) {
    score += 0.5;
    add(labels, "mass_mention");
  } else if (mentions >= 4) {
    score += 0.2;
    add(labels, "mass_mention");
  }

  // Repeated text in the last hour.
  const self = ctx.repeatsBySelf ?? 0;
  if (self >= 1 && norm.length >= 8) {
    score += self >= 2 ? 0.5 : 0.3;
    add(labels, "repeat_text");
  }
  // The same text from many wallets. Honest players repeat short phrases ("good luck everyone"),
  // so it takes 5 wallets plus a link or mention (a raid advertising something), or 10 without.
  const others = ctx.repeatsByOthers ?? 0;
  if (norm.length >= 20) {
    const promotes = hosts.length > 0 || mentions > 0;
    if ((others >= 4 && promotes) || others >= 9) {
      score += 0.45;
      add(labels, "repeat_across");
    }
  }

  if (ctx.isNewAccount) {
    score += 0.05;
    add(labels, "new_account");
  }

  return { score: Math.min(1, Math.round(score * 100) / 100), labels };
}
