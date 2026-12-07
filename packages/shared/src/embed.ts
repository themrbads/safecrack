// Owned by workstream: embed-portal. The embeddable vault widget's contract: how its settings are
// read and cleaned, the public payload it shows, and the deep link back to Safecrack.
// The loader (/embed.js), the frame page, the data route and the portal's widget builder all use
// parseEmbedConfig, so a hostile value is dropped the same way everywhere.
import { z } from "zod";

export const EMBED_THEMES = ["light", "dark", "auto"] as const;
export const EMBED_LAYOUTS = ["compact", "full"] as const;
export const EMBED_LANGS = ["en", "es", "fr", "pt"] as const;
export type EmbedTheme = (typeof EMBED_THEMES)[number];
export type EmbedLayout = (typeof EMBED_LAYOUTS)[number];
export type EmbedLang = (typeof EMBED_LANGS)[number];

export const EMBED_BRAND_MAX = 24;
export const EMBED_LOGO_MAX = 300;

export interface EmbedConfig {
  /** A round id as a decimal string, or "current" (the vault open for calls, else the latest). */
  vault: string;
  layout: EmbedLayout;
  theme: EmbedTheme;
  /** "#rrggbb", lower case, or null for the default brass-free ink accent. */
  accent: string | null;
  brand: string | null;
  /** An https URL, shown as an <img> and never anywhere else. */
  logo: string | null;
  lang: EmbedLang;
  /** Optional referral code for the deep link (a Safecrack /r/<code> link). */
  ref: string | null;
  /** Hostname of the page that holds the widget, for the deep link's `host` parameter. */
  host: string | null;
  /** Origin of that page ("https://example.com"): the only target the frame posts its height to. */
  parent: string | null;
}

export const EMBED_DEFAULTS: EmbedConfig = {
  vault: "current",
  layout: "compact",
  theme: "auto",
  accent: null,
  brand: null,
  logo: null,
  lang: "en",
  ref: null,
  host: null,
  parent: null,
};

type Source = URLSearchParams | Record<string, string | null | undefined>;

const read = (src: Source, key: string): string | null => {
  const v = src instanceof URLSearchParams ? src.get(key) : src[key];
  return typeof v === "string" ? v : null;
};

const oneOf = <T extends string>(list: readonly T[], v: string | null, fallback: T): T =>
  v !== null && (list as readonly string[]).includes(v) ? (v as T) : fallback;

/** Six hex digits, with or without a leading "#". Returns "#rrggbb" or null. */
export function cleanAccent(v: string | null): string | null {
  if (v === null) return null;
  const m = /^#?([0-9a-fA-F]{6})$/.exec(v.trim());
  return m ? `#${(m[1] as string).toLowerCase()}` : null;
}

/** Plain text up to 24 characters. Control characters and angle brackets make it unusable. */
export function cleanBrand(v: string | null): string | null {
  if (v === null) return null;
  const t = v.trim();
  if (t.length === 0 || [...t].length > EMBED_BRAND_MAX) return null;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
  if (/[\u0000-\u001f\u007f<>]/.test(t)) return null;
  return t;
}

/** https only, no sign-in part, no data: or javascript: URLs, at most 300 characters. */
export function cleanLogo(v: string | null): string | null {
  if (v === null || v.length > EMBED_LOGO_MAX) return null;
  try {
    const u = new URL(v);
    if (u.protocol !== "https:" || u.username || u.password || u.hostname.length === 0) return null;
    return u.href;
  } catch {
    return null;
  }
}

export function cleanVault(v: string | null): string {
  if (v === null) return "current";
  return v === "current" || /^\d{1,10}$/.test(v) ? v : "current";
}

export function cleanRef(v: string | null): string | null {
  return v !== null && /^[A-Za-z0-9_-]{3,32}$/.test(v) ? v : null;
}

/** A lower-case hostname (dots, digits, letters, dashes), with an optional port. */
export function cleanHost(v: string | null): string | null {
  if (v === null || v.length > 100) return null;
  const h = v.toLowerCase();
  return /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/.test(h) ? h : null;
}

