// /partners/admin: the approval queue for Safecrack admins. The Worker answers 404 to anyone who
// isn't on ADMIN_WALLETS, so for everyone else this reads "Not available". Applications, campaign
// requests (an admin builds the vault, then pastes its address) and announcements.
import { PARTNER_KIND_LABELS, type PartnerStatus } from "@safecrack/shared/partners";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  Input,
  Notice,
  Page,
  PageHeader,
  Sheet,
  Skeleton,
  SkeletonGroup,
  Stack,
  TabPanel,
  Section,
  Tabs,
  Textarea,
} from "../../components/ui";
import { useFlag } from "../../lib/flags";
import { useUi } from "../../state/ui";
import {
  adminAnnouncements,
  adminCampaigns,
  adminDecide,
  adminDecideAnnouncement,
  adminDecideCampaign,
  adminPartners,
  type AdminAnnouncementRow,
  type AdminCampaignRow,
  type AdminPartner,
  PartnerError,
} from "./api";
import { PartnerMark } from "./brand";
import { dayRange } from "./format";
import { LoadFailed, NotAvailable } from "./states";
import { StatusBadge } from "./StatusBadge";
import "./partners.css";

export function AdminRoute() {
  return useFlag("partners") ? <AdminPage /> : <NotAvailable />;
}

type Pending =
  | { kind: "partner"; row: AdminPartner; decision: "approve" | "reject" | "suspend" | "reinstate" }
  | { kind: "campaign"; row: AdminCampaignRow; decision: "activate" | "reject" }
  | { kind: "announcement"; row: AdminAnnouncementRow; decision: "approve" | "reject" };

const VERB = { approve: "Approve", reject: "Reject", suspend: "Suspend", reinstate: "Reinstate", activate: "Make it live" } as const;

export function AdminPage() {
  const [tab, setTab] = useState("partners");
  const [status, setStatus] = useState<PartnerStatus>("pending");
  const [pending, setPending] = useState<Pending | null>(null);
  const qc = useQueryClient();
  const partners = useQuery({ queryKey: ["partners", "admin", status], queryFn: () => adminPartners(status), retry: false });
  const campaigns = useQuery({ queryKey: ["partners", "admin", "campaigns"], queryFn: adminCampaigns, retry: false });
  const announcements = useQuery({ queryKey: ["partners", "admin", "announcements"], queryFn: adminAnnouncements, retry: false });
  if (partners.isError) return <LoadFailed error={partners.error} retry={() => void partners.refetch()} />;
  const done = () => void qc.invalidateQueries({ queryKey: ["partners", "admin"] });
  const items = [
    { id: "partners", label: "Applications", count: partners.data?.partners.length },
    { id: "campaigns", label: "Campaigns", count: campaigns.data?.campaigns.length },
    { id: "announcements", label: "Announcements", count: announcements.data?.announcements.length },
  ];
  return (
    <Page>
      <PageHeader
        back={{ to: "/partners", label: "Partners" }}
        title="Partner approvals"
        description="Every decision is logged. Up to 20 approvals a day."
      />
      <Stack gap={5}>
        <Tabs idBase="pt-admin" label="Approval queue" items={items} value={tab} onChange={setTab} />
        <TabPanel idBase="pt-admin" id="partners" value={tab}>
          <Section title="Applications">
            <Stack gap={4}>
              <Tabs
                idBase="pt-admin-status"
                label="Status"
                items={[
                  { id: "pending", label: "Pending" },
                  { id: "approved", label: "Approved" },
                  { id: "suspended", label: "Suspended" },
                ]}
                value={status}
                onChange={(s) => setStatus(s as PartnerStatus)}
              />
              <TabPanel idBase="pt-admin-status" id={status} value={status}>
                {partners.isPending ? (
                  <Loading />
                ) : partners.data.partners.length === 0 ? (
                  <EmptyState icon="Check" title={`No ${status} partners`}>
                    Nothing to do here.
                  </EmptyState>
                ) : (
                  partners.data.partners.map((p) => (
                    <Card key={p.slug} title={p.name} actions={<StatusBadge status={p.status} />}>
                      <Stack gap={3}>
                        <div className="pt-actions">
                          <PartnerMark slug={p.slug} name={p.name} hasLogo={p.hasLogo} size="sm" />
                          <span className="pt-fine">
                            {PARTNER_KIND_LABELS[p.kind]} · /p/{p.slug} · applied by{" "}
                            {p.applicant?.displayName ?? p.applicant?.handle ?? "a player"}
                          </span>
                        </div>
                        {p.tagline && <p className="pt-copy">{p.tagline}</p>}
                        {p.note && <p className="pt-fine">Why Safecrack: {p.note}</p>}
                        {p.links.length > 0 && <p className="pt-fine">{p.links.join(" · ")}</p>}
                        {p.accentWarning && <Badge tone="danger">Colour fails contrast</Badge>}
                        <div className="pt-actions">
                          {p.status === "pending" && (
                            <>
                              <Button
                                variant="primary"
                                size="sm"
                                onClick={() => setPending({ kind: "partner", row: p, decision: "approve" })}
                              >
                                Approve
                              </Button>
                              <Button size="sm" onClick={() => setPending({ kind: "partner", row: p, decision: "reject" })}>
                                Reject
                              </Button>
                            </>
                          )}
                          {p.status === "approved" && (
                            <Button variant="danger" size="sm" onClick={() => setPending({ kind: "partner", row: p, decision: "suspend" })}>
                              Suspend
                            </Button>
                          )}
                          {p.status === "suspended" && (
                            <Button size="sm" onClick={() => setPending({ kind: "partner", row: p, decision: "reinstate" })}>
                              Reinstate
                            </Button>
                          )}
                        </div>
                      </Stack>
                    </Card>
                  ))
                )}
              </TabPanel>
            </Stack>
          </Section>
        </TabPanel>
        <TabPanel idBase="pt-admin" id="campaigns" value={tab}>
          <Section title="Campaign requests">
            <Stack gap={4}>
              {campaigns.isPending ? (
                <Loading />
              ) : campaigns.isError ? (
                <ErrorState onRetry={() => void campaigns.refetch()} />
              ) : campaigns.data.campaigns.length === 0 ? (
                <EmptyState icon="Check" title="No campaign requests">
                  Requests show up here.
                </EmptyState>
              ) : (
                campaigns.data.campaigns.map((c) => (
                  <Card key={c.id} title={c.title} actions={<Badge>{c.name}</Badge>}>
                    <Stack gap={3}>
                      <p className="pt-fine">
                        {c.theme} · {dayRange(c.starts_at, c.ends_at)}
                      </p>
                      <p className="pt-copy">{c.funding_plan}</p>
                      <div className="pt-actions">
                        <Button variant="primary" size="sm" onClick={() => setPending({ kind: "campaign", row: c, decision: "activate" })}>
                          Make it live
                        </Button>
                        <Button size="sm" onClick={() => setPending({ kind: "campaign", row: c, decision: "reject" })}>
                          Reject
                        </Button>
                      </div>
                    </Stack>
                  </Card>
                ))
              )}
            </Stack>
          </Section>
        </TabPanel>
        <TabPanel idBase="pt-admin" id="announcements" value={tab}>
          <Section title="Announcements">
            <Stack gap={4}>
              {announcements.isPending ? (
                <Loading />
              ) : announcements.isError ? (
                <ErrorState onRetry={() => void announcements.refetch()} />
              ) : announcements.data.announcements.length === 0 ? (
                <EmptyState icon="Check" title="No announcements waiting">
                  Nothing reaches followers until you approve it.
                </EmptyState>
              ) : (
                announcements.data.announcements.map((a) => (
                  <Card key={a.id} title={a.title} actions={<Badge>{a.name}</Badge>}>
                    <Stack gap={3}>
                      <p className="pt-copy">{a.body}</p>
                      <div className="pt-actions">
                        <Button
                          variant="primary"
                          size="sm"
                          onClick={() => setPending({ kind: "announcement", row: a, decision: "approve" })}
                        >
                          Approve
                        </Button>
                        <Button size="sm" onClick={() => setPending({ kind: "announcement", row: a, decision: "reject" })}>
                          Reject
                        </Button>
                      </div>
                    </Stack>
                  </Card>
                ))
              )}
            </Stack>
          </Section>
        </TabPanel>
      </Stack>
      <DecisionSheet pending={pending} onClose={() => setPending(null)} onDone={done} />
    </Page>
  );
}

