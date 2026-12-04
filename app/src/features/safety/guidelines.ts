// The community rules shown on /guidelines and before a first post, message or join.
// Bump GUIDELINES_VERSION in packages/shared/src/safety.ts when this changes in substance.
export const GUIDELINES: { title: string; body: string }[] = [
  { title: "Be a good neighbour", body: "No harassment, hate, threats or sexual content. Disagree with a call, not with a person." },
  {
    title: "No scams",
    body: 'No fake giveaways, no "send SOL and get double back", no links that ask for a seed phrase or a wallet signature.',
  },
  { title: "Keep private things private", body: "Don't share anyone's real name, address or messages without their say-so." },
  { title: "No spam", body: "No repeated posts, link floods or mass mentions. New accounts have lower limits until they play a vault." },
  { title: "This is play money", body: "Safecrack runs on devnet with play-USDC. Nothing here is financial advice." },
  {
    title: "What moderators do",
    body: "They can remove a post, warn, mute or ban. You always see why, and you can appeal once. A different moderator decides.",
  },
];
