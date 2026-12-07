// Recompute a tournament's result and build its prize tree (ADR 0020). It runs the very same
// scoring file as the Worker (packages/shared/src/tournament-scoring.ts, loaded straight by Node
// 22, which strips the types), so anyone can repeat it from the public inputs.
//
//   node ops/tournament-score.mjs <id> --api https://<worker>           print standings, tree, root
//        [--upload]       POST the result to /api/v1/internal/tournaments/<id>/result
//   INDEXER_ADMIN_SECRET must be set for --api (the internal endpoints need it).
//
// Posting the root on chain (post_tournament_root) needs the ops key and is a separate step
// (docs/roadmap/HUMAN-NEEDED.md): this script prints the exact root and total to post and refuses
// to produce a tree whose leaves don't add up to the prize total.
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { canonicalRules, scoreTournament, splitPrizes } from "../packages/shared/src/tournament-scoring.ts";
import { prizeTree } from "./merkle.mjs";

const sha256 = (b) => createHash("sha256").update(b).digest();

/** Wallet strings in the standings are base58; the tree wants objects with toBuffer(). The Solana
 *  package lives in ops/node_modules (the crank's install), so it is loaded only when needed. */
const asKey = (wallet) => {
  const { PublicKey } = createRequire(new URL("./package.json", import.meta.url))("@solana/web3.js");
  return new PublicKey(wallet);
};

/** The standings and prize list for already-fetched inputs. Pure: no clock, no network. */
export function computeResult({ rules, window, entrants, rounds, tickets, prizeTotal, shares }) {
  // The Worker's prizeSharesSchema says the same: every share counts, and they can't pass 100%.
  if (shares.reduce((a, x) => a + x, 0) > 10_000) throw new Error("the prize shares add up to over 100%");
  const rows = scoreTournament(rules, { window, entrants, rounds, tickets });
  const paid = splitPrizes(rows, BigInt(prizeTotal), shares);
  const rankOf = new Map(rows.map((r) => [r.wallet, r.rank]));
  return { rows, paid: paid.map(([wallet, amount]) => ({ wallet, amount, rank: rankOf.get(wallet) })) };
}

/** The Worker's upload body for a prize list (tournament key = the escrow's address). */
export function resultBody(tournamentKey, paid, toKey = asKey, prizeTotal = undefined) {
  const prizes = paid.map((p) => ({ wallet: toKey(p.wallet), amount: p.amount }));
  const tree = prizeTree(tournamentKey, prizes);
  // post_tournament_root wants the leaves to add up to exactly the prize total: a smaller list
  // locks winners out, a larger one is refused by the Worker and by the chain.
  if (prizeTotal !== undefined && tree.total !== BigInt(prizeTotal)) {
    throw new Error(`the prizes add up to ${tree.total}, not the prize total ${prizeTotal}; refusing to build the list`);
  }
  return {
    root: tree.root.toString("hex"),
    total: tree.total.toString(),
    prizes: paid.map((p, i) => ({
      wallet: p.wallet,
      rank: p.rank,
      amount: p.amount.toString(),
      leaf: tree.leaves[i].toString("hex"),
      proof: tree.proofs[i].map((h) => h.toString("hex")),
    })),
  };
}

/** `rules_hash` on chain: sha256("safecrack-tournament-v1" | sha256(scoring file) | sha256(rules)). */
export function rulesHash(scoringFileBytes, rules) {
  return sha256(
    Buffer.concat([
      Buffer.from("safecrack-tournament-v1"),
      sha256(scoringFileBytes),
      sha256(Buffer.from(canonicalRules(rules))),
    ]),
  ).toString("hex");
}

async function fetchAll(api, id, part, secret) {
  const items = [];
  let cursor = "";
  let first;
  for (;;) {
    const url = `${api}/api/v1/internal/tournaments/${id}/inputs?part=${part}&cursor=${encodeURIComponent(cursor)}`;
    const res = await fetch(url, { headers: { authorization: `Bearer ${secret}` } });
    if (!res.ok) throw new Error(`${part}: ${res.status} ${await res.text()}`);
    const body = await res.json();
    first ??= body.tournament;
    items.push(...body.items);
    if (!body.next) return { tournament: first, items };
    cursor = body.next;
  }
}

async function main() {
  const [id, ...flags] = process.argv.slice(2);
  const arg = (name) => flags[flags.indexOf(name) + 1];
  const api = (arg("--api") ?? "").replace(/\/$/, "");
  const secret = process.env.INDEXER_ADMIN_SECRET;
  if (!id || !api || !secret) {
    console.error("usage: INDEXER_ADMIN_SECRET=... node ops/tournament-score.mjs <id> --api <url> [--upload]");
    process.exit(2);
  }
  const [entrants, rounds, tickets, zeroed] = await Promise.all(
    ["entrants", "rounds", "tickets", "zeroed"].map((p) => fetchAll(api, id, p, secret)),
  );
  const t = entrants.tournament;
  const zero = new Set(zeroed.items.map((z) => z.address));
  const full = JSON.parse(
    await (await fetch(`${api}/api/v1/tournaments/${id}`)).text(),
  ).tournament;
  const { rows, paid } = computeResult({
    rules: t.rules,
    window: { start: t.startsAt, end: t.endsAt },
    entrants: entrants.items,
    rounds: rounds.items.map((r) => ({
      address: r.address,
      lockTs: r.lockTs,
      resultMask: r.resultMask,
      offMask: JSON.parse(r.legs).reduce((m, l, i) => (l.kind === 4 ? m | (1 << i) : m), 0),
      settled: true,
    })),
    tickets: tickets.items.map((x) => ({ ...x, tail: !!x.tail, zeroed: zero.has(x.address) })),
    prizeTotal: full.prizeTotal,
    shares: full.prizeShares,
  });
  console.log(`${rows.filter((r) => r.qualified).length} ranked of ${rows.length} entrants`);
  for (const p of paid) console.log(`  rank ${p.rank}  ${p.wallet}  ${p.amount}`);
  if (!paid.length) return console.log("no prizes to publish");
  if (!full.chain) throw new Error("this tournament has no escrow yet (chain.address missing)");
  const body = resultBody(asKey(full.chain.address), paid, asKey, full.prizeTotal);
  console.log(`root ${body.root}\ntotal ${body.total}`);
  if (flags.includes("--upload")) {
    const res = await fetch(`${api}/api/v1/internal/tournaments/${id}/result`, {
      method: "POST",
      headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    console.log(res.ok ? "uploaded" : `upload refused: ${res.status} ${await res.text()}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
