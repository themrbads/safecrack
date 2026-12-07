// /challenges/c/:id: one challenge. Rules as a plain list, the sides with their scores and best
// players (profile cards, never a wallet), the countdown, and join or camp pick. When it ends the
// same page is the final result.
import type { ChallengePerson, ChallengeSideView, ChallengeView } from "@safecrack/shared/community-challenges";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useParams } from "react-router";
import {
  Avatar,
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Grid,
  List,
  ListRow,
  Notice,
  Page,
  PageHeader,
  Section,
  Select,
  Skeleton,
  SkeletonGroup,
  Stack,
  Stat,
  StatGrid,
} from "../../components/ui";
import { plural } from "../../lib/format";
import { useFlag } from "../../lib/flags";
import { CommunityError } from "../communities/api";
import { Placeholder } from "../placeholders/Placeholder";
import { answer, day, detail, join, KIND_LABEL, timeLeft } from "./api";

const score = (v: ChallengeView, s: ChallengeSideView): string => {
  if (v.kind === "new_members") return s.score === null ? "–" : `${Math.round(s.score)} new`;
  return s.scorePct === null ? "Not ranked" : `${s.scorePct}%`;
};

function Person({ p, i }: { p: ChallengePerson; i: number }) {
  const name = p.hidden ? "Hidden player" : p.name;
  return (
    <ListRow
      to={!p.hidden && p.href ? p.href : undefined}
      leading={<Avatar name={name} size="sm" decorative />}
      title={`${i + 1}. ${name}`}
      meta={plural(p.rounds, "vault")}
      trailing={`${p.pct}%`}
    />
  );
}

function Side({ v, s }: { v: ChallengeView; s: ChallengeSideView }) {
  const won = v.status === "final" && v.winner === s.side;
  return (
    <Card
      titleLevel={2}
      title={
        <>
          {s.label || "Players"} {won && <Badge tone="hit">Won</Badge>}
        </>
      }
      tone={won ? "raised" : "flat"}
    >
      <Stack gap={4}>
        <StatGrid>
          <Stat
            label="Score"
            value={score(v, s)}
            hint={s.rank ? `Place ${s.rank}` : s.ranked ? undefined : `Needs ${5} players with ${v.minRounds} vaults`}
          />
          <Stat label="Players" value={s.joined.toLocaleString()} hint={`${s.qualifying} counted`} />
        </StatGrid>
        {s.invite !== "accepted" ? (
          <Notice tone="info">
            {s.invite === "invited"
              ? "Waiting for this community to accept."
              : s.invite === "declined"
                ? "This community said no."
                : "The invitation ran out."}
          </Notice>
        ) : s.top.length === 0 ? (
          <p className="fine">Best players show up once they have played {plural(v.minRounds, "vault")}.</p>
        ) : (
          <List label={`Best players, ${s.label}`}>
            {s.top.map((p, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the list is ranked, the position is the identity
              <Person key={`${p.handle ?? p.name}${i}`} p={p} i={i} />
            ))}
          </List>
        )}
      </Stack>
    </Card>
  );
}

function Join({ v }: { v: ChallengeView }) {
  const qc = useQueryClient();
  const [camp, setCamp] = useState<"SOL" | "BTC">("SOL");
  const [error, setError] = useState("");
  const m = useMutation({
    mutationFn: () => join(v.id, v.kind === "camp" ? { camp } : {}),
    onSuccess: () => {
      setError("");
      void qc.invalidateQueries({ queryKey: ["cc"] });
    },
    onError: (e) => setError(e instanceof CommunityError ? e.message : "Couldn't join. Try again."),
  });
  return (
    <Card title="Join this challenge" tone="sunken">
      <Stack gap={3}>
        {v.kind === "camp" ? (
          <>
            <p className="fine">Pick your camp once. You can't switch later.</p>
            <Select aria-label="Camp" value={camp} onChange={(e) => setCamp(e.target.value as "SOL" | "BTC")}>
              <option value="SOL">SOL camp</option>
              <option value="BTC">BTC camp</option>
            </Select>
          </>
        ) : (
          <p className="fine">Your next vaults count. Play as usual.</p>
        )}
        <Button variant="primary" loading={m.isPending} onClick={() => m.mutate()}>
          Join challenge
        </Button>
        {error && <Notice tone="danger">{error}</Notice>}
      </Stack>
    </Card>
  );
}

