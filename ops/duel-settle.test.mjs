import assert from "node:assert/strict";
import { test } from "node:test";
import { PublicKey } from "@solana/web3.js";
import { DUEL, MAX_DUELS_PER_SWEEP, settleable } from "./duel-settle.mjs";

const key = (n) => new PublicKey(Buffer.alloc(32, n));
const duel = (n, state, round) => ({ publicKey: key(n), account: { state, round: key(round) } });

test("settles accepted duels whose round settled or was voided", () => {
  const rounds = new Map([[key(100).toBase58(), 1], [key(101).toBase58(), 2]]);
  const got = settleable([duel(1, DUEL.ACCEPTED, 100), duel(2, DUEL.ACCEPTED, 101)], rounds);
  assert.equal(got.length, 2);
});

test("leaves open duels, open rounds and unknown rounds alone", () => {
  const rounds = new Map([[key(100).toBase58(), 1], [key(102).toBase58(), 0]]);
  const got = settleable(
    [duel(1, DUEL.OPEN, 100), duel(2, DUEL.ACCEPTED, 102), duel(3, DUEL.ACCEPTED, 103)],
    rounds,
  );
  assert.deepEqual(got, []);
});

test("takes at most a bounded batch per sweep", () => {
  const rounds = new Map([[key(100).toBase58(), 1]]);
  const many = Array.from({ length: MAX_DUELS_PER_SWEEP + 5 }, (_, i) => duel(i + 1, DUEL.ACCEPTED, 100));
  assert.equal(settleable(many, rounds).length, MAX_DUELS_PER_SWEEP);
});
