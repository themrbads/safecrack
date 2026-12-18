// Plain-words helpers for the extras screens. No React here, so they are easy to test.
import type { FeedStatus, Verdict } from "./api";

/** "148.32" from price 14832000000 and expo -8. BigInt keeps 64-bit prices exact. */
export function formatPrice(price: string | null, expo: number | null): string {
  if (price === null || expo === null) return "No price yet";
  const n = BigInt(price);
  if (expo >= 0) return (n * 10n ** BigInt(expo)).toLocaleString("en-US");
  const digits = -expo;
  const base = 10n ** BigInt(digits);
  const whole = n / base;
  // Two decimals, rounded, is plenty for a display; below $1 show four so BTC/SOL ratios stay readable.
  const places = whole === 0n ? 4 : 2;
  const scaled = (n * 10n ** BigInt(places) + base / 2n) / base;
  const text = scaled.toString().padStart(places + 1, "0");
  const int = BigInt(text.slice(0, text.length - places)).toLocaleString("en-US");
  return `${int}.${text.slice(text.length - places)}`;
}

export function ageText(secs: number | null): string {
  if (secs === null) return "never";
  if (secs < 60) return `${secs} s old`;
  if (secs < 3600) return `${Math.floor(secs / 60)} min old`;
  return `${Math.floor(secs / 3600)} h old`;
}

export const verdictLabel: Record<Verdict, string> = { fresh: "Fresh", stale: "Stale", missing: "No price" };
export const verdictTone = (v: Verdict) => (v === "fresh" ? "hit" : v === "stale" ? "signal" : "danger") as "hit" | "signal" | "danger";

/** One sentence per feed that says what is wrong, or nothing when all is well. */
export function feedProblem(f: FeedStatus): string | null {
  if (f.verdict === "missing") return `We haven't read a ${f.symbol} price yet.`;
  if (f.confidenceTooWide) return `The ${f.symbol} price is too uncertain right now. A vault would not settle on it until it narrows.`;
  if (f.verdict === "stale") return `The ${f.symbol} price may be old: our last check didn't find a new one.`;
  return null;
}

export const shortMint = (m: string) => `${m.slice(0, 4)}…${m.slice(-4)}`;

export const TIER_LABEL = { bronze: "Bronze", silver: "Silver", gold: "Gold" } as const;
