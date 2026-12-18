// What the landing page says is live and what is coming. This is the ONE place to change it.
//
// At the freeze, flip `status` to "live" for anything that is on at production (or back to "soon"),
// and nothing else needs editing: the product tour shows every "live" feature, the roadmap shows
// every "soon" one, and both sections hide themselves when empty. Only mark a feature "live" once
// a person can use it on the production site with no flag or URL trick.

export type FeatureStatus = "live" | "soon";

export type FeatureArea = "play" | "players" | "community" | "compete" | "build";

/** The drawing shown on a live feature's card in the tour (see landing-tour.ts). */
export type FeatureArt = "vault" | "ticket" | "tail" | "faucet" | "history" | "verify";

export interface Feature {
  id: string;
  area: FeatureArea;
  title: string;
  /** One or two plain sentences. Say what it does, never promise winnings. */
  blurb: string;
  status: FeatureStatus;
  /** Only used when the feature is live. */
  art?: FeatureArt;
}

export const AREAS: readonly { id: FeatureArea; title: string; blurb: string }[] = [
  { id: "play", title: "Play", blurb: "The core game." },
  { id: "players", title: "Players", blurb: "Your record, and how you compare." },
  { id: "community", title: "Community", blurb: "Talk, group up, follow people." },
  { id: "compete", title: "Compete", blurb: "More ways to play for the pot." },
  { id: "build", title: "Smart and open", blurb: "Help while you play, and ways to build on Safecrack." },
];

export const FEATURES: readonly Feature[] = [
  // ---- live at production today: the classic game ----
  {
    id: "vaults",
    area: "play",
    title: "A vault every 15 minutes",
    blurb:
      "A new vault opens all day. Five yes-or-no calls on SOL and BTC. All five right splits the pot, and if nobody gets there the pot carries over.",
    status: "live",
    art: "vault",
  },
  {
    id: "tickets",
    area: "play",
    title: "Tickets with five calls",
    blurb: "One ticket is five calls for 5.00 play-USDC. Set them, lock the ticket, and watch each call settle as prices move.",
    status: "live",
    art: "ticket",
  },
  {
    id: "tail",
    area: "play",
    title: "Tail a ticket",
    blurb: "Copy another player's five calls with one tap. If your copy gets all five, they get 5% of your share for the call.",
    status: "live",
    art: "tail",
  },
  {
    id: "faucet",
    area: "play",
    title: "Free play-USDC",
    blurb:
      "Your browser makes a throwaway devnet wallet and gets 50.00 play-USDC to start. No sign-up, no SOL, and you can top up for free.",
    status: "live",
    art: "faucet",
  },
  {
    id: "history",
    area: "players",
    title: "Your ticket history",
    blurb: "Every ticket you have locked, with each call, what landed and what you were paid.",
    status: "live",
    art: "history",
  },
  {
    id: "verify",
    area: "play",
    title: "Verify it yourself",
    blurb: "Every vault, ticket and payout is on the Solana devnet explorer. The rules and the code are public.",
    status: "live",
    art: "verify",
  },

  // ---- coming soon: not on the production site yet ----
  {
    id: "profiles",
    area: "players",
    title: "Player profiles",
    blurb: "A page with your handle, your record and your streaks, and a say in what others can see.",
    status: "soon",
  },
  {
    id: "leaderboards",
    area: "players",
    title: "Leaderboards",
    blurb: "Daily, weekly and all-time rankings, so you can see how your calls stack up.",
    status: "soon",
  },
  {
    id: "insights",
    area: "players",
    title: "Insights",
    blurb: "How the crowd is leaning on each call, and where your own calls tend to land.",
    status: "soon",
  },
  {
    id: "notifications",
    area: "players",
    title: "Notifications",
    blurb: "A heads-up when a vault you are in settles, so you do not have to keep the page open.",
    status: "soon",
  },
  {
    id: "discussions",
    area: "community",
    title: "Discussions",
    blurb: "Talk through a vault with other players, under each result.",
    status: "soon",
  },
  {
    id: "communities",
    area: "community",
    title: "Communities",
    blurb: "Public and private groups with their own posts, events and shared results.",
    status: "soon",
  },
  {
    id: "chat",
    area: "community",
    title: "Chat",
    blurb: "Live rooms during a vault, and direct messages with people you follow.",
    status: "soon",
  },
  {
    id: "teams",
    area: "community",
    title: "Teams",
    blurb: "Play as a group and compare results against other teams.",
    status: "soon",
  },
  {
    id: "modes",
    area: "compete",
    title: "Special vault modes",
    blurb: "Vaults beside the classic one, such as SOL-only or BTC-only, each with its rules shown before you play.",
    status: "soon",
  },
  {
    id: "tournaments",
    area: "compete",
    title: "Tournaments",
    blurb: "Scheduled competitions across many vaults, with standings and prizes.",
    status: "soon",
  },
  {
    id: "duels",
    area: "compete",
    title: "Head-to-head duels",
    blurb: "Challenge one player to the same five calls and see who is closer.",
    status: "soon",
  },
  {
    id: "assistant",
    area: "build",
    title: "AI assistant",
    blurb: "Plain-language answers about how a vault works and how you have been playing.",
    status: "soon",
  },
  {
    id: "api",
    area: "build",
    title: "Public API",
    blurb: "Read vaults, results and rankings from your own app or bot.",
    status: "soon",
  },
  {
    id: "embeds",
    area: "build",
    title: "Embeds",
    blurb: "Put a live vault on another site with one snippet.",
    status: "soon",
  },
];

export const featuresByStatus = (status: FeatureStatus, list: readonly Feature[] = FEATURES): Feature[] =>
  list.filter((f) => f.status === status);
