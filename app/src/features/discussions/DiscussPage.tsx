import type { FeedTab, PostView } from "@safecrack/shared/discussions";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useFlag } from "../../lib/flags";
import { AskSearch } from "../aicommunity/AskSearch";
import { TrendingStrip } from "../aicommunity/TrendingStrip";
import { Placeholder } from "../placeholders/Placeholder";
import { discuss } from "./api";
import { Composer, errorMessage } from "./Composer";
import { PostCard, PostSkeletons } from "./PostCard";
import { useAccount } from "./useAccount";
import "./discussions.css";

const TABS: { id: FeedTab; label: string }[] = [
  { id: "recent", label: "Recent" },
  { id: "trending", label: "Trending" },
  { id: "popular", label: "Popular" },
  { id: "following", label: "Following" },
];

type View = { kind: "feed"; tab: FeedTab } | { kind: "search"; q: string } | { kind: "bookmarks" };

function useView(): View {
  const [p] = useSearchParams();
  const q = p.get("q")?.trim();
  if (q) return { kind: "search", q };
  if (p.get("view") === "bookmarks") return { kind: "bookmarks" };
  const tab = TABS.find((t) => t.id === p.get("tab"))?.id ?? "recent";
  return { kind: "feed", tab };
}

/** /discuss: the public board. Behind the `discussions` flag; off shows the placeholder. */
export function DiscussPage() {
  const on = useFlag("discussions");
  if (!on) return <Placeholder title="Discuss" what="The discussion board" />;
  return <Board />;
}

function Board() {
  const view = useView();
  const [params, setParams] = useSearchParams();
  const { account } = useAccount();
  const qc = useQueryClient();
  const [q, setQ] = useState(params.get("q") ?? "");
  const key = ["discuss", view] as const;
  const feed = useInfiniteQuery({
    queryKey: key,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      view.kind === "search"
        ? discuss.search(view.q, pageParam)
        : view.kind === "bookmarks"
          ? discuss.bookmarks(pageParam)
          : discuss.feed(view.tab, pageParam),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items: PostView[] = feed.data?.pages.flatMap((p) => p.items) ?? [];
  const title = view.kind === "search" ? `Search: ${view.q}` : view.kind === "bookmarks" ? "Bookmarks" : "Discuss";
  const setTab = (tab: FeedTab) => setParams(tab === "recent" ? {} : { tab });

  return (
    <section className="page dz" aria-labelledby="dz-h">
      <header className="page-head">
        <h2 id="dz-h">{title}</h2>
        {view.kind === "feed" && <p>Calls, results and chatter about the vault. Be kind, no financial advice.</p>}
      </header>

      <search>
        <form
          className="dz-search"
          onSubmit={(e) => {
            e.preventDefault();
            setParams(q.trim() ? { q: q.trim() } : {});
          }}
        >
          <label htmlFor="dz-q" className="dz-sr">
            Search posts
          </label>
          <input
            id="dz-q"
            type="search"
            value={q}
            minLength={2}
            maxLength={60}
            placeholder="Search posts"
            onChange={(e) => setQ(e.target.value)}
          />
          <button type="submit" className="btn btn-ghost btn-small">
            Search
          </button>
          <Link to={view.kind === "bookmarks" ? "/discuss" : "/discuss?view=bookmarks"} className="btn-link">
            {view.kind === "bookmarks" ? "Back to the board" : "Bookmarks"}
          </Link>
        </form>
      </search>

      {view.kind === "feed" && (
        <>
          <TrendingStrip />
          <AskSearch />
          <div className="seg dz-tabs" role="tablist" aria-label="Feed">
            {TABS.map((t) => (
              <button key={t.id} type="button" role="tab" aria-selected={view.tab === t.id} className="dz-tab" onClick={() => setTab(t.id)}>
                {t.label}
              </button>
            ))}
          </div>
          <Composer signedIn={!!account} onPosted={() => void qc.invalidateQueries({ queryKey: ["discuss"] })} />
        </>
      )}

      {feed.isPending && <PostSkeletons />}
      {feed.isError && (
        <p className="note bad" role="alert">
          {feed.error instanceof Error && (feed.error as { status?: number }).status === 401
            ? "Sign in on the You tab to see this."
            : errorMessage(feed.error)}{" "}
          <button type="button" className="btn-link" onClick={() => void feed.refetch()}>
            Try again
          </button>
        </p>
      )}
      {feed.isSuccess && items.length === 0 && (
        <p className="empty">
          {view.kind === "search"
            ? "No posts match that."
            : view.kind === "bookmarks"
              ? "Nothing saved yet. Tap ☆ on a post to keep it."
              : view.tab === "following"
                ? "Follow some players and their posts show up here."
                : "No posts yet. Be the first to start a thread."}
        </p>
      )}
      {items.map((p) => (
        <PostCard key={p.id} post={p} signedIn={!!account} />
      ))}
      {feed.hasNextPage && (
        <button type="button" className="btn btn-ghost" disabled={feed.isFetchingNextPage} onClick={() => void feed.fetchNextPage()}>
          {feed.isFetchingNextPage ? "Loading…" : "Load more"}
        </button>
      )}
    </section>
  );
}
