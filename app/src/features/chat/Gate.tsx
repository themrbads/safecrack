// What a chat screen shows when its flag is off, when the server has no chat, or when the
// player isn't signed in. Each state says what's wrong and what to do next.
import type { ReactNode } from "react";
import { EmptyState, LinkButton, Page, PageHeader, Skeleton, SkeletonGroup } from "../../components/ui";
import { type Flag, useFlag } from "../../lib/flags";
import { chatOrigin, useSession } from "./api";

export function Soon({ title, what }: { title: string; what: string }) {
  return (
    <Page width="narrow">
      <PageHeader title={title} />
      <EmptyState icon="Info" title="Not open yet" action={<LinkButton to="/">Back to the open vault</LinkButton>}>
        {what} is coming soon.
      </EmptyState>
    </Page>
  );
}

/** Flag off → "coming soon". No chat server → say so. `needSession` asks for sign-in. */
export function ChatGate({
  flag,
  title,
  what,
  needSession,
  children,
}: {
  flag: Flag;
  title: string;
  what: string;
  needSession?: boolean;
  children: (me: string | null) => ReactNode;
}) {
  const on = useFlag(flag);
  const session = useSession();
  if (!on) return <Soon title={title} what={what} />;
  if (chatOrigin === null)
    return (
      <Page width="narrow">
        <PageHeader title={title} />
        <EmptyState icon="Info" title="Chat isn't available here">
          Chat runs on the Safecrack server. This copy of the app doesn't use it.
        </EmptyState>
      </Page>
    );
  if (session.isPending)
    return (
      <Page width="narrow">
        <PageHeader title={title} />
        <SkeletonGroup>
          <Skeleton h={56} block />
          <Skeleton h={56} block />
        </SkeletonGroup>
      </Page>
    );
  const me = session.data ?? null;
  if (needSession && !me)
    return (
      <Page width="narrow">
        <PageHeader title={title} />
        <EmptyState icon="You" title="Sign in first" action={<LinkButton to="/you">Open You</LinkButton>}>
          Sign in to see your {what.toLowerCase()}. Open You and use Sign in.
        </EmptyState>
      </Page>
    );
  return <>{children(me)}</>;
}
