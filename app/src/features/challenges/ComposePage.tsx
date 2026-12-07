// /challenges/new: pick a vault round, a stake and an opponent, then sign the create step.
// The Duel exists on chain once the relayed transaction lands; the Worker then stores the challenge
// (it checks the account itself) and we open the duel page. Prefilled by a rematch (?pool, ?stake,
// ?opponent, ?parent).
import { MESSAGE_MAX, STAKE_CAP } from "@safecrack/shared/challenges";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  Input,
  Notice,
  Page,
  PageHeader,
  Select,
  Skeleton,
  SkeletonGroup,
  Stack,
  Textarea,
  Checkbox,
} from "../../components/ui";
import { mmss } from "../../lib/format";
import { activeSigner } from "../../state/wallet";
import { Avatar } from "../profiles/Avatar";
import { req, runStep, type StepName, untilVisible, useOptions, useSuggestions } from "./api";
import { Gate } from "./Gate";
import "./challenges.css";

export function ComposePage() {
  return (
    <Gate title="New challenge" needSession>
      {() => <Form />}
    </Gate>
  );
}

const STEP_TEXT: Record<StepName, string> = { preparing: "Preparing…", signing: "Waiting for your wallet…", sending: "Sending…" };
const HANDLE = /^[a-z0-9_]{3,20}$/;

