// /challenges/:id and the share path /ch/:id: one duel for its two sides and, read-only, for anyone
// with the link. The Worker's `you` block says which buttons exist; this page runs the steps:
// accept, make your five calls (buy a ticket if needed), link them, then settle after the vault ends.
import type { ChallengeView } from "@safecrack/shared/challenges";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate, useParams } from "react-router";
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  LinkButton,
  Notice,
  Page,
  PageHeader,
  Row,
  Section,
  Skeleton,
  SkeletonGroup,
  Stack,
  Stat,
  StatGrid,
} from "../../components/ui";
import { getState } from "../../lib/api";
import { buyTicket } from "../../lib/chain";
import { applyPick, bit, EMPTY, FIVE, holds, pinOff, toMask } from "../../lib/game";
import type { Draft, Leg } from "../../lib/types";
import { activeSigner, useOwner } from "../../state/wallet";
import { HttpError, req, runStep, type StepName, untilVisible, useAccount, useChallenge } from "./api";
import { Gate } from "./Gate";
import { Lock, Picks, sideName, StatusBadge, stakeText, Who } from "./parts";
import "./challenges.css";

export function ChallengePage() {
  const { id = "" } = useParams();
  return (
    <Gate title="Duel" needSession={false}>
      {() => <One id={id} />}
    </Gate>
  );
}

const STEP_TEXT: Record<StepName, string> = { preparing: "Preparing…", signing: "Waiting for your wallet…", sending: "Sending…" };

function One({ id }: { id: string }) {
  const q = useChallenge(id);
  if (q.isPending)
    return (
      <Page width="narrow">
        <PageHeader title="Duel" back={{ to: "/challenges", label: "Duels" }} />
        <SkeletonGroup label="Loading the duel">
          <Skeleton h={180} block />
          <Skeleton h={120} block />
        </SkeletonGroup>
      </Page>
    );
  if (q.isError) {
    const gone = q.error instanceof HttpError && q.error.status === 404;
    return (
      <Page width="narrow">
        <PageHeader title="Duel" back={{ to: "/challenges", label: "Duels" }} />
        {gone ? (
          <EmptyState icon="Alert" title="This duel isn't available">
            The link may be wrong, or the duel is private to the people in it.
          </EmptyState>
        ) : (
          <ErrorState onRetry={() => void q.refetch()}>{q.error.message}</ErrorState>
        )}
      </Page>
    );
  }
  return <Duel c={q.data} />;
}

function Duel({ c }: { c: ChallengeView }) {
  const qc = useQueryClient();
  const account = useAccount();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const state = useQuery({ queryKey: ["duels", "legs", c.round.pool], queryFn: () => getState(null, c.round.pool), staleTime: 30_000 });
  const legs: Leg[] = state.data?.pool.legs ?? [];
  const labels = legs.map((l) => l.label);
  const who = c.you.side;
  const refresh = async () => {
    await req(`/${c.id}/refresh`, { body: {} }).catch(() => {});
    await qc.invalidateQueries({ queryKey: ["duels"] });
  };
  async function act(name: string, fn: () => Promise<void>) {
    setBusy(name);
    setError(null);
    try {
      await fn();
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(null);
    }
  }
  const step = (kind: "accept" | "cancel") => () =>
    act(kind, async () => {
      await runStep(activeSigner(), { step: kind, id: c.id }, (s) => setBusy(`${kind}:${s}`));
    });
  const post = (kind: "decline" | "settle" | "cancel") => () => act(kind, async () => void (await req(`/${c.id}/${kind}`, { body: {} })));
  const locked = c.round.lockTs !== null && Date.now() / 1000 >= c.round.lockTs;
  const label = (n: string) => (busy?.startsWith(n) ? (STEP_TEXT[busy.split(":")[1] as StepName] ?? "Working…") : null);
  document.title = `${sideName(c.challenger)} vs ${sideName(c.opponent)} · Safecrack`;

  return (
    <Page width="narrow">
      <PageHeader
        title={`${sideName(c.challenger)} vs ${sideName(c.opponent)}`}
        badge={<StatusBadge status={c.status} />}
        back={{ to: "/challenges", label: "Duels" }}
        description={c.message ? `“${c.message}”` : undefined}
      />
      <Stack gap={5}>
        <StatGrid>
          <Stat label="Each stakes" value={stakeText(c.stake)} />
          <Stat label="Winner takes" value={stakeText(c.stake * 2)} tone={c.status === "settled" ? "hit" : undefined} />
          <Stat label="Vault" value={c.round.roundId ?? "…"} hint={<Lock lockTs={c.round.lockTs} />} />
        </StatGrid>

        <Result c={c} labels={labels} />

        {c.status === "settled" && c.you.canRematch && <RematchButton c={c} onError={setError} />}

        <Section title="The steps" level={3}>
          <Steps c={c} />
        </Section>

        {error && (
          <Notice tone="danger" title="That didn't go through">
            {error}
          </Notice>
        )}

        {c.you.canAccept && (
          <Card title="Accept this duel">
            <Stack gap={3}>
              <p className="duel-hint">
                You stake {stakeText(c.stake)}. If the vault locks before both of you link a ticket, you each get your stake back.
              </p>
              <Row>
                <Button variant="primary" loading={busy?.startsWith("accept")} onClick={() => void step("accept")()}>
                  {label("accept") ?? `Accept and stake ${c.stake}`}
                </Button>
                {c.you.canDecline && (
                  <Button variant="quiet" loading={busy === "decline"} onClick={() => void post("decline")()}>
                    Decline
                  </Button>
                )}
              </Row>
            </Stack>
          </Card>
        )}
        {!c.you.canAccept && c.you.canDecline && (
          <Button variant="quiet" loading={busy === "decline"} onClick={() => void post("decline")()}>
            Decline
          </Button>
        )}

        {c.you.canLink && who && <LinkPanel c={c} legs={legs} onDone={() => void refresh()} onError={setError} />}

        <Row>
          {c.you.canSettle && (
            <Button variant="primary" loading={busy === "settle"} onClick={() => void post("settle")()}>
              Settle and pay out
            </Button>
          )}
          {c.you.canCancel && (
            <Button
              variant="danger"
              loading={busy?.startsWith("cancel") || busy === "cancel"}
              onClick={() => void (locked ? post("cancel")() : step("cancel")())}
            >
              {label("cancel") ?? (locked ? "Get my stake back" : "Cancel this duel")}
            </Button>
          )}
        </Row>

        {!who && !c.you.canAccept && <Visitor c={c} signedIn={!!account.data} />}
      </Stack>
    </Page>
  );
}

