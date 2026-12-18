// /partners/:slug: the partner's own dashboard. Campaigns, analytics (counts only), announcements,
// reward config, and settings (brand, logo, team, API access). Status shown plainly: pending,
// suspended. The Worker checks team membership on every call; a non-member sees "Not available".
import { PARTNER_KIND_LABELS } from "@safecrack/shared/partners";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useParams } from "react-router";
import { LinkButton, Notice, Page, PageHeader, Select, Field, Stack, TabPanel, Tabs } from "../../components/ui";
import { useFlag } from "../../lib/flags";
import { dashboard } from "./api";
import { AnalyticsTab } from "./AnalyticsTab";
import { AnnouncementsTab } from "./AnnouncementsTab";
import { BrandFrame, PartnerMark } from "./brand";
import { CampaignsTab } from "./CampaignsTab";
import { RewardsTab } from "./RewardsTab";
import { SettingsTab } from "./SettingsTab";
import { LoadFailed, NotAvailable, PageLoading } from "./states";
import { StatusBadge } from "./StatusBadge";
import "./partners.css";

export function DashboardRoute() {
  return useFlag("partners") ? <DashboardPage /> : <NotAvailable />;
}

const TABS = [
  { id: "campaigns", label: "Campaigns" },
  { id: "analytics", label: "Analytics" },
  { id: "announcements", label: "Announcements" },
  { id: "rewards", label: "Rewards" },
  { id: "settings", label: "Settings" },
];

export function DashboardPage() {
  const slug = (useParams().slug ?? "").toLowerCase();
  const [tab, setTab] = useState("campaigns");
  const [picked, setPicked] = useState("");
  const q = useQuery({ queryKey: ["partners", "dash", slug], queryFn: () => dashboard(slug), retry: false });
  if (q.isPending) return <PageLoading />;
  if (q.isError) return <LoadFailed error={q.error} retry={() => void q.refetch()} />;
  const d = q.data;
  const p = d.partner;
  const refresh = () => void q.refetch();
  const live = d.campaigns.find((c) => c.status === "active");
  const campaign = d.campaigns.find((c) => c.id === picked) ?? live ?? d.campaigns[0] ?? null;
  const needsCampaign = tab === "analytics" || tab === "rewards";

  return (
    <BrandFrame accent={p.accent}>
      <Page width="wide">
        <div className="pt-banner">
          <PartnerMark slug={p.slug} name={p.name} hasLogo={p.hasLogo} />
          <PageHeader
            back={{ to: "/partners", label: "Partners" }}
            title={p.name}
            badge={<StatusBadge status={p.status} />}
            description={p.tagline || PARTNER_KIND_LABELS[p.kind]}
            actions={p.status === "approved" ? <LinkButton to={`/p/${p.slug}`}>View public page</LinkButton> : undefined}
          />
        </div>
        <Stack gap={5}>
          {p.status === "pending" && (
            <Notice tone="info" title="Waiting for approval.">
              An admin reads every application. Nothing is public yet, and campaigns open once you are approved. You can still edit your
              brand.
            </Notice>
          )}
          {p.status === "suspended" && (
            <Notice tone="danger" title="This partner is suspended.">
              Your public page and API keys are off. Contact the Safecrack team to find out why.
            </Notice>
          )}
          {p.accentWarning && (
            <Notice tone="signal" title="Your brand colour can't be used.">
              {p.accentWarning} Safecrack shows its own colour on your pages until you pick another.
            </Notice>
          )}
          <Tabs idBase="pt-tabs" label="Partner dashboard" items={TABS} value={tab} onChange={setTab} />
          {needsCampaign && d.campaigns.length > 1 && (
            <Field label="Campaign">
              {(f) => (
                <Select {...f} value={campaign?.id ?? ""} onChange={(e) => setPicked(e.target.value)}>
                  {d.campaigns.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
          <TabPanel idBase="pt-tabs" id="campaigns" value={tab}>
            <CampaignsTab
              d={d}
              onChanged={refresh}
              onOpenAnalytics={(id) => {
                setPicked(id);
                setTab("analytics");
              }}
            />
          </TabPanel>
          <TabPanel idBase="pt-tabs" id="analytics" value={tab}>
            <AnalyticsTab slug={slug} campaign={campaign} />
          </TabPanel>
          <TabPanel idBase="pt-tabs" id="announcements" value={tab}>
            <AnnouncementsTab d={d} onChanged={refresh} />
          </TabPanel>
          <TabPanel idBase="pt-tabs" id="rewards" value={tab}>
            <RewardsTab slug={slug} campaign={campaign} onChanged={refresh} />
          </TabPanel>
          <TabPanel idBase="pt-tabs" id="settings" value={tab}>
            <SettingsTab d={d} onChanged={refresh} />
          </TabPanel>
        </Stack>
      </Page>
    </BrandFrame>
  );
}
