// A static server that answers like GitHub Pages: app/dist at /safecrack/, /x/ gives x/index.html,
// /x gives x.html, and anything else gets 404.html with status 404. No rewrites, so
// the Pages e2e (pages.spec.ts) sees what players on Pages see. Usage: node e2e/pages-server.mjs <port>
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";

const dist = new URL("../dist/", import.meta.url);
const base = "/safecrack/";
const types = {
  html: "text/html",
  js: "text/javascript",
  css: "text/css",
  svg: "image/svg+xml",
  json: "application/json",
  webmanifest: "application/manifest+json",
  png: "image/png",
};

const read = (path) => readFile(new URL(path, dist)).catch(() => null);

createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
  if (!path.startsWith(base)) return void res.writeHead(404).end();
  const rel = path.slice(base.length);
  const file = rel === "" || rel.endsWith("/") ? `${rel}index.html` : /\.[a-z0-9]+$/i.test(rel) ? rel : `${rel}.html`;
  const body = file.includes("..") ? null : await read(file);
  if (body) return void res.writeHead(200, { "content-type": types[file.split(".").pop()] ?? "application/octet-stream" }).end(body);
  res.writeHead(404, { "content-type": "text/html" }).end(await read("404.html"));
}).listen(Number(process.argv[2] ?? 4180));
