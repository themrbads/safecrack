import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router";
import { useFlag } from "../../lib/flags";
import { getInbox, type InboxItem, markRead, NotifyError, notifyBase } from "./api";
import { UNREAD_KEY } from "./NotificationBell";
import { ago } from "./labels";

const INBOX_KEY = ["notifications", "inbox"] as const;

/** Only app paths: a notification link never takes the player off the site. */
export const safePath = (url: string) => (url.startsWith("/") && !url.startsWith("//") && !url.startsWith("/\\") ? url : "/");

export function InboxPage() {
  const on = useFlag("notifications");
  const navigate = useNavigate();
  const qc = useQueryClient();
  const enabled = on && !!notifyBase();
  const list = useInfiniteQuery({
    queryKey: INBOX_KEY,
    queryFn: ({ pageParam }) => getInbox(pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled,
    retry: false,
  });
  const read = useMutation({
    mutationFn: markRead,
    onSuccess: (r) => {
      qc.setQueryData(UNREAD_KEY, { count: r.count });
      void qc.invalidateQueries({ queryKey: INBOX_KEY });
    },
  });

  if (!enabled)
    return (
      <section className="page" aria-labelledby="inbox-h">
        <header className="page-head">
          <h2 id="inbox-h">Notifications</h2>
          <p className="empty">Notifications are coming soon.</p>
        </header>
      </section>
    );

  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const unread = items.filter((i) => !i.read).length;
  const signedOut = list.error instanceof NotifyError && list.error.status === 401;

  function open(i: InboxItem) {
    if (!i.read) read.mutate({ ids: [i.id] });
    navigate(safePath(i.url));
  }

  return (
    <section className="page inbox" aria-labelledby="inbox-h">
      <header className="page-head inbox-head">
        <div>
          <h2 id="inbox-h">Notifications</h2>
          <p className="fine">
            <Link to="/settings/notifications">Choose what you get</Link>
          </p>
        </div>
        {unread > 0 && (
          <button type="button" className="btn btn-ghost btn-small" disabled={read.isPending} onClick={() => read.mutate({ all: true })}>
            Mark all read
          </button>
        )}
      </header>

      {list.isPending && (
        <div className="skeleton" role="status" aria-label="Loading">
          <div className="sk sk-wide" />
        </div>
      )}
      {signedOut && (
        <p className="note" role="alert">
          Sign in to see your notifications. You can do that on the <Link to="/you">You tab</Link>.
        </p>
      )}
      {list.isError && !signedOut && (
        <div className="note bad" role="alert">
          Couldn't load your notifications.{" "}
          <button type="button" className="btn-link" onClick={() => void list.refetch()}>
            Try again
          </button>
        </div>
      )}
      {list.isSuccess && items.length === 0 && <p className="empty">Nothing yet. Results, new followers and replies show up here.</p>}
      {items.length > 0 && (
        <ul className="inbox-list">
          {items.map((i) => (
            <li key={i.id}>
              <button type="button" className={`inbox-item${i.read ? "" : " unread"}`} onClick={() => open(i)}>
                <span className="inbox-dot" aria-hidden="true" />
                <span className="inbox-text">
                  <b>{i.title}</b>
                  <span>{i.body}</span>
                </span>
                <span className="inbox-when fine">
                  {i.count > 1 && <span className="inbox-count">×{i.count}</span>} {ago(i.updatedAt)}
                </span>
                {!i.read && <span className="visually-hidden">Unread</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      {list.hasNextPage && (
        <p>
          <button type="button" className="btn btn-ghost" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
            {list.isFetchingNextPage ? "Loading…" : "Older"}
          </button>
        </p>
      )}
    </section>
  );
}