/** "https://host" or "http://host:port": what `location.origin` gives, nothing more. */
export function cleanParent(v: string | null): string | null {
  if (v === null || v.length > 120) return null;
  return /^https?:\/\/[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/.test(v) ? v : null;
}

/** Read widget settings from a query string or an attribute map. Unknown or bad values fall back. */
export function parseEmbedConfig(src: Source): EmbedConfig {
  const layoutRaw = read(src, "layout");
  return {
    vault: cleanVault(read(src, "vault")),
    layout: oneOf(EMBED_LAYOUTS, layoutRaw, EMBED_DEFAULTS.layout),
    theme: oneOf(EMBED_THEMES, read(src, "theme"), EMBED_DEFAULTS.theme),
    accent: cleanAccent(read(src, "accent")),
    brand: cleanBrand(read(src, "brand")),
    logo: cleanLogo(read(src, "logo")),
    lang: oneOf(EMBED_LANGS, read(src, "lang"), EMBED_DEFAULTS.lang),
    ref: cleanRef(read(src, "ref")),
    host: cleanHost(read(src, "host")),
    parent: cleanParent(read(src, "parent")),
  };
}

/** Query string for the frame page: only settings that differ from the defaults. */
export function embedQuery(cfg: Partial<EmbedConfig>): string {
  const q = new URLSearchParams();
  const set = (k: keyof EmbedConfig, d: unknown) => {
    const v = cfg[k];
    if (v !== undefined && v !== null && v !== d) q.set(k, String(v));
  };
  set("vault", EMBED_DEFAULTS.vault);
  set("layout", EMBED_DEFAULTS.layout);
  set("theme", EMBED_DEFAULTS.theme);
  set("accent", null);
  set("brand", null);
  set("logo", null);
  set("lang", EMBED_DEFAULTS.lang);
  set("ref", null);
  set("host", null);
  set("parent", null);
  return q.toString();
}

/** Where "Play on Safecrack" goes: always a new tab, never a purchase inside the frame. */
export function embedDeepLink(origin: string, cfg: Pick<EmbedConfig, "ref" | "host">): string {
  const q = new URLSearchParams({ ref: "embed" });
  if (cfg.host) q.set("host", cfg.host);
  const path = cfg.ref ? `/r/${cfg.ref}` : "/play/";
  return `${origin}${path}?${q.toString()}`;
}

/** The snippet the portal's builder shows: one div and one script tag. */
export function embedSnippet(origin: string, cfg: Partial<EmbedConfig>): string {
  const attrs: string[] = ['data-safecrack="vault"'];
  const add = (k: keyof EmbedConfig, d: unknown) => {
    const v = cfg[k];
    if (v !== undefined && v !== null && v !== d)
      attrs.push(`data-${k}="${String(v).replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"`);
  };
  add("vault", EMBED_DEFAULTS.vault);
  add("layout", EMBED_DEFAULTS.layout);
  add("theme", EMBED_DEFAULTS.theme);
  add("accent", null);
  add("brand", null);
  add("logo", null);
  add("lang", EMBED_DEFAULTS.lang);
  add("ref", null);
  // The link inside the div is what visitors see if the script is blocked or fails to load.
  const link = `<a href="${origin}/play/?ref=embed">Play on Safecrack</a>`;
  return `<div ${attrs.join(" ")}>${link}</div>\n<script async src="${origin}/embed.js"></script>`;
}

// ---- The payload of GET /api/v1/embed/vault. Aggregates only: no wallet, no ticket list. ----

export const zEmbedCall = z.object({
  label: z.string(),
  /** Share of tickets that called YES, 0 to 100, or null before the first ticket. */
  yesPct: z.number().nullable(),
  /** After settlement: did this call come right. */
  hit: z.boolean().nullable(),
});

export const zEmbedVault = z.object({
  id: z.number().int(),
  state: z.enum(["open", "locked", "settled", "void"]),
  lockTs: z.number().int(),
  endTs: z.number().int(),
  /** Play-USDC, two decimals. For an unsettled vault: tickets times the ticket price plus the carry. */
  pot: z.number(),
  ticketPrice: z.number(),
  tickets: z.number().int(),
  calls: z.array(zEmbedCall),
  winners: z.number().int().nullable(),
});

export const zEmbedTournament = z.object({
  name: z.string(),
  endsTs: z.number().int(),
  players: z.number().int(),
});

export const zEmbedPayload = z.object({
  /** Server time, seconds, so the client can run the countdown without trusting its own clock. */
  now: z.number().int(),
  vault: zEmbedVault.nullable(),
  tournament: zEmbedTournament.nullable(),
});
export type EmbedVault = z.infer<typeof zEmbedVault>;
export type EmbedPayload = z.infer<typeof zEmbedPayload>;

/** Messages the frame sends its parent. The loader checks `origin` and `source` before using one. */
export const EMBED_MESSAGE = "safecrack:embed";
export interface EmbedMessage {
  type: typeof EMBED_MESSAGE;
  /** Content height in CSS pixels. */
  height: number;
}
