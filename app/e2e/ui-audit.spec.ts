// A look at every screen, for the UI-system audit. Only runs when UI_AUDIT=<folder> is set:
//   UI_AUDIT=/some/folder wt run npx playwright test ui-audit --workers=2
// For each route at 1440 and 400 px it saves a screenshot and writes <folder>/audit.json with the
// facts that drift: h1 count, small tap targets, sideways scroll, and the distinct button / input
// looks on the page. The game API is the usual MockApi; other endpoints are unanswered, so screens
// that load their own data show their error or empty state, which is part of what is checked.

// @ts-expect-error the e2e config has no Node types; this is the only Node import
import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { MockApi } from "./mock-api";

const dir = process.env.UI_AUDIT;
test.skip(!dir, "set UI_AUDIT=<folder> to run the UI audit");

const FLAGS =
  "communities,discussions,leaderboards,insights,progression,notifications,vault_modes,chat,chat_dms,chat_groups,moderation_tools,sign-in";
const ROUTES = [
  "",
  "tail",
  "live",
  "you",
  "notifications",
  "settings/notifications",
  "discuss",
  "modes",
  "leaderboard",
  "insights",
  "quests",
  "communities",
  "communities/new",
  "chat",
  "messages",
  "mod",
  "mod/try",
  "settings/safety",
  "guidelines",
  "u/ada",
  "dev",
];
const SIZES = [
  ["1440", 1440, 900],
  ["400", 400, 860],
] as const;

for (const [label, width, height] of SIZES) {
  test(`audit at ${label}`, async ({ page }, info) => {
    test.setTimeout(600_000);
    if (info.project.name !== "desktop") test.skip(true, "one project is enough: sizes are set here");
    const out: Record<string, unknown> = {};
    await new MockApi({ funded: true }).attach(page);
    // Everything except the game API is "down", so each screen shows the state it has when its server fails.
    await page.route(/\/api\/v1\/(?!game)/, (route) =>
      route.fulfill({
        status: 503,
        contentType: "application/json",
        json: { error: "down" },
        headers: { "access-control-allow-origin": "*" },
      }),
    );
    await page.setViewportSize({ width, height });
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ reducedMotion: "reduce", colorScheme: scheme });
      for (const r of ROUTES) {
        await page.goto(`/play/${r}?flags=${FLAGS}`);
        await page
          .getByRole("navigation", { name: "Main" })
          .waitFor({ timeout: 20_000 })
          .catch(() => undefined);
        await page.waitForTimeout(900);
        const facts = await page.evaluate(() => {
          const vis = (e: Element) => {
            const b = e.getBoundingClientRect();
            const s = getComputedStyle(e);
            return b.width > 0 && b.height > 0 && s.visibility !== "hidden" && s.display !== "none";
          };
          const small = [
            ...document.querySelectorAll<HTMLElement>("main button, main a[href], main input, main select, main textarea, main [role=tab]"),
          ]
            .filter(vis)
            .map((e) => ({ e, b: e.getBoundingClientRect() }))
            .filter(({ b }) => b.height < 44 || (b.width < 44 && !e_text(b)))
            .slice(0, 12)
            .map(
              ({ e, b }) =>
                `${e.tagName.toLowerCase()}.${(e.className || "").toString().split(" ")[0]} "${(e.textContent || e.getAttribute("aria-label") || "").trim().slice(0, 24)}" ${Math.round(b.width)}x${Math.round(b.height)}`,
            );
          function e_text(b: DOMRect) {
            return b.width >= 44;
          }
          const looks = (sel: string) => {
            const set = new Set<string>();
            for (const e of document.querySelectorAll<HTMLElement>(sel)) {
              if (!vis(e)) continue;
              const s = getComputedStyle(e);
              set.add(`${s.fontSize}/${s.fontWeight} r${s.borderRadius} h${Math.round(e.getBoundingClientRect().height)}`);
            }
            return [...set];
          };
          return {
            h1: document.querySelectorAll("main h1").length,
            h2: document.querySelectorAll("main h2").length,
            title: document.querySelector("main h1, main h2")?.textContent?.trim().slice(0, 40) ?? null,
            sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            smallTargets: small,
            buttonLooks: looks("main button, main .btn"),
            inputLooks: looks("main input:not([type=checkbox]):not([type=radio]), main select, main textarea"),
            text: (document.querySelector("main")?.textContent ?? "").trim().slice(0, 120),
          };
        });
        out[`${scheme}/${r || "vault"}`] = facts;
        const name = (r || "vault").replace(/\//g, "-");
        mkdirSync(`${dir}/${label}-${scheme}`, { recursive: true });
        await page.screenshot({ path: `${dir}/${label}-${scheme}/${name}.png`, fullPage: false });
      }
    }
    writeFileSync(`${dir}/audit-${label}.json`, JSON.stringify(out, null, 1));
    expect(Object.keys(out).length).toBe(ROUTES.length * 2);
  });
}
