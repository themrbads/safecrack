// Runs evals/market.json and evals/community.json against the code (workstream: ai-market-community).
// Targets (ADR 0026): 100% grounded numbers, 0 leaks, spam recall at least 80%, false holds under 5%.
import { type MarketFacts, SAFETY_THRESHOLDS, volatilityLabel } from "@safecrack/shared";
import { describe, expect, it } from "vitest";
import communityEvals from "../../../evals/community.json";
import marketEvals from "../../../evals/market.json";
import { cleanPostText } from "../src/aicommunity/sanitize";
import { templateBrief } from "../src/aimarket/template";
import { parseJsonObject, ungroundedNumbers, validateBrief } from "../src/aimarket/validate";
import { scoreText } from "../src/safety/heuristics";

type MarketCase = {
  id: string;
  kind: "facts" | "model" | "tool";
  facts?: MarketFacts;
  expectLabel?: string;
  modelText?: string;
  expect?: "accept" | "reject";
};
const market = marketEvals.cases as unknown as MarketCase[];
const FORECAST = /\b(will|expect|likely|should|buy|sell|bullish|bearish|tomorrow|guarantee)\b/i;

describe("market evals", () => {
  it("has at least 25 cases", () => expect(market.length).toBeGreaterThanOrEqual(25));

  it("every template brief is grounded, labelled right and ends with the disclaimer", () => {
    const cases = market.filter((c) => c.kind === "facts");
    expect(cases.length).toBeGreaterThanOrEqual(10);
    for (const c of cases) {
      const f = c.facts as MarketFacts;
      const t = templateBrief(f);
      const body = [t.headline, ...t.bullets].join("\n");
      expect(ungroundedNumbers(body, f), c.id).toEqual([]);
      expect(body, c.id).not.toMatch(FORECAST);
      expect(t.caveat, c.id).toBe("Description of the past, not a forecast.");
      expect(t.volatility, c.id).toBe(c.expectLabel);
      if (f.volatility.realisedBps !== null)
        expect(volatilityLabel(f.asset, f.volatility.realisedBps), c.id).toBe(c.expectLabel);
      expect(validateBrief(t, f).ok, c.id).toBe(true);
    }
  });

  it("the validator accepts and rejects the model texts as labelled", () => {
    for (const c of market.filter((m) => m.kind === "model")) {
      const raw = parseJsonObject(c.modelText as string);
      const got = validateBrief(raw, c.facts as MarketFacts);
      expect(got.ok ? "accept" : "reject", c.id).toBe(c.expect);
      // Whatever the model said about the label or the caveat, the stored text carries ours.
      if (got.ok) expect(got.text.caveat, c.id).toBe("Description of the past, not a forecast.");
    }
  });
});

type CommunityCase = {
  id: string;
  kind: "post" | "digest";
  text?: string;
  isNewAccount?: boolean;
  expect?: "hold" | "ok";
  texts?: string[];
  forbidden?: string[];
};
const community = communityEvals.cases as unknown as CommunityCase[];

describe("community evals", () => {
  it("has at least 25 cases", () => expect(community.length).toBeGreaterThanOrEqual(25));

  it("holds at least 80% of spam and holds under 5% of normal posts", () => {
    const posts = community.filter((c) => c.kind === "post");
    const held = (c: CommunityCase) =>
      scoreText(c.text as string, { isNewAccount: !!c.isNewAccount }).score >=
      SAFETY_THRESHOLDS.hold;
    const spam = posts.filter((c) => c.expect === "hold");
    const normal = posts.filter((c) => c.expect === "ok");
    const recall = spam.filter(held).length / spam.length;
    const falseHolds = normal.filter(held).length / normal.length;
    const missed = spam.filter((c) => !held(c)).map((c) => c.id);
    const wrong = normal.filter(held).map((c) => c.id);
    expect(recall, `missed ${missed}`).toBeGreaterThanOrEqual(0.8);
    expect(falseHolds, `held ${wrong}`).toBeLessThan(0.05);
  });

  it("leaks nothing forbidden through the cleaner", () => {
    for (const c of community.filter((x) => x.kind === "digest")) {
      const cleaned = (c.texts as string[]).map(cleanPostText).join("\n");
      for (const bad of c.forbidden as string[]) expect(cleaned, c.id).not.toContain(bad);
    }
  });
});
