import { defineConfig, devices } from "@playwright/test";

// e2e runs against the production build (vite preview) with the API mocked in the browser
// (e2e/mock-api.ts). Chrome comes from the machine (`channel: "chrome"`); never download browsers.
// PAGES=1 checks a GitHub Pages build instead (BASE=/safecrack/, VITE_API_URL set, then
// scripts/pages-dist.mjs), served the way Pages serves it (e2e/pages-server.mjs). Only pages.spec.ts runs.
const pages = !!process.env.PAGES;
const port = 4173 + Number(process.env.WT_PORT_OFFSET ?? 0);

export default defineConfig({
  testDir: "e2e",
  ...(pages ? { testMatch: "pages.spec.ts" } : { testIgnore: "pages.spec.ts" }),
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: `http://localhost:${port}${pages ? "/safecrack/" : ""}`,
    serviceWorkers: "block",
    trace: "retain-on-failure",
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], channel: "chrome", viewport: { width: 1280, height: 800 } } },
    { name: "phone", use: { ...devices["Pixel 7"], channel: "chrome", viewport: { width: 400, height: 860 } } },
  ],
  webServer: {
    command: pages ? `node e2e/pages-server.mjs ${port}` : `npx vite preview --port ${port} --strictPort`,
    port,
    reuseExistingServer: !process.env.CI,
  },
});
