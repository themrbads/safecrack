// /communities/new: start a community. The Worker enforces the limits (24 h signed in, one ticket
// played, 3 owned, 1 a day) and answers with a plain reason, which is shown as it comes.
import {
  COMMUNITY_IMAGE_PRESETS,
  COMMUNITY_LIMITS,
  COMMUNITY_TAG_IDS,
  COMMUNITY_TAGS,
  JOIN_MODES,
  NAME_PROBLEMS,
  nameProblem,
  normalizeSlug,
  SLUG_PROBLEMS,
  slugProblem,
} from "@safecrack/shared/communities";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { req } from "./api";

const JOIN_LABEL = { open: "Anyone can join", request: "People ask to join", invite: "Invite only" } as const;

export function CreateCommunity() {
  const nav = useNavigate();
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [touchedSlug, setTouchedSlug] = useState(false);
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState<"public" | "private">("public");
  const [joinMode, setJoinMode] = useState<(typeof JOIN_MODES)[number]>("open");
  const [tags, setTags] = useState<string[]>([]);
  const [image, setImage] = useState(COMMUNITY_IMAGE_PRESETS[0] as string);
  const [rules, setRules] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const autoSlug = normalizeSlug(name.replace(/[^a-zA-Z0-9]+/g, "-")).replace(/^-+|-+$/g, "");
  const useSlug = touchedSlug ? slug : autoSlug;
  const nameP = name ? nameProblem(name) : null;
  const slugP = useSlug ? slugProblem(useSlug) : null;
  const problem = nameP ? NAME_PROBLEMS[nameP] : slugP ? SLUG_PROBLEMS[slugP] : null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      await req("POST", "/communities", {
        slug: useSlug,
        name: name.trim(),
        description: description.trim(),
        visibility,
        joinMode,
        tags,
        image,
        rules: rules
          .split("\n")
          .map((r) => r.trim())
          .filter(Boolean),
      });
      await qc.invalidateQueries({ queryKey: ["communities"] });
      nav(`/c/${useSlug}`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="page cm" aria-labelledby="cn-h">
      <header className="page-head">
        <h2 id="cn-h">Start a community</h2>
        <p>
          You need to have been signed in for 24 hours and played at least one ticket. You can run up to {COMMUNITY_LIMITS.ownedMax}, and
          start one a day.
        </p>
      </header>
      <form className="cm-form" onSubmit={submit}>
        <label htmlFor="cn-name">Name</label>
        <input id="cn-name" value={name} maxLength={COMMUNITY_LIMITS.nameMax} onChange={(e) => setName(e.target.value)} required />
        <label htmlFor="cn-slug">Link</label>
        <input
          id="cn-slug"
          value={useSlug}
          maxLength={COMMUNITY_LIMITS.slugMax}
          onChange={(e) => {
            setTouchedSlug(true);
            setSlug(normalizeSlug(e.target.value));
          }}
          required
        />
        <p className="fine">/play/c/{useSlug || "your-link"}</p>
        {problem && (
          <p className="note bad" role="status">
            {problem}
          </p>
        )}
        <label htmlFor="cn-desc">What is it about?</label>
        <textarea
          id="cn-desc"
          rows={3}
          value={description}
          maxLength={COMMUNITY_LIMITS.descriptionMax}
          onChange={(e) => setDescription(e.target.value)}
        />
        <fieldset>
          <legend>Who can see it</legend>
          <label>
            <input type="radio" name="vis" checked={visibility === "public"} onChange={() => setVisibility("public")} /> Public: shows up in
            discovery
          </label>
          <label>
            <input type="radio" name="vis" checked={visibility === "private"} onChange={() => setVisibility("private")} /> Private: only
            members see inside
          </label>
        </fieldset>
        <fieldset>
          <legend>How people join</legend>
          {JOIN_MODES.map((m) => (
            <label key={m}>
              <input type="radio" name="join" checked={joinMode === m} onChange={() => setJoinMode(m)} /> {JOIN_LABEL[m]}
            </label>
          ))}
        </fieldset>
        <fieldset>
          <legend>Topics (up to {COMMUNITY_LIMITS.tagsMax})</legend>
          <div className="cm-tags">
            {COMMUNITY_TAG_IDS.map((id) => (
              <button
                key={id}
                type="button"
                className="btn btn-ghost cm-tag"
                aria-pressed={tags.includes(id)}
                disabled={!tags.includes(id) && tags.length >= COMMUNITY_LIMITS.tagsMax}
                onClick={() => setTags(tags.includes(id) ? tags.filter((t) => t !== id) : [...tags, id])}
              >
                {COMMUNITY_TAGS[id]}
              </button>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend>Crest</legend>
          <div className="cm-crests">
            {COMMUNITY_IMAGE_PRESETS.map((c) => (
              <button
                key={c}
                type="button"
                className="cm-crest"
                data-crest={c}
                aria-pressed={image === c}
                aria-label={c}
                onClick={() => setImage(c)}
              >
                {(name || "?").slice(0, 1)}
              </button>
            ))}
          </div>
        </fieldset>
        <label htmlFor="cn-rules">Rules (one per line, up to {COMMUNITY_LIMITS.rulesMax})</label>
        <textarea id="cn-rules" rows={4} value={rules} onChange={(e) => setRules(e.target.value)} />
        {error && (
          <p className="note bad" role="alert">
            {error}
          </p>
        )}
        <div className="row-actions">
          <button type="submit" className="btn btn-primary" disabled={busy || !name.trim() || !!problem}>
            {busy ? "Creating…" : "Create community"}
          </button>
          <Link to="/communities" className="btn btn-ghost">
            Cancel
          </Link>
        </div>
      </form>
    </section>
  );
}
