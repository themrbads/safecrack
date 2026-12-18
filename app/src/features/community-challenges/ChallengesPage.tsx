// /challenges/c: your community challenges, invitations for the communities you run, and the
// history of one community (?community=<slug>). Create opens a sheet. Owners and admins only.
import { CHALLENGE_LIMITS, type ChallengeKind, type ChallengeSummary } from "@safecrack/shared/community-challenges";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useSearchParams } from "react-router";
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  Field,
  Input,
  List,
  ListRow,
  Notice,
  Page,
  PageHeader,
  Section,
  Select,
  Sheet,
  Skeleton,
  SkeletonGroup,
  Stack,
} from "../../components/ui";
import { useFlag } from "../../lib/flags";
import { mine } from "../communities/api";
import { Placeholder } from "../placeholders/Placeholder";
import { answer, create, day, invitations, KIND_LABEL, mineChallenges, ofCommunity, presets, timeLeft } from "./api";

const STATUS_TONE = { live: "signal", invited: "outline", final: "ink", draft: "neutral", cancelled: "neutral" } as const;
const STATUS_LABEL = { live: "Live", invited: "Invited", final: "Final", draft: "Draft", cancelled: "Called off" } as const;

export function challengeLine(c: ChallengeSummary): string {
  const sides = c.sides.map((s) => s.label).join(" vs ");
  return `${sides ? `${sides} · ` : ""}${c.status === "live" ? timeLeft(c.endsAt) : `${day(c.startsAt)} to ${day(c.endsAt)}`}`;
}

export function ChallengeRows({ rows }: { rows: ChallengeSummary[] }) {
  return (
    <List label="Challenges">
      {rows.map((c) => (
        <ListRow
          key={c.id}
          to={`/challenges/c/${c.id}`}
          title={c.title}
          meta={`${KIND_LABEL[c.kind]} · ${challengeLine(c)}`}
          trailing={
            <Badge tone={STATUS_TONE[c.status]} dot={c.status === "live"}>
              {STATUS_LABEL[c.status]}
            </Badge>
          }
        />
      ))}
    </List>
  );
}

function Loading() {
  return (
    <SkeletonGroup label="Loading challenges">
      <Stack gap={3}>
        <Skeleton h={56} block />
        <Skeleton h={56} block />
        <Skeleton h={56} block />
      </Stack>
    </SkeletonGroup>
  );
}

