// Sports slate rounds, run by the disclosed resolver key.
//
//   node resolve.mjs open <slate.json>
//       slate: { "lockAt": ISO time, "endAt": ISO time, "questions": [5 strings], "source": "where results come from" }
//       Opens the next sports round and saves the questions to slates/<id>.json,
//       which is published in the repo so anyone can see what each leg meant.
//
//   node resolve.mjs result <roundId> <YNYNY> <source text or URL>
//       Posts the result with a sha256 of the source, which is also saved in the slate file.
//
// The crank settles and pays the round once the result is posted. If the resolver
// never posts, anyone can void the round 3 days after it ends.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { PublicKey } from "@solana/web3.js";
import { BN, ROOT, connect, opsKeypair, loadKeypair, loadDeployment, roundPda, send, log } from "./lib.mjs";

const SLATES = join(ROOT, "ops/slates");
const ops = opsKeypair();
const resolver = loadKeypair("safecrack-resolver.json", "SAFECRACK_RESOLVER_KEY");
const { provider, program } = connect(ops);
const pool = new PublicKey(loadDeployment().sportsPool.address);
const slateFile = (id) => join(SLATES, `${id}.json`);

async function open(file) {
  const slate = JSON.parse(readFileSync(file, "utf8"));
  const lock = Math.floor(Date.parse(slate.lockAt) / 1000);
  const end = Math.floor(Date.parse(slate.endAt) / 1000);
  if (!(lock < end) || slate.questions?.length !== 5) throw new Error("need lockAt < endAt and 5 questions");
  const p = await program.account.pool.fetch(pool);
  const id = p.nextRound;
  const ix = await program.methods
    .openRound(id, new BN(lock), new BN(end))
    .accountsPartial({ pool, round: roundPda(pool, id), payer: ops.publicKey, authority: resolver.publicKey })
    .instruction();
  const sig = await send(provider, [ix], [resolver]);
  mkdirSync(SLATES, { recursive: true });
  writeFileSync(slateFile(id.toString()), JSON.stringify({ round: id.toNumber(), ...slate }, null, 2) + "\n");
  log(`opened sports round ${id}`, sig.slice(0, 12));
}

async function result(roundId, picks, source) {
  if (!/^[YN]{5}$/i.test(picks ?? "") || !source) throw new Error("usage: result <roundId> <YNYNY> <source>");
  const mask = [...picks.toUpperCase()].reduce((m, c, i) => (c === "Y" ? m | (1 << i) : m), 0);
  const hash = createHash("sha256").update(source).digest();
  const id = new BN(roundId);
  const ix = await program.methods
    .resolveManual(mask, [...hash])
    .accountsPartial({ pool, round: roundPda(pool, id), resolver: resolver.publicKey })
    .instruction();
  const sig = await send(provider, [ix], [resolver]);
  const f = slateFile(roundId);
  const slate = JSON.parse(readFileSync(f, "utf8"));
  writeFileSync(f, JSON.stringify({ ...slate, result: picks.toUpperCase(), resultSource: source, sourceSha256: hash.toString("hex") }, null, 2) + "\n");
  log(`resolved sports round ${roundId} as ${picks.toUpperCase()}`, sig.slice(0, 12));
}

const [cmd, ...args] = process.argv.slice(2);
try {
  if (cmd === "open") await open(args[0]);
  else if (cmd === "result") await result(...args);
  else console.log("usage: node resolve.mjs open <slate.json> | result <roundId> <YNYNY> <source>");
} catch (e) {
  console.error(e.message ?? e);
  process.exitCode = 1;
}
process.exit();
