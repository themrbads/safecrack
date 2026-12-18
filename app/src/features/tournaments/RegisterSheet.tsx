// The sign-up sheet: the entry checks, a note about prizes on chain, and one confirm button.
// It is the shared Sheet, so focus, Escape and the phone layout come with it.
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Badge, Button, List, ListRow, Notice, Sheet } from "../../components/ui";
import { Icon } from "../../components/Icon";
import { useUi } from "../../state/ui";
import { registerFor, type RuleCheck, TournamentError, type TournamentView, type TournamentYou, withSignIn } from "./api";
import { prizeText } from "./logic";
import { signIn } from "./parts";

/** One line per entry rule, always in words: a tick and "Met", or a cross and "Not met". */
export function Checks({ checks }: { checks: RuleCheck[] }) {
  return (
    <List label="Entry checks">
      {checks.map((c) => (
        <ListRow
          key={c.rule}
          leading={<Icon name={c.ok ? "Check" : "Close"} size={18} />}
          title={c.text}
          trailing={<Badge tone={c.ok ? "hit" : "outline"}>{c.ok ? "Met" : "Not met"}</Badge>}
        />
      ))}
    </List>
  );
}

export function RegisterSheet({ t, you, onClose }: { t: TournamentView; you: TournamentYou; onClose: () => void }) {
  const qc = useQueryClient();
  const [checks, setChecks] = useState<RuleCheck[]>(you.checks);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const failing = checks.filter((c) => !c.ok && c.rule !== "signin");
  async function join() {
    setBusy(true);
    setError("");
    try {
      await withSignIn(() => registerFor(t.id), signIn);
      useUi.getState().say(`You're in ${t.title}. Your next vault counts.`);
      await qc.invalidateQueries({ queryKey: ["tournament", t.id] });
      await qc.invalidateQueries({ queryKey: ["tournaments"] });
      onClose();
    } catch (e) {
      if (e instanceof TournamentError && e.details?.checks) setChecks(e.details.checks);
      setError(
        e instanceof TournamentError && e.status === 409
          ? "This tournament is full."
          : e instanceof Error
            ? e.message
            : "Couldn't sign you up. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title={`Join ${t.title}`}
      description={`Your tickets in vaults that lock after you join count toward the points. ${
        t.prizeTotal === "0" ? "This one is for points only, with no cash prize." : `The pot is ${prizeText(t.prizeTotal)}.`
      }`}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            {failing.length > 0 ? "Close" : "Not now"}
          </Button>
          <Button variant="primary" loading={busy} disabled={failing.length > 0} onClick={() => void join()}>
            {you.signedIn ? "Join tournament" : "Sign in and join"}
          </Button>
        </>
      }
    >
      <Checks checks={checks} />
      {t.prizeTotal !== "0" && (
        <p className="tn-fine">If you win a prize, the payout is public on chain, even when your wallet is hidden on your profile.</p>
      )}
      {error && <Notice tone="danger">{error}</Notice>}
    </Sheet>
  );
}