function CreateSheet({ open, onClose, community }: { open: boolean; onClose: () => void; community: string }) {
  const qc = useQueryClient();
  const mineQ = useQuery({ queryKey: ["cc", "my-communities"], queryFn: mine, enabled: open });
  const presetQ = useQuery({ queryKey: ["cc", "presets"], queryFn: presets, enabled: open, staleTime: 300_000 });
  const runs = (mineQ.data?.communities ?? []).filter((c) => c.myRole === "owner" || c.myRole === "admin");
  const [kind, setKind] = useState<ChallengeKind>("weekly");
  const [host, setHost] = useState(community);
  const [title, setTitle] = useState("");
  const [days, setDays] = useState("7");
  const [opponent, setOpponent] = useState("");
  const [error, setError] = useState("");
  const rules = presetQ.data?.presets.find((p) => p.kind === kind);
  const chosen = host || runs[0]?.slug || "";
  const nav = useMutation({
    mutationFn: () =>
      create({
        kind,
        community: chosen,
        title: title.trim(),
        days: kind === "weekly" ? 7 : Number(days),
        ...(kind === "versus" && opponent ? { opponent: opponent.trim() } : {}),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["cc"] });
      setTitle("");
      setError("");
      onClose();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Couldn't start the challenge. Try again."),
  });
  const bad = title.trim().length < 3 || !chosen || (kind === "versus" && !opponent.trim());
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Start a challenge"
      description="Members play their normal vaults. No pot or ticket changes, and nobody is paid for it."
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={nav.isPending} disabled={bad} onClick={() => nav.mutate()}>
            Start challenge
          </Button>
        </>
      }
    >
      <Stack gap={4}>
        {mineQ.isSuccess && runs.length === 0 && <Notice tone="info">Only an owner or admin can start a challenge for a community.</Notice>}
        <Field label="Kind">
          {(p) => (
            <Select {...p} value={kind} onChange={(e) => setKind(e.target.value as ChallengeKind)}>
              {(presetQ.data?.presets ?? []).map((x) => (
                <option key={x.kind} value={x.kind} disabled={!x.available}>
                  {KIND_LABEL[x.kind]}
                  {x.available ? "" : " (coming soon)"}
                </option>
              ))}
              {!presetQ.data && <option value="weekly">{KIND_LABEL.weekly}</option>}
            </Select>
          )}
        </Field>
        {rules && (
          <ul className="fine">
            {rules.lines.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        )}
        <Field label="Your community">
          {(p) => (
            <Select {...p} value={chosen} onChange={(e) => setHost(e.target.value)}>
              {runs.map((c) => (
                <option key={c.slug} value={c.slug}>
                  {c.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Title" hint={`3 to ${CHALLENGE_LIMITS.titleMax} characters`}>
          {(p) => <Input {...p} value={title} maxLength={CHALLENGE_LIMITS.titleMax} onChange={(e) => setTitle(e.target.value)} />}
        </Field>
        {kind !== "weekly" && (
          <Field label="Days" hint={`${CHALLENGE_LIMITS.durationDaysMin} to ${CHALLENGE_LIMITS.durationDaysMax}`}>
            {(p) => (
              <Input
                {...p}
                type="number"
                min={CHALLENGE_LIMITS.durationDaysMin}
                max={CHALLENGE_LIMITS.durationDaysMax}
                value={days}
                onChange={(e) => setDays(e.target.value)}
              />
            )}
          </Field>
        )}
        {kind === "versus" && (
          <Field label="Other community" hint="Its owners and admins get an invitation that lasts 3 days.">
            {(p) => <Input {...p} value={opponent} placeholder="community-name" onChange={(e) => setOpponent(e.target.value)} />}
          </Field>
        )}
        {error && <Notice tone="danger">{error}</Notice>}
      </Stack>
    </Sheet>
  );
}

function Invitations() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["cc", "invitations"], queryFn: invitations });
  const act = useMutation({
    mutationFn: (v: { id: string; verb: "accept" | "decline" }) => answer(v.id, v.verb),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["cc"] }),
  });
  if (!q.data?.invitations.length) return null;
  return (
    <Section title="Invitations" description="For communities you own or run.">
      <List label="Invitations">
        {q.data.invitations.map((i) => (
          <ListRow
            key={i.id}
            to={`/challenges/c/${i.id}`}
            title={i.title}
            meta={`${KIND_LABEL[i.kind]} · ${i.forCommunity?.name ?? "Your community"} · invitation ends ${day(i.expiresAt)}`}
            trailing={
              <>
                <Button size="sm" variant="quiet" disabled={act.isPending} onClick={() => act.mutate({ id: i.id, verb: "decline" })}>
                  Decline
                </Button>
                <Button size="sm" variant="primary" disabled={act.isPending} onClick={() => act.mutate({ id: i.id, verb: "accept" })}>
                  Accept
                </Button>
              </>
            }
          />
        ))}
      </List>
      {act.isError && <Notice tone="danger">That didn't go through. Try again.</Notice>}
    </Section>
  );
}

export function ChallengesPage() {
  const on = useFlag("community_challenges");
  const community = useSearchParams()[0].get("community") ?? "";
  const [sheet, setSheet] = useState(false);
  const list = useQuery({
    queryKey: ["cc", community ? "of" : "me", community],
    queryFn: () => (community ? ofCommunity(community) : mineChallenges()),
    enabled: on,
  });
  if (!on) return <Placeholder title="Challenges" what="Community challenges" />;
  return (
    <Page>
      <PageHeader
        title={community ? "Community challenges" : "Challenges"}
        description="Communities compete over a few days. Your calls count; nothing is paid out."
        back={community ? { to: `/c/${community}`, label: "Community" } : undefined}
        actions={
          <Button variant="primary" onClick={() => setSheet(true)}>
            Start a challenge
          </Button>
        }
      />
      <Stack gap={6}>
        <Invitations />
        <Section title={community ? "Live and finished" : "Your challenges"}>
          {list.isPending ? (
            <Loading />
          ) : list.isError ? (
            <ErrorState title="Couldn't load challenges" onRetry={() => void list.refetch()} />
          ) : list.data.challenges.length === 0 ? (
            <EmptyState title="No challenges yet" action={<Button onClick={() => setSheet(true)}>Start a challenge</Button>}>
              When a community starts one, it shows up here.
            </EmptyState>
          ) : (
            <ChallengeRows rows={list.data.challenges} />
          )}
        </Section>
      </Stack>
      <CreateSheet open={sheet} onClose={() => setSheet(false)} community={community} />
    </Page>
  );
}
