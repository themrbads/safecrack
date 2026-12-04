import { REACTION_EMOJI, REACTION_KINDS, type PostView, type ReactionKind } from "@safecrack/shared/discussions";
import { cardName } from "@safecrack/shared/handles";
import { useState } from "react";
import { Link } from "react-router";
import { Body } from "./Body";
import { errorMessage } from "./Composer";
import { discuss, mediaUrl } from "./api";

const REPORT_REASONS = ["spam", "harassment", "scam", "other"] as const;

function ago(t: number): string {
  const s = Math.max(0, Math.floor(Date.now() / 1000 - t));
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86_400)}d`;
}

const reactionTotal = (r: PostView["reactions"]) => Object.values(r).reduce((a, b) => a + (b ?? 0), 0);

/** The post with the reader's own changes applied at once, before the server answers. */
function optimistic(p: PostView, change: Partial<NonNullable<PostView["my"]>>): PostView {
  const my = { reaction: null, bookmarked: false, reposted: false, ...p.my, ...change };
  const reactions = { ...p.reactions };
  const was = p.my?.reaction ?? null;
  if (was !== my.reaction) {
    if (was) reactions[was] = Math.max(0, (reactions[was] ?? 1) - 1);
    if (my.reaction) reactions[my.reaction] = (reactions[my.reaction] ?? 0) + 1;
  }
  const repostCount = p.repostCount + (my.reposted === !!p.my?.reposted ? 0 : my.reposted ? 1 : -1);
  return { ...p, my, reactions, reactionCount: reactionTotal(reactions), repostCount };
}

export function PostCard({
  post: initial,
  signedIn,
  linkToThread = true,
  onChange,
}: {
  post: PostView;
  signedIn: boolean;
  linkToThread?: boolean;
  onChange?: (p: PostView) => void;
}) {
  const [post, setPost] = useState(initial);
  const [picker, setPicker] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const author = post.author;

  /** Apply `guess` now; keep the server's answer, or roll back and say why. */
  async function act(guess: Partial<NonNullable<PostView["my"]>>, call: () => Promise<{ post: PostView }>) {
    if (!signedIn) return setMsg("Sign in on the You tab first.");
    const before = post;
    setMsg(null);
    setPost(optimistic(post, guess));
    try {
      const { post: next } = await call();
      setPost(next);
      onChange?.(next);
    } catch (e) {
      setPost(before);
      setMsg(errorMessage(e));
    }
  }

  const gone = post.state === "deleted" || post.state === "removed";
  const my = post.my?.reaction ?? null;
  const top = REACTION_KINDS.filter((k) => (post.reactions[k] ?? 0) > 0);

  return (
    <article className="dz-post" data-post={post.id} data-state={post.state}>
      <header className="dz-head">
        <span className="dz-avatar" aria-hidden="true">
          {(cardName(author)[0] ?? "?").toUpperCase()}
        </span>
        {author.href ? <Link to={author.href}>{cardName(author)}</Link> : <span>{cardName(author)}</span>}
        <span className="fine">
          {post.replyTo && <>replying to {cardName(post.replyTo)} · </>}
          {ago(post.createdAt)}
          {post.editedAt ? " · edited" : ""}
        </span>
      </header>

      {post.state === "held" && <p className="note signal">Only you can see this while it's checked. It shows to everyone if it passes.</p>}
      {gone ? (
        <p className="empty">{post.state === "removed" ? "This post was removed." : "This post was deleted."}</p>
      ) : (
        <>
          {linkToThread && post.depth === 0 ? (
            <Link to={`/discuss/${post.id}`} className="dz-bodylink">
              <Body text={post.body} />
            </Link>
          ) : (
            <Body text={post.body} />
          )}
          {post.media.length > 0 && (
            <div className="dz-media">
              {post.media.map((m) => (
                <img key={m} src={mediaUrl(m)} alt="Attached to the post" loading="lazy" />
              ))}
            </div>
          )}
          {post.quote && post.quote.state === "ok" && (
            <Link to={`/discuss/${post.quote.id}`} className="dz-quote">
              <b>{cardName(post.quote.author)}</b>
              <Body text={post.quote.body} />
            </Link>
          )}
        </>
      )}

      {!gone && (
        <footer className="dz-actions">
          <button
            type="button"
            className="dz-act"
            aria-pressed={!!my}
            aria-label={my ? `You reacted ${my.replace("_", " ")}. Remove` : "React"}
            onClick={() => setPicker((v) => !v)}
          >
            {my ? REACTION_EMOJI[my] : "♡"} <span className="num">{post.reactionCount || ""}</span>
          </button>
          {linkToThread && (
            <Link to={`/discuss/${post.rootId === post.id ? post.id : post.rootId}`} className="dz-act" aria-label="Replies">
              ↩ <span className="num">{post.commentCount || post.replyCount || ""}</span>
            </Link>
          )}
          <button
            type="button"
            className="dz-act"
            aria-pressed={!!post.my?.reposted}
            aria-label={post.my?.reposted ? "Undo repost" : "Repost"}
            disabled={post.scope !== "public"}
            onClick={() =>
              void act({ reposted: !post.my?.reposted }, () => (post.my?.reposted ? discuss.unrepost(post.id) : discuss.repost(post.id)))
            }
          >
            ⟲ <span className="num">{post.repostCount || ""}</span>
          </button>
          <button
            type="button"
            className="dz-act"
            aria-pressed={!!post.my?.bookmarked}
            aria-label={post.my?.bookmarked ? "Remove bookmark" : "Bookmark"}
            onClick={() =>
              void act({ bookmarked: !post.my?.bookmarked }, () =>
                post.my?.bookmarked ? discuss.unbookmark(post.id) : discuss.bookmark(post.id),
              )
            }
          >
            {post.my?.bookmarked ? "★" : "☆"}
          </button>
          {!post.mine && (
            <button type="button" className="btn-link dz-report" onClick={() => setReporting((v) => !v)}>
              Report
            </button>
          )}
          {post.mine && (
            <button
              type="button"
              className="btn-link dz-report"
              onClick={() =>
                void discuss
                  .remove(post.id)
                  .then(({ post: p }) => {
                    setPost(p);
                    onChange?.(p);
                  })
                  .catch((e) => setMsg(errorMessage(e)))
              }
            >
              Delete
            </button>
          )}
        </footer>
      )}

      {!gone && top.length > 0 && (
        <p className="fine dz-summary">{top.map((k) => `${REACTION_EMOJI[k]} ${post.reactions[k]}`).join("  ")}</p>
      )}

      {picker && (
        <fieldset className="dz-picker">
          <legend className="dz-sr">Pick a reaction</legend>
          {REACTION_KINDS.map((k: ReactionKind) => (
            <button
              key={k}
              type="button"
              className="dz-act"
              aria-pressed={my === k}
              aria-label={k.replace("_", " ")}
              onClick={() => {
                setPicker(false);
                void act({ reaction: my === k ? null : k }, () => (my === k ? discuss.unreact(post.id) : discuss.react(post.id, k)));
              }}
            >
              {REACTION_EMOJI[k]}
            </button>
          ))}
        </fieldset>
      )}
      {reporting && (
        <fieldset className="dz-picker">
          <legend className="dz-sr">Why are you reporting this?</legend>
          {REPORT_REASONS.map((r) => (
            <button
              key={r}
              type="button"
              className="btn btn-ghost btn-small"
              onClick={() => {
                setReporting(false);
                void discuss
                  .report(post.id, r)
                  .then(() => setMsg("Thanks. We'll take a look."))
                  .catch((e) => setMsg(e?.status === 404 ? "Reporting isn't switched on yet." : errorMessage(e)));
              }}
            >
              {r}
            </button>
          ))}
        </fieldset>
      )}
      {msg && (
        <p className="fine dz-msg" role="status">
          {msg}
        </p>
      )}
    </article>
  );
}

export function PostSkeletons() {
  return (
    <div aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <div key={i} className="dz-post dz-skeleton" />
      ))}
    </div>
  );
}
