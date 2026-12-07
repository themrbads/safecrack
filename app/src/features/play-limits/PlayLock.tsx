import { Link } from "react-router";
import type { PlayLimitRefusal } from "../../../../packages/shared/src/security";
import { EmptyState, LinkButton, Page, PageHeader, Row } from "../../components/ui";
import { formatWhen } from "./rules";

/**
 * Shown in place of the play screens while a cool-off or a daily limit is in force. Calm on purpose:
 * it says what is on and when it ends, and offers somewhere else to go.
 */
export function PlayLock({ lock }: { lock: PlayLimitRefusal }) {
  const cool = lock.reason === "cool_off";
  return (
    <Page width="narrow">
      <PageHeader title="Tickets are paused" />
      <EmptyState
        level={2}
        icon="Info"
        title={cool ? "You're taking a break" : "You've reached your daily ticket limit"}
        action={
          <Row gap={2}>
            <LinkButton to="/you" variant="secondary">
              See your wallet
            </LinkButton>
            <LinkButton to="/settings/play-limits" variant="quiet">
              Responsible play
            </LinkButton>
          </Row>
        }
      >
        {cool ? (
          <>
            Tickets are paused until <b data-testid="lock-until">{formatWhen(lock.until)}</b>. A cool-off can't be ended early. Everything
            else in Safecrack still works.
          </>
        ) : (
          <>
            Your limit resets at midnight UTC, which is <b data-testid="lock-until">{formatWhen(lock.until)}</b> for you. You set this limit
            yourself. Read more in <Link to="/legal/responsible-play">Responsible play</Link>.
          </>
        )}
      </EmptyState>
    </Page>
  );
}
