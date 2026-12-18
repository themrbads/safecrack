import { describe, expect, it } from "vitest";
import {
  AI_COUNTERS,
  ANALYTICS_EVENT_PROPS,
  allowedProps,
  DAILY_METRICS,
  FORBIDDEN_PROP,
  SLOW_METRICS,
} from "./analytics";

describe("analytics contract", () => {
  it("has no metric name twice", () => {
    const all = [...DAILY_METRICS, ...SLOW_METRICS];
    expect(new Set(all).size).toBe(all.length);
  });

  it("the assistant's counters are daily metrics", () => {
    for (const c of AI_COUNTERS) expect(DAILY_METRICS).toContain(c);
  });

  it("no new event may carry a property that names a player or holds their words", () => {
    for (const [event, keys] of Object.entries(ANALYTICS_EVENT_PROPS)) {
      for (const k of keys) expect(FORBIDDEN_PROP.test(k), `${event}.${k}`).toBe(false);
    }
  });

  it("allowedProps keeps listed scalars and nothing else", () => {
    expect(
      allowedProps("ai_answer_rated", {
        rating: "up",
        bucket: "rules",
        question: "q",
        nested: { a: 1 },
      }),
    ).toEqual({ rating: "up", bucket: "rules" });
    expect(allowedProps("tournament_joined", undefined)).toEqual({});
    expect(allowedProps("assistant_asked", { bucket: { a: 1 } })).toEqual({});
  });
});
