import type { LegalDocument } from "./types";

export const terms: LegalDocument = {
  slug: "terms",
  title: "Terms of Service",
  summary: "The short version: Safecrack is a play-money game on Solana devnet. Nothing here has cash value.",
  sections: [
    {
      heading: "What Safecrack is",
      body: [
        "Safecrack is a game. Every 15 minutes a vault opens with five YES or NO calls on SOL and BTC. You buy a ticket with play-USDC, and tickets that get all five right share the pot. If no ticket is perfect, the pot rolls over to the next vault.",
        "It runs on Solana devnet, a test network. Devnet money is free and has no value.",
      ],
    },
    {
      heading: "Play-USDC has no cash value",
      bullets: [
        "Play-USDC is a game token. It cannot be sold, withdrawn or exchanged for money or anything else of value.",
        "Nothing you win can be cashed out. Winning only changes how much play-USDC you hold in the game.",
        "Devnet can be reset at any time. Balances, tickets and history can disappear, and we cannot bring them back.",
      ],
    },
    {
      heading: "Who can play",
      body: [
        "You must be 18 or older. When you first open the game we ask you to confirm it. This is a self-declaration. Safecrack does not check ID documents and does not run identity checks.",
        "If you are under 18, please do not use Safecrack.",
      ],
    },
    {
      heading: "Your wallet and your account",
      body: [
        "You play with a Solana wallet. A burner wallet is made in your browser when you start, or you can connect your own. You are responsible for keeping your wallet safe. We cannot recover a lost burner wallet or reverse a transaction.",
        "Signing in proves you hold a wallet. It does not give us control of it, and we never ask for your seed phrase.",
      ],
    },
    {
      heading: "How to behave",
      body: ["Follow the [community guidelines](/guidelines). In short:"],
      bullets: [
        "No spam, scams or links meant to trick people.",
        "No harassment, hate or threats.",
        "No farming: do not make many wallets to claim the faucet again and again, or to collect referral or quest rewards.",
        "No attacks on the game, the Worker, the program or other players. Tell us instead if you find a problem.",
      ],
    },
    {
      heading: "What we may do",
      body: [
        "To keep the game fair we may limit the faucet, hold a reward for review, remove posts, or restrict chat. When we do, we say so in the app and you can appeal from [your safety settings](/settings/safety). We do not quietly ban people.",
        "Tickets, results and payouts are decided by the Solana program on devnet. Our servers read the result, they do not decide it.",
      ],
    },
    {
      heading: "No promises",
      body: [
        "Safecrack is provided as it is. It is a project in progress, the network can be down or slow, and prices can come from an outside source that is wrong. We do not promise the game will always be available or free of mistakes.",
        "To the extent the law allows, we are not responsible for losses of play-USDC, missed tickets or any other loss from using a game that has no cash value.",
      ],
    },
    {
      heading: "Changes and contact",
      body: [
        "We may change these terms. When we do, the version date at the top changes and we ask you to accept the new version.",
        "A contact address will be added here before launch.",
      ],
    },
  ],
};
