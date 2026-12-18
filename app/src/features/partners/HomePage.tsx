// /partners: the partner pages you are on the team of, and the way to apply for one.
import { PARTNER_KIND_LABELS } from "@safecrack/shared/partners";
import { useQuery } from "@tanstack/react-query";
import { LinkButton, List, ListRow, Page, PageHeader, Skeleton, SkeletonGroup, Stack } from "../../components/ui";
import { useFlag } from "../../lib/flags";
import { mine } from "./api";
import { PartnerMark } from "./brand";
import { LoadFailed, Message, NotAvailable } from "./states";
import { StatusBadge } from "./StatusBadge";
import "./partners.css";

export function HomeRoute() {
  return useFlag("partners") ? <HomePage /> : <NotAvailable />;
}

export function HomePage() {
  const q = useQuery({ queryKey: ["partners", "mine"], queryFn: mine, retry: false });
  if (q.isError) return <LoadFailed error={q.error} retry={() => void q.refetch()} />;
  const list = q.data?.partners ?? [];
  return (
    <Page width="narrow">
      <PageHeader
        title="Partners"
        description="Sponsor a vault with your own brand and pot, run a campaign, and see how it did."
        actions={
          <LinkButton variant="primary" to="/partners/apply">
            Become a partner
          </LinkButton>
        }
      />
      {q.isPending ? (
        <SkeletonGroup>
          <Stack gap={3}>
            <Skeleton h={56} block />
            <Skeleton h={56} block />
          </Stack>
        </SkeletonGroup>
      ) : list.length === 0 ? (
        <Message
          title="No partner pages yet"
          action={
            <LinkButton variant="primary" to="/partners/apply">
              Apply to become a partner
            </LinkButton>
          }
        >
          When you apply, or join a team, the page shows up here.
        </Message>
      ) : (
        <List label="Your partner pages">
          {list.map((p) => (
            <ListRow
              key={p.slug}
              to={`/partners/${p.slug}`}
              leading={<PartnerMark slug={p.slug} name={p.name} hasLogo={p.hasLogo} size="md" />}
              title={p.name}
              meta={`${PARTNER_KIND_LABELS[p.kind]} · ${p.role === "owner" ? "Owner" : "Editor"}`}
              trailing={<StatusBadge status={p.status} />}
            />
          ))}
        </List>
      )}
    </Page>
  );
}
