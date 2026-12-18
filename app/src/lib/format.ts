// How numbers, addresses and times are written, everywhere in the app and the landing page.

export const usdc = (n: number) => (n / 1e6).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const short = (a: string | null | undefined) => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : "");
export const explorer = (addr: string, kind = "address") => `https://explorer.solana.com/${kind}/${addr}?cluster=devnet`;

export function mmss(secs: number) {
  if (!(secs > 0)) return "0:00";
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const pct = (n: number, d = 2) => `${n >= 0 ? "+" : "−"}${Math.abs(n).toFixed(d)}%`;
export const money = (n: number) => `${usdc(n)} play-USDC`;
export const clock = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
export const two = (i: number) => String(i + 1).padStart(2, "0");
export const dollars = (n: number) => `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** "just now", "3 min ago", "3 h ago", then a date: for stored summaries (unix seconds). */
export function ago(unixSecs: number, now = Date.now()): string {
  const secs = Math.max(0, Math.floor(now / 1000 - unixSecs));
  if (secs < 60) return "just now";
  if (secs < 3600) return `${Math.floor(secs / 60)} min ago`;
  if (secs < 86_400) return `${Math.floor(secs / 3600)} h ago`;
  return new Date(unixSecs * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
