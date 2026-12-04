import type { PostView } from "@safecrack/shared/discussions";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, Navigate, useParams } from "react-router";
import { useFlag } from "../../lib/flags";
import { Placeholder } from "../placeholders/Placeholder";
import { DiscussError, discuss } from "./api";
import { Composer } from "./Composer";
import { PostCard, PostSkeletons } from "./PostCard";
import { useAccount } from "./useAccount";
import "./discussions.css";

/** /p/:postId is what notifications link to. */
export function PostRedirect() {
  return <Navigate to={`/discuss/${useParams().postId ?? ""}`} replace />;
}

export function ThreadPage() {
  const on = useFlag("discussions");
  if (!on) return <Placeholder title="Discuss" what="The discussion board" />;
  return <Thread />;
}

/** One branch: a reply, its first children, and a button to load the rest of that branch. */
function Branch({ post, signedIn, rootId }: { post: PostView; signedIn: boolean; rootId: string }) {
  const [open, setOpen] = useState(true);
  const [more, setMore] = useState<PostView[]>([]);
  const [next, setNext] = useState<string | null | undefined>(undefined);
  const [replying, setReplying] = useState(false);
  const shown = [...(post.children ?? []), ...more.filter((m) => !post.children?.some((c) => c.id === m.id))];
  const hidden = post.replyCount - shown.length;

  async function load() {
    const page = await discuss.replies(post.id, next ?? undefined);
    setMore((s) => [...s, ...page.items]);
    setNext(page.nextCursor);
  }

  return (
    <div className="dz-branch" style={{ ["--depth" as string]: Math.min(post.depth, 4) }}>
      <PostCard post={post} signedIn={signedIn} linkToThread={false} />
      <div className="dz-branch-actions">
        {signedIn && (
          <button type="button" className="btn-link" onClick={() => setReplying((v) => !v)}>
            Reply
          </button>
        )}
        {shown.length > 0 && (
          <button type="button" className="btn-link" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            {open ? "Hide replies" : `Show ${post.replyCount} replies`}
          </button>
        )}
      </div>
      {replying && (
        <Composer
          parentId={post.id}
          signedIn={signedIn}
          placeholder="Write a reply"
          onPosted={(p) => {
            setReplying(false);
            setMore((s) => [...s, p]);
          }}
        />
      )}
      {open && (
        <div className="dz-children">
          {shown.map((c) => (
            <Branch key={c.id} post={c} signedIn={signedIn} rootId={rootId} />
          ))}
          {hidden > 0 && next !== null && (
            <button type="button" className="btn-link" onClick={() => void load()}>
              Show {hidden} more {hidden === 1 ? "reply" : "replies"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function Thread() {
  const id = useParams().postId ?? "";
  const { account } = useAccount();
  const qc = useQueryClient();
  const t = useQuery({ queryKey: ["discuss-thread", id], queryFn: () => discuss.thread(id) });
  const [more, setMore] = useState<PostView[]>([]);
  const [next, setNext] = useState<string | null | undefined>(undefined);

  if (t.isPending) return <PostSkeletons />;
  if (t.isError) {
    const gone = t.error instanceof DiscussError && t.error.status === 404;
    return (
      <section className="page dz">
        <p className="empty">{gone ? "This post isn't available." : "Couldn't load this thread."}</p>
        <p>
          <Link to="/discuss">Back to the board</Link>
        </p>
      </section>
    );
  }
  const { post, ancestors, items, nextCursor } = t.data;
  const cursor = next === undefined ? nextCursor : next;
  const all = [...items, ...more.filter((m) => !items.some((i) => i.id === m.id))];

  return (
    <section className="page dz" aria-labelledby="dz-t">
      <header className="page-head">
        <h2 id="dz-t">Thread</h2>
        <p>
          <Link to="/discuss">Back to the board</Link>
        </p>
      </header>
      {ancestors.map((a) => (
        <PostCard key={a.id} post={a} signedIn={!!account} />
      ))}
      <PostCard post={post} signedIn={!!account} linkToThread={false} />
      <Composer
        parentId={post.id}
        signedIn={!!account}
        placeholder="Write a reply"
        onPosted={(p) => {
          setMore((s) => [...s, p]);
          void qc.invalidateQueries({ queryKey: ["discuss"] });
        }}
      />
      {all.length === 0 && <p className="empty">No replies yet.</p>}
      {all.map((r) => (
        <Branch key={r.id} post={r} signedIn={!!account} rootId={post.rootId} />
      ))}
      {cursor && (
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() =>
            void discuss.replies(post.id, cursor).then((p) => {
              setMore((s) => [...s, ...p.items]);
              setNext(p.nextCursor);
            })
          }
        >
          Load more replies
        </button>
      )}
    </section>
  );
}
