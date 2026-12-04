// Vitest setup: jsdom lacks matchMedia, and every test starts with empty storage.
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach } from "vitest";
import "../lib/polyfill";

/** Media queries the tests can flip: light system theme, motion allowed by default. */
export const media = { light: true, reducedMotion: false };

// web3.js tests run in the node environment (jsdom's Uint8Array is a different realm), so
// everything browser-only here is guarded.
const browser = typeof window !== "undefined";

if (browser)
  window.matchMedia = (query: string) =>
    ({
      media: query,
      get matches() {
        if (query.includes("prefers-color-scheme: light")) return media.light;
        if (query.includes("prefers-reduced-motion")) return media.reducedMotion;
        return false;
      },
      onchange: null,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      dispatchEvent: () => false,
    }) as MediaQueryList;

beforeEach(() => {
  if (browser) localStorage.clear();
});
afterEach(() => cleanup());
