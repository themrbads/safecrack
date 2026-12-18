import type { LegalDocument } from "./types";

export const responsiblePlay: LegalDocument = {
  slug: "responsible-play",
  title: "Responsible play",
  summary: "Safecrack is play money. You are still in charge of how long and how much you play.",
  sections: [
    {
      heading: "It is play money",
      body: [
        "Play-USDC has no cash value and cannot be withdrawn. Even so, a game can take more time than you meant to give it. These tools are here to help you stay in charge.",
      ],
    },
    {
      heading: "Tools you can use",
      bullets: [
        "Daily ticket limit: the most tickets you can buy in one day (UTC). Lowering your limit applies at once. Raising or removing it takes effect after 24 hours.",
        "Session reminder: a quiet note after 30, 60 or 90 minutes of playing. You pick the time, or turn it off.",
        "Cool-off: no tickets for 24 hours, 7 days or 30 days. Once you start it, it cannot be ended early, not by you and not by us.",
      ],
    },
    {
      heading: "Set them up",
      body: ["Open [Responsible play in settings](/settings/play-limits). You will see exactly when each limit or cool-off ends."],
    },
    {
      heading: "What the tools cannot do",
      body: [
        "Limits work inside Safecrack. The game itself lives on Solana devnet, and a transaction you send from outside the app cannot be blocked without changing the program. A limit helps you only as long as you use the app. If you want a real break, step away.",
        "A limit is tied to your wallet. A different wallet has its own settings.",
      ],
    },
    {
      heading: "No pressure",
      body: [
        "Safecrack does not send streak warnings or countdown nudges, and a day off never costs you anything. Take a break whenever you like.",
      ],
    },
    {
      heading: "If play stops feeling fun",
      body: [
        "If gaming is affecting your sleep, work, studies or mood, talk to someone you trust. These services are free and confidential:",
      ],
      bullets: [
        "[Gamblers Anonymous](https://www.gamblersanonymous.org)",
        "[BeGambleAware](https://www.begambleaware.org)",
        "[National Problem Gambling Helpline (US): 1-800-522-4700](https://www.ncpgambling.org/help-treatment/)",
      ],
    },
  ],
};
