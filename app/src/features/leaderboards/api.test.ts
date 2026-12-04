import { afterEach, describe, expect, it, vi } from "vitest";
import { appealFlag, fetchBoard, fetchMyRank, scoreText, updatedAgo } from "./api";

const BASE = "https://w.test/api/v1";

afterEach(() => vi.restoreAllMocks());

describe("leaderboard helpers", () => {
  it("says how long ago a board was updated", () => {
    const now = 1_000_000 * 1000;
    expect(updatedAgo(1_000_000 - 20, now)).toBe("just now");
    expect(updatedAgo(1_000_000 - 60, now)).toBe("1 minute ago");
    expect(updatedAgo(1_000_000 - 125, now)).toBe("2 minutes ago");
    expect(updatedAgo(1_000_000 - 3 * 3600, now)).toBe("3 hours ago");
    expect(updatedAgo(1_000_000 - 3 * 86_400, now)).toBe("3 days ago");
  });

  it("shows plain accuracy, points for improvement and counts otherwise", () => {
    expect(scoreText("accuracy", { score: 0.71, accuracy: 0.8 })).toBe("80%");
    expect(scoreText("improved", { score: 0.123, accuracy: 0.5 })).toBe("+12 pts");
    expect(scoreText("perfect", { score: 3, accuracy: 0.5 })).toBe("3");
  });

  it("asks the Worker for a board and surfaces its error message", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ items: [] }));
    await fetchBoard("community:abc", "weekly", "accuracy", BASE);
    expect(String(fetch.mock.calls[0]?.[0])).toBe(`${BASE}/leaderboards/community%3Aabc/weekly?metric=accuracy&limit=100`);
    fetch.mockResolvedValueOnce(Response.json({ error: { code: "bad_request", message: "Unknown period" } }, { status: 400 }));
    await expect(fetchBoard("global", "yearly", "accuracy", BASE)).rejects.toThrow("Unknown period");
  });

  it("treats a signed-out player as no rank, not an error", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ error: { message: "Sign in first" } }, { status: 401 }));
    await expect(fetchMyRank("global", "weekly", "accuracy", BASE)).resolves.toBeNull();
    await expect(fetchMyRank("global", "weekly", "accuracy", null)).resolves.toBeNull();
  });

  it("sends an appeal note and surfaces a refusal", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ ok: true }));
    await appealFlag(7, "same phone", BASE);
    expect(String(fetch.mock.calls[0]?.[0])).toBe(`${BASE}/leaderboards/flags/7/appeal`);
    expect(String(fetch.mock.calls[0]?.[1]?.body)).toBe('{"note":"same phone"}');
    fetch.mockResolvedValueOnce(Response.json({ error: { message: "Too many appeals today" } }, { status: 429 }));
    await expect(appealFlag(7, "again", BASE)).rejects.toThrow("Too many appeals today");
  });
});
