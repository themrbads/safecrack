// Owned by workstream: sdk-webhooks. Turns a shared event envelope into the body of a webhook:
// public data only. Every wallet goes through getProfileCards as an anonymous viewer, so a player
// who hid their wallet is "Hidden player" with no wallet, no handle and no ticket address.
import { DEFAULT_AVATAR, type ProfileCard, type SafecrackEvent } from "@safecrack/shared";
import {
  HIDDEN_PLAYER_NAME,
  WEBHOOK_EVENT_TYPES,
  type WebhookEvent,
  type WebhookEventType,
  type WebhookPlayer,
  webhookBodySchemas,
} from "@safecrack/shared/webhooks";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import { getProfileCards } from "../profiles/cards";

export const isWebhookType = (t: string): t is WebhookEventType =>
  (WEBHOOK_EVENT_TYPES as readonly string[]).includes(t);

export function playerOf(card: ProfileCard | undefined): WebhookPlayer {
  // No card means we could not look the person up: treat them as hidden rather than guess.
  if (!card || card.walletHidden || !card.wallet) {
    return {
      hidden: true,
      displayName: HIDDEN_PLAYER_NAME,
      handle: null,
      avatar: DEFAULT_AVATAR,
      wallet: null,
    };
  }
  return {
    hidden: false,
    displayName: card.displayName,
    handle: card.handle,
    avatar: card.avatar,
    wallet: card.wallet,
  };
}

/** The wallet an event is about, when it has one (the only field a person can hide). */
function subjectWallet(e: SafecrackEvent): string | null {
  switch (e.type) {
    case "TicketSubmitted":
    case "TicketConfirmed":
    case "WinnerIdentified":
      return e.data.owner;
    case "AchievementUnlocked":
      return e.data.user;
    default:
      return null;
  }
}

/**
 * Build the delivery bodies for `events`, keeping only types in `wanted`. One profile lookup per
 * 90 wallets for the whole batch. An event that cannot be built (private achievement, a body that
 * fails its schema, a hidden wallet that leaked into the text) is skipped and logged, never sent.
 */
export async function formatEvents(
  env: Env,
  events: SafecrackEvent[],
  wanted: ReadonlySet<string>,
): Promise<WebhookEvent[]> {
  const picked = events.filter((e) => isWebhookType(e.type) && wanted.has(e.type));
  if (!picked.length) return [];
  const wallets = [...new Set(picked.map(subjectWallet).filter((w): w is string => !!w))];
  const cards = wallets.length
    ? await getProfileCards(env, wallets)
    : new Map<string, ProfileCard>();
  const out: WebhookEvent[] = [];
  for (const e of picked) {
    const wallet = subjectWallet(e);
    const card = wallet ? cards.get(wallet) : undefined;
    if (e.type === "AchievementUnlocked" && (!card || card.private)) continue; // profile content
    const body = buildBody(e, wallet ? playerOf(card) : null);
    if (!body) continue;
    const parsed = webhookBodySchemas[e.type as WebhookEventType].safeParse(body);
    if (!parsed.success) {
      log("warn", "webhooks.bad_body", { id: e.id, type: e.type });
      continue;
    }
    // Last line of defence: a hidden wallet must not appear anywhere in the text.
    const clean = parsed.data as WebhookEvent; // the schema strips fields it does not know
    if (wallet && card?.walletHidden && JSON.stringify(clean).includes(wallet)) {
      log("error", "webhooks.hidden_wallet_in_body", { id: e.id, type: e.type });
      continue;
    }
    out.push(clean);
  }
  return out;
}

function buildBody(e: SafecrackEvent, player: WebhookPlayer | null): WebhookEvent | null {
  const base = { id: e.id, version: 1 as const, occurredAt: e.occurredAt, source: e.source };
  const ticket = (t: string) => (player && !player.hidden ? t : null);
  switch (e.type) {
    case "VaultCreated":
      return { ...base, type: e.type, data: { pool: e.data.pool, poolId: e.data.poolId } };
    case "VaultOpened":
    case "VaultLocked":
    case "VaultSettled":
    case "PrizePoolUpdated":
    case "TournamentStarted":
    case "TournamentCompleted":
      return { ...base, type: e.type, data: e.data } as WebhookEvent;
    case "TicketSubmitted":
      if (!player) return null;
      return {
        ...base,
        type: e.type,
        data: {
          pool: e.data.pool,
          roundId: e.data.roundId,
          ...(e.data.round ? { round: e.data.round } : {}),
          picks: e.data.picks,
          player,
          ticket: ticket(e.data.ticket),
        },
      };
    case "TicketConfirmed":
      if (!player) return null;
      return {
        ...base,
        type: e.type,
        data: {
          pool: e.data.pool,
          roundId: e.data.roundId,
          ...(e.data.round ? { round: e.data.round } : {}),
          ...(e.data.picks !== undefined ? { picks: e.data.picks } : {}),
          player,
          ticket: ticket(e.data.ticket),
        },
      };
    case "WinnerIdentified":
      if (!player) return null;
      return {
        ...base,
        type: e.type,
        data: {
          pool: e.data.pool,
          roundId: e.data.roundId,
          ...(e.data.round ? { round: e.data.round } : {}),
          score: e.data.score,
          player,
          ticket: ticket(e.data.ticket),
        },
      };
    case "AchievementUnlocked":
      if (!player) return null;
      return { ...base, type: e.type, data: { achievementId: e.data.achievementId, player } };
    default:
      return null;
  }
}
