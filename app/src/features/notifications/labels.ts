// Plain names for the preferences screen. The kinds themselves come from the API.
import type { KindInfo, NotifyKind } from "./api";

export const KIND_LABELS: Record<NotifyKind, string> = {
  community_post: "New posts in communities",
  comment: "Comments on your posts",
  reply: "Replies to you",
  reaction_summary: "Reactions to your posts",
  mention: "Mentions",
  dm: "Direct messages",
  dm_request: "Message requests",
  group_invite: "Group invites",
  community_announcement: "Community announcements",
  community_invite: "Community invites",
  tournament_invite: "Tournament invites",
  tournament_announcement: "Tournament news",
  challenge_invite: "Challenges",
  team_invite: "Team invites",
  friend_activity: "Friend activity",
  followed_activity: "Players you follow",
  new_follower: "New followers",
  follow_request: "Follow requests",
  new_vault: "A new vault opens",
  result_ready: "Your result is ready",
  partner_announcement: "Partner announcements",
  moderation_notice: "Moderation notices",
  appeal_result: "Appeal results",
  weekly_summary: "Weekly summary",
  system: "Safecrack news",
};

export const SECTION_LABELS: Record<KindInfo["section"], string> = {
  game: "Your vaults",
  social: "People",
  chat: "Messages",
  community: "Communities",
  competition: "Competitions",
  account: "Your account",
};
export const SECTION_ORDER: KindInfo["section"][] = ["game", "social", "chat", "community", "competition", "account"];

/** "5 min ago", "3 h ago", "Mon 4 Dec": short and plain. */
export function ago(thenSecs: number, nowMs = Date.now()): string {
  const s = Math.max(0, Math.floor(nowMs / 1000 - thenSecs));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} d ago`;
  return new Date(thenSecs * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/** "09:30" <-> minutes after midnight, for the quiet-hours time inputs. */
export const toTime = (mins: number) => `${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`;
export const fromTime = (t: string) => {
  const [h = "0", m = "0"] = t.split(":");
  return Number(h) * 60 + Number(m);
};