function Form() {
  const [params] = useSearchParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const opts = useOptions();
  const suggestions = useSuggestions(true);
  const [pool, setPool] = useState(params.get("pool") ?? "");
  const [roundId, setRoundId] = useState(params.get("round") ?? "");
  const [stake, setStake] = useState(Number(params.get("stake")) || 10);
  const [opponent, setOpponent] = useState((params.get("opponent") ?? "").replace(/^@/, ""));
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [ack, setAck] = useState(false);
  const [step, setStep] = useState<StepName | "storing" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pools = opts.data?.pools ?? [];
  const chosen = pools.find((p) => p.pool === (pool || pools.find((x) => x.main)?.pool || pools[0]?.pool));
  const rounds = chosen?.rounds ?? [];
  const round = rounds.find((r) => String(r.roundId) === roundId) ?? rounds[0];
  const hidden = opts.data?.walletHidden === true;
  const name = opponent.trim().replace(/^@/, "").toLowerCase();
  const nameOk = name === "" || HANDLE.test(name);
  const problems = useMemo(() => {
    const out: string[] = [];
    if (!round) out.push("No open vault to duel on right now");
    if (!open && name === "") out.push("Pick someone, or make it open to anyone with the link");
    if (!nameOk) out.push("Handles are 3 to 20 letters, numbers or _");
    if (stake < 1 || stake > STAKE_CAP) out.push(`Stake 1 to ${STAKE_CAP} play-USDC`);
    if (hidden && !ack) out.push("Confirm the wallet notice");
    return out;
  }, [round, open, name, nameOk, stake, hidden, ack]);

  async function send() {
    if (!chosen || !round || problems.length) return;
    setError(null);
    const to = open ? undefined : name || undefined;
    try {
      const { prepared } = await runStep(
        activeSigner(),
        { step: "create" as const, pool: chosen.pool, roundId: round.roundId, stake, ...(to ? { opponent: to } : {}) },
        setStep,
      );
      setStep("storing");
      const parentId = params.get("parent") ?? undefined;
      const { challenge } = await untilVisible(() =>
        req<{ challenge: { id: string } }>("", {
          body: {
            duel: prepared.duel,
            ...(to ? { opponent: to } : {}),
            ...(message.trim() ? { message: message.trim() } : {}),
            ...(parentId ? { parentId } : {}),
          },
        }),
      );
      void qc.invalidateQueries({ queryKey: ["duels"] });
      nav(`/challenges/${challenge.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
      setStep(null);
    }
  }

  if (opts.isPending)
    return (
      <Page width="narrow">
        <PageHeader title="New challenge" back={{ to: "/challenges", label: "Duels" }} />
        <SkeletonGroup label="Loading vaults">
          <Skeleton h={220} block />
        </SkeletonGroup>
      </Page>
    );
  if (opts.isError)
    return (
      <Page width="narrow">
        <PageHeader title="New challenge" back={{ to: "/challenges", label: "Duels" }} />
        <ErrorState onRetry={() => void opts.refetch()}>{opts.error.message}</ErrorState>
      </Page>
    );
  if (!pools.some((p) => p.rounds.length))
    return (
      <Page width="narrow">
        <PageHeader title="New challenge" back={{ to: "/challenges", label: "Duels" }} />
        <EmptyState icon="Live" title="No vault is open for duels">
          A duel needs a vault that locks in more than 30 seconds. The next one opens soon.
        </EmptyState>
      </Page>
    );

  const busy = step !== null;
  return (
    <Page width="narrow">
      <PageHeader
        title="New challenge"
        description="You and your opponent each stake the same amount on the same vault. The better ticket takes both."
        back={{ to: "/challenges", label: "Duels" }}
      />
      <Stack gap={5}>
        <Card title="Vault">
          <Stack gap={4}>
            {pools.length > 1 && (
              <Field label="Vault">
                {(f) => (
                  <Select
                    {...f}
                    value={chosen?.pool ?? ""}
                    onChange={(e) => {
                      setPool(e.target.value);
                      setRoundId("");
                    }}
                  >
                    {pools.map((p) => (
                      <option key={p.pool} value={p.pool}>
                        {p.main ? "Main vault" : `Special vault ${p.pool.slice(0, 4)}…`}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            )}
            <Field label="Round" hint="Both of you link a ticket before it locks.">
              {(f) => (
                <Select {...f} value={String(round?.roundId ?? "")} onChange={(e) => setRoundId(e.target.value)}>
                  {rounds.map((r) => (
                    <option key={r.roundId} value={r.roundId}>
                      Vault {r.roundId} · locks in {mmss(r.lockTs - Math.floor(Date.now() / 1000))}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </Stack>
        </Card>

        <Card title="Stake">
          <fieldset className="duel-chips">
            <legend className="visually-hidden">Stake in play-USDC</legend>
            {(opts.data?.presets ?? []).map((p) => (
              <button key={p} type="button" aria-pressed={stake === p} className="duel-chip" onClick={() => setStake(p)}>
                {p}
              </button>
            ))}
          </fieldset>
          <Field label="Or another amount" hint={`Whole play-USDC, up to ${STAKE_CAP}. Each side stakes this much.`}>
            {(f) => (
              <Input
                {...f}
                inputMode="numeric"
                value={stake}
                onChange={(e) => setStake(Math.floor(Number(e.target.value.replace(/\D/g, "")) || 0))}
              />
            )}
          </Field>
        </Card>

        <Card title="Opponent">
          <Stack gap={4}>
            {(suggestions.data?.items.length ?? 0) > 0 && !open && (
              <fieldset className="duel-chips">
                <legend className="visually-hidden">People you follow</legend>
                {suggestions.data?.items.map((s) =>
                  s.handle ? (
                    <button
                      key={s.handle}
                      type="button"
                      className="duel-chip"
                      aria-pressed={name === s.handle}
                      onClick={() => setOpponent(s.handle ?? "")}
                    >
                      <Avatar id={s.avatar} size={20} /> @{s.handle}
                    </button>
                  ) : null,
                )}
              </fieldset>
            )}
            {!open && (
              <Field label="Their handle" error={nameOk ? undefined : "Handles are 3 to 20 letters, numbers or _"}>
                {(f) => (
                  <Input
                    {...f}
                    autoCapitalize="none"
                    autoCorrect="off"
                    placeholder="@handle"
                    value={opponent}
                    onChange={(e) => setOpponent(e.target.value)}
                  />
                )}
              </Field>
            )}
            <Checkbox label="Open to anyone with the link" checked={open} onChange={(e) => setOpen(e.target.checked)} />
            <Field label="Message" optional hint={`${message.length}/${MESSAGE_MAX}`}>
              {(f) => <Textarea {...f} rows={2} maxLength={MESSAGE_MAX} value={message} onChange={(e) => setMessage(e.target.value)} />}
            </Field>
          </Stack>
        </Card>

        <Notice tone="info" title="Your calls become public">
          Once you link your ticket, your five calls are written on chain where anyone can read them. Pick them after you've decided you're
          happy with that.
        </Notice>
        {hidden && (
          <Notice tone="signal" title="Duels are on chain">
            <Stack gap={3}>
              <span>Your wallet address is visible in the duel transaction, even though your profile hides it.</span>
              <Checkbox label="I understand, create the duel anyway" checked={ack} onChange={(e) => setAck(e.target.checked)} />
            </Stack>
          </Notice>
        )}
        {error && (
          <Notice tone="danger" title="That didn't go through">
            {error}
          </Notice>
        )}
        <Button variant="primary" wide loading={busy} disabled={problems.length > 0} onClick={() => void send()}>
          {step === "storing" ? "Confirming on chain…" : step ? STEP_TEXT[step] : `Stake ${stake} play-USDC and send`}
        </Button>
        {problems.length > 0 && !busy && (
          <p className="duel-hint" role="status">
            {problems[0]}
          </p>
        )}
      </Stack>
    </Page>
  );
}
