// Owned by workstream: solana-extras. Claim flow for a non-transferable Token-2022 credential
// (ADR 0034 D4). The platform hot key signs the mint ONLY after the player's wallet has signed a
// message naming the achievement and wallet, and (for a hidden-wallet player) a sentence saying
// the wallet will be publicly linked to the achievement. Safe to retry: the mint address is derived
// from (achievement, wallet), the claim row is written first, and the chain is checked before sending.
import { ACHIEVEMENTS, achievementById } from "@safecrack/shared";
import { type Address, address, createKeyPairSignerFromPrivateKeyBytes } from "@solana/kit";
import { verifyEd25519 } from "../auth/siws";
import { nowSecs } from "../lib/db";
import type { Env } from "../lib/env";
import { HOT_KEY_MIN_LAMPORTS } from "../lib/game/budget";
import { ApiException } from "../lib/errors";
import { log } from "../lib/log";
import { refundLimit, spendBudget } from "../lib/rate-limit";
import { credentialCostLamports, type CredentialText } from "./token2022";

export const CREDENTIALS_PER_DAY = 20;
/** The signed message may be this old (or this far ahead). */
export const MESSAGE_MAX_SKEW_SECS = 300;
/** A claim stuck "pending" this long may be retried (the first request died mid-way). */
export const PENDING_RETRY_SECS = 120;

export const PUBLIC_LINK_LINE =
  "I understand this credential publicly links my wallet to this achievement.";
export const HIDDEN_WALLET_LINE =
  "My wallet is hidden on Safecrack. I choose to reveal it for this credential.";

export interface ClaimMessageInput {
  achievement: string;
  wallet: string;
  issuedAt: number;
  hidden: boolean;
}

/** The exact text the player signs. The server rebuilds it, so nothing can be added or dropped. */
export function claimMessage(i: ClaimMessageInput): string {
  return [
    "Safecrack credential claim",
    `Achievement: ${i.achievement}`,
    `Wallet: ${i.wallet}`,
    `Issued: ${i.issuedAt}`,
    PUBLIC_LINK_LINE,
    ...(i.hidden ? [HIDDEN_WALLET_LINE] : []),
  ].join("\n");
}

export interface CredentialDef {
  id: string;
  name: string;
  description: string;
  tier: string;
  /** "season" badges are the limited collectible (F8.5.05); the rest are achievement credentials. */
  kind: "achievement" | "season";
}

/** The definition behind an earned id (`id` or `id@season`), or null if it is not claimable. */
export function credentialDef(earnedId: string): CredentialDef | null {
  const def = achievementById(earnedId);
  if (!def) return null;
  const season = earnedId.includes("@") ? earnedId.split("@")[1] : null;
  return {
    id: earnedId,
    name: season ? `${def.name} (${season})` : def.name,
    description: def.description,
    tier: def.tier,
    kind: def.seasonal ? "season" : "achievement",
  };
}
export const CLAIMABLE_IDS = new Set(ACHIEVEMENTS.map((a) => a.id));

/** On-chain text. Names are short on purpose: every byte is rent. */
export function credentialText(def: CredentialDef, mint: string, origin: string): CredentialText {
  return {
    name: def.name.slice(0, 32),
    symbol: "SAFE",
    uri: `${origin}/api/v1/credentials/${mint}.json`,
  };
}

/** Same mint address for the same (achievement, wallet), so a retry cannot mint twice. */
export async function deriveMint(secret: string, achievement: string, wallet: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const seed = new Uint8Array(
    await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(`credential-mint:${achievement}:${wallet}`),
    ),
  );
  return createKeyPairSignerFromPrivateKeyBytes(seed);
}

/** What the claim needs from the chain, so tests can fake it and the route can use kit. */
export interface ChainPort {
  accountExists(addr: Address): Promise<boolean>;
  hotLamports(): Promise<bigint>;
  /** Builds, signs and sends the mint transaction; returns its signature once confirmed. */
  mint(args: {
    achievement: string;
    wallet: Address;
    mint: Awaited<ReturnType<typeof deriveMint>>;
    text: CredentialText;
  }): Promise<string>;
}

export interface ClaimInput {
  wallet: string;
  achievement: string;
  issuedAt: number;
  signature: Uint8Array;
  /** The player ticked "I know my hidden wallet will be linked". Required when the wallet is hidden. */
  confirmHidden: boolean;
  origin: string;
}

export interface ClaimDeps {
  env: Pick<Env, "DB" | "NONCE_SECRET" | "RATE_LIMITER">;
  chain: ChainPort;
  /** Defaults to Date.now(). */
  now?: number;
}

export interface ClaimResult {
  state: "minted";
  mint: string;
  signature: string | null;
  already: boolean;
}

interface ClaimRow {
  mint: string;
  state: string;
  signature: string | null;
  created_at: number;
}

export async function isWalletHidden(db: D1Database, wallet: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT wallet_visibility FROM profiles WHERE wallet = ?")
    .bind(wallet)
    .first<{ wallet_visibility: string }>();
  return row?.wallet_visibility === "hidden";
}

export async function hasEarned(
  db: D1Database,
  wallet: string,
  achievement: string,
): Promise<boolean> {
  const row = await db
    .prepare("SELECT 1 x FROM achievements_earned WHERE wallet = ? AND achievement_id = ?")
    .bind(wallet, achievement)
    .first();
  return row !== null;
}

