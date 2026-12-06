// Shared AI gateway contract (workstream: ai-assistant, ADR 0023): budget ledger, kill switch,
// per-user cap, parallel safety, model fallback, parsing, cache and the tool registry.
import { env } from "cloudflare:test";
import { AI_BUCKET_CAPS, AI_DAILY_NEURONS, AI_STOP_NEURONS } from "@safecrack/shared/ai";
import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  aiDay,
  budgetStatus,
  cachedSummary,
  executeTool,
  neuronsFor,
  parseModelOutput,
  registerTool,
  runAi,
  spendNeurons,
  spendUserQuestion,
  toolSpecs,
} from "../../src/ai";
import type { RunAiInput } from "../../src/ai";
import { resetAiCacheForTests } from "../../src/ai/cache";
import { clearToolsForTests } from "../../src/ai/tools/registry";
import { mockAi, withAi } from "./mock-ai";

const base: RunAiInput = {
  bucket: "chat",
  messages: [{ role: "user", content: "hi" }],
  maxNeurons: 500,
};

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM ai_budget"),
    env.DB.prepare("DELETE FROM ai_usage_user"),
    env.DB.prepare("DELETE FROM ai_cache"),
  ]);
  resetAiCacheForTests();
});

const used = async (bucket = "chat") =>
  (
    await env.DB.prepare("SELECT used FROM ai_budget WHERE day = ?1 AND bucket = ?2")
      .bind(aiDay(), bucket)
      .first<{ used: number }>()
  )?.used ?? 0;

