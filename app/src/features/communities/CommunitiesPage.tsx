// /communities: discover (trending, popular, recommended, interests, followed, search, creators)
// and the player's own communities. Behind the `communities` flag.
import { COMMUNITY_TAG_IDS, COMMUNITY_TAGS, type DiscoverMode } from "@safecrack/shared/communities";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { plural } from "../../lib/format";
import { currentAccount } from "../../lib/auth";
import { discover, mine, type Summary } from "./api";

const MODES: { id: DiscoverMode; label: string; signedIn?: boolean }[] = [
  { id: "trending", label: "Trending" },
  { id: "popular", label: "Popular" },
  { id: "recommended", label: "For you", signedIn: true },
  { id: "followed", label: "Followed players", signedIn: true },
  { id: "creators", label: "Creators" },
];

export function CommunityCard({ c }: { c: Summary }) {
  return (
    <li className="cm-card">
      <Link to={`/c/${c.slug}`} className="cm-card-link">
        <span className="cm-crest" data-crest={c.image ?? "crest-0"} aria-hidden="true">
          {c.name.slice(0, 1)}
        </span>
        <span className="cm-card-body">
          <b>{c.name}</b>
          <span className="fine">
            {plural(c.memberCount, "member")}
            {c.visibility === "private" ? " · private" : ""}
            {c.joinMode === "request" ? " · ask to join" : c.joinMode === "invite" ? " · invite only" : ""}
          </span>
          {c.description && <span className="cm-desc">{c.description}</span>}
          {c.reason && <span className="fine">{c.reason}</span>}
        </span>
      </Link>
    </li>
  );
}

export function CommunitiesPage() {
  const [mode, setMode] = useState<DiscoverMode>("trending");
  const [q, setQ] = useState("");
  const [tag, setTag] = useState("");
  const who = useQuery({ queryKey: ["account"], queryFn: () => currentAccount(), staleTime: 60_000 });
  const searching = q.trim().length >= 2 || !!tag;
  const list = useQuery({
    queryKey: ["communities", "discover", searching ? "search" : mode, q.trim(), tag],
    queryFn: () => discover(searching ? "search" : mode, q.trim(), tag),
    staleTime: 30_000,
  });
  const own = useQuery({ queryKey: ["communities", "mine"], queryFn: mine, enabled: !!who.data, staleTime: 30_000 });

  return (
    <section className="page cm" aria-labelledby="cm-h">
      <header className="page-head">
        <h2 id="cm-h">Communities</h2>
        <p>Find players who read the market like you do. Join one, or start your own.</p>
        <div className="row-actions">
          <Link to="/communities/new" className="btn btn-primary">
            Start a community
          </Link>
        </div>
      </header>

      {own.data && own.data.communities.length > 0 && (
        <>
          <h3 className="sub-head">Yours</h3>
          <ul className="cm-list">
            {own.data.communities.map((c) => (
              <CommunityCard key={c.id} c={c} />
            ))}
          </ul>
        </>
      )}

      <h3 className="sub-head">Discover</h3>
      <form className="cm-search" onSubmit={(e) => e.preventDefault()}>
        <label htmlFor="cm-q" className="fine">
          Search by name
        </label>
        <input
          id="cm-q"
          type="search"
          value={q}
          maxLength={30}
          onChange={(e) => setQ(e.target.value)}
          placeholder="sol, beginners, nigeria"
        />
      </form>
      <fieldset className="cm-tags">
        <legend className="visually-hidden">Filter by interest</legend>
        {COMMUNITY_TAG_IDS.map((id) => (
          <button
            key={id}
            type="button"
            className="btn btn-ghost cm-tag"
            aria-pressed={tag === id}
            onClick={() => setTag(tag === id ? "" : id)}
          >
            {COMMUNITY_TAGS[id]}
          </button>
        ))}
      </fieldset>
      {!searching && (
        <div className="cm-modes" role="tablist" aria-label="Discover">
          {MODES.filter((m) => !m.signedIn || who.data).map((m) => (
            <button
              key={m.id}
              role="tab"
              type="button"
              aria-selected={mode === m.id}
              className="btn btn-ghost"
              onClick={() => setMode(m.id)}
            >
              {m.label}
            </button>
          ))}
        </div>
      )}
      {list.isPending && <p className="empty">Loading communities…</p>}
      {list.isError && <p className="note bad">{(list.error as Error).message}</p>}
      {list.data && list.data.communities.length === 0 && (
        <p className="empty">{searching ? "Nothing matches that." : "Nothing here yet. Try another list."}</p>
      )}
      {list.data && list.data.communities.length > 0 && (
        <ul className="cm-list">
          {list.data.communities.map((c) => (
            <CommunityCard key={c.id} c={c} />
          ))}
        </ul>
      )}
    </section>
  );
}
