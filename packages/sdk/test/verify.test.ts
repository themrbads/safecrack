import {
  bestScore as sharedBest,
  resultMask as sharedMask,
  score as sharedScore,
  split,
} from "@safecrack/shared/legs";
import { describe, expect, it } from "vitest";
import {
  bestScore,
  computeResultMask,
  computeWinners,
  type ProofPrice,
  type RoundProof,
  scoreTicket,
  verifyProof,
} from "../src/verify.js";

const px = (price: number, publishTs = 1_000): ProofPrice => ({
  price: String(price),
  expo: -8,
  conf: "10",
  publishTs,
});

/** Five oracle legs on two feeds: SOL up, BTC up, SOL beats BTC, SOL moves 1%, BTC moves 1%. */
const legs = [
  { kind: 0, a: 0, b: 0, bps: 0 },
  { kind: 0, a: 1, b: 0, bps: 0 },
  { kind: 1, a: 0, b: 1, bps: 0 },
  { kind: 2, a: 0, b: 0, bps: 100 },
  { kind: 2, a: 1, b: 0, bps: 100 },
];
const start = [px(10_000_000_000), px(60_000_000_000_000)];
const end = [px(10_300_000_000, 1_900), px(59_900_000_000_000, 1_900)];

function proofFor(pickCounts: number[], extra: Partial<RoundProof> = {}): RoundProof {
  const mask = computeResultMask(legs, start, end);
  const w = computeWinners(pickCounts, mask, 25_000_000n, null);
  return {
    round: "R".repeat(32),
    pool: "P".repeat(32),
    roundId: "7",
    settleSignature: "sig",
    legs,
    start,
    end,
    resultMask: mask,
    pickCounts,
    pot: "25000000",
    valve: null,
    paidScore: w.paidScore,
    winners: w.winners,
    share: String(w.share),
    ...extra,
  };
}

const counts = (entries: Record<number, number>) =>
  Array.from({ length: 32 }, (_, i) => entries[i] ?? 0);

describe("leg math agrees with packages/shared", () => {
  it("result mask, scores, best score and split", () => {
    const sharedLegs = legs.map((l) => ({ ...l }));
    const toShared = (p: ProofPrice[]) =>
      p.map((x) => ({ price: BigInt(x.price), expo: x.expo, publishTs: BigInt(x.publishTs) }));
    expect(computeResultMask(legs, start, end)).toBe(
      sharedMask(sharedLegs, toShared(start), toShared(end)),
    );
    for (let mask = 0; mask < 32; mask += 3) {
      for (let picks = 0; picks < 32; picks++)
        expect(scoreTicket(picks, mask)).toBe(sharedScore(picks, mask));
      const c = counts({ 3: 2, 9: 1, 30: 4 });
      expect(bestScore(c, mask)).toEqual(sharedBest(c, mask));
    }
    expect(computeWinners(counts({ 5: 3 }), 5, 10n).share).toBe(split(10n, 3)[0]);
  });
});

describe("verifyProof", () => {
  it("passes a consistent proof with a winner", () => {
    const mask = computeResultMask(legs, start, end);
    const report = verifyProof(proofFor(counts({ [mask]: 2, 0: 1 })));
    expect(report.ok).toBe(true);
    expect(report.checks.every((c) => c.status === "ok")).toBe(true);
    expect(report.proof.winners).toBe(2);
  });

  it("passes a rollover (no winners)", () => {
    const mask = computeResultMask(legs, start, end);
    const report = verifyProof(proofFor(counts({ [(mask + 1) % 32]: 4 })));
    expect(report.ok).toBe(true);
    expect(report.proof.paidScore).toBe(255);
  });

  it("fails when the settled result mask was not what the prices give", () => {
    const p = proofFor(counts({ 1: 1 }));
    const report = verifyProof({ ...p, resultMask: p.resultMask ^ 1 });
    expect(report.ok).toBe(false);
    expect(report.checks.find((c) => c.name.startsWith("result mask"))?.status).toBe("failed");
  });

  it("fails when the winner count or share was inflated", () => {
    const mask = computeResultMask(legs, start, end);
    const p = proofFor(counts({ [mask]: 2 }));
    expect(verifyProof({ ...p, winners: 1 }).ok).toBe(false);
    expect(verifyProof({ ...p, share: "99999999" }).ok).toBe(false);
  });

  it("fails when a price was never recorded or ends before it starts", () => {
    const p = proofFor(counts({ 1: 1 }));
    const unrecorded = verifyProof({ ...p, end: [px(10_300_000_000, 0), p.end[1] as ProofPrice] });
    expect(unrecorded.ok).toBe(false);
    const backwards = verifyProof({ ...p, end: [px(10_300_000_000, 500), p.end[1] as ProofPrice] });
    expect(backwards.checks.find((c) => c.name.startsWith("end prices"))?.status).toBe("failed");
  });

  it("applies the safety valve like the program: best score when nobody was perfect", () => {
    const mask = computeResultMask(legs, start, end);
    const near = mask ^ 1; // four of five right
    const c = counts({ [near]: 3 });
    const withValve = { rounds: 3, roundsWithoutWin: 2 };
    const w = computeWinners(c, mask, 9n, withValve);
    expect(w).toEqual({ paidScore: 4, winners: 3, share: 3n });
    const p = proofFor(c, { valve: withValve, pot: "9", paidScore: 4, winners: 3, share: "3" });
    expect(verifyProof(p).ok).toBe(true);
    // valve not due yet: the same tickets roll over
    expect(computeWinners(c, mask, 9n, { rounds: 3, roundsWithoutWin: 0 }).winners).toBe(0);
  });

  it("skips the price recompute for manual vaults instead of guessing", () => {
    const manual = legs.map((l, i) => (i === 0 ? { ...l, kind: 3 } : l));
    const pc = counts({ 0: 1 });
    const w = computeWinners(pc, 0, 25_000_000n);
    const report = verifyProof(
      proofFor(pc, {
        legs: manual,
        start: [],
        end: [],
        resultMask: 0,
        winners: w.winners,
        paidScore: w.paidScore,
        share: String(w.share),
      }),
    );
    expect(report.checks.find((c) => c.name.startsWith("result mask"))?.status).toBe("skipped");
    expect(report.ok).toBe(true);
  });

  it("reports a bad exponent as a failed check, not a crash", () => {
    const p = proofFor(counts({ 1: 1 }));
    const report = verifyProof({ ...p, start: [{ ...px(1), expo: 9 }, px(1)] });
    expect(report.ok).toBe(false);
  });
});
