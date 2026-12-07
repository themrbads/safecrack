import { describe, expect, it } from "vitest";
import { isGrounded, numbersIn, TRACE } from "./trace";

describe("the recorded trace", () => {
  it("has an answer whose numbers all came from the tool", () => {
    expect(isGrounded(TRACE.answer, TRACE.toolResult)).toBe(true);
    expect(isGrounded(TRACE.fallback, TRACE.toolResult)).toBe(true);
  });
  it("has a wrong answer the validator rejects", () => {
    expect(isGrounded(TRACE.badAnswer, TRACE.toolResult)).toBe(false);
  });
  it("reads digits only", () => {
    expect(numbersIn("3 of 5 and 40.00, all five")).toEqual(["3", "5", "40.00"]);
    expect(numbersIn("no numbers")).toEqual([]);
  });
  it("holds nothing that could name a real player", () => {
    const text = JSON.stringify(TRACE);
    expect(text).toContain("fixture-player");
    expect(text).not.toMatch(/[1-9A-HJ-NP-Za-km-z]{32,}/);
  });
});
