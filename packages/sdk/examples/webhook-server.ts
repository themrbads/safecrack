// A bare Node server that checks every webhook. Run with:
//   SAFECRACK_WEBHOOK_SECRET=whsec_... npx tsx examples/webhook-server.ts
import { createServer } from "node:http";
import { verifyWebhook, WebhookSignatureError } from "../src/index.js";

const secret = process.env.SAFECRACK_WEBHOOK_SECRET ?? "";
const seen = new Set<string>(); // use a database in real code: delivery is at least once

createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  try {
    const event = await verifyWebhook(
      Buffer.concat(chunks).toString("utf8"),
      req.headers["safecrack-signature"] as string | undefined,
      secret,
    );
    if (!seen.has(event.id)) {
      seen.add(event.id);
      console.log(event.type, event.id);
    }
    res.writeHead(200).end();
  } catch (e) {
    res.writeHead(e instanceof WebhookSignatureError ? 400 : 500).end();
  }
}).listen(3000);
