import type { MarketBriefResponse } from "@safecrack/shared";
import { aiReq } from "../../lib/ai-api";

export const marketBrief = () => aiReq<MarketBriefResponse>("GET", "/market/brief");
