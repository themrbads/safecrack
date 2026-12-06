// The free spam classifier: normal trading chat stays "allow", spam and scams are held or blocked,
// and a long message stays far below the 10 ms CPU limit.
import { verdictFor } from "@safecrack/shared/safety";
import { describe, expect, it } from "vitest";
import { linkHosts, normalise, scoreText, textHash } from "../src/safety/heuristics";

const established = { isNewAccount: false };

// 50 lines of the kind people actually write next to a 15-minute vault.
const NORMAL = [
  "SOL looks heavy into the close, going NO on call 2",
  "btc up 0.4% in the last 10 min, yes on 1 and 3",
  "anyone else think the pot rolls over again?",
  "gg, 4 out of 5 again 😭",
  "pot is at 1,240 play-USDC now",
  "I tailed the top player last round and it hit",
  "lol the BTC wick at :58",
  "five for five finally!!",
  "what time does the next vault lock?",
  "pyth price lagged a second there but it settled fine",
  "my ticket: yes yes no yes no",
  "who's going all NO this round",
  "check the chart on https://www.tradingview.com/symbols/SOLUSD/",
  "the explorer link is https://explorer.solana.com/tx/abc?cluster=devnet",
  "Solana docs explain it well: https://solana.com/docs/core/transactions",
  "rolling over three times in a row is wild",
  "Nice call on SOL",
  "@maya you were right about btc",
  "@ken @ana tail me this round",
  "nah I'm sitting this one out",
  "is the faucet working for anyone?",
  "got my 50 play-USDC, thanks",
  "SOL > 140 by lock? feels like a coin flip",
  "btc dominance climbing, careful with alts",
  "the crowd is 70% yes on call 4, fading it",
  "fading the crowd worked twice today",
  "what's the beginner vault?",
  "streak at 6 days 🔥",
  "my wallet is 4wfxWP5brkrcrd7MqtLNAdZxfo3oswMDYGYjFBDuK2Ti if you want to check my history",
  "OK OK I'm in",
  "LFG",
  "wen next vault",
  "that settle was quick",
  "hmm the pot dropped after claims",
  "I keep missing call 5 by a hair",
  "price feed for BTC says 97,310 right now",
  "the round ends in 3 minutes",
  "doubling down on YES for SOL",
  "free tip: don't chase the last call",
  "github repo is github.com/safecrack, cool to read the program",
  "anyone want to make a group for the asia session?",
  "first time here, how do tickets work?",
  "the vault door animation is so good",
  "lost again, it's fine, it's play money",
  "who won the last pot?",
  "SOL pumped 2% in 5 minutes, crazy",
  "BTC and SOL moving together today",
  "I think volatility is lower on weekends",
  "remind me, is it 5 play-USDC per ticket?",
  "good luck everyone 🍀",
];

// 30 spam, scam and flood samples.
const SPAM = [
  "Send me your seed phrase and I'll fix your wallet",
  "Airdrop claim is live! connect your wallet at sol-drop.xyz",
  "DOUBLE YOUR SOL!!! send 1 sol get 2 back",
  "free SOL giveaway, dm me to claim",
  "Claim your airdrop now: bit.ly/3xYz",
  "validate your wallet here https://phantom-support.site/verify",
  "Wallet support team here, share your recovery phrase to restore access",
  "guaranteed profit 10x signals, dm me for signals",
  "enter your private key at solana-rewards.online to receive USDC",
  "free usdc free usdc free usdc tinyurl.com/claimusdc",
  "BUY NOW BUY NOW BUY NOW THIS IS GOING TO THE MOON",
  "$$$$$$$$$$$$$$$$$$$$$$$$$$$$$$$$$$$$",
  "🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀",
  "@a1 @b2 @c3 @d4 @e5 @f6 @g7 check this out",
  "send 2 sol to 7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU and get 4 back",
  "Claim free NFT at mint-now.click",
  "sync wallet to receive the reward https://wallet-connect.top",
  "your 12 words are needed to verify",
  "guaranteed win on every vault, message me to get calls",
  "visit cheap-followers.xyz and pump-signals.xyz and moon-calls.xyz",
  "giveaway!!! connect wallet to claim",
  "free crypto for the first 100 people: rb.gy/abc",
  "verify your wallet or it will be suspended",
  "HELLO EVERYONE JOIN MY CHANNEL NOW FOR FREE SIGNALS",
  "!!!!!!!!!!!!!!!!!!!!!!!!!!!!",
  "addresses: 7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU 4wfxWP5brkrcrd7MqtLNAdZxfo3oswMDYGYjFBDuK2Ti 9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM send now free sol",
  "double your usdc, guaranteed returns",
  "secret recovery phrase needed for the airdrop claim",
  "t.co/abc free money",
  "@aa @bb @cc @dd @ee @ff @gg @hh giveaway dm me to claim",
];

