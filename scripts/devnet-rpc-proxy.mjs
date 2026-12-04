// Local dev only: a JSON-RPC proxy from `wrangler dev` to Solana devnet. No dependencies.
//
// Why: api.devnet.solana.com answers HTTP 403 to any request with a `CF-Worker` header, and
// workerd adds that header to every outbound fetch (local `wrangler dev` too). So a Worker
// can't read chain from public devnet; deployed Workers need the RPC_URL secret (Helius, see
// docs/roadmap/HUMAN-NEEDED.md H1). Locally, this proxy forwards the request without the header.
//
// Port: argv[2], else RPC_PROXY_PORT, else 8899 + WT_PORT_OFFSET (so parallel `wt` tasks
// don't collide). Upstream: UPSTREAM_RPC (default public devnet).
//
//   wt run node scripts/devnet-rpc-proxy.mjs
//   wt run sh -c 'npx wrangler dev --port $PORT --var RPC_URL:http://127.0.0.1:$((8899 + WT_PORT_OFFSET))'
import { createServer } from "node:http";

const port = Number(
  process.argv[2] ?? process.env.RPC_PROXY_PORT ?? 8899 + Number(process.env.WT_PORT_OFFSET ?? 0),
);
const upstream = process.env.UPSTREAM_RPC ?? "https://api.devnet.solana.com";

createServer(async (req, res) => {
  if (req.method !== "POST") {
    res.writeHead(405).end();
    return;
  }
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 1_000_000) {
      res.writeHead(413).end();
      return;
    }
  }
  try {
    const r = await fetch(upstream, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    res.writeHead(r.status, { "content-type": "application/json" });
    res.end(await r.text());
  } catch (err) {
    res.writeHead(502, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32000, message: String(err) } }));
  }
}).listen(port, "127.0.0.1", () => console.log(`devnet rpc proxy on http://127.0.0.1:${port} -> ${upstream}`));
