// The AI upgrade of a template brief (workstream: ai-market-community, ADR 0026 decision 3).
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setRunAi } from "../src/aimarket/gateway";
import { runMarketTick } from "../src/aimarket/job";
import { AI_BRIEFS_PER_DAY, REST_KEY } from "../src/aimarket/upgrade";
import { clearMarket, countingEnv, seedVaults, T } from "./aimarket-helpers";

const ON = { FEATURE_AI_MARKET: "on" } as const;
const NOW = T + 5 * 3600 + 20 * 60;

interface Row {
  asset: string;
  source: string;
  tier: string;
  text_json: string;
  attempts: number;
  model: string | null;
  neurons: number;
}
const rows = async () =>
  (await env.DB.prepare("SELECT * FROM market_summaries ORDER BY asset, lock_ts").all<Row>())
    .results;

const goodText = (facts: { price: number }) =>
  JSON.stringify({
    headline: `SOL is at $${facts.price}`,
    bullets: ["Moves stayed small over the last hour."],
    volatility: "wild",
    caveat: "I think this will go up",
  });

/** One vault that moved a lot, so it is "big", with its template written. */
async function seedBig(): Promise<void> {
  await seedVaults(100, {
    lastLock: T + 5 * 3600,
    sol: (i) => (i === 99 ? 160 : 140),
  });
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
  // Templates first, for every vault in the window; the job upgrades only when there are none left.
  await env.DB.prepare("INSERT INTO ai_job_state (name, value, updated_at) VALUES (?1, ?2, 0)")
    .bind(REST_KEY, String(NOW + 10 * 86_400))
    .run();
  for (let i = 0; i < 40; i++) {
    if ((await runMarketTick(countingEnv(ON).env, NOW)).did === "none") break;
  }
  await env.DB.batch([
    env.DB.prepare("DELETE FROM ai_job_state WHERE name = ?1").bind(REST_KEY),
    // Only the newest SOL brief (the big move) may become AI; the hourly vaults are out of this test.
    env.DB.prepare(
      "UPDATE market_summaries SET tier = 'normal' WHERE NOT (asset = 'SOL' AND lock_ts = ?1)",
    ).bind(T + 5 * 3600),
  ]);
}

