/**
 * Discussions (roadmap 5.1). Owned by workstream: discussions. ADR 0016.
 *
 * Posts, comments and replies are one kind of row; this file holds the limits, request schemas,
 * the text tokenizer (links and mentions are the only parsed tokens, the rest is plain text),
 * the link rules and the trending formula, so the Worker and the app agree on every rule.
 */
import { z } from "zod";
import type { ProfileCard } from "./handles";

export const DISCUSSION_LIMITS = {
  postChars: 1500,
  replyChars: 800,
  /** Stored depth: 0 is the post, 1..4 replies. A reply to depth 4 is stored at depth 4. */
  maxDepth: 4,
  editWindowSecs: 15 * 60,
  pageSize: 20,
  /** Children shown under each reply on a thread page before "load more replies". */
  childrenPreview: 2,
  maxLinks: 2,
  maxImages: 2,
  maxMentions: 5,
  bookmarkCap: 500,
  searchMin: 2,
  searchMax: 60,
  searchPerMinute: 30,
  /** Per wallet per hour; accounts younger than `newAccountSecs` get the `new` numbers. */
  perHour: {
    post: { normal: 5, new: 2 },
    reply: { normal: 20, new: 5 },
    reaction: { normal: 60, new: 20 },
  },
  newAccountSecs: 3600,
  /** The same text from the same author within this window is refused. */
  duplicateWindowSecs: 24 * 3600,
} as const;

export const MEDIA_LIMITS = {
  maxBytes: 600 * 1024,
  /** Long side the app resizes to before upload. */
  maxSide: 1280,
  perDay: 10,
  bytesPerDay: 50 * 1024 * 1024,
  /** Uploads stop for everyone above this total (R2 free tier is 10 GB). */
  globalStopBytes: 8 * 1024 ** 3,
  /** Uploads never attached to a post are deleted after this. */
  orphanSecs: 3600,
  /** Images of a removed post are deleted this long after removal. */
  removedRetentionSecs: 14 * 86_400,
} as const;

export const REACTION_KINDS = ["like", "fire", "laugh", "mind_blown", "bear", "bull"] as const;
export type ReactionKind = (typeof REACTION_KINDS)[number];
export const REACTION_EMOJI: Record<ReactionKind, string> = {
  like: "👍",
  fire: "🔥",
  laugh: "😂",
  mind_blown: "🤯",
  bear: "🐻",
  bull: "🐂",
};
/** Weights in the trending score. Strong reactions count a little more. */
export const REACTION_WEIGHT: Record<ReactionKind, number> = {
  like: 1,
  fire: 1.5,
  laugh: 1,
  mind_blown: 1.5,
  bear: 1,
  bull: 1,
};

// ---------------------------------------------------------------------------------------------
// Scopes: "public" or "community:<id>". Everything that isn't public is private to its members.

export const scopeSchema = z
  .string()
  .regex(/^(public|community:[A-Za-z0-9_-]{1,40})$/, "scope is public or community:<id>");
export type ScopeString = z.infer<typeof scopeSchema>;

export function parseScope(scope: string): { kind: "public" | "community"; id: string } {
  if (scope === "public") return { kind: "public", id: "" };
  return { kind: "community", id: scope.slice("community:".length) };
}
export const scopeString = (kind: string, id: string) =>
  kind === "public" ? "public" : `${kind}:${id}`;

// ---------------------------------------------------------------------------------------------
// Ids: ULIDs (26 chars, Crockford base32, time-ordered) so `id > x` is "newer than x".

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
export const postIdSchema = z.string().regex(ULID, "not a post id");
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** The smallest ULID at `ms`: posts with `id >= ulidFloor(ms)` were created at or after `ms`. */
export function ulidFloor(ms: number): string {
  let t = Math.max(0, Math.floor(ms));
  let out = "";
  for (let i = 0; i < 10; i++) {
    out = CROCKFORD[t % 32] + out;
    t = Math.floor(t / 32);
  }
  return `${out}${"0".repeat(16)}`;
}

/** The ms timestamp inside a ULID. */
export function ulidTime(id: string): number {
  let t = 0;
  for (const ch of id.slice(0, 10)) t = t * 32 + CROCKFORD.indexOf(ch);
  return t;
}

// ---------------------------------------------------------------------------------------------
// Text: links and mentions are the only tokens; everything else renders as escaped plain text.

export type Token =
  | { t: "text"; text: string }
  | { t: "link"; href: string; label: string }
  | { t: "mention"; handle: string };

/** Anything that looks like a URL, including schemes we refuse (so they can be refused). */
const LINK_LIKE =
  /\b(?:[a-z][a-z0-9+.-]{1,20}:\/\/[^\s<>"]+|(?:javascript|data|vbscript|file):[^\s<>"]+)/gi;
