import { Link } from "react-router";
import * as theme from "../../lib/theme";
import { useSettings } from "../../state/settings";
import { useSecurityConfig } from "../legal/security";
import { useTheme } from "./useTheme";

const THEMES = [
  ["system", "System"],
  ["light", "Light"],
  ["dark", "Dark"],
] as const;

/** The device's setting (the default), light or dark, as three radio buttons. */
export function Appearance() {
  const { pref } = useTheme();
  return (
    <div className="setting">
      <div>
        <b id="theme-label">Appearance</b>
        <p className="fine">System follows your phone or computer, day and night.</p>
      </div>
      <div className="seg" role="radiogroup" aria-labelledby="theme-label">
        {THEMES.map(([v, label]) => (
          <label key={v}>
            <input type="radio" name="theme" value={v} checked={pref === v} onChange={() => theme.setPref(v)} />
            <span>{label}</span>
          </label>
        ))}
      </div>
    </div>
  );
}

function Switch({ id, title, help, on, onToggle }: { id: string; title: string; help: string; on: boolean; onToggle: () => void }) {
  return (
    <div className="setting">
      <div>
        <b id={id}>{title}</b>
        <p className="fine">{help}</p>
      </div>
      <button type="button" className="switch" role="switch" aria-checked={on} aria-labelledby={id} onClick={onToggle} />
    </div>
  );
}

/** Appearance, sound and vibration: each its own switch. */
export function Settings() {
  const { sound, vibration, toggleSound, toggleVibration } = useSettings();
  const playLimits = useSecurityConfig().data?.playLimits === true;
  return (
    <>
      <h3 className="sub-head">Settings</h3>
      <Appearance />
      <Switch
        id="sound-label"
        title="Sound"
        help="Clicks when you set a call, and a short sound when a vault settles."
        on={sound}
        onToggle={toggleSound}
      />
      <Switch
        id="vibration-label"
        title="Vibration"
        help="A light buzz on phones that support it, for the same moments."
        on={vibration}
        onToggle={toggleVibration}
      />
      <div className="setting">
        <div>
          <b>Safety</b>
          <p className="fine">Blocked players, moderator actions, where you're signed in, and your data.</p>
        </div>
        <Link to="/settings/safety">Open</Link>
      </div>
      {playLimits && (
        <div className="setting">
          <div>
            <b>Responsible play</b>
            <p className="fine">A daily ticket limit, a session reminder and a cool-off, all set by you.</p>
          </div>
          <Link to="/settings/play-limits">Open</Link>
        </div>
      )}
    </>
  );
}
