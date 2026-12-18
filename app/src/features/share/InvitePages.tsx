import "./share.css";
import { normalizeReferralCode } from "@safecrack/shared/share";
import { useEffect, useState } from "react";
import { Navigate, useParams } from "react-router";
import { Vault } from "../../components/Vault";
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  Input,
  LinkButton,
  List,
  ListRow,
  Notice,
  Page,
  PageHeader,
  Section,
  Skeleton,
  SkeletonGroup,
  Stack,
  Stat,
  StatGrid,
} from "../../components/ui";
import { useFlag } from "../../lib/flags";
import { referralsApi, rememberCode } from "./referral";
import { useShare } from "./useShare";

/** /r/:code: keep the code, say what Safecrack is, send them to the vault. */
export function InviteLanding() {
  const on = useFlag("referrals");
  const raw = useParams().code ?? "";
  const [campaign, setCampaign] = useState<string | null>(null);
  const code = on ? normalizeReferralCode(raw) : null;
  useEffect(() => {
    if (!code) return;
    rememberCode(code);
    referralsApi<{ valid: boolean; campaign: { name: string; live: boolean } | null }>(`/referrals/code/${code}`)
      .then((r) => setCampaign(r.valid && r.campaign ? r.campaign.name : null))
      .catch(() => setCampaign(null));
  }, [code]);
  // Flag off, or a code that can't be one of ours: the normal app.
  if (!code) return <Navigate to="/" replace />;
  return (
    <Page width="narrow">
      <Stack gap={5}>
        <div className="invite-vault">
          <Vault />
        </div>
        <PageHeader
          title="You're invited to Safecrack"
          description="Five yes-or-no calls on SOL and BTC every 15 minutes. Get all five right and you split the pot."
        />
        {campaign && <Notice>Part of {campaign}.</Notice>}
        <Notice>Devnet play money: your wallet gets 50.00 play-USDC free. Sign in on the You tab so your friend gets credit.</Notice>
        <div className="ui-row">
          <LinkButton variant="primary" to="/">
            Make your calls
          </LinkButton>
          <LinkButton to="/you">Sign in</LinkButton>
        </div>
      </Stack>
    </Page>
  );
}

interface Stats {
  code: string;
  counts: { pending: number; qualified: number; rejected: number };
  campaigns: { id: string; name: string; code: string; pending: number; qualified: number; live: boolean }[];
}

/** /me/invites: my link and code, how my invites are doing, and the rules. */
export function InvitesPage() {
  const on = useFlag("referrals");
  const share = useShare();
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState<{ signedOut: boolean } | null>(null);
  const [tries, setTries] = useState(0);
  const [copied, setCopied] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `tries` re-runs the load for Try again
  useEffect(() => {
    if (!on) return;
    setError(null);
    referralsApi<Stats>("/referrals/me")
      .then(setStats)
      .catch((e: { status?: number }) => setError({ signedOut: e.status === 401 }));
  }, [on, tries]);
  if (!on) return <Navigate to="/" replace />;
  const link = stats ? `${location.origin}${import.meta.env.BASE_URL}play/r/${stats.code}` : null;
  const copy = () => {
    if (!link) return;
    void navigator.clipboard
      ?.writeText(link)
      .then(() => setCopied(true))
      .catch(() => undefined);
  };
  return (
    <Page width="narrow">
      <Stack gap={5}>
        <PageHeader
          back={{ to: "/you", label: "You" }}
          title="Invite friends"
          description="When a friend you invite plays their first ticket, you get 50 XP. Play money only: invites never pay out play-USDC."
        />
        {error?.signedOut && (
          <EmptyState
            icon="You"
            title="Sign in to get your invite link"
            action={
              <LinkButton variant="primary" to="/you">
                Go to You
              </LinkButton>
            }
          >
            Sign in on the You tab to get your invite link.
          </EmptyState>
        )}
        {error && !error.signedOut && <ErrorState title="Couldn't load your invites" onRetry={() => setTries((n) => n + 1)} />}
        {!stats && !error && (
          <SkeletonGroup label="Loading your invites">
            <Skeleton h={44} block />
            <Skeleton h={88} block />
          </SkeletonGroup>
        )}
        {stats && link && (
          <>
            <Card tone="raised" title="Your link">
              <Stack gap={3}>
                <Field
                  label="Your invite link"
                  hint={
                    <>
                      Code <span className="mono">{stats.code}</span>
                    </>
                  }
                >
                  {(p) => <Input {...p} readOnly className="mono" value={link} onFocus={(e) => e.currentTarget.select()} />}
                </Field>
                <div className="ui-row">
                  {share.enabled ? (
                    <Button variant="primary" onClick={() => share.open({ kind: "invite", code: stats.code })}>
                      Share your link
                    </Button>
                  ) : (
                    <Button variant="primary" onClick={copy}>
                      {copied ? "Link copied" : "Copy your link"}
                    </Button>
                  )}
                </div>
              </Stack>
            </Card>
            <StatGrid>
              <Stat label="Played" value={stats.counts.qualified} tone="hit" />
              <Stat label="Signed up" value={stats.counts.pending} />
              <Stat label="Didn't count" value={stats.counts.rejected} />
            </StatGrid>
            {stats.campaigns.length > 0 && (
              <Section title="Campaigns">
                <List label="Campaigns">
                  {stats.campaigns.map((c) => (
                    <ListRow
                      key={c.id}
                      title={c.name}
                      meta={<span className="mono">{c.code}</span>}
                      trailing={`${c.qualified} played${c.live ? "" : " · ended"}`}
                    />
                  ))}
                </List>
              </Section>
            )}
            <Section title="How invites count">
              <ul className="invite-rules">
                <li>Your friend opens your link, then signs in. The first link they opened is the one that counts.</li>
                <li>It counts once their first ticket is on chain.</li>
                <li>Your own wallets, wallets linked to yours, people already playing and people on your network don't count.</li>
                <li>Up to 20 new invites a day. Each friend who counts earns you 50 XP, up to 20 friends in all. Never play-USDC.</li>
              </ul>
            </Section>
          </>
        )}
      </Stack>
    </Page>
  );
}

/** For the You tab: a link to /me/invites when referrals are on. */
export function InvitesEntry() {
  const on = useFlag("referrals");
  if (!on) return null;
  return (
    <p>
      <LinkButton to="/me/invites">Invite friends</LinkButton>
    </p>
  );
}
