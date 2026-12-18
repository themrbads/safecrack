// "Ask the board": search discussions by meaning (roadmap 7.4, F7.4.07). One model call at most per
// search, 20 searches a day each; when the meaning search is resting the Worker answers by keyword.
import { ASK_SEARCH_PER_DAY, type AskSearchResponse } from "@safecrack/shared";
import { useMutation } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  Field,
  Input,
  Notice,
  Row,
  Section,
  Skeleton,
  SkeletonGroup,
  Stack,
} from "../../components/ui";
import { AiApiError } from "../../lib/ai-api";
import { useFlag } from "../../lib/flags";
import { PostCard } from "../discussions/PostCard";
import { useAccount } from "../discussions/useAccount";
import { askSearch } from "./api";

export function AskSearch() {
  const on = useFlag("ai_community");
  const { account } = useAccount();
  const [q, setQ] = useState("");
  const m = useMutation<AskSearchResponse, Error, string>({ mutationFn: askSearch });
  if (!on) return null;
  const err = m.error instanceof AiApiError ? m.error : null;
  if (err?.absent) return null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (q.trim().length >= 2 && !m.isPending) m.mutate(q.trim());
  };
  const r = m.data;
  return (
    <Section
      title="Ask the board"
      description={`Finds posts by meaning, not only by words. ${ASK_SEARCH_PER_DAY} searches a day.`}
      level={2}
    >
      <form onSubmit={submit}>
        <Stack gap={3}>
          <Field label="Your question" hint="For example: what do people think about the BTC calls?">
            {(p) => <Input {...p} type="search" value={q} minLength={2} maxLength={200} onChange={(e) => setQ(e.target.value)} />}
          </Field>
          <Row>
            <Button type="submit" loading={m.isPending} disabled={q.trim().length < 2}>
              Ask
            </Button>
            {r && <Badge tone="outline">{r.mode === "semantic" ? "meaning search" : "keyword search"}</Badge>}
            {r && <span className="fine">{r.remaining} left today</span>}
          </Row>
        </Stack>
      </form>

      {m.isPending && (
        <SkeletonGroup label="Searching">
          <Skeleton h={96} block />
          <Skeleton h={96} block />
        </SkeletonGroup>
      )}
      {err?.status === 429 && (
        <Notice tone="info">
          You've used today's {ASK_SEARCH_PER_DAY} searches. The search box above still finds posts by words, and this one resets tomorrow.
        </Notice>
      )}
      {err?.status === 401 && <Notice tone="info">Sign in on the You tab to ask the board.</Notice>}
      {m.isError && err?.status !== 429 && err?.status !== 401 && (
        <ErrorState title="Couldn't search just now" onRetry={() => m.mutate(q.trim())} />
      )}
      {r && r.items.length === 0 && (
        <EmptyState compact title="No posts match that">
          Try other words, or ask it another way.
        </EmptyState>
      )}
      {r?.items.map((p) => (
        <PostCard key={p.id} post={p} signedIn={!!account} />
      ))}
    </Section>
  );
}
