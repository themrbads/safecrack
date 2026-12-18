// Owned by workstream: solana-extras. Turns bot data and events into Telegram text and Discord
// embeds. Pure functions (no I/O), so `sdk-webhooks` can call them as delivery formatters.
import type { BotData, LeaderView, VaultView } from "./data";

export const BRAND_COLOR = 0xe7b24a;
const usd = (n: number) => `${Number.isInteger(n) ? n : n.toFixed(2)} play-USDC`;
const pct = (x: number) => `${Math.round(x * 100)}%`;

export function untilText(ts: number | null, now: number): string {
  if (ts === null) return "soon";
  const s = ts - now;
  if (s <= 0) return "now";
  if (s < 90) return `${s} s`;
  if (s < 5400) return `${Math.round(s / 60)} min`;
  return `${Math.round(s / 3600)} h`;
}

export function vaultLine(v: VaultView, now: number): string {
  if (v.state === "none") return "No vault is open yet. Check back in a minute.";
  const id = v.roundId === null ? "" : ` #${v.roundId}`;
  if (v.state === "open") {
    return `Vault${id} is open. Locks in ${untilText(v.lockTs, now)}. ${v.tickets} ticket${v.tickets === 1 ? "" : "s"}, pot ${usd(v.pot)}.`;
  }
  if (v.state === "void") return `Vault${id} was voided and refunded.`;
  return `Vault${id} settled. Pot was ${usd(v.pot)}, ${v.tickets} ticket${v.tickets === 1 ? "" : "s"}.`;
}

export function potLine(v: VaultView): string {
  if (v.state === "none") return "No pot yet.";
  return `Pot: ${usd(v.pot)} (${v.tickets} ticket${v.tickets === 1 ? "" : "s"} at ${usd(v.stake)} each).`;
}

export function leadersLines(l: readonly LeaderView[]): string[] {
  return l.map((x) => `${x.rank}. ${x.name} (${pct(x.accuracy)} on ${x.tickets} tickets)`);
}

export type Command = "vault" | "pot" | "leaders";

export function telegramText(cmd: Command, data: BotData, link: string, now: number): string {
  if (cmd === "vault") return `${vaultLine(data.vault, now)}\n${link}`;
  if (cmd === "pot") return `${potLine(data.vault)}\n${link}`;
  const lines = leadersLines(data.leaders);
  return lines.length
    ? `Top players this week\n${lines.join("\n")}\n${link}`
    : `No leaderboard yet this week.\n${link}`;
}

export interface Embed {
  title: string;
  description?: string;
  url?: string;
  color: number;
  fields?: { name: string; value: string; inline?: boolean }[];
}

export function discordEmbed(cmd: Command, data: BotData, link: string, now: number): Embed {
  if (cmd === "vault") {
    return {
      title: "Current vault",
      description: vaultLine(data.vault, now),
      url: link,
      color: BRAND_COLOR,
    };
  }
  if (cmd === "pot") {
    return { title: "The pot", description: potLine(data.vault), url: link, color: BRAND_COLOR };
  }
  const lines = leadersLines(data.leaders);
  return {
    title: "Top players this week",
    description: lines.length ? lines.join("\n") : "No leaderboard yet this week.",
    url: link,
    color: BRAND_COLOR,
  };
}

/** A settled-vault post for a subscribed chat or a Discord channel webhook (no wallets in it). */
export interface SettledPost {
  roundId: number | null;
  pot: number;
  winners: number;
  tickets: number;
  link: string;
}

export function settledText(p: SettledPost): string {
  const id = p.roundId === null ? "" : ` #${p.roundId}`;
  const outcome =
    p.winners > 0
      ? `${p.winners} perfect ticket${p.winners === 1 ? "" : "s"} split the pot.`
      : "No perfect ticket, so the pot rolls over.";
  return `Vault${id} settled. ${outcome} Pot ${usd(p.pot)}.${p.link ? `\n${p.link}` : ""}`;
}

export function settledEmbed(p: SettledPost): Embed {
  return {
    title: `Vault${p.roundId === null ? "" : ` #${p.roundId}`} settled`,
    description:
      p.winners > 0
        ? `${p.winners} perfect ticket${p.winners === 1 ? "" : "s"} split the pot.`
        : "No perfect ticket, so the pot rolls over.",
    url: p.link,
    color: BRAND_COLOR,
    fields: [
      { name: "Pot", value: usd(p.pot), inline: true },
      { name: "Tickets", value: String(p.tickets), inline: true },
    ],
  };
}
