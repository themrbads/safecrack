import { DISCUSSION_LIMITS as L, MEDIA_LIMITS } from "@safecrack/shared/discussions";
import type { PostView } from "@safecrack/shared/discussions";
import { useId, useRef, useState } from "react";
import { track } from "../../lib/analytics";
import { useFlag } from "../../lib/flags";
import { DiscussError, discuss, mediaUrl } from "./api";

/** Resize to the long side limit and re-encode as WebP: the canvas drops EXIF and GPS. */
async function shrink(file: File): Promise<Blob> {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, MEDIA_LIMITS.maxSide / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  c.getContext("2d")?.drawImage(bmp, 0, 0, c.width, c.height);
  for (const q of [0.82, 0.6, 0.4]) {
    const blob = await new Promise<Blob | null>((ok) => c.toBlob(ok, "image/webp", q));
    if (blob && blob.size <= MEDIA_LIMITS.maxBytes) return blob;
  }
  throw new DiscussError("That image is too big. Try a smaller one", 400);
}

export function errorMessage(e: unknown): string {
  if (e instanceof DiscussError) {
    if (e.status === 401) return "Sign in on the You tab to join in.";
    if (e.reason === "guidelines") return "Accept the community guidelines first, then try again.";
    return e.message;
  }
  return "Something went wrong. Try again.";
}

/** Write a post (no parent) or a reply (parentId). Images only when the flag is on. */
export function Composer({
  parentId,
  signedIn,
  onPosted,
  placeholder = "Say something about the next vault",
}: {
  parentId?: string;
  signedIn: boolean;
  onPosted: (p: PostView) => void;
  placeholder?: string;
}) {
  const limit = parentId ? L.replyChars : L.postChars;
  const [text, setText] = useState("");
  const [images, setImages] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const imagesOn = useFlag("discussions_images");
  const file = useRef<HTMLInputElement>(null);
  const id = useId();
  const left = limit - [...text].length;

  async function pick(f: File | undefined) {
    if (!f) return;
    setErr(null);
    setBusy(true);
    try {
      setImages((s) => [...s, ""]);
      const mediaId = await discuss.upload(await shrink(f));
      setImages((s) => [...s.slice(0, -1), mediaId]);
    } catch (e) {
      setImages((s) => s.slice(0, -1));
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
      if (file.current) file.current.value = "";
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !text.trim()) return;
    setBusy(true);
    setErr(null);
    try {
      const { post } = await discuss.create({ body: text, parentId, media: images.filter(Boolean) });
      if (post.scope !== "public") {
        track("community_post_created", { kind: parentId ? "reply" : "post", has_media: images.some(Boolean) });
      }
      setText("");
      setImages([]);
      onPosted(post);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  if (!signedIn) return <p className="fine dz-signin">Sign in on the You tab to post and reply.</p>;
  return (
    <form className="dz-composer" onSubmit={(e) => void submit(e)}>
      <label htmlFor={id} className="dz-sr">
        {parentId ? "Your reply" : "Your post"}
      </label>
      <textarea id={id} value={text} rows={parentId ? 2 : 3} placeholder={placeholder} onChange={(e) => setText(e.target.value)} />
      {images.length > 0 && (
        <div className="dz-thumbs">
          {images.map((m, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a short local list
            <span key={i} className="dz-thumb">
              {m ? <img src={mediaUrl(m)} alt="Attached" /> : <span className="fine">Uploading…</span>}
              {m && (
                <button type="button" className="btn-link" onClick={() => setImages((s) => s.filter((x) => x !== m))}>
                  Remove
                </button>
              )}
            </span>
          ))}
        </div>
      )}
      <div className="dz-composer-row">
        <span className={`fine num ${left < 0 ? "dz-over" : ""}`} aria-live="polite">
          {left}
        </span>
        {imagesOn && images.length < L.maxImages && (
          <>
            <input
              ref={file}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              hidden
              onChange={(e) => void pick(e.target.files?.[0])}
            />
            <button type="button" className="btn btn-ghost btn-small" disabled={busy} onClick={() => file.current?.click()}>
              Add image
            </button>
          </>
        )}
        <button type="submit" className="btn btn-small" disabled={busy || left < 0 || !text.trim()}>
          {parentId ? "Reply" : "Post"}
        </button>
      </div>
      {err && (
        <p className="note bad" role="alert">
          {err}
        </p>
      )}
    </form>
  );
}
