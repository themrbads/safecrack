import "./share.css";
import { normalizeReferralCode } from "@safecrack/shared/share";
import { useEffect, useState } from "react";
import { Link, Navigate, useParams } from "react-router";
import { Vault } from "../../components/Vault";
import { useFlag } from "../../lib/flags";
import { useShare } from "./useShare";
import { referralsApi, rememberCode } from "./referral";

/** /r/:code: keep the code, say what Safecrack is, send them to the vault. */
export function InviteLanding() {
  const on = useFlag("referrals");
  const raw = useParams().code ?? "";
  const [campaign, setCampaign] = useState<string | null>(null);
  const code = on ? normalizeReferralCode(raw) : null;
  useEffect(() => {
    if (!code) return;
    rememberCode(code);
    referralsApi<{ valid: boolean; campaign: { name: string; live: boolean } | null }>(`/referrals/code/${code}`)
      .then((r) => setCampaign(r.valid && r.campaign ? r.campaign.name : null))
      .catch(() => setCampaign(null));
  }, [code]);
  // Flag off, or a code that can't be one of ours: the normal app.
  if (!code) return <Navigate to="/" replace />;
  return (
    <section className="page invite" aria-labelledby="inv-h">
      <Vault />
      <header className="page-head">
        <h2 id="inv-h">You're invited to Safecrack</h2>
        <p>Five yes-or-no calls on SOL and BTC every 15 minutes. Get all five right and you split the pot.</p>
        {campaign && <p className="fine">Part of {campaign}.</p>}
      </header>
      <p className="fine">Devnet play money: your wallet gets 50.00 play-USDC free. Sign in on the You tab so your friend gets credit.</p>
      <div className="row-actions">
        <Link to="/" className="btn btn-primary">
          Make your calls
        </Link>
        <Link to="/you" className="btn btn-ghost">
          Sign in
        </Link>
      </div>
    </section>
  );
}

interface Stats {
  code: string;
  counts: { pending: number; qualified: number; rejected: number };
  rejected: Record<string, number>;
  campaigns: { id: string; name: string; code: string; pending: number; qualified: number; live: boolean }[];
}

const REASON: Record<string, string> = {
  self_referral: "your own wallet",
  linked_wallet: "a wallet linked to yours",
  existing_player: "already playing",
  same_ip_bucket: "same network as you",
};

/** /me/invites: my link and code, how my invites are doing, and the rules. */
export function InvitesPage() {
  const on = useFlag("referrals");
  const share = useShare();
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!on) return;
    referralsApi<Stats>("/referrals/me")
      .then(setStats)
      .catch((e: Error & { status?: number }) =>
        setError(e.status === 401 ? "Sign in on the You tab to get your invite link." : e.message),
      );
  }, [on]);
  if (!on) return <Navigate to="/" replace />;
  const link = stats ? `${location.origin}${import.meta.env.BASE_URL}play/r/${stats.code}` : null;
  return (
    <section className="page invites" aria-labelledby="invites-h">
      <header className="page-head">
        <h2 id="invites-h">Invite friends</h2>
        <p>When a friend you invite plays their first ticket, you both get XP. Play money only: invites never pay out play-USDC.</p>
      </header>
      {error && (
        <p className="note" role="status">
          {error} {error.startsWith("Sign in") && <Link to="/you">Go to You</Link>}
        </p>
      )}
      {!stats && !error && <p className="empty">Loading your invites…</p>}
      {stats && link && (
        <>
          <div className="invite-link">
            <span className="label">Your link</span>
            <input readOnly className="mono" value={link} onFocus={(e) => e.currentTarget.select()} aria-label="Your invite link" />
            <span className="fine">
              Code <span className="mono">{stats.code}</span>
            </span>
          </div>
          <div className="row-actions">
            {share.enabled ? (
              <button type="button" className="btn btn-primary" onClick={() => share.open({ kind: "invite", code: stats.code })}>
                Share your link
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void navigator.clipboard?.writeText(link).catch(() => undefined)}
              >
                Copy your link
              </button>
            )}
          </div>
          <dl className="ledger">
            <div>
              <dt>Played</dt>
              <dd className="num">{stats.counts.qualified}</dd>
            </div>
            <div>
              <dt>Signed up</dt>
              <dd className="num">{stats.counts.pending}</dd>
            </div>
            <div>
              <dt>Didn't count</dt>
              <dd className="num">{stats.counts.rejected}</dd>
            </div>
          </dl>
          {Object.keys(stats.rejected).length > 0 && (
            <p className="fine">
              Didn't count:{" "}
              {Object.entries(stats.rejected)
                .map(([r, n]) => `${n} ${REASON[r] ?? r}`)
                .join(", ")}
              .
            </p>
          )}
          {stats.campaigns.length > 0 && (
            <>
              <h3 className="sub-head">Campaigns</h3>
              <ul className="campaigns">
                {stats.campaigns.map((c) => (
                  <li key={c.id}>
                    {c.name} · <span className="mono">{c.code}</span> · {c.qualified} played
                    {c.live ? "" : " · ended"}
                  </li>
                ))}
              </ul>
            </>
          )}
          <h3 className="sub-head">How invites count</h3>
          <ul className="rules">
            <li>Your friend opens your link, then signs in. The first link they opened is the one that counts.</li>
            <li>It counts once their first ticket is on chain.</li>
            <li>Your own wallets, wallets linked to yours, people already playing and people on your network don't count.</li>
            <li>Up to 20 new invites a day. Rewards are XP and badges, never play-USDC.</li>
          </ul>
        </>
      )}
      <p>
        <Link to="/you">Back to You</Link>
      </p>
    </section>
  );
}

/** For the You tab: a link to /me/invites when referrals are on. */
export function InvitesEntry() {
  const on = useFlag("referrals");
  if (!on) return null;
  return (
    <p>
      <Link to="/me/invites" className="btn btn-ghost">
        Invite friends
      </Link>
    </p>
  );
}
