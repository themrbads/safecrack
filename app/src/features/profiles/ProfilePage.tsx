// /u/:handle: a public player profile. The param may also be a wallet address (by-wallet lookup).
// Behind the `profiles` flag; routes.tsx shows the placeholder when it's off.

import { useState } from "react";
import "./profiles.css";
import { Link, useParams } from "react-router";
import { Pins } from "../../components/Pins";
import { explorer, plural, short, usdc } from "../../lib/format";
import { ApiError, type HistoryItem, type Profile, type Sections, useHistory, useProfile, useSeries } from "./api";
import { Avatar } from "./Avatar";
import { LineChart } from "./Charts";
import { EditProfileSheet } from "./EditProfileSheet";

const when = (secs: number | null) =>
  secs ? new Date(secs * 1000).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "";

export function nameOf(p: Pick<Profile, "displayName" | "handle" | "wallet">) {
  return p.displayName ?? (p.handle ? `@${p.handle}` : p.wallet ? short(p.wallet) : "Hidden player");
}

function Missing({ who }: { who: string }) {
  return (
    <section className="page" aria-labelledby="pf-h">
      <header className="page-head">
        <h2 id="pf-h">No player here</h2>
        <p>
          Nobody uses <b>{who}</b>, or the player keeps their profile private.
        </p>
      </header>
      <p>
        <Link to="/">Back to the open vault</Link>
      </p>
    </section>
  );
}

function Headline({ p }: { p: Profile }) {
  const h = p.headline;
  if (!h || h.tickets === 0) return <p className="empty">No settled tickets yet.</p>;
  return (
    <dl className="ledger profile-ledger">
      <div>
        <dt>Calls right</dt>
        <dd className="num">{h.accuracy == null ? "–" : `${h.accuracy}%`}</dd>
      </div>
      <div>
        <dt>Tickets</dt>
        <dd className="num">{h.tickets}</dd>
      </div>
      <div>
        <dt>Best streak</dt>
        <dd className="num">{h.bestStreak}</dd>
      </div>
      <div>
        <dt>Best ticket</dt>
        <dd className="num">{h.bestRound ? `${h.bestRound.score} right` : "–"}</dd>
      </div>
    </dl>
  );
}

