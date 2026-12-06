// /t/:tournament/prizes: who wins what, the Merkle root next to the chain's, your Claim panel,
// and "Verify my row": your points added up again in this browser with the shared scoring code.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { explorer, money, short } from "../../lib/format";
import { useNow } from "../../state/clock";
import { useUi } from "../../state/ui";
import { until } from "../modes/api";
import { claimPrize, getMyScoring, getPrizes, getStandings, getTournament, type PrizesView, TournamentError, withSignIn } from "./api";
import { ordinal, prizeSplit, prizeText, verifyScoring, type Verdict } from "./logic";
import { Back, Gate, LoadError, Loading, signIn, StatusChip, useAccount } from "./parts";
import { PrizeTable } from "./Tables";

export function PrizesPage() {
  return (
    <Gate>
      <Prizes />
    </Gate>
  );
}

function Prizes() {
  const id = useParams().tournament ?? "";
  const now = useNow();
  const who = useAccount();
  const t = useQuery({ queryKey: ["tournament", id], queryFn: () => getTournament(id), retry: false, refetchInterval: 30_000 });
  const p = useQuery({ queryKey: ["tournament", id, "prizes"], queryFn: () => getPrizes(id), retry: false, refetchInterval: 30_000 });
  const top = useQuery({ queryKey: ["tournament", id, "top"], queryFn: () => getStandings(id), retry: false, staleTime: 15_000 });
  const tour = t.data?.tournament;
  const v = p.data;
  const notPosted = p.error instanceof TournamentError && (p.error.status === 404 || p.error.status === 409);
  const posted = !!v?.root;
  const myRow = top.data?.rows.find((r) => r.you) ?? top.data?.me ?? null;

  return (
    <section className="page tn" aria-labelledby="tn-h">
      <Back to={`/t/${id}`}>{tour?.title ?? "Tournament"}</Back>
      <header className="page-head">
        <h2 id="tn-h">Prizes</h2>
        <p>
          {tour && tour.prizeTotal === "0"
            ? "This tournament is for points only. There is no cash prize to claim."
            : "The prizes sit in an on-chain escrow. Once the result is posted, each winner claims theirs, and anyone can check the root against the chain."}
        </p>
        {tour && <StatusChip status={tour.status} />}
      </header>

      {(p.isPending || t.isPending) && <Loading what="prizes" />}
      {p.isError && !notPosted && <LoadError what="the prizes" error={p.error} retry={() => void p.refetch()} />}

      {(notPosted || (v && !posted)) && (
        <>
          <div className="lb-empty">
            <b>Prizes are not posted yet.</b>
            <p>
              The result is posted on chain after the last vault of the tournament settles. When it is, the winners, the root and a Claim
              button show up here.
            </p>
            <Link to={`/t/${id}/standings`} className="btn btn-ghost">
              See the standings
            </Link>
          </div>
          {tour && tour.prizeTotal !== "0" && (
            <>
              <h3 className="sub-head">What the pot pays</h3>
              <dl className="receipt-list">
                {prizeSplit(tour.prizeTotal, tour.prizeShares)
                  .filter((s) => s.amount !== "0")
                  .map((s) => (
                    <div key={s.place}>
                      <dt>{ordinal(s.place)} place</dt>
                      <dd className="num">{money(Number(s.amount))}</dd>
                    </div>
                  ))}
              </dl>
            </>
          )}
        </>
      )}

      {v && posted && tour && (
        <>
          <dl className="receipt-list">
            <div>
              <dt>Pot</dt>
              <dd className="num">{prizeText(v.total)}</dd>
            </div>
            <div>
              <dt>Merkle root</dt>
              <dd className="mono" title={v.root ?? undefined}>
                {short(v.root)}
              </dd>
            </div>
            <div>
              <dt>Root check</dt>
              <dd>
                {v.rootMatches === true && <span className="chip chip-paid">Root matches the chain</span>}
                {v.rootMatches === false && <span className="chip chip-cancelled">Root does not match</span>}
                {v.rootMatches === null && <span className="chip">Check pending</span>}
              </dd>
            </div>
            {v.claimDeadline && (
              <div>
                <dt>Claim by</dt>
                <dd className="num">{v.claimDeadline > now ? `${until(v.claimDeadline - now)} left` : "Claim window closed"}</dd>
              </div>
            )}
            {v.rootSig && (
              <div>
                <dt>Posted in</dt>
                <dd>
                  <a href={explorer(v.rootSig, "tx")} target="_blank" rel="noopener noreferrer">
                    <span className="mono">{short(v.rootSig)}</span>
                  </a>
                </dd>
              </div>
            )}
          </dl>

          <ClaimPanel id={id} v={v} signedIn={!!who.data} closed={!!v.claimDeadline && v.claimDeadline <= now} />

          {v.rows.length === 0 ? <p className="empty">Nobody qualified for a prize.</p> : <PrizeTable rows={v.rows} />}

          <Verify id={id} rules={tour.rules} rowPoints={myRow?.points ?? null} leaves={v.leaves.length} />
        </>
      )}
    </section>
  );
}

