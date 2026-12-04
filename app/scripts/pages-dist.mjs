// Lays out app/dist for GitHub Pages, which has no rewrites. Run after `vite build`.
// - play/tail.html, play/you.html, play/live.html: Pages serves /play/you from play/you.html,
//   so deep links to the tabs answer 200.
// - 404.html: every other path (/play/vault/12, ...) still gets the app, with a 404 status
//   that browsers ignore.
// The app's asset URLs are absolute (BASE), so the copies load from any path.
import { copyFileSync } from "node:fs";

const dist = new URL("../dist/", import.meta.url);
const app = new URL("play/index.html", dist);
for (const tab of ["tail", "you", "live"]) copyFileSync(app, new URL(`play/${tab}.html`, dist));
copyFileSync(app, new URL("404.html", dist));