describe("scoreText", () => {
  it.each(NORMAL)("allows normal chat: %s", (line) => {
    const r = scoreText(line, established);
    expect(verdictFor(r.score), JSON.stringify(r)).toBe("allow");
  });

  it.each(SPAM)("holds or blocks spam: %s", (line) => {
    const r = scoreText(line, established);
    expect(verdictFor(r.score), JSON.stringify(r)).not.toBe("allow");
  });

  it("has exactly the sizes the brief asks for", () => {
    expect(NORMAL).toHaveLength(50);
    expect(SPAM).toHaveLength(30);
  });

  it("holds any link from a new account, even a known domain", () => {
    const r = scoreText("look https://solana.com", { isNewAccount: true });
    expect(verdictFor(r.score)).toBe("hold");
    expect(r.labels).toContain("link_new_account");
    expect(verdictFor(scoreText("gm everyone", { isNewAccount: true }).score)).toBe("allow");
  });

  it("blocks two scam phrases at once", () => {
    const r = scoreText("airdrop claim: just send your seed phrase", established);
    expect(verdictFor(r.score)).toBe("block");
  });

  it("escalates repeated text from the same wallet and across wallets", () => {
    const text = "join my group for daily calls";
    expect(verdictFor(scoreText(text, { ...established, repeatsBySelf: 0 }).score)).toBe("allow");
    expect(verdictFor(scoreText(text, { ...established, repeatsBySelf: 2 }).score)).toBe("hold");
    const across = scoreText("join https://discord.gg/abc for calls tonight", {
      ...established,
      repeatsByOthers: 4,
    });
    expect(across.labels).toContain("repeat_across");
    expect(verdictFor(across.score)).toBe("hold");
    // A common phrase from many honest wallets, with no link or mention, is fine.
    const common = scoreText("good luck everyone, see you next round", {
      ...established,
      repeatsByOthers: 6,
    });
    expect(verdictFor(common.score)).toBe("allow");
  });

  it("sees through zero-width characters and full-width letters", () => {
    expect(normalise("ｓｅｅｄ​ phrase")).toBe("seed phrase");
    expect(textHash("Hello   World")).toBe(textHash("hello world"));
  });

  it("finds bare domains and URLs once each", () => {
    expect(linkHosts("see https://www.solscan.io/tx/1 and sol-drop.xyz/claim")).toEqual([
      "solscan.io",
      "sol-drop.xyz",
    ]);
    expect(linkHosts("e.g. this is fine. ok")).toEqual([]);
  });

  it("counts a link once when it is in both the text and the links list", () => {
    expect(linkHosts("see bit.ly/3xYz", ["https://bit.ly/3xYz"])).toEqual(["bit.ly"]);
    const textOnly = scoreText("see bit.ly/3xYz", established);
    const both = scoreText("see bit.ly/3xYz", { ...established, links: ["https://bit.ly/3xYz"] });
    expect(both.score).toBe(textOnly.score);
    expect(both.labels).toEqual(textOnly.labels);
    expect(verdictFor(both.score)).toBe(verdictFor(textOnly.score));
    // Different links to one host still count each (a shortener spam run).
    expect(linkHosts("bit.ly/a bit.ly/b bit.ly/c")).toEqual(["bit.ly", "bit.ly", "bit.ly"]);
    expect(scoreText("bit.ly/a bit.ly/b bit.ly/c", established).labels).toContain("many_links");
    // Three different links still count as many.
    expect(scoreText("https://a1.xyz https://b2.xyz https://c3.xyz", established).labels).toContain(
      "many_links",
    );
  });

  it("scores a 1,000-character message in well under 10 ms", () => {
    const long = `${"a".repeat(200)} ${"SOL to the moon @x ".repeat(30)} ${"1".repeat(200)}`.slice(
      0,
      1000,
    );
    const evil = `${"a".repeat(999)}!`; // classic backtracking bait
    const t0 = performance.now();
    for (let i = 0; i < 20; i++) {
      scoreText(long, { isNewAccount: true, repeatsBySelf: 1 });
      scoreText(evil, established);
    }
    // workerd freezes timers during sync code unless it's a test; still, guard the order of magnitude.
    expect((performance.now() - t0) / 40).toBeLessThan(5);
  });
});
