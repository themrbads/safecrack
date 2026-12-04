import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { useFlag } from "../../lib/flags";
import { getPrefs, type KindInfo, type PrefsResponse, type NotificationSettings, NotifyError, notifyBase, pause, putPrefs } from "./api";
import { fromTime, KIND_LABELS, SECTION_LABELS, SECTION_ORDER, toTime } from "./labels";
import { type PushState, usePush } from "./usePush";

const PREFS_KEY = ["notifications", "prefs"] as const;

const NEW_VAULT_LABELS: Record<string, string> = { off: "Off", first_of_day: "First of the day", hourly_digest: "Hourly" };

/** The player's override if there is one, else the kind's default (the Worker uses the same rule). */
export function effective(
  k: KindInfo,
  channel: "inapp" | "push",
  overrides: { kind: string; channel: string; enabled: boolean }[],
): boolean {
  if (channel === "inapp" && !k.inappOptional) return true;
  const o = overrides.find((p) => p.kind === k.kind && p.channel === channel);
  return o ? o.enabled : k.defaults[channel];
}

function Switch({
  id,
  title,
  help,
  on,
  onToggle,
  disabled,
}: {
  id: string;
  title: string;
  help?: string;
  on: boolean;
  onToggle: () => void;
  disabled?: boolean;
}) {
  return (
    <div className="setting">
      <div>
        <b id={id}>{title}</b>
        {help && <p className="fine">{help}</p>}
      </div>
      <button
        type="button"
        className="switch"
        role="switch"
        aria-checked={on}
        aria-labelledby={id}
        disabled={disabled}
        onClick={onToggle}
      />
    </div>
  );
}

const PUSH_HELP: Partial<Record<PushState, string>> = {
  unsupported: "This browser can't show alerts when Safecrack is closed.",
  "needs-install":
    "On iPhone and iPad, add Safecrack to your Home Screen first (Share, then Add to Home Screen), then open it from there and come back.",
  unavailable: "Alerts on this device aren't switched on yet. The inbox still works.",
  blocked: "You blocked alerts for this site. Allow notifications in your browser's site settings, then come back.",
  expired: "Alerts on this device stopped working (the browser dropped them). Turn them on again.",
};

