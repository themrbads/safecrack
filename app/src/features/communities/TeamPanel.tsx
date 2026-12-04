// The "Manage" tab: what the viewer's role allows. Each block shows only if `can` has the action.
import { COMMUNITY_LIMITS } from "@safecrack/shared/communities";
import { useState } from "react";
import { type Page, req } from "./api";

function useDo(onChanged: () => void) {
  const [msg, setMsg] = useState("");
  const [bad, setBad] = useState(false);
  return {
    msg,
    bad,
    run: async (f: () => Promise<unknown>, ok: string) => {
      try {
        await f();
        setBad(false);
        setMsg(ok);
        onChanged();
      } catch (e) {
        setBad(true);
        setMsg((e as Error).message);
      }
    },
  };
}

export function TeamPanel({ c, onChanged }: { c: Page; onChanged: () => void }) {
  const can = (a: string) => (c.can as string[]).includes(a);
  const { msg, bad, run } = useDo(onChanged);
  const [text, setText] = useState("");
  const [desc, setDesc] = useState(c.description);
  const [rules, setRules] = useState(c.rules.join("\n"));
  const [link, setLink] = useState("");
  const [title, setTitle] = useState("");
  const [start, setStart] = useState("");

  return (
    <div className="cm-team">
      {msg && (
        <p className={bad ? "note bad" : "note"} role="status">
          {msg}
        </p>
      )}
      {can("announce") && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => req("POST", `/communities/${c.slug}/announcements`, { text }).then(() => setText("")), "Announcement posted.");
          }}
        >
          <h3 className="sub-head">Announcement</h3>
          <label htmlFor="tp-ann" className="fine">
            Pinned in chat and sent to members who want them
          </label>
          <textarea id="tp-ann" rows={2} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} />
          <button type="submit" className="btn btn-primary" disabled={!text.trim()}>
            Post
          </button>
        </form>
      )}
      {can("invite") && (
        <div>
          <h3 className="sub-head">Invite link</h3>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() =>
              run(async () => {
                const r = await req<{ invite: { url: string } }>("POST", `/communities/${c.slug}/invites`, {});
                setLink(`${location.origin}${import.meta.env.BASE_URL}play${r.invite.url}`);
              }, "Invite link ready (10 uses, 3 days).")
            }
          >
            Make a link
          </button>
          {link && <input readOnly aria-label="Invite link" value={link} onFocus={(e) => e.currentTarget.select()} />}
          <p className="fine">Up to {COMMUNITY_LIMITS.invitesPerAdminPerDay} a day.</p>
        </div>
      )}
      {can("create_event") && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const startsAt = Math.floor(new Date(start).getTime() / 1000);
            void run(
              () =>
                req("POST", `/communities/${c.slug}/events`, { kind: "discussion", title, startsAt, endsAt: startsAt + 3600 }).then(() =>
                  setTitle(""),
                ),
              "Event created.",
            );
          }}
        >
          <h3 className="sub-head">New live discussion</h3>
          <label htmlFor="tp-et">Title</label>
          <input id="tp-et" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} />
          <label htmlFor="tp-es">Starts</label>
          <input id="tp-es" type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} />
          <button type="submit" className="btn btn-primary" disabled={title.trim().length < 3 || !start}>
            Create event
          </button>
        </form>
      )}
      {can("edit_settings") && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => req("PATCH", `/communities/${c.slug}`, { description: desc }), "Saved.");
          }}
        >
          <h3 className="sub-head">Settings</h3>
          <label htmlFor="tp-d">Description</label>
          <textarea id="tp-d" rows={3} maxLength={COMMUNITY_LIMITS.descriptionMax} value={desc} onChange={(e) => setDesc(e.target.value)} />
          <button type="submit" className="btn btn-primary">
            Save
          </button>
        </form>
      )}
      {can("edit_rules") && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run(
              () =>
                req("PUT", `/communities/${c.slug}/rules`, {
                  rules: rules
                    .split("\n")
                    .map((r) => r.trim())
                    .filter(Boolean),
                }),
              "Rules saved. Members read the new version when they next join.",
            );
          }}
        >
          <h3 className="sub-head">Rules</h3>
          <label htmlFor="tp-r">One per line</label>
          <textarea id="tp-r" rows={4} value={rules} onChange={(e) => setRules(e.target.value)} />
          <button type="submit" className="btn btn-primary">
            Save rules
          </button>
        </form>
      )}
      {can("archive") && (
        <div>
          <h3 className="sub-head">Archive</h3>
          <p className="fine">Hides the community from everyone. You can bring it back.</p>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() =>
              run(() => req(c.archived ? "DELETE" : "POST", `/communities/${c.slug}/archive`), c.archived ? "Restored." : "Archived.")
            }
          >
            {c.archived ? "Restore" : "Archive"}
          </button>
        </div>
      )}
    </div>
  );
}
