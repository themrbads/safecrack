// Light (the default), dark, or follow the system. The choice is kept per browser and
// shared by the landing page and the app. A small script in each page's <head> applies it before the
// first paint (so there is no flash of the wrong theme); this module handles changes after
// that: the player's switch, the system changing (sunset auto-switch), and the other page
// changing it in another tab.

const KEY = "safecrack.theme.v1";
// Browser chrome colours, the --bg of each theme. Keep in step with the <head> scripts.
const CHROME = { dark: "#0f131b", light: "#eff3f7" };

const system = matchMedia("(prefers-color-scheme: light)");
const listeners = new Set();

function read() {
  try {
    const v = localStorage.getItem(KEY);
    return v === "dark" || v === "system" ? v : "light";
  } catch {
    return "light";
  }
}

let pref = read();

export const getPref = () => pref;
export const getTheme = () => (pref === "system" ? (system.matches ? "light" : "dark") : pref);

function apply(animate) {
  const root = document.documentElement;
  const next = getTheme();
  // The status bar follows the OS on its own (two metas with media queries) unless the
  // player picked a theme, then both show the picked one.
  for (const m of document.querySelectorAll('meta[name="theme-color"]')) {
    const own = m.media.includes("light") ? "light" : "dark";
    m.content = CHROME[pref === "system" ? own : next];
  }
  if (root.dataset.theme !== next) {
    const swap = () => {
      root.classList.add("theme-swap");
      root.dataset.theme = next;
      getComputedStyle(root).color; // apply the new colours while transitions are off
      requestAnimationFrame(() => root.classList.remove("theme-swap"));
    };
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (animate && !calm && document.startViewTransition) document.startViewTransition(swap);
    else swap();
  }
  listeners.forEach((fn) => fn());
}

export function setPref(next) {
  pref = next;
  try {
    if (next === "light") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, next);
  } catch {
    /* storage blocked: the choice lasts until the page closes */
  }
  apply(true);
}

/** The one-tap switch: to the opposite of what is showing now. */
export const toggle = () => setPref(getTheme() === "light" ? "dark" : "light");

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

system.addEventListener("change", () => {
  if (pref === "system") apply(false);
});
window.addEventListener("storage", (e) => {
  if (e.key !== KEY && e.key !== null) return;
  pref = read();
  apply(false);
});
apply(false);
