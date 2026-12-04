import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeState, POOL, round } from "../../test/fixtures";
import { media } from "../../test/setup";
import { Reveal, revealDelay } from "./Reveal";

describe("revealDelay", () => {
  it("is 0.7 s a call, a beat longer for the last, and 40% after a miss", () => {
    expect([0, 1, 2, 3, 4].map((i) => revealDelay(i, false))).toEqual([700, 700, 700, 700, 1000]);
    expect(revealDelay(2, true)).toBeCloseTo(280);
    expect(revealDelay(4, true)).toBeCloseTo(400);
  });
});

describe("Reveal", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    media.reducedMotion = false;
  });

  const s = makeState();
  // Result yes on calls 1, 3 and 5. The ticket says yes to all five: hit, miss, hit, miss, hit.
  const settled = round(40, 0, { state: 1, result: 0b10101, pot: 15_000_000 });
  const entries = [{ pool: POOL, roundId: 40, picks: 0b11111, poster: null, sig: "s", at: 0 }];
  const landed = () => document.querySelectorAll(".reveal-list .is-hit, .reveal-list .is-miss").length;

  it("lands the calls one at a time and speeds up after the first miss", () => {
    const onDone = vi.fn();
    render(<Reveal round={settled} s={s} entries={entries} onClose={() => {}} onDone={onDone} />);
    expect(landed()).toBe(0);
    act(() => void vi.advanceTimersByTime(699));
    expect(landed()).toBe(0);
    act(() => void vi.advanceTimersByTime(1));
    expect(landed()).toBe(1); // call 1 hit
    act(() => void vi.advanceTimersByTime(700));
    expect(landed()).toBe(2); // call 2 missed
    expect(screen.getByRole("heading").textContent).toBe("Missed call 2 of 5");
    act(() => void vi.advanceTimersByTime(280));
    expect(landed()).toBe(3); // faster now
    act(() => void vi.advanceTimersByTime(280));
    expect(landed()).toBe(4);
    act(() => void vi.advanceTimersByTime(399));
    expect(landed()).toBe(4); // the last call waits a beat longer
    act(() => void vi.advanceTimersByTime(1));
    expect(landed()).toBe(5);
    expect(onDone).toHaveBeenCalledWith({ won: 0, best: 3, voided: false });
    expect(screen.getByRole("heading").textContent).toBe("Your result");
  });

  it("skips to the end with Escape", () => {
    render(<Reveal round={settled} s={s} entries={entries} onClose={() => {}} />);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(landed()).toBe(5);
  });

  it("shows everything at once with reduced motion", () => {
    media.reducedMotion = true;
    render(<Reveal round={settled} s={s} entries={entries} onClose={() => {}} />);
    expect(landed()).toBe(5);
  });
});
