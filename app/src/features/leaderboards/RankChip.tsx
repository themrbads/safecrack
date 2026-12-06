// A small "#12 this week" chip other pages can import (profiles, the You tab, share cards).
// <RankChip rank={12} period="weekly" /> shows a rank you already have; <MyRankChip /> fetches
// the signed-in player's own and renders nothing when there is none (signed out, flag off).

import { useQuery } from "@tanstack/react-query";
import { useFlag } from "../../lib/flags";
import { fetchMyRank, type MetricId, PERIODS, type PeriodId } from "./api";
import "./leaderboards.css";

const periodWord = (p: PeriodId | string) => ({ daily: "today", weekly: "this week", monthly: "this month", all: "all time" })[p] ?? "";

export function RankChip({ rank, period, approx }: { rank: number | null; period: PeriodId | string; approx?: boolean }) {
  const text = rank == null ? (approx ? "Beyond top 200" : "Unranked") : `#${rank}`;
  const label = PERIODS.find((p) => p.id === period) ? ` ${periodWord(period)}` : "";
  return (
    <span className={`rank-chip${rank != null && rank <= 3 ? " rank-chip-top" : ""}`}>
      <span className="num">{text}</span>
      {label}
    </span>
  );
}

export function MyRankChip({
  period = "weekly",
  metric = "accuracy",
  scope = "global",
}: {
  period?: PeriodId;
  metric?: MetricId;
  scope?: string;
}) {
  const on = useFlag("leaderboards");
  const q = useQuery({
    queryKey: ["my-rank", scope, period, metric],
    queryFn: () => fetchMyRank(scope, period, metric),
    enabled: on,
    staleTime: 60_000,
    retry: false,
  });
  if (!on || !q.data || q.data.rank == null) return null;
  return <RankChip rank={q.data.rank} period={period} />;
}