function Result({ c, labels }: { c: ChallengeView; labels: string[] }) {
  const done = c.status === "settled";
  const out = c.outcome;
  const winner = out?.winner;
  const mask = c.round.voided ? null : c.round.mask;
  return (
    <div className="duel-versus">
      <Side
        title="Challenger"
        side={c.challenger}
        mask={mask}
        labels={labels}
        win={done && winner === "challenger"}
        score={done ? c.challenger.score : null}
        payout={out?.toChallenger ?? null}
      />
      <span className="duel-vs" aria-hidden="true">
        vs
      </span>
      <Side
        title="Opponent"
        side={c.opponent}
        mask={mask}
        labels={labels}
        win={done && winner === "opponent"}
        score={done ? (c.opponent?.score ?? null) : null}
        payout={out?.toOpponent ?? null}
      />
      {done && (
        <p className="duel-verdict" role="status">
          {winner === "refund"
            ? out?.refund === "void"
              ? "The vault was cancelled. Both stakes are back."
              : out?.refund === "unlinked"
                ? "Someone never linked a ticket, so both stakes went back."
                : "A tie. Both stakes went back."
            : `${sideName(winner === "challenger" ? c.challenger : c.opponent)} won ${stakeText(c.stake * 2)}.`}
        </p>
      )}
    </div>
  );
}

function Side({
  title,
  side,
  mask,
  labels,
  win,
  score,
  payout,
}: {
  title: string;
  side: ChallengeView["challenger"] | null;
  mask: number | null;
  labels: string[];
  win: boolean;
  score: number | null;
  payout: number | null;
}) {
  return (
    <Card tone={win ? "raised" : "flat"} className="duel-side" title={title} titleLevel={3}>
      <Stack gap={3}>
        <Who card={side?.card ?? null} open="Waiting for someone" />
        {win && <span className="duel-win">Winner</span>}
        {score !== null && score >= 0 && <p className="num duel-score">{score} of 5 right</p>}
        <Picks picks={side?.picks ?? null} mask={mask} labels={labels} />
        {payout !== null && payout > 0 && <p className="duel-hint">Paid {stakeText(payout)}</p>}
      </Stack>
    </Card>
  );
}

function Steps({ c }: { c: ChallengeView }) {
  const accepted =
    c.status !== "invited" && c.status !== "declined" && c.status !== "expired" && c.status !== "blocked" && c.opponent !== null;
  const linked = [c.challenger.picks, c.opponent?.picks].filter((p) => p !== null && p !== undefined).length;
  const items = [
    { text: c.open ? "Anyone with the link can take this" : "They accept and match your stake", done: accepted },
    { text: `You each link a ticket before the vault locks (${linked} of 2)`, done: linked === 2 },
    { text: "The vault ends, then the better ticket takes both stakes", done: c.status === "settled" },
  ];
  return (
    <ol className="duel-steps">
      {items.map((s, i) => (
        <li key={s.text} data-done={s.done ? "" : undefined}>
          <span className="duel-step-n" aria-hidden="true">
            {s.done ? "✓" : i + 1}
          </span>
          <span>{s.text}</span>
          {s.done && <span className="visually-hidden"> (done)</span>}
        </li>
      ))}
    </ol>
  );
}

