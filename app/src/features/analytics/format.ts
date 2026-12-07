// How the dashboard writes numbers. Pure, so it is tested without a screen.

export const num = (n: number) => n.toLocaleString("en-US");
/** A 0..1 share as a whole percent, or a dash when there is nothing to divide. */
export const share = (n: number | null | undefined) => (n == null ? "–" : `${Math.round(n * 100)}%`);
/** "retained of base" as "42% (5 of 12)", or a dash while nobody is old enough to measure. */
export const retained = (x: { retained: number; base: number }) =>
  x.base > 0 ? `${share(x.retained / x.base)} (${x.retained} of ${x.base})` : "–";
/** "2026-12-01" as "1 Dec"; the cohort row that merges small weeks reads "Other weeks". */
export function dayLabel(d: string): string {
  if (d === "other") return "Other weeks";
  const t = Date.parse(`${d}T00:00:00Z`);
  return Number.isNaN(t) ? d : new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
}
export function agoText(updatedAt: number | null, now = Date.now()): string {
  if (!updatedAt) return "Not updated yet";
  const m = Math.max(0, Math.floor((now / 1000 - updatedAt) / 60));
  if (m < 1) return "Updated just now";
  if (m < 60) return `Updated ${m} min ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `Updated ${h} h ago` : `Updated ${Math.round(h / 24)} d ago`;
}
