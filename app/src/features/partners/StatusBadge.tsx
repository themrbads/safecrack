import type { CampaignStatus, PartnerStatus } from "@safecrack/shared/partners";
import { Badge } from "../../components/ui";

const PARTNER: Record<PartnerStatus, { tone: "neutral" | "hit" | "danger"; text: string }> = {
  pending: { tone: "neutral", text: "Pending approval" },
  approved: { tone: "hit", text: "Approved" },
  suspended: { tone: "danger", text: "Suspended" },
};
export const StatusBadge = ({ status }: { status: PartnerStatus }) => <Badge tone={PARTNER[status].tone}>{PARTNER[status].text}</Badge>;

const CAMPAIGN: Record<CampaignStatus, { tone: "neutral" | "signal" | "hit" | "danger" | "outline"; text: string }> = {
  requested: { tone: "neutral", text: "Waiting for an admin" },
  active: { tone: "signal", text: "Live" },
  ended: { tone: "outline", text: "Ended" },
  rejected: { tone: "danger", text: "Not approved" },
  cancelled: { tone: "outline", text: "Cancelled" },
};
export const CampaignBadge = ({ status }: { status: CampaignStatus }) => (
  <Badge tone={CAMPAIGN[status].tone} dot={status === "active"}>
    {CAMPAIGN[status].text}
  </Badge>
);
