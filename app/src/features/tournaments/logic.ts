// Plain-word helpers for the tournament screens: labels, countdowns, prize text, scoring rules in
// words, and the in-browser "verify my row" check. No React, so they are easy to test.
import type { EntryRules, PersonCard, RoundBest, ScoringRules, TournamentKind, TournamentStatus } from "@safecrack/shared";
import { standingsFrom } from "@safecrack/shared/tournament-scoring";
import { money, plural, short } from "../../lib/format";
import { until } from "../modes/api";
import type { MyScoring, TournamentView } from "./api";

export const KIND_LABEL: Record<TournamentKind, string> = {
  daily: "Daily",
  weekly: "Weekly",
  monthly: "Monthly",
  season: "Season",
  final: "Final",
  community: "Community",
};

/** Status words and the existing vault chip each one wears (outlined, solid, green, grey). */
export const STATUS: Record<TournamentStatus, { label: string; chip: string }> = {
  draft: { label: "Not open yet", chip: "chip" },
  open: { label: "Sign-up open", chip: "chip chip-open" },
  live: { label: "Live", chip: "chip chip-locked" },
  scoring: { label: "Scoring", chip: "chip" },
  paid: { label: "Paid", chip: "chip chip-paid" },
  cancelled: { label: "Cancelled", chip: "chip chip-cancelled" },
};

export type ListTab = "live" | "upcoming" | "past";
export const LIST_TABS: { id: ListTab; label: string }[] = [
  { id: "live", label: "Live" },
  { id: "upcoming", label: "Upcoming" },
  { id: "past", label: "Past" },
];

export function tabOf(status: TournamentStatus): ListTab {
  if (status === "live") return "live";
  if (status === "open" || status === "draft") return "upcoming";
  return "past";
}

/** Lists order by what matters next: live and upcoming by the nearest time, past newest first. */
export function sortFor(tab: ListTab, items: TournamentView[]): TournamentView[] {
  const list = [...items];
  if (tab === "past") return list.sort((a, b) => b.endsAt - a.endsAt);
  return list.sort((a, b) => (tab === "live" ? a.endsAt - b.endsAt : a.startsAt - b.startsAt));
}

type Timing = Pick<TournamentView, "status" | "startsAt" | "endsAt" | "registerUntil">;

/** Countdown lines for a tournament, the most important first ("Starts in 3h 05m"). */
export function timeLines(t: Timing, now: number): string[] {
  const signUp = t.registerUntil > now ? `Sign-up closes in ${until(t.registerUntil - now)}` : "Sign-up is closed";
  switch (t.status) {
    case "draft":
      return [t.startsAt > now ? `Opens for play in ${until(t.startsAt - now)}` : "Opening soon"];
    case "open":
      return t.startsAt > now ? [`Starts in ${until(t.startsAt - now)}`, signUp] : ["Starting now", signUp];
    case "live":
      return t.endsAt > now ? [`Ends in ${until(t.endsAt - now)}`, signUp] : ["Last vaults are settling"];
    case "scoring":
      return [`Ended ${until(now - t.endsAt)} ago`, "Final points and prizes are being worked out"];
    case "paid":
      return [`Ended ${until(now - t.endsAt)} ago`];
    case "cancelled":
      return ["Cancelled"];
  }
}

/** "50.00 play-USDC", or "Points only" when the tournament has no cash prize. */
export function prizeText(total: string): string {
  return total === "0" || total === "" ? "Points only" : money(Number(total));
}

/** What each place wins: shares are basis points of the pot. Whole base units, rounded down. */
export function prizeSplit(total: string, shares: number[]): { place: number; amount: string }[] {
  const t = BigInt(total || "0");
  return shares.map((s, i) => ({ place: i + 1, amount: ((t * BigInt(s)) / 10_000n).toString() }));
}

export const ordinal = (n: number) => {
  const v = n % 100;
  const suffix = ["th", "st", "nd", "rd"][(v - 20) % 10] ?? ["th", "st", "nd", "rd"][v] ?? "th";
  return `${n}${suffix}`;
};

/** The scoring rules in plain words, in the order a player should read them. */
export function rulesWords(r: ScoringRules): string[] {
  const out = [`${plural(r.pointsPerCall, "point")} for each call you get right.`];
  if (r.perfectBonus > 0) out.push(`A perfect ticket, all five calls right, adds ${plural(r.perfectBonus, "bonus point")}.`);
  out.push("Only your best ticket in each vault counts.");
  out.push(
    r.tails === "none" ? "A ticket you tailed scores nothing. Only your own calls count." : "A ticket you tailed counts like any other.",
  );
  if (r.bestRounds !== null) out.push(`Only your best ${plural(r.bestRounds, "vault")} count.`);
  out.push(`Score in at least ${plural(r.minRounds, "vault")} to be ranked and paid.`);
  out.push("Ties go to whoever made their last scoring ticket first.");
  return out;
}

/** Who may join, as short lines (the viewer's own pass or fail comes from the Worker's checks). */
export function entryWords(e: EntryRules): string[] {
  const out: string[] = [];
  if (e.minLevel) out.push(`Level ${e.minLevel} or higher`);
  if (e.minTickets) out.push(`${plural(e.minTickets, "ticket")} played`);
  if (e.communityId) out.push("Members of the hosting community");
  if (e.inviteOnly) out.push("Invite only");
  if (e.maxEntrants) out.push(`Up to ${e.maxEntrants} players`);
  return out.length ? out : ["Anyone can join"];
}

/** The name to print for a person: hidden players stay hidden, never a wallet. */
export function personName(p: PersonCard): string {
  if (p.hidden) return "Hidden player";
  return p.displayName || (p.handle ? `@${p.handle}` : p.wallet ? short(p.wallet) : "Player");
}

/** Avatar ids are `ring-0`..`ring-11`; each gets its own hue on the colour wheel. */
export function avatarHue(avatar: string): number {
  const n = Number(/(\d+)$/.exec(avatar)?.[1] ?? 0);
  return (n % 12) * 30;
}

export interface Verdict {
  ok: boolean;
  /** Points worked out here from your vaults and the rules. */
  computed: number;
  /** Points the Worker reports in /me. */
  reported: number;
  /** Points on your standings row, when it is on screen. */
  row: number | null;
  /** Vaults whose points don't follow from calls right and the rules. */
  badRounds: string[];
}

/**
 * Recompute your points in the browser from your best ticket in each vault and the public rules,
 * with the same shared function the Worker and the prize script run, and compare.
 */
export function verifyScoring(rules: ScoringRules, me: MyScoring, rowPoints: number | null): Verdict {
  const points = (r: MyScoring["rounds"][number]) => r.correct * rules.pointsPerCall + (r.perfect ? rules.perfectBonus : 0);
  const badRounds = me.rounds.filter((r) => r.points !== points(r)).map((r) => r.round);
  const bests: RoundBest[] = me.rounds
    .filter((r) => points(r) > 0)
    .map((r, i) => ({
      wallet: "me",
      round: r.round,
      ticket: r.ticket,
      correct: r.correct,
      perfect: r.perfect,
      points: points(r),
      at: i + 1,
      slot: 0,
    }));
  const computed = standingsFrom(rules, ["me"], bests)[0]?.points ?? 0;
  const ok = badRounds.length === 0 && computed === me.points && (rowPoints === null || rowPoints === computed);
  return { ok, computed, reported: me.points, row: rowPoints, badRounds };
}

/** "Dec 6, 02:30 PM" in the player's own time zone. */
export const when = (ts: number) =>
  new Date(ts * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