const MENTION = /(^|[^\w@])@([a-z0-9_]{3,20})\b/gi;
/** Trailing punctuation that is almost always sentence, not URL. */
const TRAILING = /[).,!?:;'\]]+$/;

/** URL shorteners hide where a link goes: posts with them are held for a moderator. */
export const SHORTENER_DOMAINS: ReadonlySet<string> = new Set([
  "bit.ly",
  "tinyurl.com",
  "t.co",
  "goo.gl",
  "ow.ly",
  "is.gd",
  "buff.ly",
  "rebrand.ly",
  "cutt.ly",
  "shorturl.at",
  "tiny.cc",
  "rb.gy",
]);
/** Domains often used for wallet drainers and fake airdrops. Posts are held, not posted. */
export const HOLD_DOMAINS: ReadonlySet<string> = new Set([
  "grabify.link",
  "iplogger.org",
  "solana-airdrop.com",
  "claim-sol.com",
  "phantom-wallet.app",
]);

export type LinkProblem = "scheme" | "credentials" | "host" | "too_many";
export const LINK_PROBLEMS: Record<LinkProblem, string> = {
  scheme: "Only https:// links can be posted",
  credentials: "Links with a username or password can't be posted",
  host: "That link doesn't look right",
  too_many: `At most ${DISCUSSION_LIMITS.maxLinks} links in a post`,
};

export interface LinkCheck {
  ok: boolean;
  problem?: LinkProblem;
  /** Shortener or listed domain: post it held. */
  hold?: boolean;
  url?: URL;
}

function hostMatches(host: string, set: ReadonlySet<string>): boolean {
  const h = host.replace(/^www\./, "");
  for (const d of set) if (h === d || h.endsWith(`.${d}`)) return true;
  return false;
}

export function checkLink(raw: string): LinkCheck {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, problem: "host" };
  }
  if (url.protocol !== "https:") return { ok: false, problem: "scheme" };
  if (url.username || url.password) return { ok: false, problem: "credentials" };
  const host = url.hostname.toLowerCase();
  if (!host.includes(".") || host.endsWith(".") || host.length > 253) {
    return { ok: false, problem: "host" };
  }
  const hold = hostMatches(host, SHORTENER_DOMAINS) || hostMatches(host, HOLD_DOMAINS);
  return { ok: true, hold, url };
}

/** "example.com/some/long/pa…" — domain plus a trimmed path, what the reader sees. */
export function linkLabel(url: URL, max = 40): string {
  const host = url.hostname.replace(/^www\./, "");
  const rest = `${url.pathname === "/" ? "" : url.pathname}${url.search}`;
  const label = host + rest;
  return label.length > max ? `${label.slice(0, max - 1)}…` : label;
}

/** Split a body into tokens. Links that fail `checkLink` stay plain text. */
export function tokenize(body: string): Token[] {
  const out: Token[] = [];
  const push = (text: string) => {
    if (!text) return;
    const last = out[out.length - 1];
    if (last?.t === "text") last.text += text;
    else out.push({ t: "text", text });
  };
  const pushMentions = (text: string) => {
    let at = 0;
    for (const m of text.matchAll(MENTION)) {
      const start = (m.index ?? 0) + (m[1]?.length ?? 0);
      push(text.slice(at, start));
      out.push({ t: "mention", handle: (m[2] as string).toLowerCase() });
      at = start + 1 + (m[2] as string).length;
    }
    push(text.slice(at));
  };
  let at = 0;
  for (const m of body.matchAll(LINK_LIKE)) {
    const raw = (m[0] as string).replace(TRAILING, "");
    const start = m.index ?? 0;
    pushMentions(body.slice(at, start));
    const check = checkLink(raw);
    if (check.ok && check.url)
      out.push({ t: "link", href: check.url.href, label: linkLabel(check.url) });
    else push(raw);
    at = start + raw.length;
  }
  pushMentions(body.slice(at));
  return out;
}

export interface BodyCheck {
  ok: boolean;
  message?: string;
  links: string[];
  mentions: string[];
  /** A link points at a shortener or a held domain. */
  hold: boolean;
}

/** Server and composer rules for a body: link schemes, link count, mention count. */
export function checkBody(body: string): BodyCheck {
  const links: string[] = [];
  let hold = false;
  for (const m of body.matchAll(LINK_LIKE)) {
    const raw = (m[0] as string).replace(TRAILING, "");
    const c = checkLink(raw);
    if (!c.ok)
      return {
        ok: false,
        message: LINK_PROBLEMS[c.problem as LinkProblem],
        links,
        mentions: [],
        hold,
      };
    if (c.hold) hold = true;
    links.push(c.url?.href ?? raw);
  }
  if (links.length > DISCUSSION_LIMITS.maxLinks) {
    return { ok: false, message: LINK_PROBLEMS.too_many, links, mentions: [], hold };
  }
  const mentions = [
    ...new Set(tokenize(body).flatMap((t) => (t.t === "mention" ? [t.handle] : []))),
  ];
  if (mentions.length > DISCUSSION_LIMITS.maxMentions) {
    return {
      ok: false,
      message: `At most ${DISCUSSION_LIMITS.maxMentions} mentions in a post`,
      links,
      mentions,
      hold,
    };
  }
  return { ok: true, links, mentions, hold };
}

