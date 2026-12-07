// What a duel screen shows when the flag is off, the server has no duels, or you aren't signed in.
import type { ReactNode } from "react";
import { Link } from "react-router";
import { EmptyState, LinkButton, Page, PageHeader, SkeletonGroup, Skeleton } from "../../components/ui";
import { useFlag } from "../../lib/flags";
import { challengesBase, useAccount } from "./api";

export function Gate({
  title,
  needSession,
  children,
}: {
  title: string;
  needSession?: boolean;
  children: (me: string | null) => ReactNode;
}) {
  const on = useFlag("head_to_head");
  const account = useAccount();
  if (!on)
    return (
      <Page width="narrow">
        <PageHeader title={title} />
        <EmptyState level={2} icon="Live" title="Head to head is coming soon">
          Challenge a friend to the same vault and the better ticket takes both stakes.
        </EmptyState>
        <p>
          <Link to="/">Back to the open vault</Link>
        </p>
      </Page>
    );
  if (challengesBase() === null)
    return (
      <Page width="narrow">
        <PageHeader title={title} />
        <EmptyState level={2} icon="Alert" tone="error" title="Duels need the Safecrack server">
          This copy of the app doesn't use it.
        </EmptyState>
      </Page>
    );
  if (needSession && account.isPending)
    return (
      <Page width="narrow">
        <PageHeader title={title} />
        <SkeletonGroup label="Loading">
          <Skeleton h={96} block />
        </SkeletonGroup>
      </Page>
    );
  const me = account.data ?? null;
  if (needSession && !me)
    return (
      <Page width="narrow">
        <PageHeader title={title} />
        <EmptyState
          level={2}
          icon="You"
          title="Sign in to duel"
          action={
            <LinkButton to="/you" variant="primary">
              Open You
            </LinkButton>
          }
        >
          Duels are tied to your account, so use Sign in on the You page first.
        </EmptyState>
      </Page>
    );
  return <>{children(me)}</>;
}
