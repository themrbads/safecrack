// A community's daily digest (roadmap 7.4). Behind the `ai_community` flag; 404 (flag off, private
// or unknown community) shows nothing. The page reads a stored row; a model call never starts here.
import type { DigestView } from "@safecrack/shared";
import { useQuery } from "@tanstack/react-query";
import { Badge, Card, EmptyState, ErrorState, List, ListRow, Skeleton, SkeletonGroup, SkeletonText, Stack } from "../../components/ui";
import { AiApiError, retryUnlessAbsent } from "../../lib/ai-api";
import { useFlag } from "../../lib/flags";
import { ago, plural } from "../../lib/format";
import { communityDigest } from "./api";

export function DigestBody({ d }: { d: DigestView }) {
  return (
    <Stack gap={3}>
      <p>
        <strong>{d.headline}</strong>
      </p>
      {d.bullets.length > 0 && (
        <List label="Digest">
          {d.bullets.map((t) => (
            <ListRow key={t} title={t} />
          ))}
        </List>
      )}
      <p className="fine">
        Summarised from {plural(d.posts, "public post")}, updated {ago(d.updatedAt)}.
        {d.newMembers + d.events + d.announcements > 0 &&
          ` ${plural(d.newMembers, "new member")}, ${plural(d.events, "event")}, ${plural(d.announcements, "announcement")}.`}
      </p>
    </Stack>
  );
}

export function DigestCard({ slug }: { slug: string }) {
  const on = useFlag("ai_community");
  const q = useQuery({
    queryKey: ["ai-digest", slug],
    queryFn: () => communityDigest(slug),
    enabled: on,
    retry: retryUnlessAbsent,
    staleTime: 300_000,
  });
  if (!on) return null;
  if (q.error instanceof AiApiError && q.error.absent) return null;
  const d = q.data?.digest;
  return (
    <Card
      title="Today in this community"
      actions={d && <Badge tone={d.source === "ai" ? "ink" : "neutral"}>{d.source === "ai" ? "AI" : "Template"}</Badge>}
    >
      {q.isPending && (
        <SkeletonGroup label="Loading the digest">
          <Skeleton w="70%" h={20} />
          <SkeletonText lines={3} />
        </SkeletonGroup>
      )}
      {q.isError && <ErrorState title="Couldn't load the digest" onRetry={() => void q.refetch()} />}
      {q.isSuccess && !d && (
        <EmptyState compact title="Nothing to summarise yet">
          A digest appears once there are a few public posts.
        </EmptyState>
      )}
      {d && <DigestBody d={d} />}
    </Card>
  );
}