function ClaimPanel({ id, v, signedIn, closed }: { id: string; v: PrizesView; signedIn: boolean; closed: boolean }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const mine = v.mine;
  if (!mine) {
    return (
      <section className="lb-me" aria-label="Your prize">
        <span className="label">You</span>
        {signedIn ? <span>No prize in this tournament.</span> : <span>Sign in to see whether you won a prize.</span>}
        {!signedIn && (
          <button
            type="button"
            className="btn btn-ghost btn-small"
            onClick={() => void signIn().then(() => qc.invalidateQueries({ queryKey: ["tournament", id] }))}
          >
            Sign in
          </button>
        )}
      </section>
    );
  }
  async function claim() {
    setBusy(true);
    try {
      const { signature } = await withSignIn(() => claimPrize(id), signIn);
      useUi.getState().say(`Prize claimed. Transaction ${short(signature)}.`);
      await qc.invalidateQueries({ queryKey: ["tournament", id, "prizes"] });
    } catch (e) {
      useUi.getState().say(e instanceof Error ? e.message : "Couldn't claim. Try again.", "bad");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="lb-me tn-claim" aria-label="Your prize">
      <span className="label">You</span>
      <span className="num">
        <b>{money(Number(mine.amount))}</b> {mine.claimed ? "claimed" : "to claim"}
      </span>
      <button type="button" className="btn btn-primary" disabled={mine.claimed || closed || busy} onClick={() => void claim()}>
        {mine.claimed ? "Claimed" : busy ? "Claiming…" : "Claim prize"}
      </button>
      {!mine.claimed && <span className="fine">It goes to your play-USDC account.</span>}
    </section>
  );
}

function Verify({
  id,
  rules,
  rowPoints,
  leaves,
}: {
  id: string;
  rules: Parameters<typeof verifyScoring>[0];
  rowPoints: number | null;
  leaves: number;
}) {
  const [busy, setBusy] = useState(false);
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const [error, setError] = useState("");
  async function run() {
    setBusy(true);
    setError("");
    try {
      const me = await withSignIn(() => getMyScoring(id), signIn);
      setVerdict(verifyScoring(rules, me, rowPoints));
    } catch (e) {
      setVerdict(null);
      setError(e instanceof Error ? e.message : "Couldn't load your scoring.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <h3 className="sub-head">Verify</h3>
      <p className="fine">
        Check your own row without trusting us. This adds up your best ticket in each vault with the public scoring rules, in this browser,
        and compares it with your standings row. The {leaves} prize leaves are public too, so anyone can rebuild the root.
      </p>
      <div className="row-actions tn-verify">
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void run()}>
          {busy ? "Checking…" : "Verify my row"}
        </button>
      </div>
      {error && (
        <p className="note bad" role="alert">
          {error}
        </p>
      )}
      {verdict && (
        <div className={verdict.ok ? "note signal" : "note bad"} role="status">
          {verdict.ok ? (
            <>
              <b>It matches.</b> Your vaults add up to {verdict.computed} points here, and the standings say{" "}
              {verdict.row ?? verdict.reported}.
            </>
          ) : (
            <>
              <b>It does not match.</b> Added up here: {verdict.computed} points. The server says {verdict.reported}
              {verdict.row !== null && `, your standings row says ${verdict.row}`}.
              {verdict.badRounds.length > 0 &&
                ` ${verdict.badRounds.length} vault${verdict.badRounds.length === 1 ? "" : "s"} don't follow the rules.`}{" "}
              Tell a moderator before you claim.
            </>
          )}
        </div>
      )}
    </>
  );
}
