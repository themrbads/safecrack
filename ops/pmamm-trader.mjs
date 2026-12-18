// Trade a Safecrack call market from the command line (devnet testing, ADR 0038).
//   node ops/pmamm-trader.mjs <key file in ~/.config/solana> buy <vault> <call 1-5> yes|no <amount>
//   node ops/pmamm-trader.mjs <key file> claim <vault> <call 1-5>
//   node ops/pmamm-trader.mjs <key file> show <vault>
// Amounts are whole collateral units (play-USDC or mUSDC). Quotes use the pm-AMM curve with
// the 2% fee and 1% slippage, the same math the app uses.
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { keyPath, loadDeployment } from "./lib.mjs";
import { makeClient } from "./pmamm-keeper.mjs";
import { callMarketId } from "./pmamm-lib.mjs";

const require = createRequire(import.meta.url);
const web3 = require("@solana/web3.js");
const { BN } = require("@anchor-lang/core");
const { capitalPhi, i80f48ToNumber, phi } = require("@pm-amm/sdk/math");

const [file, cmd, vault, call, side, amount] = process.argv.slice(2);
const path = keyPath(file);
if (!existsSync(path)) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(Array.from(web3.Keypair.generate().secretKey)), { mode: 0o600 });
}
const kp = web3.Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8"))));
const client = makeClient(kp);
const poolId = loadDeployment().cryptoPool.poolId;
const pda = (c) => client.marketPda(new BN(callMarketId(poolId, Number(vault), c).toString()));

// Exact buy quote (pm-AMM helpers): x = L(uΦ(u)+φ(u)−u), y = L(uΦ(u)+φ(u)), u = (y−x)/L.
function state(m, now = Math.floor(Date.now() / 1000)) {
  const end = m.endTs.toNumber();
  const l0 = i80f48ToNumber(m.lZero);
  const lEff = l0 * Math.sqrt(Math.max(end - now, 1));
  const lLast = l0 * Math.sqrt(Math.max(end - m.lastAccrualTs.toNumber(), 1));
  const k = lLast > 0 ? lEff / lLast : 0;
  const x = i80f48ToNumber(m.reserveYes) * k;
  const y = i80f48ToNumber(m.reserveNo) * k;
  return { x, y, L: lEff, price: lEff > 0 ? capitalPhi((y - x) / lEff) : 0.5 };
}
const base = (u) => u * capitalPhi(u) + phi(u);
function solve(f, t, inc) {
  let lo = -40, hi = 40;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (inc ? f(mid) < t : f(mid) > t) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}
function buyOut(m, yes, raw) {
  const { x, y, L } = state(m);
  const d = raw - Math.floor(raw * 0.02);
  if (yes) return Math.floor(d + (x - (y + d - L * solve(base, (y + d) / L, true))));
  const xn = x + d;
  return Math.floor(d + (y - (xn + L * solve((v) => base(v) - v, xn / L, false))));
}

if (cmd === "show") {
  for (let c = 0; c < 5; c++) {
    const m = await client.fetchMarket(pda(c));
    console.log(c + 1, pda(c).toBase58(), m ? `${(state(m).price * 100).toFixed(1)}% yes, resolved=${m.resolved} side=${m.winningSide}` : "none");
  }
} else if (cmd === "buy") {
  const market = pda(Number(call) - 1);
  const m = await client.fetchMarket(market);
  const raw = Math.round(Number(amount) * 1e6);
  const out = buyOut(m, side === "yes", raw);
  const sig = await client.send.swap(market, side === "yes" ? "usdcToYes" : "usdcToNo", raw, Math.floor(out * 0.99));
  const after = state(await client.fetchMarket(market));
  console.log(JSON.stringify({ wallet: kp.publicKey.toBase58(), market: market.toBase58(), side, amount, out: out / 1e6, yesAfter: after.price, sig }));
} else if (cmd === "claim") {
  const sig = await client.send.claimWinnings(pda(Number(call) - 1));
  console.log(JSON.stringify({ wallet: kp.publicKey.toBase58(), claim: sig }));
} else {
  console.log(kp.publicKey.toBase58());
}
