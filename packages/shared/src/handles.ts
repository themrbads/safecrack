// Owned by workstream: profiles-stats. Handle, avatar and visibility rules shared by the Worker
// and the app, so the edit sheet says no to a handle for the same reason the server would.
// No zod here: the app imports this file directly and stays small. ADR 0010.

export const HANDLE_MIN = 3;
export const HANDLE_MAX = 20;
export const DISPLAY_NAME_MAX = 32;
export const BIO_MAX = 160;
/** A claimed handle can change once a week. */
export const HANDLE_CHANGE_SECS = 7 * 86_400;

/**
 * Names nobody can claim: app routes and words, roles that suggest authority, and brands the
 * game works with. Compared after lowercasing.
 */
export const RESERVED_HANDLES: ReadonlySet<string> = new Set([
  // routes and app words
  "me",
  "you",
  "u",
  "api",
  "app",
  "play",
  "live",
  "tail",
  "vault",
  "vaults",
  "pot",
  "ticket",
  "tickets",
  "call",
  "calls",
  "stats",
  "settings",
  "profile",
  "profiles",
  "cards",
  "leaderboard",
  "leaderboards",
  "login",
  "logout",
  "signin",
  "signup",
  "auth",
  "new",
  "edit",
  "search",
  "explore",
  "home",
  "about",
  "terms",
  "privacy",
  "docs",
  "blog",
  "status",
  "null",
  "undefined",
  "anonymous",
  "everyone",
  "here",
  "nobody",
  "unknown",
  "deleted",
  // authority
  "admin",
  "administrator",
  "root",
  "system",
  "mod",
  "mods",
  "moderator",
  "support",
  "help",
  "staff",
  "team",
  "official",
  "security",
  "verified",
  "bot",
  // brands
  "safecrack",
  "solana",
  "phantom",
  "solflare",
  "backpack",
  "pyth",
  "helius",
  "cloudflare",
  "posthog",
  "jupiter",
  "coinbase",
  "binance",
  "usdc",
  "circle",
  "tether",
]);

/** Substrings that make a handle look official or like a brand account. */
const LOOKS_OFFICIAL = /safecrack|official|admin|support|moderator|solana|phantom|solflare/;

/** Every letter and digit, and long enough to pass for a wallet or signature prefix. */
const LOOKS_LIKE_WALLET = /^[1-9a-hj-km-z]{14,}$/;

export type HandleProblem =
  | "too_short"
  | "too_long"
  | "characters"
  | "underscores"
  | "no_letter"
  | "reserved"
  | "looks_official"
  | "looks_like_wallet";

export const HANDLE_PROBLEMS: Record<HandleProblem, string> = {
  too_short: `At least ${HANDLE_MIN} characters`,
  too_long: `At most ${HANDLE_MAX} characters`,
  characters: "Use only letters, numbers and _",
  underscores: "No _ at the start or end, and not two in a row",
  no_letter: "Include at least one letter",
  reserved: "That name is reserved",
  looks_official: "That name looks official. Pick another",
  looks_like_wallet: "That looks like a wallet address. Pick a name",
};

export const normalizeHandle = (raw: string): string => raw.trim().toLowerCase();

/** Why a handle can't be used, or null when it can. Pass it normalized (`normalizeHandle`). */
export function handleProblem(handle: string): HandleProblem | null {
  if (handle.length < HANDLE_MIN) return "too_short";
  if (handle.length > HANDLE_MAX) return "too_long";
  if (!/^[a-z0-9_]+$/.test(handle)) return "characters";
  if (handle.startsWith("_") || handle.endsWith("_") || handle.includes("__")) return "underscores";
  if (!/[a-z]/.test(handle)) return "no_letter";
  if (RESERVED_HANDLES.has(handle)) return "reserved";
  if (LOOKS_OFFICIAL.test(handle)) return "looks_official";
  if (LOOKS_LIKE_WALLET.test(handle) && /\d/.test(handle)) return "looks_like_wallet";
  return null;
}

/** Avatar presets: the five-arc ring in brand colours (rendered by the app), chosen by id. */
export const AVATAR_PRESETS = Array.from({ length: 12 }, (_, i) => `ring-${i}`);
export const DEFAULT_AVATAR = "ring-0";

export const VISIBILITY = {
  wallet: ["public", "hidden"],
  profile: ["public", "private"],
} as const;

/** Plain text only: drop control characters (the app escapes on render; this keeps rows clean). */
export function cleanText(s: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
  return s.replace(/[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e]/g, "").trim();
}

/**
 * How other features show a person (chat, discussions, communities, notifications, boards).
 * Built by the Worker's `getProfileCard(s)`, which applies the owner's privacy choices for the
 * viewer, so a card never carries a wallet its owner hid.
 */
export interface ProfileCard {
  /** Null when the owner hid it and the viewer isn't them. Never show or link it then. */
  wallet: string | null;
  handle: string | null;
  displayName: string | null;
  /** Avatar preset id (`ring-0`..`ring-11`). */
  avatar: string;
  walletHidden: boolean;
  /** The owner asked to stay off leaderboards. */
  hideFromBoards: boolean;
  /** App path of the profile (`/u/<handle>` or `/u/<wallet>`), or null when there is none to show. */
  href: string | null;
}

/** The name to print for a card: display name, @handle, a short wallet, or "Hidden player". */
export function cardName(card: ProfileCard): string {
  if (card.displayName) return card.displayName;
  if (card.handle) return `@${card.handle}`;
  if (card.wallet) return `${card.wallet.slice(0, 4)}…${card.wallet.slice(-4)}`;
  return "Hidden player";
}
