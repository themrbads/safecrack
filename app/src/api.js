// Server address and JSON calls, shared by the landing page and the app.
// Kept free of Solana code so the landing page stays tiny.

const API_KEY = "safecrack.api.v1";

// The server can move (a tunnel URL changes on restart), so a link with
// ?api=https://... overrides the build-time default and is remembered.
function apiUrl() {
  let api = new URLSearchParams(location.search).get("api");
  try {
    if (api) localStorage.setItem(API_KEY, api);
    else api = localStorage.getItem(API_KEY);
  } catch {
    /* storage blocked: use the link or the default */
  }
  return (api || import.meta.env.VITE_API_URL || "http://localhost:8787").replace(/\/$/, "");
}
export const API = apiUrl();

export async function call(path, body) {
  const r = await fetch(API + path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `Server error ${r.status}`);
  return j;
}

export const getState = (owner) => call(owner ? `/state?owner=${owner}` : "/state");

export const usdc = (n) => (n / 1e6).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const short = (a) => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : "");
export const explorer = (addr, kind = "address") => `https://explorer.solana.com/${kind}/${addr}?cluster=devnet`;

export function mmss(secs) {
  if (!(secs > 0)) return "0:00";
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}
