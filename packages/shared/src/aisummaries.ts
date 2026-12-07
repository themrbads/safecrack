/**
 * Cached AI summaries: market briefs, community digests, trending topics, discussion search
 * (roadmap 7.2, 7.4). Owned by workstream: ai-market-community. ADR 0026.
 *
 * Browser-safe. Everything a summary says is derived from `MarketFacts` (or the digest's counts);
 * the model only writes the words. A reader never starts a model call: it reads a stored row.
 */
import { z } from "zod";
import type { PostView } from "./discussions";
import { TYPICAL_MOVE_BPS } from "./stats";

// ---------------------------------------------------------------------------------------------
// Market briefs
// ---------------------------------------------------------------------------------------------

export const MARKET_ASSETS = ["SOL", "BTC"] as const;
export type MarketAsset = (typeof MARKET_ASSETS)[number];
export const isMarketAsset = (v: unknown): v is MarketAsset => v === "SOL" || v === "BTC";

/** The last line of every brief, AI or template. The validator requires it verbatim. */
export const MARKET_DISCLAIMER = "Description of the past, not a forecast.";

export const VOLATILITY_LABELS = ["calm", "normal", "wild"] as const;
export type VolatilityLabel = (typeof VOLATILITY_LABELS)[number];

export const SUMMARY_SOURCES = ["ai", "template"] as const;
export type SummarySource = (typeof SUMMARY_SOURCES)[number];

/**
 * Realised volatility = root mean square of consecutive 15 minute returns over 24 hours, in basis
 * points. `TYPICAL_MOVE_BPS` is a typical absolute move; for a bell-shaped spread the RMS is about
 * 1.5 times it, so the label thresholds scale it. Calm: under half of typical. Wild: over twice.
 */
export const RMS_PER_TYPICAL = 1.5;
export const VOL_CALM_BELOW = 0.5;
export const VOL_WILD_ABOVE = 2;

export function volatilityLabel(asset: MarketAsset, realisedBps: number): VolatilityLabel {
  const typical = TYPICAL_MOVE_BPS[asset] * RMS_PER_TYPICAL;
  const ratio = realisedBps / typical;
  if (ratio > VOL_WILD_ABOVE) return "wild";
  if (ratio < VOL_CALM_BELOW) return "calm";
  return "normal";
}

/** A single 15 minute move (percent) at least this many times the typical move counts as big. */
export const BIG_MOVE_TIMES = 2;
export const isBigMove = (asset: MarketAsset, movePct: number | null): boolean =>
  movePct !== null && Math.abs(movePct) * 100 >= BIG_MOVE_TIMES * TYPICAL_MOVE_BPS[asset];

/** Which rounds may get an AI brief (ADR 0026). Everything else keeps the template. */
export const BRIEF_TIERS = ["big", "hourly", "normal"] as const;
export type BriefTier = (typeof BRIEF_TIERS)[number];

export interface DayMove {
  /** UTC day, YYYY-MM-DD. */
  day: string;
  /** Percent change over that day. */
  changePct: number;
}

/**
 * The only data a market brief may use. Every number is rounded to the precision it is shown
 * with, so "the text matches the facts" is a plain comparison. `null` means "not known".
 */
export interface MarketFacts {
  asset: MarketAsset;
  roundId: number | null;
  /** Unix seconds of the last price. */
  asOf: number;
  /** USD, 2 decimals. */
  price: number;
  /** Percent, 2 decimals. */
  change: { m15: number | null; h1: number | null; h24: number | null; d7: number | null };
  range24h: { high: number; low: number } | null;
  volatility: { label: VolatilityLabel; realisedBps: number | null };
  /** The round this brief belongs to. */
  vault: {
    legs: number;
    /** Calls that resolved YES. */
    yes: number;
    tickets: number;
    /** Decided calls the crowd's majority got right; null while unknown. */
    majorityRight: number | null;
    decided: number;
    crowdWrong: boolean | null;
  } | null;
  /** Daily history from CoinGecko; null when it is not available. */
  history: {
    days: number;
    avgDailyMovePct: number;
    bestDay: DayMove;
    worstDay: DayMove;
  } | null;
}