function PushSection() {
  const on = useFlag("web_push");
  const { state, error, working, enable, disable } = usePush();
  if (!on) return null;
  return (
    <>
      <h3 className="sub-head">Alerts on this device</h3>
      {state === "checking" && <p className="fine">Checking…</p>}
      {state === "on" ? (
        <div className="setting">
          <div>
            <b>Alerts are on</b>
            <p className="fine">This device gets alerts even when Safecrack is closed.</p>
          </div>
          <button type="button" className="btn btn-ghost btn-small" disabled={working} onClick={() => void disable()}>
            Turn off
          </button>
        </div>
      ) : (
        state !== "checking" && (
          <div className="setting">
            <div>
              <b>Phone and desktop alerts</b>
              <p className="fine">
                {PUSH_HELP[state] ?? "Get your results and replies even when Safecrack is closed. We ask your browser only when you tap."}
              </p>
            </div>
            {(state === "off" || state === "expired") && (
              <button type="button" className="btn btn-small" disabled={working} onClick={() => void enable()}>
                Turn on alerts
              </button>
            )}
          </div>
        )
      )}
      {error && (
        <p className="note bad" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

export function PrefsPage() {
  const on = useFlag("notifications");
  const enabled = on && !!notifyBase();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: PREFS_KEY, queryFn: getPrefs, enabled, retry: false });
  // Optimistic: a switch moves at once, and goes back if the server says no.
  const save = useMutation({
    mutationFn: putPrefs,
    onMutate: async (body) => {
      await qc.cancelQueries({ queryKey: PREFS_KEY });
      const before = qc.getQueryData<PrefsResponse>(PREFS_KEY);
      if (before)
        qc.setQueryData<PrefsResponse>(PREFS_KEY, {
          ...before,
          settings: { ...before.settings, ...body.settings },
          overrides: [
            ...before.overrides.filter((o) => !body.prefs?.some((p) => p.kind === o.kind && p.channel === o.channel)),
            ...(body.prefs ?? []),
          ],
        });
      return { before };
    },
    onError: (_e, _body, ctx) => {
      if (ctx?.before) qc.setQueryData(PREFS_KEY, ctx.before);
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: PREFS_KEY }),
  });
  const pausing = useMutation({
    mutationFn: pause,
    onSettled: () => void qc.invalidateQueries({ queryKey: PREFS_KEY }),
  });

  if (!enabled)
    return (
      <section className="page" aria-labelledby="prefs-h">
        <header className="page-head">
          <h2 id="prefs-h">Notification settings</h2>
          <p className="empty">Notifications are coming soon.</p>
        </header>
      </section>
    );

  const signedOut = q.error instanceof NotifyError && q.error.status === 401;
  const d = q.data;
  const s = d?.settings;
  const change = (settings: Partial<NotificationSettings>) => save.mutate({ settings });
  const paused = !!s?.pausedUntil && s.pausedUntil * 1000 > Date.now();
  const quiet = s ? s.quietStart !== null && s.quietEnd !== null : false;
  // 0 - x, not -x: in UTC the offset is 0 and -0 would reach the API as "-0".
  const tz = 0 - new Date().getTimezoneOffset();

  return (
    <section className="page prefs" aria-labelledby="prefs-h">
      <header className="page-head">
        <h2 id="prefs-h">Notification settings</h2>
        <p className="fine">
          <Link to="/notifications">Back to your notifications</Link>
        </p>
      </header>
      {q.isPending && (
        <div className="skeleton" role="status" aria-label="Loading">
          <div className="sk sk-wide" />
        </div>
      )}
      {signedOut && (
        <p className="note" role="alert">
          Sign in to change your notification settings. You can do that on the <Link to="/you">You tab</Link>.
        </p>
      )}
      {q.isError && !signedOut && (
        <div className="note bad" role="alert">
          Couldn't load your settings.{" "}
          <button type="button" className="btn-link" onClick={() => void q.refetch()}>
            Try again
          </button>
        </div>
      )}
      {save.isError && (
        <p className="note bad" role="alert">
          Couldn't save that change. {save.error.message}
        </p>
      )}

      {d && s && (
        <>
          <PushSection />
          <Switch
            id="pause"
            title="Pause alerts for 24 hours"
            help={paused ? "Alerts are paused. They still land in your inbox." : "Nothing is sent to your devices until tomorrow."}
            on={paused}
            onToggle={() => pausing.mutate(paused ? 0 : 24)}
          />

          <h3 className="sub-head">When</h3>
          <Switch
            id="quiet"
            title="Quiet hours"
            help="Alerts wait until quiet hours end, then arrive together. The inbox still fills."
            on={quiet}
            onToggle={() => change(quiet ? { quietStart: null, quietEnd: null } : { quietStart: 22 * 60, quietEnd: 8 * 60, tzOffset: tz })}
          />
          {quiet && (
            <div className="setting quiet-times">
              <label>
                From{" "}
                <input
                  type="time"
                  value={toTime(s.quietStart ?? 0)}
                  onChange={(e) => e.target.value && change({ quietStart: fromTime(e.target.value), tzOffset: tz })}
                />
              </label>
              <label>
                To{" "}
                <input
                  type="time"
                  value={toTime(s.quietEnd ?? 0)}
                  onChange={(e) => e.target.value && change({ quietEnd: fromTime(e.target.value), tzOffset: tz })}
                />
              </label>
            </div>
          )}
          <Switch
            id="digest"
            title="One digest a day"
            help="Posts and comments are bundled into one alert each morning."
            on={s.digest}
            onToggle={() => change({ digest: !s.digest, tzOffset: tz })}
          />
          <Switch
            id="previews"
            title="Show message text"
            help="Off keeps message text out of alerts, so a lock screen doesn't show it."
            on={s.showPreviews}
            onToggle={() => change({ showPreviews: !s.showPreviews })}
          />
          <div className="setting">
            <div>
              <b id="nv-label">New vault alerts</b>
              <p className="fine">Hear when a new vault opens.</p>
            </div>
            <div className="seg" role="radiogroup" aria-labelledby="nv-label">
              {d.newVaultModes.map((m) => (
                <label key={m}>
                  <input
                    type="radio"
                    name="new-vault"
                    value={m}
                    checked={s.newVault === m}
                    onChange={() => change({ newVault: m as NotificationSettings["newVault"], tzOffset: tz })}
                  />
                  <span>{NEW_VAULT_LABELS[m] ?? m}</span>
                </label>
              ))}
            </div>
          </div>

          <h3 className="sub-head">What you get</h3>
          <p className="fine">
            In the app is your inbox. Alerts are the pushes to your devices. Email: coming when we have our own domain.
          </p>
          {SECTION_ORDER.map((section) => {
            const kinds = d.kinds.filter((k) => k.section === section);
            if (!kinds.length) return null;
            return (
              <fieldset key={section} className="pref-section">
                <legend>{SECTION_LABELS[section]}</legend>
                {kinds.map((k) => (
                  <div className="pref-row" key={k.kind}>
                    <span className="pref-name">{KIND_LABELS[k.kind] ?? k.kind}</span>
                    {(["inapp", "push"] as const).map((ch) => {
                      const val = effective(k, ch, d.overrides);
                      const locked = ch === "inapp" && !k.inappOptional;
                      return (
                        <label key={ch} className="pref-box">
                          <input
                            type="checkbox"
                            checked={val}
                            disabled={locked}
                            onChange={() => save.mutate({ prefs: [{ kind: k.kind, channel: ch, enabled: !val }] })}
                          />
                          <span>
                            {ch === "inapp" ? "In app" : "Alert"}
                            <span className="visually-hidden"> for {KIND_LABELS[k.kind] ?? k.kind}</span>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                ))}
              </fieldset>
            );
          })}
        </>
      )}
    </section>
  );
}
