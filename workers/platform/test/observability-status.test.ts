// The pure health rules: thresholds, overall state, error-budget burn, quota levels and the
// order in which work is shed.
import { describe, expect, it } from "vitest";
import {
  ALERT_AT,
  effectiveLevel,
  levelFor,
  parseUsage,
  QUOTA_LIMITS,
  shedAt,
  usageQuery,
} from "../src/observability/quota";
import {
  burnRate,
  burnState,
  byAge,
  crankStatus,
  fromCode,
  indexerStatus,
  jobsStatus,
  oracleStatus,
  overall,
  queueStatus,
  rpcStatus,
  settlementStatus,
  stateCode,
  worst,
} from "../src/observability/status";

describe("component rules", () => {
  it("rpc: failed is down, slow is degraded, no reading is unknown", () => {
    expect(rpcStatus(null, true).status).toBe("down");
    expect(rpcStatus(3500, false).status).toBe("degraded");
    expect(rpcStatus(200, false).status).toBe("ok");
    expect(rpcStatus(null, false).status).toBe("unknown");
  });

  it("indexer lag: 90 s degrades, 300 s is down", () => {
    expect(indexerStatus(0).status).toBe("ok");
    expect(indexerStatus(89).status).toBe("ok");
    expect(indexerStatus(90).status).toBe("degraded");
    expect(indexerStatus(300).status).toBe("down");
    expect(indexerStatus(null).status).toBe("unknown");
  });

  it("oracle: stale after 2 minutes, down after 10, missing feed is down", () => {
    expect(oracleStatus(10).status).toBe("ok");
    expect(oracleStatus(120).status).toBe("degraded");
    expect(oracleStatus(600).status).toBe("down");
    expect(oracleStatus(null, true).status).toBe("down");
    expect(oracleStatus(120).detail).toMatch(/voided and refunded/);
  });

  it("crank, queue, jobs and settlement", () => {
    expect(crankStatus(60).status).toBe("ok");
    expect(crankStatus(200).status).toBe("degraded");
    expect(crankStatus(900).status).toBe("down");
    expect(queueStatus(0).status).toBe("ok");
    expect(queueStatus(2).status).toBe("degraded");
    expect(jobsStatus(1).status).toBe("degraded");
    expect(settlementStatus(0, null).status).toBe("ok");
    expect(settlementStatus(2, 200).status).toBe("degraded");
    expect(settlementStatus(2, 700).status).toBe("down");
  });

  it("byAge treats a missing reading as unknown, not ok", () => {
    expect(byAge(null, 1, 2)).toBe("unknown");
  });
});

describe("overall state", () => {
  const ok = (id: Parameters<typeof fromCode>[0]) => fromCode(id, 0);
  it("a critical component down makes everything down", () => {
    expect(overall([ok("cache"), fromCode("database", 2)])).toBe("down");
    expect(overall([fromCode("rpc", 2)])).toBe("down");
    expect(overall([fromCode("settlement", 2)])).toBe("down");
  });
  it("a non-critical component down is only degraded", () => {
    expect(overall([fromCode("oracle", 2), ok("database")])).toBe("degraded");
    expect(overall([fromCode("crank", 2)])).toBe("degraded");
  });
  it("unknown components do not count", () => {
    expect(overall([fromCode("crank", 3), ok("database")])).toBe("ok");
  });
  it("codes round trip", () => {
    expect(stateCode("down")).toBe(2);
    expect(worst(["ok", "degraded", "unknown"])).toBe("degraded");
    expect(fromCode("oracle", 1).detail).toBeTruthy();
    expect(fromCode("oracle", 0).detail).toBeUndefined();
  });
});

describe("error budget", () => {
  it("burn rate is the share of bad minutes over the 0.5% budget", () => {
    expect(burnRate(0, 100)).toBe(0);
    expect(burnRate(1, 200)).toBeCloseTo(1); // exactly 0.5%
    expect(burnRate(0, 0)).toBe(0);
  });
  it("fast burn needs both the 1 hour and the 5 minute window", () => {
    const quiet: [number, number] = [0, 100];
    expect(burnState({ m5: [5, 5], h1: [5, 60], m30: quiet, h6: quiet })).toBe("fast");
    // An old outage that is already over (5 minute window clean) does not alert.
    expect(burnState({ m5: [0, 5], h1: [5, 60], m30: quiet, h6: quiet })).toBe("ok");
  });
  it("slow burn is 6x over 6 hours and 30 minutes", () => {
    expect(burnState({ m5: [0, 5], h1: [0, 60], m30: [1, 30], h6: [12, 360] })).toBe("slow");
    expect(burnState({ m5: [0, 5], h1: [0, 60], m30: [0, 30], h6: [12, 360] })).toBe("ok");
  });
});

describe("quota levels and shedding order", () => {
  const at = (pct: number) => ({ requests: (QUOTA_LIMITS.requests * pct) / 100 });

  it("alerts at 70%, sheds in steps at 85, 90 and 95", () => {
    expect(levelFor(at(50))).toBe(0);
    expect(levelFor(at(ALERT_AT))).toBe(1);
    expect(levelFor(at(85))).toBe(2);
    expect(levelFor(at(90))).toBe(3);
    expect(levelFor(at(95))).toBe(4);
  });

  it("the busiest metric decides", () => {
    expect(levelFor({ requests: 10, d1_writes: QUOTA_LIMITS.d1_writes * 0.9 })).toBe(3);
  });

  it("sheds trending and leaderboards first, then presence, then polling", () => {
    expect(shedAt(0)).toEqual([]);
    expect(shedAt(1)).toEqual([]); // 70% only alerts
    expect(shedAt(2)).toEqual(["trending", "leaderboards"]);
    expect(shedAt(3)).toEqual(["trending", "leaderboards", "presence"]);
    expect(shedAt(4)).toEqual(["trending", "leaderboards", "presence", "polling"]);
  });

  it("a manual SHED_LEVEL can only raise the level", () => {
    expect(effectiveLevel({ SHED_LEVEL: "3" }, 0)).toBe(3);
    expect(effectiveLevel({ SHED_LEVEL: "1" }, 4)).toBe(4);
    expect(effectiveLevel({ SHED_LEVEL: "banana" }, 2)).toBe(2);
    expect(effectiveLevel({ SHED_LEVEL: "99" }, 0)).toBe(4);
  });

  it("reads usage out of the GraphQL answer and treats missing datasets as 0", () => {
    const json = {
      data: {
        viewer: {
          accounts: [
            {
              workers: [{ sum: { requests: 10 } }, { sum: { requests: 5 } }],
              d1: [{ sum: { rowsRead: 100, rowsWritten: 7 } }],
              queues: [{ sum: { billableOperations: 3 } }],
            },
          ],
        },
      },
    };
    expect(parseUsage(json)).toEqual({
      requests: 15,
      d1_reads: 100,
      d1_writes: 7,
      do_requests: 0,
      queue_ops: 3,
    });
    expect(parseUsage({})).toEqual({
      requests: 0,
      d1_reads: 0,
      d1_writes: 0,
      do_requests: 0,
      queue_ops: 0,
    });
    expect(usageQuery("acc", "2026-12-06").variables).toMatchObject({
      acc: "acc",
      d: "2026-12-06",
    });
  });
});
