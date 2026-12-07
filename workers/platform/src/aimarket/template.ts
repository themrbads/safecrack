// Owned by workstream: ai-market-community. The template brief: fixed sentences filled from the
// facts. Free, always correct, and what a reader sees whenever the AI text is missing, over budget
// or rejected by the validator. It must itself pass validateBrief (a test checks that).
import {
  type BriefText,
  type DayMove,
  type MarketFacts,
  MARKET_DISCLAIMER,
} from "@safecrack/shared";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-12-03" -> "3 Dec". Anything that isn't a plain date comes back unchanged. */
export function dateLabel(day: string): string {
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return day;
  const month = MONTHS[Number(m[1]) - 1];
  return month ? `${Number(m[2])} ${month}` : day;
}

export const usd = (n: number): string =>
  `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const pctText = (n: number): string => `${Math.abs(n).toFixed(2)}%`;

/** "up 0.21%", "down 0.05%" or "unchanged". */
export function moveText(n: number): string {
  if (n === 0) return "unchanged";
  return `${n > 0 ? "up" : "down"} ${pctText(n)}`;
}

const dayText = (d: DayMove): string => `${moveText(d.changePct)} on ${dateLabel(d.day)}`;

const WINDOWS = [
  ["h1", "1 hour"],
  ["h24", "24 hours"],
  ["d7", "7 days"],
] as const;

export function templateBrief(f: MarketFacts): BriefText {
  const headline =
    f.change.m15 === null
      ? `${f.asset} is at ${usd(f.price)}`
      : `${f.asset} is at ${usd(f.price)}, ${moveText(f.change.m15)} in 15 minutes`;

  const bullets: string[] = [];

  const parts = WINDOWS.flatMap(([key, label]) => {
    const v = f.change[key];
    return v === null ? [] : [`${label} ${moveText(v)}`];
  });
  if (f.range24h) {
    parts.push(`24 hour range ${usd(f.range24h.low)} to ${usd(f.range24h.high)}`);
  }
  if (parts.length) bullets.push(`${parts.join(", ")}.`);

  const vol =
    f.volatility.realisedBps === null
      ? `Not enough 15 minute moves yet to rate volatility, so it reads ${f.volatility.label}.`
      : `Volatility is ${f.volatility.label}: ${f.volatility.realisedBps} bps of 15 minute movement over 24 hours.`;
  const hist = f.history
    ? ` An average day over the last ${f.history.days} moved ${pctText(f.history.avgDailyMovePct)}; the best was ${dayText(f.history.bestDay)} and the worst ${dayText(f.history.worstDay)}.`
    : "";
  bullets.push(vol + hist);

  if (f.vault) {
    const v = f.vault;
    const crowd =
      v.majorityRight !== null && v.decided > 0
        ? ` The crowd's majority got ${v.majorityRight} of ${v.decided} decided calls right.`
        : "";
    const which = f.roundId !== null ? `Vault ${f.roundId}` : "The latest vault";
    bullets.push(`${which}: ${v.yes} of ${v.legs} calls resolved YES.${crowd}`);
  }

  return {
    headline,
    bullets: bullets.slice(0, 3),
    volatility: f.volatility.label,
    caveat: MARKET_DISCLAIMER,
  };
}
