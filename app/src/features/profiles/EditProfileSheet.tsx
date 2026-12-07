// Edit your profile: handle, name, bio, avatar and privacy. Checks the handle and name with the
// same rules as the server (packages/shared/src/handles.ts), then the server has the last word.

import { useEffect, useRef, useState } from "react";
import {
  BIO_MAX,
  cleanText,
  DISPLAY_NAME_MAX,
  DISPLAY_NAME_PROBLEMS,
  displayNameProblem,
  HANDLE_MAX,
  HANDLE_PROBLEMS,
  handleProblem,
  normalizeHandle,
} from "@safecrack/shared/handles";
import { useUi } from "../../state/ui";
import { type ApiError, type Profile, type ProfileEdit, useSaveProfile } from "./api";
import { Avatar, AVATAR_COUNT } from "./Avatar";

const SERVER_PROBLEMS: Record<string, string> = {
  taken: "That handle is taken",
  recently_used: "That handle was in use recently. Pick another",
  looks_like_handle: "That name reads as another player's handle",
};

function Choice<T extends string>({
  name,
  value,
  options,
  onChange,
}: {
  name: string;
  value: T;
  options: [T, string][];
  onChange: (v: T) => void;
}) {
  return (
    <div className="seg" role="radiogroup" aria-labelledby={`${name}-label`}>
      {options.map(([v, label]) => (
        <label key={v}>
          <input type="radio" name={name} value={v} checked={value === v} onChange={() => onChange(v)} />
          <span>{label}</span>
        </label>
      ))}
    </div>
  );
}

