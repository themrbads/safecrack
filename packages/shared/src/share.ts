// Share targets, deep links, share intents and referral codes (workstream: sharing-growth).
// Pure functions, used by the Worker (Open Graph tags, cards, Blinks) and the app (share sheet),
// so a link the app shares and the preview a crawler sees are built by the same code.

export const SHARE_KINDS = [
  "ticket",
  "win",
  "vault_result",
  "profile",
  "tournament",
  "achievement",
  "community",
  "invite",
] as const;
export type ShareKind = (typeof SHARE_KINDS)[number];

/** Where a share goes. `native` is the Web Share API; `copy` copies the link. */
export const SHARE_CHANNELS = ["x", "telegram", "discord", "native", "copy"] as const;
export type ShareChannel = (typeof SHARE_CHANNELS)[number];

/** What a screen asks to share. Only public data: ids the chain or a public page already shows. */
export type ShareInput =
  /** `tail` ("<owner>-<picks>") lets the vault page offer the app's tail flow. */
  | { kind: "ticket" | "win"; roundId: number | string; ticket: string; tail?: string }
  | { kind: "vault_result"; roundId: number | string }
  | { kind: "profile"; handle: string }
  | { kind: "achievement"; handle: string; achievementId: string; name?: string }
  | { kind: "tournament"; tournamentId: string; name?: string }
  | { kind: "community"; community: string; name?: string }
  | { kind: "invite"; code: string };

export interface ShareTarget {
  kind: ShareKind;
  /** Absolute public URL that opens the right screen and unfurls with the card. */
  url: string;
  title: string;
  /** Prefilled post text, without the URL (intents add it). */
  text: string;
  /** Stable card id: `/og/<cardId>.png` renders it. */
  cardId: string;
}

/** App routes live under /play/ (the router's basename). */
export const APP_BASE = "/play";

const enc = encodeURIComponent;

/**
 * The `tail` value for a ticket link: `<owner>-<picks>`, or undefined when the sharer's wallet
 * isn't known to be public. The link would carry the address, so a hidden wallet (or one we
 * couldn't check) leaves it out and the link still opens the ticket's page.
 */
export function tailParam(owner: string, picks: number, walletPublic: boolean): string | undefined {
  return walletPublic ? `${owner}-${picks}` : undefined;
}

/** Path (with query) of the app screen for a share input. */
export function sharePath(input: ShareInput): string {
  switch (input.kind) {
    case "ticket":
    case "win":
      return `${APP_BASE}/vault/${enc(String(input.roundId))}?t=${enc(input.ticket)}${input.tail ? `&tail=${enc(input.tail)}` : ""}`;
    case "vault_result":
      return `${APP_BASE}/vault/${enc(String(input.roundId))}`;
    case "profile":
      return `${APP_BASE}/u/${enc(input.handle)}`;
    case "achievement":
      return `${APP_BASE}/u/${enc(input.handle)}?a=${enc(input.achievementId)}`;
    case "tournament":
      return `${APP_BASE}/t/${enc(input.tournamentId)}`;
    case "community":
      return `${APP_BASE}/c/${enc(input.community)}`;
    case "invite":
      return `${APP_BASE}/r/${enc(input.code)}`;
  }
}

/** Card id for a share input: `<type>/<id>[/<sub>]`, safe in a URL path. */
export function cardIdOf(input: ShareInput): string {
  switch (input.kind) {
    case "ticket":
    case "win":
      return `ticket/${enc(input.ticket)}`;
    case "vault_result":
      return `vault/${enc(String(input.roundId))}`;
    case "profile":
      return `u/${enc(input.handle)}`;
    case "achievement":
      return `u/${enc(input.handle)}/${enc(input.achievementId)}`;
    case "tournament":
      return `t/${enc(input.tournamentId)}`;
    case "community":
      return `c/${enc(input.community)}`;
    case "invite":
      return "invite";
  }
}

/** Default title and post text. The server's Open Graph tags may say more (pot, result). */
export function shareTarget(origin: string, input: ShareInput): ShareTarget {
  const base = { kind: input.kind, url: origin + sharePath(input), cardId: cardIdOf(input) };
  switch (input.kind) {
    case "ticket":
      return {
        ...base,
        title: `My ticket in vault #${input.roundId}`,
        text: `My five calls for Safecrack vault #${input.roundId}. Tail me or beat me.`,
      };
    case "win":
      return {
        ...base,
        title: `I cracked vault #${input.roundId}`,
        text: `All five calls right in Safecrack vault #${input.roundId}.`,
      };
    case "vault_result":
      return {
        ...base,
        title: `Safecrack vault #${input.roundId}`,
        text: `How Safecrack vault #${input.roundId} went.`,
      };
    case "profile":
      return {
        ...base,
        title: `${input.handle} on Safecrack`,
        text: `My Safecrack calls on SOL and BTC.`,
      };
    case "achievement":
      return {
        ...base,
        title: input.name ?? "Achievement unlocked",
        text: `Unlocked ${input.name ?? "an achievement"} on Safecrack.`,
      };
    case "tournament":
      return {
        ...base,
        title: input.name ?? `Tournament ${input.tournamentId}`,
        text: `Standings in ${input.name ?? "a Safecrack tournament"}.`,
      };
    case "community":
      return {
        ...base,
        title: input.name ?? `Community ${input.community}`,
        text: `Join ${input.name ?? "our Safecrack community"} and make your calls.`,
      };
    case "invite":
      return {
        ...base,
        title: "Join me on Safecrack",
        text: "Five yes-or-no calls on SOL and BTC every 15 minutes. Play money on devnet.",
      };
  }
}

/**
 * Share-intent URL for a channel, or null when the channel has none (Discord, native, copy).
 * X: https://x.com/intent/tweet?text&url (the twitter.com form still redirects). Telegram:
 * https://t.me/share/url?url&text (core.telegram.org/widgets/share). Checked 2026-12-04.
 */
export function intentUrl(
  channel: ShareChannel,
  t: Pick<ShareTarget, "url" | "text">,
): string | null {
  if (channel === "x") return `https://x.com/intent/tweet?text=${enc(t.text)}&url=${enc(t.url)}`;
  if (channel === "telegram") return `https://t.me/share/url?url=${enc(t.url)}&text=${enc(t.text)}`;
  return null;
}

/** Text to paste where there is no intent (Discord): the text, then the link on its own line. */
export const pasteText = (t: Pick<ShareTarget, "url" | "text">) => `${t.text}\n${t.url}`;

// ---------- referral codes ----------

/** Crockford-style alphabet: no 0/O, 1/I/L or U, so a code read aloud or typed survives. */
export const REFERRAL_ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
export const REFERRAL_CODE_LENGTH = 8;
const CODE_RE = new RegExp(`^[${REFERRAL_ALPHABET}]{${REFERRAL_CODE_LENGTH}}$`);

/** Uppercases and checks a code; null if it can't be one of ours. */
export function normalizeReferralCode(raw: string | null | undefined): string | null {
  const code = (raw ?? "").trim().toUpperCase();
  return CODE_RE.test(code) ? code : null;
}

/** Cookie (and localStorage key) that carries an invite code for 30 days. */
export const REFERRAL_COOKIE = "sc_ref";
export const REFERRAL_TTL_SECS = 30 * 24 * 3600;
