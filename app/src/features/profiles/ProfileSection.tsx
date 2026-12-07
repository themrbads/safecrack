// The "Profile" block on the You tab: claim a handle, open your page and stats. Behind `profiles`.

import { useState } from "react";
import "./profiles.css";
import { Link } from "react-router";
import { ApiError, useProfile } from "./api";
import { Avatar } from "./Avatar";
import { EditProfileSheet } from "./EditProfileSheet";
import { nameOf } from "./ProfilePage";

export function ProfileSection() {
  const q = useProfile("me");
  const [editing, setEditing] = useState(false);
  const signedOut = q.error instanceof ApiError && q.error.status === 401;
  return (
    <>
      <h3 className="sub-head">Profile</h3>
      {q.isPending ? (
        <p className="fine">Loading…</p>
      ) : signedOut ? (
        <p className="fine">Sign in below to claim a handle and see your stats.</p>
      ) : q.error ? (
        <p className="fine">{q.error.message}</p>
      ) : (
        <div className="profile-row">
          <Avatar id={q.data.profile.avatar} size={44} />
          <div>
            <b>{nameOf(q.data.profile)}</b>
            <p className="fine">{q.data.profile.handle ? `/u/${q.data.profile.handle}` : "No handle yet"}</p>
          </div>
          <div className="row-actions">
            <button type="button" className="btn btn-ghost btn-small" onClick={() => setEditing(true)}>
              {q.data.profile.handle ? "Edit profile" : "Claim a handle"}
            </button>
            <Link className="btn btn-ghost btn-small" to={`/u/${q.data.profile.handle ?? q.data.profile.wallet}`}>
              View profile
            </Link>
            <Link className="btn btn-ghost btn-small" to="/me/stats">
              Your stats
            </Link>
          </div>
        </div>
      )}
      {editing && q.data && <EditProfileSheet profile={q.data.profile} onClose={() => setEditing(false)} />}
    </>
  );
}