export const BriefText = z.object({
  headline: z.string().trim().min(1).max(160),
  bullets: z.array(z.string().trim().min(1).max(260)).max(3),
  volatility: z.enum(VOLATILITY_LABELS),
  caveat: z.string(),
});
export type BriefText = z.infer<typeof BriefText>;

/** What `GET /api/v1/market/brief` returns for one asset. */
export interface MarketBriefView {
  asset: MarketAsset;
  roundId: number | null;
  source: SummarySource;
  headline: string;
  bullets: string[];
  volatility: VolatilityLabel;
  caveat: string;
  /** Unix seconds of the price the brief describes. */
  asOf: number;
  /** Unix seconds the row was written (the AI upgrade rewrites it). */
  updatedAt: number;
  price: number;
  change: MarketFacts["change"];
}

export interface MarketBriefResponse {
  briefs: MarketBriefView[];
  disclaimer: string;
}

// ---------------------------------------------------------------------------------------------
// Community digests, trending topics, search
// ---------------------------------------------------------------------------------------------

/** Longest post text the digest prompt sees, in characters. */
export const DIGEST_POST_CHARS = 280;
export const DIGEST_TOP_POSTS = 20;
/** A community needs at least this many readable posts in the window to get a digest. */
export const DIGEST_MIN_POSTS = 3;

export const DigestText = z.object({
  headline: z.string().trim().min(1).max(160),
  bullets: z.array(z.string().trim().min(1).max(200)).max(4),
});
export type DigestText = z.infer<typeof DigestText>;

export interface DigestView {
  scope: string;
  kind: "community" | "tournament";
  source: SummarySource;
  headline: string;
  bullets: string[];
  /** Readable public posts the summary came from. */
  posts: number;
  newMembers: number;
  events: number;
  announcements: number;
  /** Unix seconds. */
  updatedAt: number;
}

export interface TopicView {
  term: string;
  posts: number;
  /** Named and described by the model, only for the top 3 when budget allows. */
  label?: string;
  blurb?: string;
}

export interface TrendingTopicsResponse {
  scope: string;
  day: string;
  topics: TopicView[];
}

export const ASK_SEARCH_PER_DAY = 20;

export const AskSearchBody = z.object({
  q: z.string().trim().min(2).max(200),
  scope: z.string().trim().max(80).optional(),
});
export type AskSearchBody = z.infer<typeof AskSearchBody>;

export interface AskSearchResponse {
  /** "semantic" when Vectorize answered, "keyword" for the fallback (and when it is resting). */
  mode: "semantic" | "keyword";
  /** Posts in rank order, in the same shape the discussions API returns. Readable ones only. */
  items: PostView[];
  /** Searches left today (of `ASK_SEARCH_PER_DAY`). */
  remaining: number;
}

/** What the moderation helper may say about a held post. */
export const AI_LABELS = ["spam", "scam", "harassment", "off_topic"] as const;
export type AiLabel = (typeof AI_LABELS)[number];

/**
 * The moderator's "why held" row (F7.4.05, 06). Only items the helper influenced have a note.
 * No post text and no wallet: the item is named by kind and id, the way the queue names it.
 */
export interface AiNote {
  kind: string;
  id: string;
  labels: AiLabel[];
  /** Plain words for the moderator: what it looked like and who decides. */
  why: string;
  /** What a moderator said about the hold, if anyone has. */
  verdict: "right" | "wrong" | null;
}

export interface AiNotesResponse {
  notes: AiNote[];
}

export const AiFeedbackBody = z.object({
  kind: z.string().trim().min(1).max(20),
  id: z.string().trim().min(1).max(80),
  verdict: z.enum(["right", "wrong"]),
});
export type AiFeedbackBody = z.infer<typeof AiFeedbackBody>;
