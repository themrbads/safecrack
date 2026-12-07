// Owned by workstream: ai-market-community. The grounding check for a market brief (ADR 0026,
// same rule as ai-assistant's guard): every number in the text must come from the facts, and the
// text must not forecast. The model's volatility label and caveat are not trusted: both are
// replaced by the facts' label and the fixed disclaimer.
import { BriefText, type MarketFacts, MARKET_DISCLAIMER } from "@safecrack/shared";
import { z } from "zod";
import { dateLabel } from "./template";

/** What we accept from a model: the label and caveat are optional because we overwrite them. */
const ModelBrief = BriefText.extend({
  volatility: z.string().optional(),
  caveat: z.string().optional(),
});

export type BriefCheck = { ok: true; text: BriefText } | { ok: false; reason: string };

/** Words that turn a description of the past into a forecast, advice or a promise. */
const FORECAST =
  /\b(?:will|won'?t|going to|expect(?:s|ed|ing)?|forecast(?:s|ed)?|predict(?:s|ed|ion|ions)?|likely|unlikely|should|could|may|might|target(?:s)?|buy(?:ing)?|sell(?:ing)?|bullish|bearish|guarantee(?:s|d)?|soon|tomorrow|rally|crash|moon|upcoming|outlook|next (?:round|vault|hour|day|week))\b/i;
/** Links and wallet-shaped strings never belong in a brief. */
const LINKY = /https?:\/\/|www\.|@[a-z0-9_]{2,}|\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/;

/** Window numbers that may appear next to a time unit without being a fact ("15 minutes"). */
const WINDOW_NUMBERS = new Set([1, 7, 15, 24, 30, 60]);
const WINDOW = /(\d+)\s*-?\s*(?:minutes?|mins?|hours?|hrs?|days?)\b/gi;
const NUMBER = /\d[\d,]*(?:\.\d+)?/g;

/** Every number in the facts, plus its 0, 1 and 2 decimal roundings, sign dropped. */
export function allowedNumbers(facts: MarketFacts): Set<number> {
  const out = new Set<number>();
  const add = (n: number) => {
    const a = Math.abs(n);
    for (const dp of [0, 1, 2]) out.add(Number(a.toFixed(dp)));
  };
  const walk = (v: unknown) => {
    if (typeof v === "number" && Number.isFinite(v)) add(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(facts);
  return out;
}

/** Dates the facts may mention, as shown ("3 Dec"). */
function allowedDates(facts: MarketFacts): string[] {
  const h = facts.history;
  return h ? [dateLabel(h.bestDay.day), dateLabel(h.worstDay.day)] : [];
}

/** Numbers in `text` that are not backed by the facts. Empty means grounded. */
export function ungroundedNumbers(text: string, facts: MarketFacts): string[] {
  let t = text;
  for (const d of allowedDates(facts)) t = t.split(d).join(" ");
  t = t.replace(WINDOW, (m, n: string) => (WINDOW_NUMBERS.has(Number(n)) ? " " : m));
  const allowed = allowedNumbers(facts);
  const bad: string[] = [];
  for (const m of t.match(NUMBER) ?? []) {
    const n = Number(m.replace(/,/g, ""));
    if (!Number.isFinite(n) || !allowed.has(Number(n.toFixed(2)))) bad.push(m);
  }
  return bad;
}

/** Pull the first JSON object out of a model reply (models like to wrap it in a code fence). */
export function parseJsonObject(raw: string): unknown {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
}

export function validateBrief(raw: unknown, facts: MarketFacts): BriefCheck {
  const parsed = ModelBrief.safeParse(raw);
  if (!parsed.success) return { ok: false, reason: "shape" };
  const t = parsed.data;
  if (t.bullets.length === 0) return { ok: false, reason: "no_bullets" };
  const body = [t.headline, ...t.bullets].join("\n");
  if (FORECAST.test(body)) return { ok: false, reason: "forecast" };
  if (LINKY.test(body)) return { ok: false, reason: "link" };
  const bad = ungroundedNumbers(body, facts);
  if (bad.length) return { ok: false, reason: `ungrounded:${bad.slice(0, 3).join(",")}` };
  return {
    ok: true,
    text: {
      headline: t.headline,
      bullets: t.bullets,
      volatility: facts.volatility.label,
      caveat: MARKET_DISCLAIMER,
    },
  };
}