describe("runAi", () => {
  it("answers flag_off with no binding, and when the kill switch is on", async () => {
    expect(await runAi(withAi(env, undefined), base)).toEqual({ ok: false, reason: "flag_off" });
    const ai = mockAi([{ text: "x" }]);
    expect(await runAi(withAi(env, ai, { AI_DISABLED: "on" }), base)).toEqual({
      ok: false,
      reason: "flag_off",
    });
    expect(ai.calls).toHaveLength(0);
  });

  it("charges the real usage, not the estimate", async () => {
    const ai = mockAi([{ text: "hello", inTok: 1000, outTok: 100 }]);
    const r = await runAi(withAi(env, ai), base);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const want = neuronsFor(r.model, 1000, 100);
    expect(r.neurons).toBe(want);
    expect(await used()).toBe(want);
    expect(ai.calls[0]?.input.max_tokens).toBe(300);
  });

  it("refuses a call whose estimate is above maxNeurons without spending anything", async () => {
    const ai = mockAi([{ text: "x" }]);
    const r = await runAi(withAi(env, ai), { ...base, maxNeurons: 0 });
    expect(r).toEqual({ ok: false, reason: "budget" });
    expect(ai.calls).toHaveLength(0);
    expect(await used()).toBe(0);
  });

  it("budget exhaustion returns the fallback reason and never calls the model", async () => {
    await env.DB.prepare("INSERT INTO ai_budget (day, bucket, used) VALUES (?1, 'chat', ?2)")
      .bind(aiDay(), AI_BUCKET_CAPS.chat)
      .run();
    const ai = mockAi([{ text: "x" }]);
    expect(await runAi(withAi(env, ai), base)).toEqual({ ok: false, reason: "budget" });
    expect(ai.calls).toHaveLength(0);
  });

  it("two parallel requests can't overspend a bucket", async () => {
    // Each reservation is about 2 neurons; leave room for exactly 3.
    const ai = mockAi([{ text: "x", inTok: 100, outTok: 10 }]);
    const e = withAi(env, ai);
    const probe = await spendNeurons(env, "market", 1);
    expect(probe).toBe(true);
    await env.DB.prepare("UPDATE ai_budget SET used = ?1 WHERE bucket = 'market'")
      .bind(AI_BUCKET_CAPS.market - 3)
      .run();
    const wins = (
      await Promise.all(Array.from({ length: 12 }, () => spendNeurons(e, "market", 1)))
    ).filter(Boolean);
    expect(wins).toHaveLength(3);
    expect(await used("market")).toBe(AI_BUCKET_CAPS.market);
  });

  it("stops every bucket at 90% of the day's allowance", async () => {
    await env.DB.prepare("INSERT INTO ai_budget (day, bucket, used) VALUES (?1, 'market', ?2)")
      .bind(aiDay(), AI_STOP_NEURONS - 1)
      .run();
    expect(await spendNeurons(env, "chat", 5)).toBe(false);
    expect(await spendNeurons(env, "chat", 1)).toBe(true);
    const s = await budgetStatus(env);
    expect(s.total).toBe(AI_STOP_NEURONS);
    expect(s.resting).toBe(true);
    expect(s.limit).toBe(AI_DAILY_NEURONS);
  });

  it("enforces the per-user daily cap (the 11th question)", async () => {
    const ai = mockAi([{ text: "x" }]);
    const e = withAi(env, ai);
    const user = { wallet: "W1", perDay: 10 };
    for (let i = 0; i < 10; i++) expect((await runAi(e, { ...base, user })).ok).toBe(true);
    expect(await runAi(e, { ...base, user })).toEqual({ ok: false, reason: "user_cap" });
    expect(ai.calls).toHaveLength(10);
    expect(await spendUserQuestion(env, "W2", 10)).toBe(1);
  });

  it("a failing model gives model_error and gives the reservation back", async () => {
    const ai = mockAi([{ error: "boom" }]);
    expect(await runAi(withAi(env, ai), base)).toEqual({ ok: false, reason: "model_error" });
    expect(await used()).toBe(0);
  });

  it("retries once on the fallback model when the model has been retired", async () => {
    const ai = mockAi((n) =>
      n === 0 ? { error: "410 Gone 5028 model deprecated" } : { text: "ok" },
    );
    const r = await runAi(withAi(env, ai), base);
    expect(r.ok ? r.model : null).toBe("@cf/google/gemma-4-26b-a4b-it");
    expect(ai.calls).toHaveLength(2);
  });

  it("an empty model reply is a model_error, and the AI_MODEL var picks the model", async () => {
    const ai = mockAi([{ text: "" }]);
    expect(await runAi(withAi(env, ai, { AI_MODEL: "@cf/test/model" }), base)).toEqual({
      ok: false,
      reason: "model_error",
    });
    expect(ai.calls[0]?.model).toBe("@cf/test/model");
  });

  it("passes tools to the model and returns its tool calls", async () => {
    const ai = mockAi([{ toolCalls: [{ name: "get_rules", arguments: { topic: "tickets" } }] }]);
    const r = await runAi(withAi(env, ai), {
      ...base,
      tools: [{ name: "get_rules", description: "d", parameters: { type: "object" } }],
    });
    expect(r.ok ? r.toolCalls : null).toEqual([
      { id: "c0_0", name: "get_rules", arguments: { topic: "tickets" } },
    ]);
    expect(ai.calls[0]?.input.tools).toHaveLength(1);
  });
});

describe("parseModelOutput", () => {
  it("reads the OpenAI shape and the legacy shape, with string or object arguments", () => {
    const a = parseModelOutput({
      choices: [
        {
          message: {
            content: "t",
            tool_calls: [{ id: "1", function: { name: "n", arguments: '{"a":1}' } }],
          },
        },
      ],
      usage: { prompt_tokens: 5, completion_tokens: 2 },
    });
    expect(a).toEqual({
      text: "t",
      toolCalls: [{ id: "1", name: "n", arguments: { a: 1 } }],
      inputTokens: 5,
      outputTokens: 2,
    });
    const b = parseModelOutput({ response: "r", tool_calls: [{ name: "n", arguments: { b: 2 } }] });
    expect(b?.toolCalls).toEqual([{ id: "call_0", name: "n", arguments: { b: 2 } }]);
    expect(parseModelOutput({ response: "" })).toBeNull();
    expect(parseModelOutput(null)).toBeNull();
  });
});