export function EditProfileSheet({ profile, onClose }: { profile: Profile; onClose: () => void }) {
  const save = useSaveProfile();
  const say = useUi((u) => u.say);
  const box = useRef<HTMLFormElement>(null);
  const settings = profile.settings;
  const [handle, setHandle] = useState(profile.handle ?? "");
  const [displayName, setDisplayName] = useState(profile.displayName ?? "");
  const [bio, setBio] = useState(profile.bio ?? "");
  const [avatar, setAvatar] = useState(profile.avatar);
  const [walletVisibility, setWallet] = useState(settings?.walletVisibility ?? "public");
  const [profileVisibility, setVisibility] = useState(settings?.profileVisibility ?? "public");
  const [hideFromBoards, setHide] = useState(settings?.hideFromBoards ?? false);
  const [serverError, setServerError] = useState<{ field: "handle" | "displayName" | null; text: string } | null>(null);

  useEffect(() => box.current?.focus(), []);

  const h = normalizeHandle(handle);
  const handleChanged = h !== (profile.handle ?? "");
  const handleLocked =
    handleChanged && !!profile.handle && !!settings?.handleChangeableAt && settings.handleChangeableAt * 1000 > Date.now();
  const hp = handleChanged && h ? handleProblem(h) : null;
  const handleError = hp
    ? HANDLE_PROBLEMS[hp]
    : handleLocked
      ? "You can change your handle once a week"
      : serverError?.field === "handle"
        ? serverError.text
        : null;
  const name = cleanText(displayName);
  const np = name ? displayNameProblem(name) : null;
  const nameError = np ? DISPLAY_NAME_PROBLEMS[np] : serverError?.field === "displayName" ? serverError.text : null;
  const blocked = !!handleError || !!nameError || save.isPending;

  async function submit() {
    setServerError(null);
    const edit: ProfileEdit = {
      displayName: name || null,
      bio: cleanText(bio) || null,
      avatar,
      walletVisibility,
      profileVisibility,
      hideFromBoards,
    };
    if (handleChanged && h) edit.handle = h;
    try {
      await save.mutateAsync(edit);
      say("Profile saved.");
      onClose();
    } catch (e) {
      const err = e as ApiError;
      const text = (err.problem && SERVER_PROBLEMS[err.problem]) || err.message;
      setServerError({ field: err.problem === "looks_like_handle" ? "displayName" : err.problem ? "handle" : null, text });
    }
  }

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape anywhere in the sheet closes it
    <div className="sheet-wrap" onKeyDown={(e) => e.key === "Escape" && onClose()}>
      <form
        ref={box}
        tabIndex={-1}
        className="sheet edit-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="edit-h"
        onSubmit={(e) => {
          e.preventDefault();
          if (!blocked) void submit();
        }}
      >
        <div className="sheet-top">
          <h2 id="edit-h">Your profile</h2>
          <button type="button" className="btn btn-ghost btn-small" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="field">
          <label htmlFor="pf-handle">Handle</label>
          <div className="handle-input">
            <span aria-hidden="true">@</span>
            <input
              id="pf-handle"
              value={handle}
              maxLength={HANDLE_MAX + 4}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-invalid={!!handleError}
              aria-describedby="pf-handle-help"
              onChange={(e) => setHandle(e.target.value)}
            />
          </div>
          <p id="pf-handle-help" className={handleError ? "field-error" : "fine"} role={handleError ? "alert" : undefined}>
            {handleError ?? "Letters, numbers and _. Your page is /u/your-handle. You can change it once a week."}
          </p>
        </div>

        <div className="field">
          <label htmlFor="pf-name">Display name</label>
          <input
            id="pf-name"
            value={displayName}
            maxLength={DISPLAY_NAME_MAX}
            aria-invalid={!!nameError}
            aria-describedby="pf-name-help"
            onChange={(e) => setDisplayName(e.target.value)}
          />
          <p id="pf-name-help" className={nameError ? "field-error" : "fine"} role={nameError ? "alert" : undefined}>
            {nameError ?? "Optional. Shown above your handle."}
          </p>
        </div>

        <div className="field">
          <label htmlFor="pf-bio">Bio</label>
          <textarea id="pf-bio" rows={2} value={bio} maxLength={BIO_MAX} onChange={(e) => setBio(e.target.value)} />
          <p className="fine num">
            {bio.length}/{BIO_MAX}
          </p>
        </div>

        <fieldset className="field">
          <legend>Avatar</legend>
          <div className="avatar-grid">
            {Array.from({ length: AVATAR_COUNT }, (_, i) => `ring-${i}`).map((id) => (
              <label key={id} className="avatar-pick">
                <input type="radio" name="avatar" value={id} checked={avatar === id} onChange={() => setAvatar(id)} />
                <Avatar id={id} size={40} label={`Ring ${Number(id.slice(5)) + 1}`} />
              </label>
            ))}
          </div>
        </fieldset>

        <div className="setting">
          <div>
            <b id="pfw-label">Wallet address</b>
            <p className="fine">Hidden keeps it off your profile. Your tickets stay public on Solana either way.</p>
          </div>
          <Choice
            name="pfw"
            value={walletVisibility}
            options={[
              ["public", "Shown"],
              ["hidden", "Hidden"],
            ]}
            onChange={setWallet}
          />
        </div>
        <div className="setting">
          <div>
            <b id="pfv-label">Profile</b>
            <p className="fine">Private: only you can open your profile and stats.</p>
          </div>
          <Choice
            name="pfv"
            value={profileVisibility}
            options={[
              ["public", "Public"],
              ["private", "Private"],
            ]}
            onChange={setVisibility}
          />
        </div>
        <div className="setting">
          <div>
            <b id="pfb-label">Leaderboards</b>
            <p className="fine">Leave you off the boards.</p>
          </div>
          <Choice
            name="pfb"
            value={hideFromBoards ? "off" : "on"}
            options={[
              ["on", "Show me"],
              ["off", "Leave me off"],
            ]}
            onChange={(v) => setHide(v === "off")}
          />
        </div>

        {serverError && !serverError.field && (
          <p className="note bad" role="alert">
            {serverError.text}
          </p>
        )}
        <div className="row-actions">
          <button type="submit" className="btn btn-primary" disabled={blocked}>
            {save.isPending ? "Saving…" : "Save profile"}
          </button>
        </div>
      </form>
    </div>
  );
}
