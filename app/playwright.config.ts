import { defineConfig, devices } from "@playwright/test";

// e2e runs against the production build (vite preview) with the API mocked in the browser
// (e2e/mock-api.ts). Chrome comes from the machine (`channel: "chrome"`); never download browsers.
const port = 4173 + Number(process.env.WT_PORT_OFFSET ?? 0);

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: `http://localhost:${port}`,
    serviceWorkers: "block",
    trace: "retain-on-failure",
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], channel: "chrome", viewport: { width: 1280, height: 800 } } },
    { name: "phone", use: { ...devices["Pixel 7"], channel: "chrome", viewport: { width: 400, height: 860 } } },
  ],
  webServer: {
    command: `npx vite preview --port ${port} --strictPort`,
    port,
    reuseExistingServer: !process.env.CI,
  },
});
