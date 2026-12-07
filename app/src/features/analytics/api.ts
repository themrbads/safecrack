// Admin analytics calls (workstream: analytics-data): the Worker's /api/v1/admin/analytics/*.
// Every answer is an aggregate. The Worker answers 404 to anyone who is not an admin, and
// while FEATURE_ANALYTICS is off, so a 404 here reads as "Not available".

import type {
  AnalyticsAiPanel,
  AnalyticsCrowdPanel,
  AnalyticsEngagementPanel,
  AnalyticsFunnelPanel,
  AnalyticsPlayersPanel,
  AnalyticsRetentionPanel,
} from "@safecrack/shared";
import { API } from "../../lib/api";
import { accountBase } from "../../lib/auth";

export const analyticsBase = accountBase(API);

export class NotAvailable extends Error {
  constructor() {
    super("Not available");
  }
}

export type Range = 7 | 30 | 90;
export const RANGES: readonly Range[] = [7, 30, 90];

async function get<T>(path: string): Promise<T> {
  if (!analyticsBase) throw new NotAvailable();
  const r = await fetch(`${analyticsBase}/admin/analytics/${path}`, { credentials: "include" });
  if (r.status === 404 || r.status === 401 || r.status === 403) throw new NotAvailable();
  if (!r.ok) throw new Error("load failed");
  return (await r.json()) as T;
}

export const getPlayers = (days: Range) => get<AnalyticsPlayersPanel>(`players?days=${days}`);
export const getRetention = () => get<AnalyticsRetentionPanel>("retention");
export const getFunnel = () => get<AnalyticsFunnelPanel>("funnel");
export const getCrowd = (days: Range) => get<AnalyticsCrowdPanel>(`crowd?days=${days}`);
export const getEngagement = (days: Range) => get<AnalyticsEngagementPanel>(`engagement?days=${days}`);
export const getAi = () => get<AnalyticsAiPanel>("ai");
