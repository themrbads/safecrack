// /c/:community: the community page. Tabs: Posts, Chat, Events, Leaderboard, Members, About and
// rules. Posts and Chat belong to discussions and chat; they open there once those ship. A
// private community shows outsiders only its card and the join button.
import { EVENT_KIND_LABELS } from "@safecrack/shared/communities";
import { cardName } from "@safecrack/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { track } from "../../lib/analytics";
import { currentAccount } from "../../lib/auth";
import { useFlag } from "../../lib/flags";
import { plural } from "../../lib/format";
import { announcements, CommunityError, events, type MemberRow, members, type Page, page, req, requests } from "./api";
import { DigestCard } from "../aicommunity/DigestCard";
import { TeamPanel } from "./TeamPanel";

const TABS = ["posts", "chat", "events", "leaderboard", "members", "about"] as const;
type Tab = (typeof TABS)[number];
const LABEL: Record<Tab, string> = {
  posts: "Posts",
  chat: "Chat",
  events: "Events",
  leaderboard: "Leaderboard",
  members: "Members",
  about: "About and rules",
};

const when = (s: number) => new Date(s * 1000).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

function JoinBox({ c, signedIn }: { c: Page; signedIn: boolean }) {
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const invite = params.get("invite") ?? undefined;
  const [agree, setAgree] = useState(false);
  const [needRules, setNeedRules] = useState<string[] | null>(null);
  // A private community hides its rules from outsiders: the join answers with them and their version.
  const [needVersion, setNeedVersion] = useState<number | null>(null);
  const [error, setError] = useState("");
  const refresh = () => qc.invalidateQueries({ queryKey: ["community", c.slug] });
  const join = useMutation({
    mutationFn: () =>
      req("POST", `/communities/${c.slug}/join`, {
        invite,
        rulesVersion: agree ? (needVersion ?? c.rulesVersion) : !c.rules.length && !c.restricted ? c.rulesVersion : undefined,
      }),
    onSuccess: () => {
      track("community_joined", { join_mode: c.joinMode, from: invite ? "invite" : "discover" });
      refresh();
    },
    onError: (e) => {
      if (e instanceof CommunityError && e.details?.problem === "rules") {
        setNeedRules(e.details.rules ?? c.rules);
        setNeedVersion(typeof e.details.version === "number" ? e.details.version : null);
      } else setError((e as Error).message);
    },
  });
  const leave = useMutation({ mutationFn: () => req("POST", `/communities/${c.slug}/leave`), onSuccess: refresh });
  const status = c.me?.status;

  if (!signedIn) return <p className="fine">Sign in from the You tab to join.</p>;
  if (status === "active") {
    return c.me?.role === "owner" ? null : (
      <button type="button" className="btn btn-ghost" onClick={() => leave.mutate()} disabled={leave.isPending}>
        Leave
      </button>
    );
  }
  if (status === "pending") {
    return (
      <div className="row-actions">
        <span className="chip">Request sent</span>
        <button type="button" className="btn btn-ghost" onClick={() => leave.mutate()}>
          Withdraw
        </button>
      </div>
    );
  }
  if (status === "banned") return null;
  const label =
    status === "invited" || invite
      ? "Accept invite"
      : c.joinMode === "request"
        ? "Ask to join"
        : c.joinMode === "invite"
          ? "Invite only"
          : "Join";
  const rules = needRules ?? (c.rules.length ? c.rules : null);
  return (
    <div className="cm-join">
      {rules && (
        <div className="note signal">
          <b>Rules</b>
          <ul>
            {rules.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
          <label>
            <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /> I agree to these rules
          </label>
        </div>
      )}
      <button
        type="button"
        className="btn btn-primary"
        disabled={join.isPending || (c.joinMode === "invite" && !invite && status !== "invited") || (!!rules && !agree)}
        onClick={() => join.mutate()}
      >
        {label}
      </button>
      {error && (
        <p className="note bad" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function MemberList({ slug, team }: { slug: string; team: boolean }) {
  const q = useQuery({ queryKey: ["community", slug, "members"], queryFn: () => members(slug) });
  const reqs = useQuery({ queryKey: ["community", slug, "requests"], queryFn: () => requests(slug), enabled: team });
  const qc = useQueryClient();
  const decide = useMutation({
    mutationFn: (v: { ref: string; action: "accept" | "reject" }) =>
      req("POST", `/communities/${slug}/requests`, { wallets: [v.ref], action: v.action }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["community", slug] }),
  });
  const row = (m: MemberRow) => (
    <li key={m.ref ?? cardName(m.card) + m.joinedAt} className="cm-member">
      {m.card.href ? <Link to={m.card.href}>{cardName(m.card)}</Link> : <span>{cardName(m.card)}</span>}
      {m.role !== "member" && <span className="chip">{m.role}</span>}
    </li>
  );
  return (
    <div>
      {team && reqs.data && reqs.data.requests.length > 0 && (
        <>
          <h3 className="sub-head">Waiting to join</h3>
          <ul className="cm-list">
            {reqs.data.requests.map((m) => (
              <li key={m.ref} className="cm-member">
                <span>{cardName(m.card)}</span>
                <span className="row-actions">
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => m.ref && decide.mutate({ ref: m.ref, action: "accept" })}
                  >
                    Accept
                  </button>
                  <button type="button" className="btn btn-ghost" onClick={() => m.ref && decide.mutate({ ref: m.ref, action: "reject" })}>
                    Decline
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      <h3 className="sub-head">Members</h3>
      {q.isPending && <p className="empty">Loading…</p>}
      {q.isError && <p className="note bad">{(q.error as Error).message}</p>}
      {q.data && <ul className="cm-list">{q.data.members.map(row)}</ul>}
    </div>
  );
}

function Events({ c }: { c: Page }) {
  const q = useQuery({ queryKey: ["community", c.slug, "events"], queryFn: () => events(c.slug) });
  const qc = useQueryClient();
  const rsvp = useMutation({
    mutationFn: (v: { id: number; on: boolean }) => req(v.on ? "PUT" : "DELETE", `/communities/${c.slug}/events/${v.id}/rsvp`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["community", c.slug, "events"] }),
  });
  if (q.isPending) return <p className="empty">Loading events…</p>;
  if (!q.data?.events.length) return <p className="empty">No events yet.</p>;
  return (
    <ul className="cm-list">
      {q.data.events.map((e) => (
        <li key={e.id} className="cm-event">
          <b>{e.title}</b> <span className="chip">{EVENT_KIND_LABELS[e.kind]}</span>
          <span className="fine">
            {when(e.startsAt)} · {plural(e.rsvpCount, "going", "going")}
            {e.status === "cancelled" ? " · cancelled" : ""}
          </span>
          {e.description && <span className="cm-desc">{e.description}</span>}
          {c.me?.status === "active" && e.status === "scheduled" && (
            <button
              type="button"
              className="btn btn-ghost"
              aria-pressed={!!e.rsvped}
              onClick={() => rsvp.mutate({ id: e.id, on: !e.rsvped })}
            >
              {e.rsvped ? "Going" : "I'm going"}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

function Posts({ c }: { c: Page }) {
  const q = useQuery({ queryKey: ["community", c.slug, "announcements"], queryFn: () => announcements(c.slug) });
  return (
    <div>
      {q.data && q.data.announcements.length > 0 && (
        <>
          <h3 className="sub-head">Announcements</h3>
          <ul className="cm-list">
            {q.data.announcements.map((a) => (
              <li key={a.id} className="cm-announce">
                <span>{a.text}</span>
                <span className="fine">
                  {cardName(a.author)} · {when(a.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="empty">Posts from members show up here once discussions are on.</p>
    </div>
  );
}

export function CommunityPage() {
  const slug = useParams().community ?? "";
  const challenges = useFlag("community_challenges");
  const [params, setParams] = useSearchParams();
  const tab = (TABS as readonly string[]).includes(params.get("tab") ?? "") ? (params.get("tab") as Tab) : "posts";
  const who = useQuery({ queryKey: ["account"], queryFn: () => currentAccount(), staleTime: 60_000 });
  const q = useQuery({
    queryKey: ["community", slug],
    queryFn: () => page(slug),
    retry: (n, e) => !(e instanceof CommunityError && e.status === 404) && n < 2,
  });

  if (q.isPending) return <p className="empty">Loading…</p>;
  if (q.isError) {
    return (
      <section className="page" aria-labelledby="cp-h">
        <h2 id="cp-h">Not available</h2>
        <p className="empty">This community doesn't exist, or you can't see it.</p>
        <Link to="/communities">Find communities</Link>
      </section>
    );
  }
  const c = q.data.community;
  const inside = c.me?.status === "active";
  const team = c.can.includes("manage_requests");
  const tabs = c.restricted ? (["about"] as Tab[]) : [...TABS];
  const active = c.restricted ? "about" : tab;

  return (
    <section className="page cm" aria-labelledby="cp-h">
      <header className="page-head cm-head">
        <span className="cm-crest cm-crest-lg" data-crest={c.image ?? "crest-0"} aria-hidden="true">
          {c.name.slice(0, 1)}
        </span>
        <div>
          <h2 id="cp-h">{c.name}</h2>
          <p className="fine">
            {c.restricted ? "" : plural(c.memberCount, "member")}
            {c.visibility === "private" ? (c.restricted ? "private" : " · private") : ""}
            {c.archived ? " · archived" : ""}
          </p>
          {c.description && <p>{c.description}</p>}
        </div>
        <JoinBox c={c} signedIn={!!who.data} />
      </header>
      {c.pendingTransfer && c.me?.role !== "owner" && (
        <div className="note signal">
          You were offered ownership of this community.{" "}
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => req("POST", `/communities/${c.slug}/transfer/accept`).then(() => q.refetch())}
          >
            Accept
          </button>
        </div>
      )}
      {c.visibility === "public" && !c.restricted && !c.archived && <DigestCard slug={c.slug} />}
      <div className="cm-modes" role="tablist" aria-label="Community">
        {tabs.map((t) => (
          <button
            key={t}
            role="tab"
            type="button"
            aria-selected={active === t}
            className="btn btn-ghost"
            onClick={() => setParams({ tab: t }, { replace: true })}
          >
            {LABEL[t]}
          </button>
        ))}
        {challenges && !c.restricted && (
          <Link role="tab" aria-selected="false" className="btn btn-ghost" to={`/challenges/c?community=${c.slug}`}>
            Challenges
          </Link>
        )}
        {team && (
          <button
            role="tab"
            type="button"
            aria-selected={params.get("tab") === "team"}
            className="btn btn-ghost"
            onClick={() => setParams({ tab: "team" }, { replace: true })}
          >
            Manage
          </button>
        )}
      </div>

      {params.get("tab") === "team" && team ? (
        <TeamPanel c={c} onChanged={() => q.refetch()} />
      ) : (
        <div role="tabpanel">
          {active === "posts" && <Posts c={c} />}
          {active === "chat" &&
            (inside ? (
              <p className="empty">The community chat opens here when chat ships. Room: {c.chatRoomId}.</p>
            ) : (
              <p className="empty">Join to chat.</p>
            ))}
          {active === "events" && <Events c={c} />}
          {active === "leaderboard" && (
            <p className="empty">
              {c.stats?.boardRebuiltAt ? "This week's board is on its way." : "The weekly board starts once five members have played."}
            </p>
          )}
          {active === "members" && <MemberList slug={c.slug} team={team} />}
          {active === "about" && (
            <div>
              {c.restricted && <p className="note">This community is private. Join to see what's inside.</p>}
              {c.rules.length > 0 && (
                <>
                  <h3 className="sub-head">Rules</h3>
                  <ol>
                    {c.rules.map((r) => (
                      <li key={r}>{r}</li>
                    ))}
                  </ol>
                </>
              )}
              {c.stats && (
                <>
                  <h3 className="sub-head">This week</h3>
                  <p>
                    {plural(c.stats.joined7d, "player")} joined · {plural(c.stats.active7d, "active member")} ·{" "}
                    {plural(c.stats.eventsUpcoming, "event")} coming up
                  </p>
                </>
              )}
              {c.owner && <p className="fine">Run by {cardName(c.owner)}</p>}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
