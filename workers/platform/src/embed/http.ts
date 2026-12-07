// Owned by workstream: embed-portal. The Worker's own answers for /embed.js and /embed/vault,
// reached before the static files (wrangler.jsonc run_worker_first). Everything else under /embed/
// is a 404; the widget's script and style are plain static files (/embed/widget.js, .css).
import { embedDeepLink, type EmbedConfig, parseEmbedConfig } from "@safecrack/shared/embed";
import type { Env } from "../lib/env";
import { embedOn } from "./flag";
import { widgetHeaders } from "./frame";
import { LOADER_JS } from "./loader";

const notFound = () =>
  new Response("Not found", { status: 404, headers: { "content-type": "text/plain" } });

/** JSON for a <script type="application/json"> block: "<" can never close the tag. */
export const jsonForScript = (v: unknown): string =>
  JSON.stringify(v).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The frame page. Config is already cleaned; the widget script cleans it once more. */
export function framePage(cfg: EmbedConfig, origin: string): string {
  const link = esc(embedDeepLink(origin, cfg));
  const theme = cfg.theme === "auto" ? "" : ` data-theme="${cfg.theme}"`;
  return `<!doctype html>
<html lang="${cfg.lang}"${theme}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="${cfg.theme === "auto" ? "light dark" : cfg.theme}">
<meta name="robots" content="noindex">
<title>Safecrack vault</title>
<link rel="stylesheet" href="/embed/widget.css">
</head>
<body>
<div id="root"></div>
<script type="application/json" id="sc-config">${jsonForScript(cfg)}</script>
<noscript><a href="${link}" target="_blank" rel="noopener">Play on Safecrack</a></noscript>
<script src="/embed/widget.js" defer></script>
</body>
</html>
`;
}

export async function handleEmbedRequest(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  const isLoader = url.pathname === "/embed.js";
  if (!isLoader && url.pathname !== "/embed" && !url.pathname.startsWith("/embed/")) return null;
  // Off means the routes do not exist.
  if (!embedOn(env)) return notFound();
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
  }
  if (isLoader) {
    return new Response(request.method === "HEAD" ? null : LOADER_JS, {
      headers: {
        "content-type": "text/javascript; charset=utf-8",
        "cache-control": "public, max-age=3600, s-maxage=3600",
        "access-control-allow-origin": "*",
        "cross-origin-resource-policy": "cross-origin",
        "x-content-type-options": "nosniff",
      },
    });
  }
  if (url.pathname === "/embed/vault") {
    const cfg = parseEmbedConfig(url.searchParams);
    return new Response(request.method === "HEAD" ? null : framePage(cfg, url.origin), {
      headers: widgetHeaders({
        "content-type": "text/html; charset=utf-8",
        "cache-control": "public, max-age=300",
      }),
    });
  }
  // /embed/widget.js and /embed/widget.css are static files, served by the assets engine before
  // the Worker runs (they are left out of run_worker_first), so anything else here is a typo.
  return notFound();
}
