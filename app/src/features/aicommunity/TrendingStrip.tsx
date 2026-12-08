// Today's trending terms on the board (roadmap 7.4). The terms are counted, not written by a model;
// only the top three may carry a model-written label and one-line blurb.
import { useQuery } from "@tanstack/react-query";
import { Badge, List, ListRow, Row, Section, Skeleton, SkeletonGroup } from "../../components/ui";
import { retryUnlessAbsent } from "../../lib/ai-api";
import { useFlag } from "../../lib/flags";
import { trendingTopics } from "./api";

export function TrendingStrip() {
  const on = useFlag("ai_community");
  const q = useQuery({ queryKey: ["ai-trending"], queryFn: trendingTopics, enabled: on, retry: retryUnlessAbsent, staleTime: 300_000 });
  if (!on) return null;
  if (q.isError) return null; // off (404) or failed: the board works without the strip
  const topics = q.data?.topics ?? [];
  if (q.isSuccess && topics.length === 0) return null;
  const described = topics.filter((t) => t.label || t.blurb);
  return (
    <Section title="Trending today" level={2}>
      {q.isPending ? (
        <SkeletonGroup label="Loading trending terms">
          <Skeleton w="60%" h={28} />
        </SkeletonGroup>
      ) : (
        <>
          <Row gap={2}>
            {topics.map((t) => (
              <Badge key={t.term} tone="outline">
                {t.term} · {t.posts}
              </Badge>
            ))}
          </Row>
          {described.length > 0 && (
            <List label="What people are talking about">
              {described.map((t) => (
                <ListRow key={t.term} title={t.label ?? t.term} meta={t.blurb} />
              ))}
            </List>
          )}
        </>
      )}
    </Section>
  );
}