const Loading = () => (
  <SkeletonGroup>
    <Stack gap={3}>
      <Skeleton h={120} block />
      <Skeleton h={120} block />
    </Stack>
  </SkeletonGroup>
);

function DecisionSheet({ pending, onClose, onDone }: { pending: Pending | null; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState("");
  const [pool, setPool] = useState("");
  const run = useMutation({
    mutationFn: async () => {
      if (!pending) return;
      if (pending.kind === "partner") await adminDecide(pending.row.slug, pending.decision, note);
      else if (pending.kind === "campaign")
        await adminDecideCampaign(pending.row.id, pending.decision, { note, ...(pool ? { pool: pool.trim() } : {}) });
      else await adminDecideAnnouncement(pending.row.id, pending.decision, note);
    },
    onSuccess: () => {
      useUi.getState().say("Done. It is logged.");
      setNote("");
      setPool("");
      onDone();
      onClose();
    },
  });
  if (!pending) return null;
  const needsPool = pending.kind === "campaign" && pending.decision === "activate";
  const name = pending.kind === "partner" ? pending.row.name : (pending.row.name ?? "");
  const verb = (VERB as Record<string, string>)[pending.decision] ?? pending.decision;
  const risky = pending.decision === "reject" || pending.decision === "suspend";
  return (
    <Sheet
      open
      onClose={onClose}
      title={`${verb}: ${name}`}
      description={
        needsPool ? "Build the vault first with scripts/partner-vault.mjs, then paste its address." : "Add a note the partner can read."
      }
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant={risky ? "danger" : "primary"}
            loading={run.isPending}
            disabled={needsPool && !pool.trim()}
            onClick={() => run.mutate()}
          >
            {verb}
          </Button>
        </>
      }
    >
      <Stack gap={4}>
        {run.error && (
          <Notice tone="danger">{run.error instanceof PartnerError ? run.error.message : "Couldn't save the decision. Try again."}</Notice>
        )}
        {needsPool && (
          <Field label="Vault address" required>
            {(f) => <Input {...f} className="mono" value={pool} spellCheck={false} onChange={(e) => setPool(e.target.value)} />}
          </Field>
        )}
        <Field label="Note" optional>
          {(f) => <Textarea {...f} rows={3} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />}
        </Field>
      </Stack>
    </Sheet>
  );
}