export async function claimCredential(deps: ClaimDeps, input: ClaimInput): Promise<ClaimResult> {
  const { env, chain } = deps;
  const now = Math.floor((deps.now ?? Date.now()) / 1000);
  const def = credentialDef(input.achievement);
  if (!def) throw new ApiException("bad_request", "Unknown achievement");
  if (!env.NONCE_SECRET)
    throw new ApiException("upstream_unavailable", "Credentials are not set up yet");
  if (Math.abs(now - input.issuedAt) > MESSAGE_MAX_SKEW_SECS) {
    throw new ApiException("bad_request", "That claim message is too old, sign a new one");
  }

  const hidden = await isWalletHidden(env.DB, input.wallet);
  // Hidden wallet: the player must have said yes. This is checked before the signature so the UI
  // can show the warning, and the sentence is inside the signed text so it cannot be skipped.
  if (hidden && !input.confirmHidden) {
    throw new ApiException(
      "conflict",
      "Your wallet is hidden. Claiming links it publicly to this achievement. Confirm to continue.",
      { code: "hidden_wallet_confirm_required" },
    );
  }
  const text = claimMessage({
    achievement: input.achievement,
    wallet: input.wallet,
    issuedAt: input.issuedAt,
    hidden,
  });
  const ok = await verifyEd25519(
    address(input.wallet),
    input.signature,
    new TextEncoder().encode(text),
  );
  if (!ok) throw new ApiException("unauthorized", "The signature does not match this claim");
  if (!(await hasEarned(env.DB, input.wallet, input.achievement))) {
    throw new ApiException("forbidden", "You have not earned this achievement");
  }

  const mint = await deriveMint(env.NONCE_SECRET, input.achievement, input.wallet);
  const existing = await env.DB.prepare(
    "SELECT mint, state, signature, created_at FROM credential_claims WHERE achievement = ? AND wallet = ?",
  )
    .bind(input.achievement, input.wallet)
    .first<ClaimRow>();
  if (existing?.state === "minted") {
    return { state: "minted", mint: existing.mint, signature: existing.signature, already: true };
  }

  // Take the claim: insert, or re-take a failed one, or a pending one that went quiet.
  const lock = await env.DB.prepare(
    `INSERT INTO credential_claims (achievement, wallet, mint, state, reveal_ack, created_at)
     VALUES (?, ?, ?, 'pending', ?, ?)
     ON CONFLICT(achievement, wallet) DO UPDATE SET state = 'pending', created_at = excluded.created_at, reveal_ack = excluded.reveal_ack
     WHERE credential_claims.state = 'failed' OR (credential_claims.state = 'pending' AND credential_claims.created_at <= ?)`,
  )
    .bind(
      input.achievement,
      input.wallet,
      mint.address,
      hidden ? 1 : 0,
      now,
      now - PENDING_RETRY_SECS,
    )
    .run();
  if (lock.meta.changes === 0)
    throw new ApiException("conflict", "This claim is already being processed");

  const finish = async (signature: string | null) => {
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE credential_claims SET state = 'minted', signature = ?, minted_at = ? WHERE achievement = ? AND wallet = ?",
      ).bind(signature, now, input.achievement, input.wallet),
      env.DB.prepare(
        "UPDATE achievements_earned SET credential_ref = ? WHERE wallet = ? AND achievement_id = ?",
      ).bind(mint.address, input.wallet, input.achievement),
      // Ecosystem quests count this: the mint is on chain, so no client can claim it falsely. The
      // id is deterministic, so a retry writes nothing new.
      env.DB.prepare(
        `INSERT INTO progression_events (id, wallet, type, occurred_at, data, created_at)
         VALUES (?, ?, 'ecosystem.credential.claimed', ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
      ).bind(
        `credential:${input.achievement}:${input.wallet}`,
        input.wallet,
        now,
        JSON.stringify({ achievement: input.achievement, mint: mint.address, signature }),
        now,
      ),
    ]);
    return { state: "minted" as const, mint: mint.address, signature, already: false };
  };
  const fail = async () => {
    await env.DB.prepare(
      "UPDATE credential_claims SET state = 'failed' WHERE achievement = ? AND wallet = ? AND state = 'pending'",
    )
      .bind(input.achievement, input.wallet)
      .run();
  };

  let budgetSpent = false;
  try {
    // A retry after a timeout: the chain may already have it. Check before spending anything.
    if (await chain.accountExists(mint.address)) return await finish(existing?.signature ?? null);

    const meta = credentialText(def, mint.address, input.origin);
    if ((await chain.hotLamports()) < HOT_KEY_MIN_LAMPORTS + credentialCostLamports(meta)) {
      throw new ApiException(
        "upstream_unavailable",
        "Credentials are paused: the platform key is low on devnet SOL",
      );
    }
    await spendBudget(env as Env, "credential", CREDENTIALS_PER_DAY);
    budgetSpent = true;
    const signature = await chain.mint({
      achievement: input.achievement,
      wallet: address(input.wallet),
      mint,
      text: meta,
    });
    log("info", "credential.minted", {
      achievement: input.achievement,
      mint: mint.address,
      signature,
    });
    return await finish(signature);
  } catch (err) {
    // The send may have landed even though we saw an error; the next attempt checks the chain first.
    await fail();
    if (budgetSpent && err instanceof ApiException)
      await refundLimit(env as Env, "budget:credential");
    throw err;
  }
}
