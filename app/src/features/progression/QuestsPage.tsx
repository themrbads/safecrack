// /quests: level, streaks, today's and this week's challenges, badges and recent history.
// Calm by design: no red, no "you'll lose it" countdowns, nothing that nudges more tickets
// after a miss. Rewards are XP and badges only.

import { useState } from "react";
import { Navigate } from "react-router";
import { useFlag } from "../../lib/flags";
import { track } from "../../lib/analytics";
import { useNow } from "../../state/clock";
import { useUi } from "../../state/ui";
import { useOwner } from "../../state/wallet";
import { AchievementShelf } from "./AchievementShelf";
import { claimQuest, ProgressionError, progressionBase, type QuestSet } from "./api";
import { refreshProgression, useProgress, useQuests } from "./hooks";
import { periodLabel, stateLabel, streakLines, timeLeft } from "./logic";
import { signInAsPlayer } from "./signin";
import "./progression.css";

export function QuestsPage() {
  const on = useFlag("progression");
  if (!on) return <Navigate to="/" replace />;
  return <Quests />;
}

function Quests() {
  const owner = useOwner();
  const progress = useProgress(owner);
  const quests = useQuests(owner);
  const now = useNow();
  const p = progress.data;
  const q = quests.data;

  if (!progressionBase() || (progress.isFetched && !p)) {
    return (
      <section className="page" aria-labelledby="q-h">
        <header className="page-head">
          <h2 id="q-h">Challenges</h2>
          <p className="empty">Levels and challenges aren't on this server yet.</p>
        </header>
      </section>
    );
  }

  return (
    <section className="page quests" aria-labelledby="q-h">
      <header className="page-head">
        <h2 id="q-h">Challenges</h2>
        <p>Every ticket earns XP. Finish a challenge, then claim it. New ones each day at 00:00 UTC and each Monday.</p>
      </header>

      {p ? (
        <div className="q-top">
          <div className="q-level">
            <div className="q-level-n">
              <span className="label">Level</span>
              <span className="num">{p.level.level}</span>
            </div>
            <div className="q-level-bar" aria-hidden="true">
              <span style={{ transform: `scaleX(${p.level.fraction})` }} />
            </div>
            <p className="fine">
              <span className="num">{p.xp.total.toLocaleString("en-US")}</span> XP
              {p.level.next !== null && (
                <>
                  {" "}
                  · {(p.level.next - p.xp.total).toLocaleString("en-US")} to level {p.level.level + 1}
                </>
              )}
            </p>
          </div>
          <dl className="q-streaks">
            {streakLines(p.streaks).map((s) => (
              <div key={s.label}>
                <dt>{s.label}</dt>
                <dd>
                  <span className="num">{s.value}</span>
                  <span className="fine">{s.note}</span>
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ) : (
        <div className="sk q-sk" role="status" aria-label="Loading" />
      )}

      {q && (
        <>
          <Period title="Today" set={q.daily} now={now} owner={owner} />
          <Period title="This week" set={q.weekly} now={now} owner={owner} />
          {q.comingSoon.length > 0 && (
            <>
              <h3 className="sub-head">Coming soon</h3>
              <ul className="q-list">
                {q.comingSoon.map((c) => (
                  <li key={c.id} className="q-item q-soon">
                    <div className="q-main">
                      <span className="q-name">{c.name}</span>
                      <span className="q-desc">{c.description}</span>
                    </div>
                    <span className="chip">Coming soon</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
      {quests.error && <p className="note">Couldn't load challenges. They'll show up on the next try.</p>}

      <h3 className="sub-head">Badges</h3>
      <AchievementShelf wallet={owner} />

      {q && q.history.length > 0 && (
        <details className="q-history">
          <summary>Past challenges</summary>
          {q.history.map((h) => (
            <div key={h.periodKey} className="q-past">
              <h4>{periodLabel(h.periodKey)}</h4>
              <ul>
                {h.quests.map((x) => (
                  <li key={x.id}>
                    {x.name} <span className="fine">· {stateLabel[x.state]}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </details>
      )}

      <p className="fine q-responsible">
        Play for fun. XP and badges have no cash value and never change a payout. Take a break whenever you like; your streaks keep a rest
        day each week, and the vault opens again every 15 minutes.
      </p>
    </section>
  );
}

function Period({ title, set, now, owner }: { title: string; set: QuestSet; now: number; owner: string }) {
  return (
    <>
      <h3 className="sub-head q-period">
        <span>{title}</span>
        <span className="q-ends">New set in {timeLeft(set.endsAt, now)}</span>
      </h3>
      {set.quests.length === 0 ? (
        <p className="fine">No challenges in this period.</p>
      ) : (
        <ul className="q-list">
          {set.quests.map((x) => (
            <li key={x.questId} className={`q-item q-${x.state}`} data-quest={x.questId}>
              <div className="q-main">
                <span className="q-name">{x.name}</span>
                <span className="q-desc">{x.note ?? x.description}</span>
                <span className="q-bar" aria-hidden="true">
                  <span style={{ transform: `scaleX(${Math.min(1, x.progress / x.target)})` }} />
                </span>
                <span className="fine">
                  <span className="num">
                    {Math.min(x.progress, x.target)}/{x.target}
                  </span>{" "}
                  · {x.xp} XP
                </span>
              </div>
              {x.state === "done" && x.id ? (
                <ClaimButton id={x.id} xp={x.xp} owner={owner} />
              ) : (
                <span className="chip q-state">{stateLabel[x.state]}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function ClaimButton({ id, xp, owner }: { id: string; xp: number; owner: string }) {
  const say = useUi((u) => u.say);
  const [busy, setBusy] = useState(false);
  async function claim() {
    setBusy(true);
    try {
      let r = await claimQuest(id).catch(async (e: unknown) => {
        // Signed out: sign in as this wallet (silent for the burner), then claim again.
        if (e instanceof ProgressionError && e.status === 401) {
          await signInAsPlayer();
          return claimQuest(id);
        }
        throw e;
      });
      if (!r.claimed) r = { ...r, xp: 0 };
      track("quest_claimed", { quest: id.split("_").pop(), xp: r.xp, again: r.alreadyClaimed });
      say(r.alreadyClaimed ? "Already claimed." : `+${xp} XP`);
      await refreshProgression(owner);
    } catch (e) {
      say((e as Error).message, "bad");
    } finally {
      setBusy(false);
    }
  }
  return (
    <button type="button" className="btn btn-primary btn-small q-claim" onClick={() => void claim()} disabled={busy}>
      {busy ? "Claiming…" : `Claim ${xp} XP`}
    </button>
  );
}
