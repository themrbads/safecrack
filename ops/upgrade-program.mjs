// Upgrade the deployed Safecrack program from a built .so without the Solana
// CLI: write a buffer, extend the program data account if the new build is
// bigger, then swap it in. The upgrade authority is the devnet deployer key.
// Buffer rent comes back to the deployer at the end.
//
//   node upgrade-program.mjs <path/to/safecrack.so>            show the cost only
//   node upgrade-program.mjs <path/to/safecrack.so> --go       upgrade
//   node upgrade-program.mjs --close-buffer <address>          get a stuck buffer's rent back

import { readFileSync } from "node:fs";
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  SYSVAR_CLOCK_PUBKEY,
  SYSVAR_RENT_PUBKEY,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { PROGRAM_ID, loadKeypair, priority, rpcUrl, log } from "./lib.mjs";

const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const BUFFER_HEADER = 37; // enum tag + Option<authority>
const PROGRAMDATA_HEADER = 45; // enum tag + slot + Option<authority>
const CHUNK = 900; // bytes per write; keeps each transaction under 1232 bytes
const PARALLEL = 16;

const connection = new Connection(rpcUrl(), "confirmed");
const deployer = loadKeypair("safecrack-devnet-deployer.json", "SAFECRACK_DEPLOYER_KEY");
const programData = PublicKey.findProgramAddressSync([PROGRAM_ID.toBuffer()], LOADER)[0];

const u32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
};
const u64 = (n) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};

const ix = (keys, data) => new TransactionInstruction({ programId: LOADER, keys, data });
const w = (pubkey, isSigner = false) => ({ pubkey, isSigner, isWritable: true });
const r = (pubkey, isSigner = false) => ({ pubkey, isSigner, isWritable: false });

const initBuffer = (buffer) => ix([w(buffer), r(deployer.publicKey)], u32(0));
const write = (buffer, offset, bytes) =>
  ix([w(buffer), r(deployer.publicKey, true)], Buffer.concat([u32(1), u32(offset), u64(bytes.length), bytes]));
const upgrade = (buffer) =>
  ix(
    [w(programData), w(PROGRAM_ID), w(buffer), w(deployer.publicKey), r(SYSVAR_RENT_PUBKEY), r(SYSVAR_CLOCK_PUBKEY), r(deployer.publicKey, true)],
    u32(3),
  );
const close = (account) => ix([w(account), w(deployer.publicKey), r(deployer.publicKey, true)], u32(5));
const extend = (bytes) =>
  ix([w(programData), w(PROGRAM_ID), r(SystemProgram.programId), w(deployer.publicKey, true)], Buffer.concat([u32(6), u32(bytes)]));
// Newer loaders want the upgrade authority to sign extensions (ExtendProgramChecked).
const extendChecked = (bytes) =>
  ix(
    [w(programData), w(PROGRAM_ID), r(deployer.publicKey, true), r(SystemProgram.programId), w(deployer.publicKey, true)],
    Buffer.concat([u32(9), u32(bytes)]),
  );

const send = (ixs, signers = []) =>
  sendAndConfirmTransaction(connection, new Transaction().add(priority(), ...ixs), [deployer, ...signers], {
    commitment: "confirmed",
  });

if (process.argv[2] === "--close-buffer") {
  const sig = await send([close(new PublicKey(process.argv[3]))]);
  log("buffer closed", sig);
  process.exit(0);
}

const so = readFileSync(process.argv[2]);
const go = process.argv.includes("--go");
const current = await connection.getAccountInfo(programData);
if (!current) throw new Error("program data account not found");
const currentMax = current.data.length - PROGRAMDATA_HEADER;
const authority = new PublicKey(current.data.subarray(13, 45));
if (!authority.equals(deployer.publicKey)) throw new Error(`upgrade authority is ${authority.toBase58()}, not the deployer`);

const bufferRent = await connection.getMinimumBalanceForRentExemption(BUFFER_HEADER + so.length);
const grow = Math.max(0, so.length - currentMax);
const extendRent = grow
  ? (await connection.getMinimumBalanceForRentExemption(current.data.length + grow)) - current.lamports
  : 0;
const balance = await connection.getBalance(deployer.publicKey);
const sol = (l) => (l / 1e9).toFixed(4);
log(`new build ${so.length} bytes, program data holds ${currentMax}; grow by ${grow}`);
log(`buffer rent ${sol(bufferRent)} SOL (returned at the end), extend ${sol(Math.max(0, extendRent))} SOL (kept)`);
log(`deployer ${deployer.publicKey.toBase58()} has ${sol(balance)} SOL, needs about ${sol(bufferRent + Math.max(0, extendRent) + 5_000_000)}`);
if (!go) process.exit(0);
if (balance < bufferRent + Math.max(0, extendRent) + 5_000_000) throw new Error("not enough SOL on the deployer");

const buffer = Keypair.generate();
log("buffer", buffer.publicKey.toBase58(), "(if this run dies: node upgrade-program.mjs --close-buffer <it>)");
await send(
  [
    SystemProgram.createAccount({
      fromPubkey: deployer.publicKey,
      newAccountPubkey: buffer.publicKey,
      lamports: bufferRent,
      space: BUFFER_HEADER + so.length,
      programId: LOADER,
    }),
    initBuffer(buffer.publicKey),
  ],
  [buffer],
);

const offsets = [];
for (let o = 0; o < so.length; o += CHUNK) offsets.push(o);
let pending = offsets;
for (let attempt = 1; pending.length && attempt <= 5; attempt++) {
  const failed = [];
  for (let i = 0; i < pending.length; i += PARALLEL) {
    const batch = pending.slice(i, i + PARALLEL);
    const results = await Promise.allSettled(batch.map((o) => send([write(buffer.publicKey, o, so.subarray(o, o + CHUNK))])));
    results.forEach((res, j) => res.status === "rejected" && failed.push(batch[j]));
    if (i % (PARALLEL * 10) === 0) log(`written ${Math.min(i + PARALLEL, pending.length)}/${pending.length} (try ${attempt})`);
  }
  pending = failed;
}
if (pending.length) throw new Error(`${pending.length} chunks never landed; close the buffer and retry`);

// Check the buffer matches the file byte for byte before upgrading.
const written = await connection.getAccountInfo(buffer.publicKey);
if (!written.data.subarray(BUFFER_HEADER).equals(so)) throw new Error("buffer does not match the .so");
log("buffer verified");

if (grow) {
  try {
    await send([extend(grow)]);
  } catch (e) {
    log("ExtendProgram refused, trying ExtendProgramChecked:", e.message.slice(0, 120));
    await send([extendChecked(grow)]);
  }
  log(`program data extended by ${grow} bytes`);
}
const sig = await send([upgrade(buffer.publicKey)]);
log("upgraded", sig);
process.exit(0); // confirmations leave a websocket open that would keep node running