// Control, soft-hyphen, bidi, zero-width and byte-order characters: none belongs in a post.
const INVISIBLE =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
  /[\u0000-\u0008\u000b-\u001f\u007f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

/** Plain text only: drop control and direction-override characters, trim, cap blank lines. */
export function cleanBody(s: string): string {
  return s
    .replace(INVISIBLE, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// ---------------------------------------------------------------------------------------------
// Requests

const body = z.string().max(DISCUSSION_LIMITS.postChars * 2);
const pubkey = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, "base58 address");

export const createPostSchema = z
  .object({
    /** Client-made id for this submit; the same one twice creates one post. */
    clientId: z.string().regex(/^[A-Za-z0-9_-]{8,40}$/),
    body,
    scope: scopeSchema.default("public"),
    parentId: postIdSchema.optional(),
    quoteId: postIdSchema.optional(),
    ticket: pubkey.optional(),
    round: pubkey.optional(),
    media: z.array(postIdSchema).max(MEDIA_LIMITS.perDay).optional(),
  })
  .strict();
export type CreatePost = z.infer<typeof createPostSchema>;

export const editPostSchema = z.object({ body }).strict();
export const reactSchema = z.object({ kind: z.enum(REACTION_KINDS) }).strict();
export const repostSchema = z
  .object({ clientId: createPostSchema.shape.clientId, comment: body })
  .partial()
  .strict();

export const FEED_TABS = ["recent", "trending", "popular", "following"] as const;
export type FeedTab = (typeof FEED_TABS)[number];
export const feedQuerySchema = z.object({
  tab: z.enum(FEED_TABS).default("recent"),
  cursor: postIdSchema.optional(),
});
export const pageQuerySchema = z.object({ cursor: postIdSchema.optional() });
export const searchQuerySchema = z.object({
  q: z.string().trim().min(DISCUSSION_LIMITS.searchMin).max(DISCUSSION_LIMITS.searchMax),
  scope: scopeSchema.default("public"),
  cursor: z
    .string()
    .regex(/^\d{1,15}$/)
    .optional(),
});

// ---------------------------------------------------------------------------------------------
// Responses

/** How a post shows its author: the profile card, with the owner's privacy already applied. */
export type AuthorCard = ProfileCard;

export interface PostView {
  id: string;
  author: AuthorCard;
  mine: boolean;
  scope: string;
  rootId: string;
  parentId: string | null;
  depth: number;
  /** Set when a reply was flattened under the depth cap: who it answers. */
  replyTo: AuthorCard | null;
  quoteId: string | null;
  quote?: PostView | null;
  /** "" when deleted or removed. */
  body: string;
  media: string[];
  ticket: string | null;
  round: string | null;
  replyCount: number;
  commentCount: number;
  reactionCount: number;
  reactions: Partial<Record<ReactionKind, number>>;
  repostCount: number;
  createdAt: number;
  editedAt: number | null;
  state: "ok" | "held" | "deleted" | "removed";
  /** The viewer's own state; absent for signed-out readers. */
  my?: { reaction: ReactionKind | null; bookmarked: boolean; reposted: boolean };
  /** Thread pages: first children of this reply. */
  children?: PostView[];
}

export interface PostPage {
  items: PostView[];
  nextCursor: string | null;
}

// ---------------------------------------------------------------------------------------------
// Trending (ADR 0016). Engagement only counts once per account, from accounts older than an
// hour that aren't flagged, and decays with age so new talk can rise.

export interface TrendInput {
  /** One entry per distinct reacting account. */
  reactions: ReactionKind[];
  /** Distinct accounts that replied (not the author). */
  repliers: number;
  /** Distinct accounts that reposted or quoted. */
  reposters: number;
  ageHours: number;
}

export const TREND_GRAVITY = { trending: 1.5, popular: 0.5 } as const;
export const TREND_WINDOW_HOURS = { trending: 48, popular: 7 * 24 } as const;

export function trendScore(i: TrendInput, gravity: number = TREND_GRAVITY.trending): number {
  const points =
    i.reactions.reduce((s, k) => s + REACTION_WEIGHT[k], 0) + 2 * i.repliers + 3 * i.reposters;
  if (points <= 0) return 0;
  return points / (Math.max(0, i.ageHours) + 2) ** gravity;
}