/** Make five calls, buy the ticket if you don't hold it, then link it to the duel. */
function LinkPanel({
  c,
  legs,
  onDone,
  onError,
}: {
  c: ChallengeView;
  legs: Leg[];
  onDone: () => void;
  onError: (m: string | null) => void;
}) {
  const owner = useOwner();
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [busy, setBusy] = useState<string | null>(null);
  const off = c.round.offMask;
  const answered = FIVE.every((i) => bit(off, i) === 1 || draft[i] !== null);
  const set = (i: number, v: boolean) => setDraft((d) => (legs.length ? applyPick(d, legs, i, v) : d.map((p, j) => (j === i ? v : p))));
  async function link() {
    onError(null);
    const picks = toMask(pinOff(draft, off));
    const roundId = c.round.roundId;
    if (roundId === null) return onError("This vault isn't ready yet. Try again in a moment.");
    try {
      setBusy("Checking your tickets…");
      const st = await getState(owner, c.round.pool);
      if (!holds(st, owner, roundId, picks)) {
        setBusy("Buying your ticket…");
        await buyTicket(activeSigner(), { pool: c.round.pool, roundId, picks });
      }
      await untilVisible(() => runStep(activeSigner(), { step: "link" as const, id: c.id, picks }, (s) => setBusy(STEP_TEXT[s])), {
        tries: 8,
        waitMs: 3_000,
        retryOn: [400],
      });
      onDone();
    } catch (e) {
      onError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(null);
    }
  }
  return (
    <Card title="Make your five calls">
      <Stack gap={4}>
        <ul className="duel-calls">
          {FIVE.map((i) => {
            const disabled = bit(off, i) === 1;
            return (
              <li key={i}>
                <span className="duel-pick-label">{legs[i]?.label ?? `Call ${i + 1}`}</span>
                <fieldset className="duel-yn">
                  <legend className="visually-hidden">{legs[i]?.label ?? `Call ${i + 1}`}</legend>
                  <button
                    type="button"
                    className="duel-chip"
                    aria-pressed={draft[i] === true}
                    disabled={disabled}
                    onClick={() => set(i, true)}
                  >
                    YES
                  </button>
                  <button
                    type="button"
                    className="duel-chip"
                    aria-pressed={draft[i] === false || disabled}
                    disabled={disabled}
                    onClick={() => set(i, false)}
                  >
                    NO
                  </button>
                </fieldset>
              </li>
            );
          })}
        </ul>
        <Notice tone="info">Linking writes your five calls on chain where anyone can read them. You can't change them after.</Notice>
        <Button variant="primary" wide loading={busy !== null} disabled={!answered} onClick={() => void link()}>
          {busy ?? `Buy and link this ticket (${legs.length ? "5 play-USDC" : "a ticket"})`}
        </Button>
      </Stack>
    </Card>
  );
}

function RematchButton({ c, onError }: { c: ChallengeView; onError: (m: string | null) => void }) {
  const nav = useNavigate();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      loading={busy}
      onClick={() => {
        setBusy(true);
        onError(null);
        req<{ prefill: { pool: string; roundId: number | null; stake: number; opponent: string | null; parentId: string } }>(
          `/${c.id}/rematch`,
          { body: {} },
        )
          .then(({ prefill }) => {
            const p = new URLSearchParams({ pool: prefill.pool, stake: String(prefill.stake), parent: prefill.parentId });
            if (prefill.roundId !== null) p.set("round", String(prefill.roundId));
            if (prefill.opponent) p.set("opponent", prefill.opponent);
            nav(`/challenges/new?${p}`);
          })
          .catch((e: unknown) => onError(e instanceof Error ? e.message : "Could not start a rematch"))
          .finally(() => setBusy(false));
      }}
    >
      Rematch
    </Button>
  );
}

function Visitor({ c, signedIn }: { c: ChallengeView; signedIn: boolean }) {
  if (c.status === "settled" || c.status === "cancelled" || c.status === "expired" || c.status === "declined") return null;
  return (
    <Notice tone="info" title={c.open ? "This duel is open" : "This duel is between two players"}>
      <Row>
        <span>
          {signedIn
            ? c.open
              ? "Open it from your duels list if it was sent to you."
              : "Only the two players can act on it."
            : "Sign in to take part."}
        </span>
        {!signedIn && (
          <LinkButton to="/you" size="sm">
            Open You
          </LinkButton>
        )}
      </Row>
    </Notice>
  );
}
