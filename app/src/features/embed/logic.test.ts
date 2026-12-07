import { describe, expect, it } from "vitest";
import { clock, IDLE_MS, liveState, MAX_BACKOFF_MS, money, nextDelay, onAccent, POLL_MS, rough, serverNow } from "./logic";

describe("clock", () => {
  it("counts down as m:ss and h:mm:ss, never below zero", () => {
    expect(clock(0)).toBe("0:00");
    expect(clock(9)).toBe("0:09");
    expect(clock(754)).toBe("12:34");
    expect(clock(3661)).toBe("1:01:01");
    expect(clock(-5)).toBe("0:00");
    expect(clock(59.9)).toBe("0:59");
  });
  it("rough spans", () => {
    expect(rough(90_000)).toBe("1d 1h");
    expect(rough(4_000)).toBe("1h 6m");
    expect(rough(20)).toBe("1m");
  });
});

describe("server time", () => {
  it("uses the server's clock, not the visitor's", () => {
    // The visitor's clock is 5 minutes slow: the server said 1000 s when the visitor's clock read 700 s.
    const skew = 1000 * 1000 - 700 * 1000;
    expect(serverNow(skew, 760 * 1000)).toBe(1060);
  });
  it("locks on the clock even when the data still says open", () => {
    expect(liveState("open", 100, 99)).toBe("open");
    expect(liveState("open", 100, 100)).toBe("locked");
    expect(liveState("settled", 100, 5)).toBe("settled");
    expect(liveState("void", 100, 500)).toBe("void");
  });
});

describe("poll schedule", () => {
  it("asks every 10 s, backs off on failure, honours Retry-After, caps at a minute", () => {
    expect(nextDelay(0)).toBe(POLL_MS);
    expect(nextDelay(1)).toBe(20_000);
    expect(nextDelay(2)).toBe(40_000);
    expect(nextDelay(9)).toBe(MAX_BACKOFF_MS);
    expect(nextDelay(1, 30)).toBe(30_000);
    expect(nextDelay(1, 3)).toBe(POLL_MS);
    expect(nextDelay(1, 9999)).toBe(MAX_BACKOFF_MS);
    expect(IDLE_MS).toBe(600_000);
  });
});

describe("accent contrast", () => {
  it("picks readable text", () => {
    expect(onAccent("#000000")).toBe("#ffffff");
    expect(onAccent("#ffffff")).toBe("#000000");
    expect(onAccent("#e0b04a")).toBe("#000000");
    expect(onAccent("#1d3557")).toBe("#ffffff");
  });
  it("formats money per language", () => {
    expect(money(1240, "en")).toBe("1,240.00");
    expect(money(5, "fr").replace(/\s/g, " ")).toBe("5,00");
  });
});
