import type { LegalDocument } from "./types";

export const privacy: LegalDocument = {
  slug: "privacy",
  title: "Privacy Policy",
  summary: "What Safecrack stores, why, for how long, and how to get a copy of it.",
  sections: [
    {
      heading: "The short version",
      bullets: [
        "We keep the least we need to run a game. No ID documents, no real name, no email address, no phone number.",
        "Your wallet address and what you do on the blockchain are public by nature. We read them from the chain.",
        "IP addresses are only kept as a daily salted hash, which cannot be turned back into an address.",
        "You can download your data from [your safety settings](/settings/safety).",
      ],
    },
    {
      heading: "What we store",
      bullets: [
        "Your wallet address, and when you first and last signed in.",
        "Your profile choices: handle, display name, avatar, and your privacy switches (for example, hiding your wallet).",
        "Tickets and results, read from Solana devnet. These are public on the chain and we copy them to run the stats and leaderboards.",
        "What you post and send: discussion posts, chat messages, reactions, follows, blocks, and the community or group you join.",
        "Safety records: reports you send, reports about you, moderator actions and appeals.",
        "Your settings: notifications, play limits, reminders and cool-off.",
        "Which version of the guidelines and of these legal pages you accepted, and when.",
        "A daily salted hash of your IP address, used only to limit abuse such as farming the faucet. The salt changes every day, so a hash from one day cannot be matched with another day.",
      ],
    },
    {
      heading: "What we do not collect",
      bullets: [
        "ID documents, photos of you, or any identity check. Safecrack does not do KYC.",
        "Your seed phrase or private key. A burner wallet's key stays in your browser.",
        "Precise location.",
      ],
    },
    {
      heading: "Cookies and analytics",
      body: [
        "We use one cookie, to keep you signed in. See the [cookie note](/legal/cookies).",
        "We use PostHog, a product analytics service, to count visits and find bugs. When you use the app, PostHog can link events to your public wallet address. Inputs are masked in session replays. If your browser sends Do Not Track or Global Privacy Control, analytics stay off.",
      ],
    },
    {
      heading: "How long we keep it",
      body: ["Some data is removed on a schedule by a job that runs every hour:"],
      bullets: [
        "Closed reports: 180 days after they were handled.",
        "Text of removed content: 30 days after removal. After that only a record that it happened remains.",
        "The moderation log: 365 days.",
        "Held content nobody reviewed: 14 days.",
        "Deleted post and message bodies: 30 days.",
        "Your profile, settings and posts stay until you ask us to remove them. Chain data stays on the chain.",
      ],
    },
    {
      heading: "Your rights",
      body: [
        "You can ask what we hold about you, ask for a copy, and ask us to fix or remove it. Depending on where you live, laws such as the Nigeria Data Protection Act 2023, the GDPR and the California CCPA give you these rights.",
        "To get a copy now, use Download my data in [your safety settings](/settings/safety). You can also see where you are signed in there and sign out everywhere.",
        "A delete-my-account button is not built yet. Until it is, a removal request is handled by a person. A contact address will be added here before launch. We cannot erase anything written to Solana devnet, because nobody can.",
      ],
    },
    {
      heading: "Who sees your data",
      body: [
        "Cloudflare hosts Safecrack and stores its data. PostHog gets analytics events. A Solana RPC provider relays the transactions you send. We do not sell data and we do not show ads.",
      ],
    },
    {
      heading: "Children",
      body: [
        "Safecrack is for adults. If you are under 18, please do not use it. If you think a child has used it, tell us and we will remove their data.",
      ],
    },
    {
      heading: "Changes",
      body: ["If this policy changes, the version date at the top changes and we ask you to accept the new version."],
    },
  ],
};