describe("cachedSummary", () => {
  it("makes once, then serves from D1 until the ttl ends", async () => {
    let made = 0;
    const make = async () => ({ brief: `v${++made}` });
    const a = await cachedSummary(env, "market:SOL", make, 600);
    const b = await cachedSummary(env, "market:SOL", make, 600);
    expect(a).toMatchObject({ value: { brief: "v1" }, cached: false });
    expect(b).toMatchObject({ value: { brief: "v1" }, cached: true, stale: false });
    expect(made).toBe(1);
  });

  it("shares one make() between concurrent callers", async () => {
    let made = 0;
    const make = async () => {
      made++;
      await new Promise((r) => setTimeout(r, 10));
      return { n: made };
    };
    const rs = await Promise.all([1, 2, 3, 4].map(() => cachedSummary(env, "k", make, 60)));
    expect(made).toBe(1);
    expect(rs.every((r) => (r?.value as { n: number } | undefined)?.n === 1)).toBe(true);
  });

  it("serves the expired value when make() fails, and stores nothing when there is none", async () => {
    await cachedSummary(env, "m", async () => ({ v: 1 }), 60);
    await env.DB.prepare("UPDATE ai_cache SET expires_at = 1 WHERE key = 'm'").run();
    const stale = await cachedSummary(env, "m", async () => null, 60);
    expect(stale).toMatchObject({ value: { v: 1 }, stale: true });
    expect(await cachedSummary(env, "none", async () => null, 60)).toBeNull();
    expect(
      await cachedSummary(
        env,
        "boom",
        async () => {
          throw new Error("x");
        },
        60,
      ),
    ).toBeNull();
    expect(
      (
        await env.DB.prepare(
          "SELECT COUNT(*) AS n FROM ai_cache WHERE key IN ('none','boom')",
        ).first<{ n: number }>()
      )?.n,
    ).toBe(0);
  });
});

describe("tool registry", () => {
  beforeEach(() => clearToolsForTests());
  const ctx = { env, wallet: "ME", now: 1_700_000_000 };

  it("validates arguments and strips a wallet the model made up", async () => {
    let seen: unknown;
    registerTool({
      name: "get_thing",
      description: "d",
      args: z.object({ window: z.enum(["7d", "30d"]).default("30d") }),
      run: async (c, a) => {
        seen = { wallet: c.wallet, a };
        return { available: true, source: "t", asOf: c.now, data: { ok: 1 } };
      },
    });
    const r = await executeTool(ctx, "get_thing", { window: "7d", wallet: "SOMEONE_ELSE" });
    expect(r.available).toBe(true);
    expect(seen).toEqual({ wallet: "ME", a: { window: "7d" } });
    const bad = await executeTool(ctx, "get_thing", { window: "forever" });
    expect(bad).toMatchObject({ available: false });
    expect(await executeTool(ctx, "nope", {})).toMatchObject({
      available: false,
      reason: "unknown_tool",
    });
  });

  it("refuses a tool that takes a wallet argument, and turns a crash into no-data", async () => {
    expect(() =>
      registerTool({
        name: "bad",
        description: "d",
        args: z.object({ wallet: z.string() }),
        run: async () => ({ available: false, source: "x", reason: "r" }),
      }),
    ).toThrow();
    registerTool({
      name: "crash",
      description: "d",
      args: z.object({}),
      run: async () => {
        throw new Error("db down");
      },
    });
    expect(await executeTool(ctx, "crash", {})).toEqual({
      available: false,
      source: "crash",
      reason: "tool_error",
    });
  });

  it("describes tools to the model as JSON Schema", () => {
    registerTool({
      name: "get_x",
      description: "desc",
      args: z.object({ n: z.number().int().max(20) }),
      run: async () => ({ available: false, source: "x", reason: "r" }),
    });
    const spec = toolSpecs()[0] as ReturnType<typeof toolSpecs>[number];
    expect(spec).toMatchObject({ name: "get_x", description: "desc" });
    expect(spec.parameters).toMatchObject({
      type: "object",
      properties: { n: { type: "integer" } },
    });
    expect(spec.parameters).not.toHaveProperty("$schema");
  });
});
