import { useMemo } from "react";
import { useNavigate } from "react-router";
import { Pins } from "../../components/Pins";
import { money, short, two, usdc } from "../../lib/format";
import { holds, toMask } from "../../lib/game";
import { queueBuy, share, undoBuy } from "../../state/actions";
import { useGame } from "../../state/game";
import { useUi } from "../../state/ui";
import { Pending } from "../ticket-builder/Pending";
import { Crowd } from "./Crowd";
import { useFresh } from "./useFresh";

/** A ticket shared with ?tail=<owner>-<picks>, read once when the app opens. */
export function parseShared(search: string): { owner: string; picks: number } | null {
  const raw = new URLSearchParams(search).get("tail");
  const m = raw && /^([1-9A-HJ-NP-Za-km-z]{32,44})-(\d{1,2})$/.exec(raw);
  return m?.[1] && Number(m[2]) < 32 ? { owner: m[1], picks: Number(m[2]) } : null;
}
export const sharedAtStart = typeof location === "undefined" ? null : parseShared(location.search);

export function TailPage() {
  const { s, me, now, target } = useGame();
  const { queued, step, draft } = useUi();
  const navigate = useNavigate();
  const shared = sharedAtStart;
  const round = target.round;
  const buying = step !== null || !!queued;
  const broke = !!me && me.usdc < s.pool.stake;
  const labels = s.pool.legs.map((l) => l.label);
  const cut = s.pool.posterCutBps / 100;
  const tailsOf = (owner: string, picks: number) => s.tickets.filter((x) => x.poster === owner && x.picks === picks).length;
  const originals = s.tickets
    .filter((t) => !t.poster && t.owner !== me?.address)
    .filter((t, i, all) => all.findIndex((x) => x.owner === t.owner && x.picks === t.picks) === i)
    .map((t) => ({ ...t, tails: tailsOf(t.owner, t.picks) }))
    .sort((a, b) => b.tails - a.tails)
    .slice(0, 20);
  const keys = useMemo(() => s.tickets.map((t) => t.address), [s.tickets]);
  const fresh = useFresh(keys, now * 1000);

  // One tap queues the tail; the pending row states the terms and offers Undo before it sends.
  const tailAction = (owner: string, picks: number) => {
    const have = round && holds(s, me?.address, round.id, picks);
    if (queued && queued.args.poster === owner && queued.args.picks === picks)
      return <Pending queued={queued} onUndo={undoBuy} cut={cut} />;
    return (
      <button
        type="button"
        className="btn btn-ghost btn-small"
        disabled={!round || buying || !!have || broke}
        onClick={() => round && queueBuy({ roundId: round.id, picks, poster: owner }, () => navigate("/"))}
      >
        {have ? "You hold it" : broke ? "Need play-USDC" : `Tail · ${usdc(s.pool.stake)}`}
      </button>
    );
  };

  return (
    <section className="page" aria-labelledby="tail-h">
      <header className="page-head">
        <h2 id="tail-h">Tail a ticket</h2>
        <p>
          Copy someone's five calls into vault #{round?.id ?? "…"} for {money(s.pool.stake)}. If your copy wins, they get {cut}% of your
          share.
        </p>
      </header>

      {shared && (
        <div className="shared">
          <span className="label">Shared with you</span>
          <div className="tail-row">
            <span className="mono" data-addr>
              {shared.owner === me?.address ? "Your ticket" : short(shared.owner)}
            </span>
            <Pins picks={shared.picks} labels={labels} />
            <div className="tail-act">
              {shared.owner === me?.address ? (
                <button type="button" className="btn btn-ghost btn-small" onClick={() => share({ picks: shared.picks })}>
                  Share again
                </button>
              ) : (
                tailAction(shared.owner, shared.picks)
              )}
            </div>
          </div>
        </div>
      )}

      <h3 className="sub-head">Most tailed</h3>
      {originals.length === 0 ? (
        <p className="empty">Nobody else's tickets to tail yet. Lock one in and share it, and friends can tail you.</p>
      ) : (
        <ol className="tails">
          {originals.map((t, n) => (
            <li key={t.address} className={`tail-row ${fresh.has(t.address) ? "is-new" : ""}`}>
              <span className="tail-rank num" aria-hidden="true">
                {two(n)}
              </span>
              <span className="tail-who">
                <span className="mono" data-addr>
                  {short(t.owner)}
                  {fresh.has(t.address) && <span className="new-mark">New</span>}
                </span>
                <span className="fine num">
                  #{t.roundId} · {t.tails ? `${t.tails} tailing` : "no tails yet"}
                </span>
              </span>
              <Pins picks={t.picks} small labels={labels} />
              <div className="tail-act">{tailAction(t.owner, t.picks)}</div>
            </li>
          ))}
        </ol>
      )}

      {round && (
        <>
          <h3 className="sub-head">Where the crowd is</h3>
          <Crowd round={round} legs={s.pool.legs} mine={draft.every((p) => p !== null) ? toMask(draft) : null} />
        </>
      )}
    </section>
  );
}
