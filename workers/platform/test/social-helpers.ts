// Test helpers for the social-graph tables.
import { env } from "cloudflare:workers";
import { clearGraphCache } from "../src/social/graph";

const db = env.DB;

export async function resetSocial() {
  clearGraphCache();
  await db.batch(
    [
      "follows",
      "follow_counts",
      "follow_seen",
      "privacy_settings",
      "mutes",
      "activities",
      "player_discovery",
      "social_state",
    ].map((t) => db.prepare(`DELETE FROM ${t}`)),
  );
}
