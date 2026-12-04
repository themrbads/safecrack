// Owned by workstream: moderation.
//   POST   /blocks/:wallet        block someone (idempotent)
//   DELETE /blocks/:wallet        unblock (idempotent)
//   GET    /blocks                the people you blocked (chat filters public rooms with it)
//   GET    /safety/guidelines     current guidelines version and whether you accepted it
//   POST   /safety/guidelines     accept the current version {version}
import { GUIDELINES_VERSION, zGuidelinesBody } from "@safecrack/shared/safety";
import { Hono } from "hono";
import { z } from "zod";
import { requireSession } from "../auth/session";
import { nowSecs } from "../lib/db";
import type { AppBindings } from "../lib/env";
import { ApiException } from "../lib/errors";
import { describeRoute } from "../lib/openapi";
import { rateLimit } from "../lib/rate-limit";
import { jsonBody, zAddress } from "../lib/validate";
import { acceptGuidelines, hasAcceptedGuidelines } from "../safety/accounts";
import {
  addBlock,
  countBlocks,
  hasBlocked,
  listBlocks,
  MAX_BLOCKS,
  removeBlock,
} from "../safety/blocks";

export const BLOCKS_PER_HOUR = 60;

export const safety = new Hono<AppBindings>();

const walletParam = (raw: string) => {
  const r = zAddress.safeParse(raw);
  if (!r.success) throw new ApiException("bad_request", "Not a wallet address");
  return r.data;
};

const BlockResponse = z.object({ wallet: z.string(), blocked: z.boolean() });
const BlocksResponse = z.object({
  blocks: z.array(z.object({ wallet: z.string(), createdAt: z.number() })),
});

describeRoute({
  method: "post",
  path: "/api/v1/blocks/{wallet}",
  summary: "Block a wallet. Removes follows both ways and hides each from the other.",
  tags: ["safety"],
  auth: true,
  response: BlockResponse,
});
safety.post("/blocks/:wallet", requireSession, async (c) => {
  const me = c.get("wallet") as string;
  const target = walletParam(c.req.param("wallet"));
  if (target === me) throw new ApiException("bad_request", "You can't block yourself");
  await rateLimit(c.env, `blocks:${me}`, BLOCKS_PER_HOUR, 3600);
  const already = await hasBlocked(c.env, me, target);
  if (!already && (await countBlocks(c.env, me)) >= MAX_BLOCKS) {
    throw new ApiException("conflict", `You can block up to ${MAX_BLOCKS} wallets`);
  }
  await addBlock(c.env, me, target, nowSecs());
  return c.json({ wallet: target, blocked: true });
});

describeRoute({
  method: "delete",
  path: "/api/v1/blocks/{wallet}",
  summary: "Unblock a wallet. Follows are not restored.",
  tags: ["safety"],
  auth: true,
  response: BlockResponse,
});
safety.delete("/blocks/:wallet", requireSession, async (c) => {
  const me = c.get("wallet") as string;
  const target = walletParam(c.req.param("wallet"));
  await rateLimit(c.env, `blocks:${me}`, BLOCKS_PER_HOUR, 3600);
  await removeBlock(c.env, me, target);
  return c.json({ wallet: target, blocked: false });
});

describeRoute({
  method: "get",
  path: "/api/v1/blocks",
  summary: "Wallets you blocked, newest first (never who blocked you).",
  tags: ["safety"],
  auth: true,
  response: BlocksResponse,
});
safety.get("/blocks", requireSession, async (c) => {
  const me = c.get("wallet") as string;
  c.header("cache-control", "private, no-store");
  return c.json({ blocks: await listBlocks(c.env, me, MAX_BLOCKS) });
});

const GuidelinesResponse = z.object({ version: z.number(), accepted: z.boolean() });

describeRoute({
  method: "get",
  path: "/api/v1/safety/guidelines",
  summary: "Current community guidelines version and whether you accepted it.",
  tags: ["safety"],
  auth: true,
  response: GuidelinesResponse,
});
safety.get("/safety/guidelines", requireSession, async (c) => {
  const me = c.get("wallet") as string;
  return c.json({ version: GUIDELINES_VERSION, accepted: await hasAcceptedGuidelines(c.env, me) });
});

describeRoute({
  method: "post",
  path: "/api/v1/safety/guidelines",
  summary: "Accept the current community guidelines (once per version).",
  tags: ["safety"],
  auth: true,
  body: zGuidelinesBody,
  response: GuidelinesResponse,
});
safety.post("/safety/guidelines", requireSession, jsonBody(zGuidelinesBody), async (c) => {
  const me = c.get("wallet") as string;
  const { version } = c.req.valid("json");
  if (version !== GUIDELINES_VERSION) {
    throw new ApiException("conflict", "The guidelines changed, please read them again", {
      version: GUIDELINES_VERSION,
    });
  }
  await acceptGuidelines(c.env, me);
  return c.json({ version, accepted: true });
});
