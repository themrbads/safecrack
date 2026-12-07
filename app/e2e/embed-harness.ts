// Two local servers for the widget's e2e, on two different origins like the real thing:
//   safecrack  the real loader and frame page (the Worker's own code from workers/platform/src/embed),
//              a fake data route, and everything else passed through to `vite preview`, with the
//              Worker's framing rule applied. This is where /embed.js and the iframe come from.
//   blog       a plain page that is not Safecrack, holding the snippet. The browser enforces
//              frame-ancestors, sandbox and postMessage origins between the two for real.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { request as httpRequest } from "node:http";
import { handleEmbedRequest } from "../../workers/platform/src/embed/http";
import { withStrictFraming } from "../../workers/platform/src/embed/frame";

export type DataMode = "ok" | "settled" | "void" | "empty" | "down" | "limited" | "missing" | "tournament" | "slow";

const LEGS = ["SOL ends higher", "BTC ends higher", "SOL beats BTC", "SOL moves more than 0.17%", "BTC moves more than 0.13%"];

export function fixture(mode: DataMode) {
  const now = Math.floor(Date.now() / 1000);
  const settled = mode === "settled";
  const tickets = mode === "void" ? 0 : 23;
  const yes = [71, 38, 55, 82, 47];
  return {
    now,
    vault: {
      id: 412,
      state: settled ? "settled" : mode === "void" ? "void" : "open",
      lockTs: settled || mode === "void" ? now - 1200 : now + 487,
      endTs: settled || mode === "void" ? now - 300 : now + 1387,
      pot: settled ? 140 : 135,
      ticketPrice: 5,
      tickets,
      calls: LEGS.map((label, i) => ({
        label,
        yesPct: mode === "void" ? null : yes[i],
        hit: settled ? [true, false, true, true, false][i] : null,
      })),
      winners: settled ? 0 : null,
    },
    tournament: mode === "tournament" ? { name: "Weekend Cup", endsTs: now + 2 * 86400 + 3 * 3600, players: 41 } : null,
  };
}

export interface Harness {
  safecrack: string;
  blog: string;
  mode: DataMode;
  /** What the blog page serves at /. */
  page: string;
  hits: { data: number };
  close(): Promise<void>;
}

const listen = (s: Server) => new Promise<number>((res) => s.listen(0, "127.0.0.1", () => res((s.address() as AddressInfo).port)));

async function send(res: ServerResponse, r: Response) {
  res.writeHead(r.status, Object.fromEntries(r.headers));
  res.end(Buffer.from(await r.arrayBuffer()));
}

export async function startHarness(previewUrl: string): Promise<Harness> {
  const h = { safecrack: "", blog: "", mode: "ok" as DataMode, page: "", hits: { data: 0 } } as Harness;
  const env = { FEATURE_EMBED: "on" };
  const preview = new URL(previewUrl);

  const safecrack = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", h.safecrack);
    if (url.pathname === "/api/v1/embed/vault") {
      h.hits.data += 1;
      const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
        send(res, withStrictFraming(Response.json(body, { status, headers })));
      if (h.mode === "slow") await new Promise((r) => setTimeout(r, 1500));
      if (h.mode === "down") return json(500, { error: { code: "internal", message: "Internal error" } });
      if (h.mode === "limited")
        return json(429, { error: { code: "rate_limited", message: "Slow down a little" } }, { "retry-after": "30" });
      if (h.mode === "missing") return json(404, { error: { code: "not_found", message: "No such vault" } });
      if (h.mode === "empty") return json(200, { now: Math.floor(Date.now() / 1000), vault: null, tournament: null });
      return json(200, fixture(h.mode), { "cache-control": "no-store" });
    }
    const real = await handleEmbedRequest(new Request(url, { method: req.method }) as Parameters<typeof handleEmbedRequest>[0], env);
    if (real && url.pathname !== "/embed/widget.js" && url.pathname !== "/embed/widget.css") return send(res, real);
    // Everything else: the built app and the widget's own files, from vite preview.
    // Ask preview for plain, unconditional bytes: this proxy re-wraps them in a Response.
    const { "accept-encoding": _enc, "if-none-match": _etag, "if-modified-since": _since, ...forward } = req.headers;
    const up = httpRequest(
      { host: preview.hostname, port: preview.port, path: req.url, method: req.method, headers: { ...forward, host: preview.host } },
      async (r: IncomingMessage) => {
        const body = await new Promise<Buffer>((ok) => {
          const parts: Buffer[] = [];
          r.on("data", (c: Buffer) => parts.push(c));
          r.on("end", () => ok(Buffer.concat(parts)));
        });
        const headers = new Headers();
        for (const [k, v] of Object.entries(r.headers)) if (v !== undefined) headers.set(k, String(v));
        headers.delete("content-length");
        headers.delete("content-encoding");
        const out = url.pathname.startsWith("/embed/")
          ? new Response(body, { status: r.statusCode, headers })
          : withStrictFraming(new Response(body, { status: r.statusCode, headers }));
        send(res, out);
      },
    );
    up.on("error", () => {
      res.writeHead(502);
      res.end("preview not running");
    });
    up.end();
  });

  const blog = createServer((_req: IncomingMessage, res: ServerResponse) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(h.page);
  });

  const [sp, bp] = await Promise.all([listen(safecrack), listen(blog)]);
  h.safecrack = `http://localhost:${sp}`;
  h.blog = `http://localhost:${bp}`;
  h.close = () =>
    Promise.all([new Promise<void>((r) => safecrack.close(() => r())), new Promise<void>((r) => blog.close(() => r()))]).then(
      () => undefined,
    );
  safecrack.closeAllConnections?.();
  return h;
}

/** A believable blog post around the snippet, so the widget is judged next to foreign content. */
export function blogPage(origin: string, snippet: (origin: string) => string, opts: { dark?: boolean; width?: number } = {}) {
  const bg = opts.dark ? "#111418" : "#fbf8f2";
  const fg = opts.dark ? "#e8e6e1" : "#2b2622";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sol Weekly</title>
<style>body{margin:0;background:${bg};color:${fg};font:17px/1.6 Georgia,serif}
main{max-width:${opts.width ? `${opts.width + 48}px` : "680px"};margin:0 auto;padding:32px 24px}
h1{font-size:34px;line-height:1.15;margin:0 0 8px}p{margin:0 0 20px}.by{font:14px sans-serif;opacity:.7;margin-bottom:28px}
.slot{margin:28px 0;max-width:${opts.width ?? 520}px}</style></head>
<body><main><h1>Why every trader needs a boring habit</h1><div class="by">Sol Weekly · 6 min read</div>
<p>Markets reward patience far more often than cleverness. Before the open, write down what you expect, then check yourself later.</p>
<div class="slot">${snippet(origin)}</div>
<p>That is the whole trick. Make a few small calls, keep score, and let the record teach you.</p></main></body></html>`;
}
