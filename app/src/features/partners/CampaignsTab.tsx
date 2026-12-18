// Dashboard: campaigns. A campaign is a request for a sponsored vault; an admin makes the vault.
// The money rule: the partner's own wallet funds the pot on chain. The Worker never holds or moves
// partner money, so this screen only explains and shows the proof (Analytics tab).
import { MODE_INFO, type ModeId } from "@safecrack/shared/modes";
import { PARTNER_LIMITS } from "@safecrack/shared/partners";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Button, Card, EmptyState, Field, Input, Notice, Row, Section, Select, Sheet, Stack, Textarea } from "../../components/ui";
import { short } from "../../lib/format";
import { explorer } from "../../lib/format";
import { useUi } from "../../state/ui";
import { cancelCampaign, type CampaignView, type Dashboard, PartnerError, requestCampaign } from "./api";
import { dayRange } from "./format";
import { CampaignBadge } from "./StatusBadge";

/** The vault styles a sponsor can pick: vault-modes' existing themes and call sets, no new rules. */
const THEMES: ModeId[] = ["sponsored", "themed", "sol_only", "btc_only", "multi_asset", "beginner", "high_difficulty", "limited_time"];
const DAY = 86_400;
const dateInput = (unix: number) => new Date(unix * 1000).toISOString().slice(0, 10);

export function CampaignsTab({
  d,
  onChanged,
  onOpenAnalytics,
}: {
  d: Dashboard;
  onChanged: () => void;
  onOpenAnalytics: (id: string) => void;
}) {
  const [asking, setAsking] = useState(false);
  const [cancelling, setCancelling] = useState<CampaignView | null>(null);
  const p = d.partner;
  const open = d.campaigns.filter((c) => c.status === "requested" || c.status === "active").length;
  const canAsk = p.status === "approved" && open < d.limits.openCampaigns;
  return (
    <Section
      title="Campaigns"
      description="Ask for a sponsored vault with your brand on it. An admin builds it, then your wallet adds to its pot."
      actions={
        <Button variant="primary" disabled={!canAsk} onClick={() => setAsking(true)}>
          Request a sponsored vault
        </Button>
      }
    >
      <Stack gap={4}>
        {p.status === "approved" && open >= d.limits.openCampaigns && (
          <Notice tone="info">
            You have {d.limits.openCampaigns} campaigns open, which is the most at once. End or cancel one to ask for another.
          </Notice>
        )}
        {d.campaigns.length === 0 ? (
          <EmptyState icon="Info" title="No campaigns yet">
            {p.status === "approved" ? "Request your first sponsored vault to get started." : "Campaigns open once you are approved."}
          </EmptyState>
        ) : (
          d.campaigns.map((c) => (
            <Card key={c.id} title={c.title} actions={<CampaignBadge status={c.status} />}>
              <Stack gap={3}>
                <p className="pt-fine">
                  {MODE_INFO[c.theme as ModeId]?.title ?? c.theme} · {dayRange(c.startsAt, c.endsAt)}
                </p>
                <p className="pt-copy">{c.fundingPlan}</p>
                {c.adminNote && (
                  <Notice tone="info" title="From the admin.">
                    {c.adminNote}
                  </Notice>
                )}
                {c.status === "active" && c.pool && (
                  <Notice tone="signal" title="Your vault is live.">
                    Add to its pot from your team's wallet. Safecrack never holds or moves your money.{" "}
                    <a href={explorer(c.pool)} target="_blank" rel="noreferrer">
                      Vault {short(c.pool)}
                    </a>
                  </Notice>
                )}
                <Row>
                  {(c.status === "active" || c.status === "ended") && (
                    <Button size="sm" onClick={() => onOpenAnalytics(c.id)}>
                      See how it did
                    </Button>
                  )}
                  {c.status === "requested" && (
                    <Button size="sm" variant="quiet" onClick={() => setCancelling(c)}>
                      Cancel request
                    </Button>
                  )}
                </Row>
              </Stack>
            </Card>
          ))
        )}
      </Stack>
      <RequestSheet slug={p.slug} open={asking} onClose={() => setAsking(false)} onDone={onChanged} />
      <CancelSheet slug={p.slug} campaign={cancelling} onClose={() => setCancelling(null)} onDone={onChanged} />
    </Section>
  );
}