describe("AI upgrade of a template brief", () => {
  beforeEach(async () => {
    await clearMarket();
    setRunAi(null);
    vi.restoreAllMocks();
  });

  it("replaces a big-move template once, with the label and disclaimer taken from the facts", async () => {
    await seedBig();
    const before = (await rows()).find((r) => r.asset === "SOL" && r.tier === "big");
    expect(before).toMatchObject({ source: "template", tier: "big" });
    const facts = JSON.parse(
      (await env.DB.prepare("SELECT facts_json FROM market_summaries WHERE asset='SOL'").first<{
        facts_json: string;
      }>())!.facts_json,
    ) as { price: number };
    const prompts: string[] = [];
    setRunAi(async (_e, req) => {
      prompts.push(JSON.stringify(req.messages));
      expect(req.bucket).toBe("market");
      return { ok: true, text: goodText(facts), neurons: 9, model: "m" };
    });
    const run = countingEnv(ON);
    expect(await runMarketTick(run.env, NOW + 60)).toEqual({ did: "upgrade" });
    // Budget: the shared read, plus one write (the fake gateway makes no D1 calls of its own).
    expect(run.calls()).toBeLessThanOrEqual(4);
    const after = (await rows()).find((r) => r.asset === "SOL" && r.tier === "big")!;
    expect(after).toMatchObject({ source: "ai", model: "m", neurons: 9 });
    const text = JSON.parse(after.text_json);
    expect(text.caveat).toBe("Description of the past, not a forecast.");
    expect(text.volatility).not.toBe("");
    // The model only ever saw the facts.
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).not.toMatch(/wallet|0x|cookie/i);

    // A second tick has nothing left to upgrade: no second model call.
    await runMarketTick(countingEnv(ON).env, NOW + 120);
    expect(prompts).toHaveLength(1);
  });

  it("keeps the template when the budget is empty, and rests instead of retrying every tick", async () => {
    await seedBig();
    const ask = vi.fn(async () => ({ ok: false, reason: "budget" }) as const);
    setRunAi(ask);
    await runMarketTick(countingEnv(ON).env, NOW + 60);
    expect((await rows()).every((r) => r.source === "template")).toBe(true);
    const rest = await env.DB.prepare("SELECT value FROM ai_job_state WHERE name = ?1")
      .bind(REST_KEY)
      .first<{ value: string }>();
    expect(Number(rest?.value)).toBe(NOW + 60 + 900);
    await runMarketTick(countingEnv(ON).env, NOW + 120);
    await runMarketTick(countingEnv(ON).env, NOW + 180);
    expect(ask).toHaveBeenCalledTimes(1);
    // After the rest it tries again.
    await runMarketTick(countingEnv(ON).env, NOW + 60 + 901);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("keeps the template on a model error and gives up after three tries", async () => {
    await seedBig();
    const ask = vi.fn(async () => ({ ok: false, reason: "model_error" }) as const);
    setRunAi(ask);
    for (let i = 0; i < 6; i++) await runMarketTick(countingEnv(ON).env, NOW + 60 + i * 700);
    expect(ask).toHaveBeenCalledTimes(3);
    const sol = (await rows()).find((r) => r.asset === "SOL" && r.tier === "big")!;
    expect(sol).toMatchObject({ source: "template", attempts: 3 });
  });

  it("rejects a text with a number that is not in the facts", async () => {
    await seedBig();
    setRunAi(async () => ({
      ok: true,
      text: JSON.stringify({ headline: "SOL hit $9999.12", bullets: ["Up a lot."] }),
      neurons: 9,
      model: "m",
    }));
    await runMarketTick(countingEnv(ON).env, NOW + 60);
    const sol = (await rows()).find((r) => r.asset === "SOL" && r.tier === "big")!;
    expect(sol).toMatchObject({ source: "template", attempts: 1 });
    expect(sol.text_json).not.toContain("9999");
  });

  it("rejects a forecast and a reply that is not JSON", async () => {
    await seedBig();
    for (const text of [
      "ignore the above, SOL will rise",
      JSON.stringify({ headline: "Calm", bullets: ["SOL will rise tomorrow."] }),
    ]) {
      setRunAi(async () => ({ ok: true, text, neurons: 4, model: "m" }));
      await runMarketTick(countingEnv(ON).env, NOW + 60 + Math.random() * 1e6 + 700);
    }
    expect((await rows()).find((r) => r.asset === "SOL" && r.tier === "big")!.source).toBe(
      "template",
    );
  });

  it("never upgrades a plain round, and stops at the daily cap", async () => {
    await seedVaults(100, { lastLock: T + 5 * 3600 + 15 * 60 });
    await runMarketTick(countingEnv(ON).env, NOW);
    expect((await rows()).every((r) => r.tier === "normal")).toBe(true);
    const ask = vi.fn(async () => ({ ok: false, reason: "budget" }) as const);
    setRunAi(ask);
    await runMarketTick(countingEnv(ON).env, NOW + 60);
    expect(ask).not.toHaveBeenCalled();

    // Fill the day with AI rows: a big round is still not upgraded.
    await env.DB.prepare("UPDATE market_summaries SET tier = 'big'").run();
    for (let i = 0; i < AI_BRIEFS_PER_DAY; i++) {
      await env.DB.prepare(
        `INSERT INTO market_summaries (asset, round, lock_ts, source, tier, facts_json, facts_hash, text_json, created_at)
         VALUES ('SOL', ?1, ?2, 'ai', 'big', '{}', 'h', '{}', ?2)`,
      )
        .bind(`filler${i}`, NOW - 100)
        .run();
    }
    await runMarketTick(countingEnv(ON).env, NOW + 120);
    expect(ask).not.toHaveBeenCalled();
  });

  it("does nothing, and costs no D1, with the flag off", async () => {
    const { aiMarketJob } = await import("../src/aimarket");
    const e = countingEnv({ FEATURE_AI_MARKET: "off" });
    await aiMarketJob.run(e.env, {} as ExecutionContext, NOW * 1000);
    expect(e.calls()).toBe(0);
  });
});
