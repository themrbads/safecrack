// /p/:slug: the public, co-branded page of an approved partner. Their brand is a theme layer
// (accent, logo, tagline); the Safecrack mark stays on the page and in the header. Text is plain,
// links go through Safecrack so clicks are counted and only listed links can be reached. Sponsored
// pot amounts come from chain events proven to be from the partner's own wallets.
import { PARTNER_KIND_LABELS, type PublicCampaign } from "@safecrack/shared/partners";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Brand } from "../../components/Brand";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  LinkButton,
  Notice,
  Page,
  PageHeader,
  Row,
  Section,
  Stack,
  Stat,
  StatGrid,
} from "../../components/ui";
import { useFlag } from "../../lib/flags";
import { explorer, short } from "../../lib/format";
import { follow, following, goHref, PartnerError, publicPartner, unfollow } from "./api";
import { BrandFrame, PartnerMark } from "./brand";
import { atomic, dayRange } from "./format";
import { LoadFailed, NotAvailable, PageLoading } from "./states";
import { CampaignBadge } from "./StatusBadge";
import { useParams } from "react-router";
import "./partners.css";

export function PublicRoute({ slug: given }: { slug?: string }) {
  const on = useFlag("partners");
  const params = useParams();
  const slug = (given ?? params.slug ?? "").toLowerCase();
  return on ? <PublicPage slug={slug} /> : <NotAvailable />;
}

export function PublicPage({ slug }: { slug: string }) {
  const q = useQuery({
    queryKey: ["partners", "public", slug],
    queryFn: () => publicPartner(slug),
    retry: false,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });
  if (q.isPending) return <PageLoading />;
  if (q.isError) {
    // Unapproved, suspended and unknown all read the same.
    if (q.error instanceof PartnerError && q.error.status === 404) return <NotAvailable />;
    return <LoadFailed error={q.error} retry={() => void q.refetch()} />;
  }
  const p = q.data.partner;
  return (
    <BrandFrame accent={p.accent}>
      <Page width="wide">
        <div className="pt-banner">
          <PartnerMark slug={p.slug} name={p.name} hasLogo={p.hasLogo} />
          <PageHeader title={p.name} description={p.tagline || PARTNER_KIND_LABELS[p.kind]} badge={<Badge tone="outline">Partner</Badge>} />
          <FollowButton slug={p.slug} />
        </div>
        <div className="pt-cols">
          <Stack gap={6}>
            {p.description && (
              <Section title="About">
                <p className="pt-copy">{p.description}</p>
              </Section>
            )}
            <Section
              title="Sponsored vaults"
              description="Vaults this partner added to. Perfect tickets split the pot, and the Safecrack rules are the same as every other vault."
            >
              {p.campaigns.length === 0 ? (
                <EmptyState icon="Info" title="No sponsored vaults right now">
                  When {p.name} runs one, it shows up here.
                </EmptyState>
              ) : (
                <Stack gap={4}>
                  {p.campaigns.map((c) => (
                    <CampaignCard key={c.id} c={c} partner={p.name} />
                  ))}
                </Stack>
              )}
            </Section>
          </Stack>
          <Stack gap={5}>
            <Card title="Links">
              {p.links.length === 0 ? (
                <p className="pt-fine">No links yet.</p>
              ) : (
                <div className="pt-linkrow">
                  {p.links.map((l, i) => (
                    <LinkButton key={l} href={goHref(p.slug, i)} target="_blank" rel="noopener noreferrer" size="sm">
                      {new URL(l).hostname.replace(/^www\./, "")}
                    </LinkButton>
                  ))}
                </div>
              )}
            </Card>
            <StatGrid>
              <Stat label="Followers" value={p.followers.toLocaleString()} />
            </StatGrid>
            <div className="pt-powered">
              <span>Powered by</span>
              <Brand />
            </div>
          </Stack>
        </div>
      </Page>
    </BrandFrame>
  );
}

function CampaignCard({ c, partner }: { c: PublicCampaign; partner: string }) {
  return (
    <Card title={c.title} actions={<CampaignBadge status={c.status} />}>
      <Stack gap={3}>
        <p className="pt-fine">
          Sponsored by {partner} · {dayRange(c.startsAt, c.endsAt)}
        </p>
        <StatGrid>
          <Stat label="Added to the pot" value={atomic(c.funded)} hint="play-USDC, from the partner's wallet" />
        </StatGrid>
        {c.announcement && (
          <Notice tone="info" title={c.announcement.title}>
            {c.announcement.body}
          </Notice>
        )}
        {c.pool && (
          <Row>
            {c.status === "active" && (
              <LinkButton variant="primary" to={`/modes/${c.pool}`}>
                Play this vault
              </LinkButton>
            )}
            <a className="pt-fine" href={explorer(c.pool)} target="_blank" rel="noreferrer">
              Vault {short(c.pool)} on the explorer
            </a>
          </Row>
        )}
      </Stack>
    </Card>
  );
}

/** Follow a partner to get its approved announcements. Only followers are ever notified. */
function FollowButton({ slug }: { slug: string }) {
  const qc = useQueryClient();
  const key = ["partners", "following", slug];
  const state = useQuery({ queryKey: key, queryFn: () => following(slug), retry: false });
  const toggle = useMutation({
    mutationFn: () => (state.data?.following ? unfollow(slug) : follow(slug)),
    onSuccess: (r) => qc.setQueryData(key, r),
  });
  const signIn = toggle.error instanceof PartnerError && toggle.error.status === 401;
  const on = !!state.data?.following;
  return (
    <div className="ui-row">
      <Button variant={on ? "secondary" : "primary"} loading={toggle.isPending} onClick={() => toggle.mutate()}>
        {on ? "Following" : "Follow for announcements"}
      </Button>
      {signIn && <span className="pt-fine">Sign in on the You tab to follow.</span>}
    </div>
  );
}
