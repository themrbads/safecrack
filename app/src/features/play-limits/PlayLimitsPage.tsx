import { useState } from "react";
import { COOL_OFF_HOURS, type CoolOffHours, type PlayLimitsState, REMINDER_MINUTES } from "../../../../packages/shared/src/security";
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  LinkButton,
  Notice,
  Page,
  PageHeader,
  Section,
  Select,
  Sheet,
  Skeleton,
  SkeletonGroup,
  SkeletonText,
  Stack,
  Stat,
  StatGrid,
} from "../../components/ui";
import { useSecurityConfig } from "../legal/security";
import { SafetyError } from "../safety/api";
import { useUi } from "../../state/ui";
import { startCoolOff, putLimits, useLimits, useSetLimits } from "./api";
import { formatWhen, hoursLabel } from "./rules";

const DAILY_PRESETS = [5, 10, 25, 50, 100, 250];
const NONE = "none";

const errText = (e: unknown) =>
  e instanceof SafetyError && e.status === 429
    ? "Too many changes, try again in a minute."
    : "Couldn't save that. Nothing changed. Try again.";

function Loading() {
  return (
    <SkeletonGroup>
      <Skeleton w="45%" h={24} />
      <SkeletonText />
      <Skeleton h={96} block />
    </SkeletonGroup>
  );
}

/** /settings/play-limits: your daily ticket limit, session reminder and cool-off. */
export function PlayLimitsPage() {
  const cfg = useSecurityConfig();
  const on = cfg.data?.playLimits === true;
  const q = useLimits(on);
  return (
    <Page width="narrow">
      <PageHeader
        title="Responsible play"
        description="Limits you set for yourself. Safecrack uses play money, and you are in charge of how long you play."
        back={{ to: "/you", label: "Back to your wallet" }}
      />
      {cfg.isPending || (on && q.isPending) ? (
        <Loading />
      ) : !on ? (
        <EmptyState icon="Info" title="Not available">
          Play limits aren't switched on yet.
        </EmptyState>
      ) : q.isError ? (
        <ErrorState title="Couldn't load your limits" onRetry={() => void q.refetch()}>
          Your tickets and play-USDC are safe.
        </ErrorState>
      ) : !q.data ? (
        <EmptyState icon="Info" title="Sign in to set limits" action={<LinkButton to="/you">Go to your wallet</LinkButton>}>
          Limits belong to a wallet, so sign in with yours first.
        </EmptyState>
      ) : (
        <Editor state={q.data} />
      )}
    </Page>
  );
}

