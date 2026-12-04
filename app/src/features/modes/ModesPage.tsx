// Owned by workstream: vault-modes. /modes: the shelf of vaults to pick from. Classic is always
// there; live and upcoming special vaults come from GET /api/v1/modes when vault_modes is on.

import { MODE_INFO } from "@safecrack/shared";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { money, plural } from "../../lib/format";
import { useFlag } from "../../lib/flags";
import { useNow } from "../../state/clock";
import { type ModeView, fetchModes, until } from "./api";
import { ModeBadge } from "./ModeBadge";
import "./modes.css";

const minutes = (secs: number) => (secs % 3600 === 0 ? plural(secs / 3600, "hour") : plural(Math.round(secs / 60), "minute"));

function ModeCard({ m, now }: { m: ModeView; now: number }) {
  const live = m.phase === "live";
  const when = live
    ? m.closesAt
      ? `Closes in ${until(m.closesAt - now)}`
      : "Open now"
    : m.opensAt
      ? `Opens in ${until(m.opensAt - now)}`
      : "Opening soon";
  return (
    <li className={`mode-card accent-${m.theme.accent ?? "brass"}`}>
      <ModeBadge mode={m.mode} accent={m.theme.accent} />
      <h2>{m.title}</h2>
      <p>{m.theme.tagline ?? m.blurb}</p>
      <span className="mode-when num">{when}</span>
      {live && (
        <span className="mode-next num">
          {m.pool.nextLockAt && m.pool.nextLockAt > now
            ? `Next vault locks at ${new Date(m.pool.nextLockAt * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
            : "No vault open yet. The first ticket opens the next one."}
        </span>
      )}
      <span className="mode-facts">
        <span>Pot {money(Number(m.pool.pot))}</span>
        <span>{plural(m.pool.liveCalls, "call")}</span>
        <span>Ticket {money(Number(m.pool.stake))}</span>
        <span>New vault every {minutes(m.pool.roundSecs)}</span>
      </span>
      {m.sponsor && (
        <p>
          Pot funded by{" "}
          {m.sponsor.url ? (
            <a href={m.sponsor.url} target="_blank" rel="noopener noreferrer nofollow">
              {m.sponsor.name}
            </a>
          ) : (
            m.sponsor.name
          )}
        </p>
      )}
      {live ? (
        <Link className="btn btn-primary" to={`/modes/${m.pool.address}`}>
          Play this vault
        </Link>
      ) : (
        <span className="fine">Tickets open when the vault does.</span>
      )}
    </li>
  );
}

export function ModesPage() {
  const on = useFlag("vault_modes");
  const now = useNow();
  const q = useQuery({ queryKey: ["modes"], queryFn: fetchModes, enabled: on, refetchInterval: 30_000 });
  const items = on && q.data?.enabled ? q.data.items : [];
  return (
    <section className="modes" aria-labelledby="modes-h">
      <h1 id="modes-h">Pick a vault</h1>
      <p className="fine">
        Each vault has its own pot, its own calls and its own schedule. A ticket only plays in the vault you bought it for.
      </p>
      <ul className="modes-shelf">
        <li className="mode-card accent-brass">
          <ModeBadge mode="classic" />
          <h2>{MODE_INFO.classic.title}</h2>
          <p>{MODE_INFO.classic.blurb}</p>
          <span className="mode-when num">Open now</span>
          <Link className="btn btn-primary" to="/">
            Play classic
          </Link>
        </li>
        {items.map((m) => (
          <ModeCard key={m.id} m={m} now={now} />
        ))}
      </ul>
      {on && q.isError && <p className="note">Special vaults can't load right now. Classic is always open.</p>}
    </section>
  );
}
