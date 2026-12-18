// The screens every partner route can end up on besides its content.
import type { ReactNode } from "react";
import { Link } from "react-router";
import { ErrorState, Page, PageHeader, Section, Skeleton, SkeletonGroup, Stack } from "../../components/ui";
import { LinkButton } from "../../components/ui";
import { PartnerError } from "./api";

/** A short message under the page title. EmptyState is an h3, which would skip a level under the h1. */
export function Message({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <Section title={title}>
      <Stack gap={4}>
        <p className="pt-copy">{children}</p>
        {action}
      </Stack>
    </Section>
  );
}

/** Flag off, unapproved, suspended, not on the team, not an admin: all read the same. */
export function NotAvailable() {
  return (
    <Page width="narrow">
      <PageHeader title="Not available" />
      <Message title="Not available" action={<LinkButton to="/">Back to the open vault</LinkButton>}>
        This page isn't open to you right now.
      </Message>
    </Page>
  );
}

export function SignInNeeded() {
  return (
    <Page width="narrow">
      <PageHeader title="Partners" />
      <Message title="Sign in first" action={<LinkButton to="/you">Open the You tab</LinkButton>}>
        Partner pages belong to a signed-in wallet. Sign in on the You tab, then come back.
      </Message>
    </Page>
  );
}

export function PageLoading() {
  return (
    <Page>
      <SkeletonGroup label="Loading">
        <Stack gap={5}>
          <Skeleton h={120} block />
          <Skeleton h={44} block />
          <Skeleton h={220} block />
        </Stack>
      </SkeletonGroup>
    </Page>
  );
}

/** What a failed load looks like: 401 asks for sign-in, 403/404 reads "Not available", the rest retries. */
export function LoadFailed({ error, retry }: { error: unknown; retry: () => void }) {
  const status = error instanceof PartnerError ? error.status : 0;
  if (status === 401) return <SignInNeeded />;
  if (status === 403 || status === 404) return <NotAvailable />;
  return (
    <Page width="narrow">
      <ErrorState onRetry={retry} />
      <p className="pt-fine">
        <Link to="/">Back to the open vault</Link>
      </p>
    </Page>
  );
}
