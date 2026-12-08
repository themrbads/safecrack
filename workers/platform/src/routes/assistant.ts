// Owned by workstream: ai-assistant. /api/v1/assistant/*: an optional, free assistant that
// explains the player's own data by calling tools (ADR 0023). Served only when FEATURE_AI is
// exactly "on"; anything else is a 404 as if the route did not exist. Nothing is stored except a
// per-day question count; answers are never logged.
import { AI_LIMITS, AskBody } from "@safecrack/shared/ai";
import { type Context, Hono } from "hono";
import { ask } from "../ai/assistant";
import { aiDay, budgetStatus, userQuestionsToday } from "../ai/budget";
import { requireSession } from "../auth/session";
import type { AppBindings } from "../lib/env";
import { ApiException } from "../lib/errors";
import { jsonBody } from "../lib/validate";
import { describeRoute } from "../lib/openapi";
import { localLimit, rateLimit } from "../lib/rate-limit";
import { verifyTurnstile } from "../lib/turnstile";

export const assistant = new Hono<AppBindings>();

assistant.use("/assistant/*", async (c, next) => {
  if (c.env.FEATURE_AI !== "on") throw new ApiException("not_found", "Route not found");
  c.header("cache-control", "no-store");
  await next();
});

async function optionalWallet(c: Context<AppBindings>): Promise<string | null> {
  try {
    await requireSession(c, async () => {});
    return c.get("wallet") ?? null;
  } catch {
    return null;
  }
}

const sha = async (s: string) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

/** A visitor is counted by a keyed hash of their IP, so no address is stored. */
const visitorKey = async (c: Context<AppBindings>) =>
  `v:${(await sha(`${c.env.NONCE_SECRET ?? ""}|${c.req.header("cf-connecting-ip") ?? "unknown"}`)).slice(0, 32)}`;

const nextResetSecs = (now = Date.now()) =>
  Math.floor(new Date(`${aiDay(now)}T00:00:00Z`).getTime() / 1000) + 86_400;

describeRoute({
  method: "get",
  path: "/api/v1/assistant/status",
  summary: "Assistant availability, today's question quota and whether the daily budget is resting",
  tags: ["assistant"],
});
assistant.get("/assistant/status", async (c) => {
  localLimit(`ai:status:${c.req.header("cf-connecting-ip") ?? "x"}`, 60, 60);
  const wallet = await optionalWallet(c);
  const [budget, used] = await Promise.all([
    budgetStatus(c.env),
    wallet ? userQuestionsToday(c.env, wallet) : userQuestionsToday(c.env, await visitorKey(c)),
  ]);
  return c.json({
    enabled: true,
    signedIn: wallet !== null,
    quota: { used, limit: wallet ? AI_LIMITS.questionsPerDay : AI_LIMITS.visitorQuestionsPerDay },
    resting: budget.resting || budget.buckets.chat?.used === budget.buckets.chat?.cap,
    resetsAt: nextResetSecs(),
    questionChars: AI_LIMITS.questionChars,
  });
});

describeRoute({
  method: "post",
  path: "/api/v1/assistant/ask",
  summary: "Ask the assistant one question about your own stats, a past vault or the rules",
  tags: ["assistant"],
  body: AskBody,
});
assistant.post("/assistant/ask", jsonBody(AskBody), async (c) => {
  const body = c.req.valid("json");
  const ip = c.req.header("cf-connecting-ip") ?? "unknown";
  localLimit(`ai:ask:${ip}`, 30, 60);
  const wallet = await optionalWallet(c);
  const quotaKey = wallet ?? (await visitorKey(c));
  const out = await ask({
    env: c.env,
    wallet,
    quotaKey,
    perDay: wallet ? AI_LIMITS.questionsPerDay : AI_LIMITS.visitorQuestionsPerDay,
    question: body.question,
    beforeModel: async () => {
      // Only a question that will reach the model pays for these checks.
      await rateLimit(
        c.env,
        `ai:ask:${quotaKey}`,
        6,
        60,
        "Give the assistant a moment between questions",
      );
      if (!wallet) {
        await verifyTurnstile(c.env, {
          token: body.turnstile,
          ip,
          hostname: new URL(c.req.url).hostname,
          action: "assistant",
        });
      }
    },
  });
  const { trace, ...answer } = out;
  return c.json({ ...answer, resetsAt: nextResetSecs() });
});
