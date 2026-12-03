// Print pool settings and the ops balance.
import { PublicKey } from "@solana/web3.js";
import * as L from "./lib.mjs";

const { program, connection } = L.connect(L.opsKeypair());
const d = L.loadDeployment();
for (const k of ["cryptoPool", "sportsPool"]) {
  const p = await program.account.pool.fetch(new PublicKey(d[k].address));
  console.log(k, {
    kind: p.kind, stake: p.stake.toString(), cut: p.posterCutBps, roundSecs: p.roundSecs,
    valve: p.valveRounds, firstLock: new Date(p.firstLockTs.toNumber() * 1000).toISOString(),
    nextRound: p.nextRound.toString(), carry: p.carry.toString(),
    legs: p.legs.map((l) => L.labelText(l.label)),
  });
}
console.log("ops SOL", (await connection.getBalance(L.opsKeypair().publicKey)) / 1e9);
process.exit(0);
