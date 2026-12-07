// Registers the /vault, /pot and /leaders slash commands for the Safecrack Discord app.
// Needs two values from the Discord developer portal, passed as environment variables so they
// never land in the repo or the shell history of a shared machine:
//   DISCORD_APP_ID, DISCORD_BOT_TOKEN
// Run once (and again if the commands below change):
//   DISCORD_APP_ID=... DISCORD_BOT_TOKEN=... node scripts/discord-register.mjs
// Add --dry-run to print what would be sent without calling Discord. The token is never printed.

const COMMANDS = [
  { name: "vault", description: "The open vault: its calls, the pot and the time left", type: 1 },
  { name: "pot", description: "How big the pot is right now", type: 1 },
  { name: "leaders", description: "This week's top players by accuracy", type: 1 },
];

const dry = process.argv.includes("--dry-run");
const appId = process.env.DISCORD_APP_ID;
const token = process.env.DISCORD_BOT_TOKEN;

if (dry) {
  console.log(JSON.stringify(COMMANDS, null, 2));
  process.exit(0);
}
if (!appId || !token) {
  console.error("Set DISCORD_APP_ID and DISCORD_BOT_TOKEN (see docs/roadmap/HUMAN-NEEDED.md).");
  process.exit(1);
}
if (!/^\d{5,25}$/.test(appId)) {
  console.error("DISCORD_APP_ID should be the numeric application id.");
  process.exit(1);
}

// PUT replaces the whole list of global commands, so running it twice is safe.
const res = await fetch(`https://discord.com/api/v10/applications/${appId}/commands`, {
  method: "PUT",
  headers: { authorization: `Bot ${token}`, "content-type": "application/json" },
  body: JSON.stringify(COMMANDS),
});
if (!res.ok) {
  console.error(`Discord refused the commands (HTTP ${res.status}). Check the app id and the bot token.`);
  process.exit(1);
}
const done = await res.json();
console.log(`Registered ${done.length} commands: ${done.map((c) => `/${c.name}`).join(", ")}`);