function Manage({ v }: { v: ChallengeView }) {
  const qc = useQueryClient();
  const [error, setError] = useState("");
  const m = useMutation({
    mutationFn: (verb: "accept" | "decline" | "cancel") => answer(v.id, verb),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["cc"] }),
    onError: () => setError("That didn't go through. Try again."),
  });
  const waiting = v.status === "invited";
  const ours = v.sides.some((s) => s.invite === "invited");
  return (
    <Stack gap={2}>
      {waiting && ours && (
        <Row2>
          <Button variant="quiet" disabled={m.isPending} onClick={() => m.mutate("decline")}>
            Decline
          </Button>
          <Button variant="primary" loading={m.isPending} onClick={() => m.mutate("accept")}>
            Accept
          </Button>
        </Row2>
      )}
      {(v.status === "live" || waiting) && !ours && (
        <Button variant="danger" size="sm" disabled={m.isPending} onClick={() => m.mutate("cancel")}>
          Call off
        </Button>
      )}
      {error && <Notice tone="danger">{error}</Notice>}
    </Stack>
  );
}
const Row2 = ({ children }: { children: React.ReactNode }) => (
  <Grid min={140} gap={2}>
    {children}
  </Grid>
);

export function ChallengePage() {
  const on = useFlag("community_challenges");
  const id = useParams().id ?? "";
  const q = useQuery({
    queryKey: ["cc", "one", id],
    queryFn: () => detail(id),
    enabled: on && !!id,
    refetchInterval: 30_000,
    retry: (n, e) => !(e instanceof CommunityError && e.status === 404) && n < 2,
  });
  if (!on) return <Placeholder title="Challenge" what="Community challenges" />;
  const v = q.data;
  const gone = q.error instanceof CommunityError && q.error.status === 404;
  return (
    <Page width="wide">
      <PageHeader
        title={v?.title ?? "Challenge"}
        description={v ? `${KIND_LABEL[v.kind]} · hosted by ${v.host.name}` : undefined}
        back={{ to: "/challenges/c", label: "Challenges" }}
        badge={
          v ? (
            <Badge tone={v.status === "live" ? "signal" : v.status === "final" ? "ink" : "outline"} dot={v.status === "live"}>
              {v.status === "live"
                ? timeLeft(v.endsAt)
                : v.status === "final"
                  ? "Final"
                  : v.status === "invited"
                    ? "Invited"
                    : "Called off"}
            </Badge>
          ) : undefined
        }
      />
      {q.isPending ? (
        <SkeletonGroup label="Loading the challenge">
          <Stack gap={4}>
            <Skeleton h={120} block />
            <Skeleton h={240} block />
          </Stack>
        </SkeletonGroup>
      ) : gone ? (
        <EmptyState title="Not available">This challenge doesn't exist, or you can't see it.</EmptyState>
      ) : q.isError || !v ? (
        <ErrorState title="Couldn't load this challenge" onRetry={() => void q.refetch()} />
      ) : (
        <Stack gap={6}>
          {v.status === "final" && (
            <Notice tone={v.winner ? "hit" : "info"} title="Final result">
              {v.winner
                ? `${v.sides.find((s) => s.side === v.winner)?.label ?? "A side"} won.`
                : v.tie
                  ? "It ended in a tie."
                  : "Not enough players to rank a side."}
            </Notice>
          )}
          {v.status === "cancelled" && <Notice tone="info">This challenge was called off.</Notice>}
          <Grid min={320} gap={5}>
            {v.sides.map((s) => (
              <Side key={s.side} v={v} s={s} />
            ))}
          </Grid>
          <Grid min={320} gap={5}>
            <Section title="Rules" level={2}>
              <ol>
                {v.rules.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ol>
              <p className="fine">
                {day(v.startsAt)} to {day(v.endsAt)}
              </p>
            </Section>
            <Stack gap={4}>
              {v.you?.canJoin && v.status === "live" && <Join v={v} />}
              {v.you?.joined && (
                <Notice tone="hit">
                  You're in. Your calls count{v.you.side ? ` for ${v.sides.find((s) => s.side === v.you?.side)?.label ?? "your side"}` : ""}
                  .
                </Notice>
              )}
              {!v.you && v.status === "live" && <Notice tone="info">Sign in to join.</Notice>}
              {v.you?.canManage && <Manage v={v} />}
            </Stack>
          </Grid>
        </Stack>
      )}
    </Page>
  );
}