function RequestSheet({ slug, open, onClose, onDone }: { slug: string; open: boolean; onClose: () => void; onDone: () => void }) {
  const [title, setTitle] = useState("");
  const [theme, setTheme] = useState<ModeId>("sponsored");
  const [start, setStart] = useState(() => dateInput(Date.now() / 1000 + 2 * DAY));
  const [days, setDays] = useState("7");
  const [plan, setPlan] = useState("");
  const send = useMutation({
    mutationFn: () =>
      requestCampaign(slug, {
        title,
        theme,
        startsAt: Math.floor(Date.parse(`${start}T00:00:00Z`) / 1000),
        days: Number(days),
        fundingPlan: plan,
      }),
    onSuccess: () => {
      useUi.getState().say("Request sent. An admin will look at it.");
      setTitle("");
      setPlan("");
      onDone();
      onClose();
    },
  });
  const days_ = Number(days);
  const ready =
    title.trim().length >= 3 &&
    plan.trim().length >= 3 &&
    !!start &&
    days_ >= PARTNER_LIMITS.campaignDaysMin &&
    days_ <= PARTNER_LIMITS.campaignDaysMax;
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Request a sponsored vault"
      description="Play-USDC on devnet only. You add to the pot yourself, from your own wallet, once the vault is live."
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={send.isPending} disabled={!ready} onClick={() => send.mutate()}>
            Send request
          </Button>
        </>
      }
    >
      <Stack gap={4}>
        {send.error && (
          <Notice tone="danger">{send.error instanceof PartnerError ? send.error.message : "Couldn't send the request. Try again."}</Notice>
        )}
        <Field label="Campaign name" required>
          {(f) => <Input {...f} value={title} maxLength={60} onChange={(e) => setTitle(e.target.value)} />}
        </Field>
        <Field label="Vault style" hint={MODE_INFO[theme].blurb}>
          {(f) => (
            <Select {...f} value={theme} onChange={(e) => setTheme(e.target.value as ModeId)}>
              {THEMES.map((t) => (
                <option key={t} value={t}>
                  {MODE_INFO[t].title}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Row>
          <Field label="Starts">{(f) => <Input {...f} type="date" value={start} onChange={(e) => setStart(e.target.value)} />}</Field>
          <Field label="Days" hint={`${PARTNER_LIMITS.campaignDaysMin} to ${PARTNER_LIMITS.campaignDaysMax}`}>
            {(f) => (
              <Input
                {...f}
                type="number"
                inputMode="numeric"
                min={PARTNER_LIMITS.campaignDaysMin}
                max={PARTNER_LIMITS.campaignDaysMax}
                value={days}
                onChange={(e) => setDays(e.target.value)}
              />
            )}
          </Field>
        </Row>
        <Field label="How you will fund the pot" required hint="How much play-USDC, and when. Admins read this.">
          {(f) => <Textarea {...f} rows={3} maxLength={300} value={plan} onChange={(e) => setPlan(e.target.value)} />}
        </Field>
      </Stack>
    </Sheet>
  );
}

function CancelSheet({
  slug,
  campaign,
  onClose,
  onDone,
}: {
  slug: string;
  campaign: CampaignView | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const cancel = useMutation({
    mutationFn: () => cancelCampaign(slug, campaign?.id ?? ""),
    onSuccess: () => {
      useUi.getState().say("Request cancelled.");
      onDone();
      onClose();
    },
  });
  return (
    <Sheet
      open={!!campaign}
      onClose={onClose}
      title={`Cancel "${campaign?.title ?? ""}"?`}
      description="The admin won't build this vault. You can ask again later."
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Keep it
          </Button>
          <Button variant="danger" loading={cancel.isPending} onClick={() => cancel.mutate()}>
            Cancel request
          </Button>
        </>
      }
    >
      {cancel.error && <Notice tone="danger">Couldn't cancel. Try again.</Notice>}
    </Sheet>
  );
}