function SectionList({
  title,
  items,
  empty,
}: {
  title: string;
  items: { id: string; name: string; at: number; result?: string }[];
  empty: string;
}) {
  return (
    <>
      <h3 className="sub-head">{title}</h3>
      {items.length === 0 ? (
        <p className="empty">{empty}</p>
      ) : (
        <ul className="plain-list">
          {items.map((e) => (
            <li key={e.id}>
              <b>{e.name}</b> <span className="fine">{[e.result, when(e.at)].filter(Boolean).join(" · ")}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Achievements({ s }: { s: Sections }) {
  return (
    <>
      <h3 className="sub-head">Badges{s.level ? ` · level ${s.level.level}` : ""}</h3>
      {s.achievements.length === 0 ? (
        <p className="empty">No badges yet.</p>
      ) : (
        <ul className="badges">
          {s.achievements.map((a) => (
            <li key={a.id} className="badge-item">
              <b>{a.name}</b>
              {a.verified && <span className="chip chip-paid">Verified on chain</span>}
              {a.description && <span className="fine">{a.description}</span>}
              {a.evidence.map((e) => (
                <a key={e.signature} className="fine" href={explorer(e.signature, "tx")}>
                  {e.label ?? "See the transaction"}
                </a>
              ))}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function HistoryRow({ h }: { h: HistoryItem }) {
  const result =
    h.state === "void"
      ? "Cancelled"
      : h.state === "open"
        ? "Open"
        : h.payout && h.payout !== "0"
          ? `${h.score} of 5 · won ${usdc(Number(h.payout))}`
          : `${h.score} of 5`;
  return (
    <tr>
      <th scope="row" className="num">
        {h.roundId ? <Link to={`/vault/${h.roundId}`}>#{h.roundId}</Link> : "–"}
      </th>
      <td>
        <Pins picks={h.picks} result={h.resultMask} small />
      </td>
      <td className="r num">
        {result}
        {h.entrySig && (
          <>
            {" "}
            <a className="fine" href={explorer(h.entrySig, "tx")} aria-label={`Ticket for vault ${h.roundId} on the explorer`}>
              ↗
            </a>
          </>
        )}
      </td>
    </tr>
  );
}

export function TicketHistory({ who }: { who: string }) {
  const q = useHistory(who);
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  if (q.isPending) return <p className="fine">Loading tickets…</p>;
  if (items.length === 0) return <p className="empty">No tickets yet.</p>;
  return (
    <>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Vault</th>
              <th scope="col">Calls</th>
              <th scope="col" className="r">
                Result
              </th>
            </tr>
          </thead>
          <tbody>
            {items.map((h) => (
              <HistoryRow key={`${h.round}-${h.entryAt}-${h.picks}`} h={h} />
            ))}
          </tbody>
        </table>
      </div>
      {q.hasNextPage && (
        <button type="button" className="btn btn-ghost btn-small" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
          {q.isFetchingNextPage ? "Loading…" : "Older tickets"}
        </button>
      )}
    </>
  );
}

export function ProfilePage() {
  const who = useParams().handle ?? "";
  const q = useProfile(who);
  const series = useSeries(who, "accuracy", "week", !!q.data?.profile.headline);
  const [editing, setEditing] = useState(false);

  if (q.isPending) return <p className="page fine">Loading the profile…</p>;
  if (q.error) {
    if (q.error instanceof ApiError && (q.error.status === 404 || q.error.status === 400)) return <Missing who={who} />;
    return (
      <section className="page">
        <p className="note bad" role="alert">
          {q.error.message}
        </p>
      </section>
    );
  }
  const { profile: p, sections } = q.data;
  const name = nameOf(p);
  return (
    <section className="page profile" aria-labelledby="pf-h">
      <header className="profile-head">
        <Avatar id={p.avatar} size={72} />
        <div className="profile-id">
          <h2 id="pf-h">{name}</h2>
          <p className="fine">
            {p.displayName && p.handle && <span>@{p.handle} · </span>}
            {p.wallet ? (
              <a className="mono" href={explorer(p.wallet)}>
                {short(p.wallet)}
              </a>
            ) : (
              <span>Wallet hidden</span>
            )}
            {p.createdAt && <span> · since {when(p.createdAt)}</span>}
          </p>
          {p.bio && <p className="profile-bio">{p.bio}</p>}
        </div>
        {p.isOwner && (
          <div className="row-actions">
            <button type="button" className="btn btn-ghost btn-small" onClick={() => setEditing(true)}>
              Edit profile
            </button>
            <Link className="btn btn-ghost btn-small" to="/me/stats">
              Your stats
            </Link>
          </div>
        )}
      </header>

      <Headline p={p} />
      {p.headline && p.headline.tickets > 0 && (
        <>
          <h3 className="sub-head">Calls right, week by week</h3>
          <LineChart points={series.data?.points ?? []} label="Calls right per week" percent />
          {p.headline.favouriteMode && <p className="fine">Plays {p.headline.favouriteMode} vaults most.</p>}
        </>
      )}

      <Achievements s={sections} />
      <SectionList title="Tournaments" items={sections.tournaments} empty="No tournaments yet." />
      <SectionList title="Communities" items={sections.communities} empty="Not in any communities yet." />
      <SectionList title="Challenges" items={sections.challenges} empty="No challenges yet." />

      <h3 className="sub-head">Tickets</h3>
      {p.walletHidden && !p.isOwner ? (
        <p className="empty">This player keeps their ticket history private.</p>
      ) : (
        <TicketHistory who={who} />
      )}
      <p className="fine">
        Every ticket is public on Solana whatever this profile shows.{" "}
        {p.walletHidden ? "Hiding the wallet keeps it off this page, not off the chain." : ""}
      </p>
      {p.headline && <p className="fine visually-hidden">{plural(p.headline.vaults, "vault")} played.</p>}
      {editing && <EditProfileSheet profile={p} onClose={() => setEditing(false)} />}
    </section>
  );
}
