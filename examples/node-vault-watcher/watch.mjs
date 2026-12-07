// Prints the open vault's pot and time left every 10 seconds. Node 20 or newer, no packages.
//   SAFECRACK_URL=https://your-safecrack-site SAFECRACK_KEY=sk_test_... node watch.mjs
// SAFECRACK_URL is the address of the Safecrack site you use (the one the portal is on). The key is optional.
//
// Reads the same public data the widget shows (/api/v1/embed/vault), and checks your key with
// /api/v1/public/health so you see which tier it runs under. Keep the key on a server.

if (!process.env.SAFECRACK_URL) {
  console.error("Set SAFECRACK_URL to the address of your Safecrack site, e.g. SAFECRACK_URL=https://example.com node watch.mjs");
  process.exit(1);
}
const base = process.env.SAFECRACK_URL.replace(/\/$/, "");
const key = process.env.SAFECRACK_KEY;
const EVERY_MS = 10_000;

const left = (secs) => `${Math.floor(secs / 60)}:${String(Math.max(0, secs) % 60).padStart(2, "0")}`;

async function show() {
  const res = await fetch(`${base}/api/v1/embed/vault`);
  if (res.status === 429) {
    const wait = Number(res.headers.get("retry-after")) || 30;
    console.log(`Slow down: waiting ${wait}s`);
    return wait * 1000;
  }
  if (!res.ok) throw new Error(`The server answered ${res.status}`);
  const { now, vault } = await res.json();
  if (!vault) console.log("No vault is open yet.");
  else console.log(`Vault #${vault.id} ${vault.state}: pot ${vault.pot.toFixed(2)} play-USDC, ${vault.tickets} tickets, ${left(vault.lockTs - now)} to lock`);
  return EVERY_MS;
}

if (key) {
  const health = await fetch(`${base}/api/v1/public/health`, { headers: { Authorization: `Bearer ${key}` } }).catch(() => null);
  if (health?.ok) console.log("Key works:", JSON.stringify(await health.json()));
  else console.log(`Key check failed (${health?.status ?? "no answer"}). The widget data below needs no key.`);
}

for (;;) {
  let wait = EVERY_MS;
  try {
    wait = await show();
  } catch (e) {
    console.log(`Could not read the vault: ${e.message}. Trying again.`);
  }
  await new Promise((r) => setTimeout(r, wait));
}