function Editor({ state }: { state: PlayLimitsState }) {
  const publish = useSetLimits();
  const say = useUi((u) => u.say);
  const [daily, setDaily] = useState(state.limits.dailyTickets === null ? NONE : String(state.limits.dailyTickets));
  const [reminder, setReminder] = useState(state.limits.reminderMinutes === null ? "off" : String(state.limits.reminderMinutes));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [hours, setHours] = useState<CoolOffHours>(24);
  const [confirm, setConfirm] = useState(false);
  const [starting, setStarting] = useState(false);
  const [coolError, setCoolError] = useState("");

  const presets =
    state.limits.dailyTickets !== null && !DAILY_PRESETS.includes(state.limits.dailyTickets)
      ? [...DAILY_PRESETS, state.limits.dailyTickets].sort((a, b) => a - b)
      : DAILY_PRESETS;
  const dirty =
    daily !== (state.limits.dailyTickets === null ? NONE : String(state.limits.dailyTickets)) ||
    reminder !== (state.limits.reminderMinutes === null ? "off" : String(state.limits.reminderMinutes));
  const coolingOff = state.coolOffUntil !== null && state.coolOffUntil > state.now;
  const endsOn = formatWhen(state.now + hours * 3600);

  async function save() {
    setSaving(true);
    setError("");
    try {
      const next = await putLimits({
        dailyTickets: daily === NONE ? null : Number(daily),
        reminderMinutes: reminder === "off" ? null : (Number(reminder) as (typeof REMINDER_MINUTES)[number]),
      });
      publish(next);
      say(next.pending ? "Saved. The higher limit starts later." : "Saved");
    } catch (e) {
      setError(errText(e));
    } finally {
      setSaving(false);
    }
  }

  async function begin() {
    setStarting(true);
    setCoolError("");
    try {
      publish(await startCoolOff(hours));
      setConfirm(false);
    } catch (e) {
      setCoolError(errText(e));
    } finally {
      setStarting(false);
    }
  }

  return (
    <Stack gap={6}>
      <Notice title="Good to know.">
        These limits work inside Safecrack. A transaction sent from outside the app can't be blocked without changing the program on devnet.
      </Notice>

      {coolingOff && state.coolOffUntil !== null && (
        <Notice tone="signal" title="Cool-off is on.">
          You can't buy tickets until {formatWhen(state.coolOffUntil)}. It can't be ended early.
        </Notice>
      )}
      {state.pending && (
        <Notice tone="signal" title="A change is waiting.">
          Your higher limit takes effect on {formatWhen(state.pending.effectiveAt)}.
        </Notice>
      )}

      <Section title="Your limits">
        <Card>
          <Stack gap={5}>
            <StatGrid>
              <Stat
                label="Tickets today"
                value={state.ticketsToday}
                hint={state.limits.dailyTickets === null ? "No daily limit" : `of ${state.limits.dailyTickets}`}
              />
            </StatGrid>
            <Field
              label="Daily ticket limit"
              hint="The most tickets you can buy in a day (UTC). A lower limit applies now. A higher one, or none, takes effect after 24 hours."
            >
              {(p) => (
                <Select {...p} value={daily} onChange={(e) => setDaily(e.target.value)}>
                  <option value={NONE}>No limit</option>
                  {presets.map((n) => (
                    <option key={n} value={n}>
                      {n} tickets a day
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Session reminder" hint="A quiet note after you've been playing for this long. You can keep playing.">
              {(p) => (
                <Select {...p} value={reminder} onChange={(e) => setReminder(e.target.value)}>
                  <option value="off">No reminder</option>
                  {REMINDER_MINUTES.map((m) => (
                    <option key={m} value={m}>
                      After {m} minutes
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            {error && (
              <Notice tone="danger" title="Not saved.">
                {error}
              </Notice>
            )}
            <div>
              <Button variant="primary" loading={saving} disabled={!dirty} onClick={() => void save()}>
                Save limits
              </Button>
            </div>
          </Stack>
        </Card>
      </Section>

      <Section title="Cool-off" description="A break from tickets. Once it starts, nobody can end it early, including you and us.">
        <Card>
          <Stack gap={4}>
            {coolingOff && state.coolOffUntil !== null ? (
              <p>
                Your cool-off ends on <b>{formatWhen(state.coolOffUntil)}</b>.
              </p>
            ) : (
              <>
                <Field label="How long">
                  {(p) => (
                    <Select {...p} value={hours} onChange={(e) => setHours(Number(e.target.value) as CoolOffHours)}>
                      {COOL_OFF_HOURS.map((h) => (
                        <option key={h} value={h}>
                          {hoursLabel(h)}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
                <div>
                  <Button onClick={() => setConfirm(true)}>Start a cool-off</Button>
                </div>
              </>
            )}
          </Stack>
        </Card>
      </Section>

      <Sheet
        open={confirm}
        onClose={() => !starting && setConfirm(false)}
        size="sm"
        title="Start a cool-off?"
        description="Read this first. It can't be undone."
        footer={
          <>
            <Button variant="quiet" disabled={starting} onClick={() => setConfirm(false)}>
              Cancel
            </Button>
            <Button variant="danger" loading={starting} onClick={() => void begin()}>
              Start cool-off
            </Button>
          </>
        }
      >
        <Stack gap={3}>
          <p>
            You won't be able to buy tickets for <b>{hoursLabel(hours)}</b>. Your cool-off would end on{" "}
            <b data-testid="ends-on">{endsOn}</b>.
          </p>
          <p>It can't be ended early. Not by you, and not by us.</p>
          {coolError && (
            <Notice tone="danger" title="Not started.">
              {coolError}
            </Notice>
          )}
        </Stack>
      </Sheet>
    </Stack>
  );
}
