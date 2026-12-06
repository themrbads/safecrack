// Shared helpers for the devnet scripts: connection, keys, program client,
// PDAs and the deployment record in deployments/devnet.json.

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import anchor from "@anchor-lang/core";
import { failoverFetch } from "./rpc-failover.mjs";
import {
  Connection,
  Keypair,
  PublicKey,
  ComputeBudgetProgram,
  Transaction,
} from "@solana/web3.js";

const { AnchorProvider, Program, Wallet, BN } = anchor;
export { BN };

const here = dirname(fileURLToPath(import.meta.url));
export const ROOT = join(here, "..");
export const IDL = JSON.parse(readFileSync(join(ROOT, "idl/safecrack.json"), "utf8"));
export const PROGRAM_ID = new PublicKey(IDL.address);
export const DEPLOYMENT_FILE = join(ROOT, "deployments/devnet.json");

export const PYTH = {
  SOL: {
    account: new PublicKey("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE"),
    feedId: "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
  },
  BTC: {
    account: new PublicKey("4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo"),
    feedId: "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43",
  },
};

export const LEG = { UP: 0, BEATS: 1, MOVES: 2, MANUAL: 3 };
export const ROUND = { OPEN: 0, SETTLED: 1, VOID: 2 };
export const NONE = new BN("18446744073709551615");
export const USDC = 1_000_000;

const CONFIG_DIR = join(homedir(), ".config");

// Key files, env vars and the RPC file made before the rename to Safecrack keep their
// potshot names, so every lookup falls back to the old name and existing setups keep working.
const legacy = (name) => name.replace(/^safecrack/, "potshot").replace(/^SAFECRACK_/, "POTSHOT_");

/** RPC URL: $RPC_URL, else the private Helius file, else public devnet. */
export function rpcUrl() {
  if (process.env.RPC_URL) return process.env.RPC_URL;
  for (const dir of ["safecrack", legacy("safecrack")]) {
    const f = join(CONFIG_DIR, dir, "devnet-rpc.url");
    if (existsSync(f)) return readFileSync(f, "utf8").trim();
  }
  return "https://api.devnet.solana.com";
}

/** ~/.config/solana/<file>, or the same key under its old potshot- name if only that exists. */
export function keyPath(file) {
  const path = join(CONFIG_DIR, "solana", file);
  const old = join(CONFIG_DIR, "solana", legacy(file));
  return !existsSync(path) && existsSync(old) ? old : path;
}

/** Load a keypair from $<ENV> (JSON array) or ~/.config/solana/<file>. */
export function loadKeypair(file, envName) {
  const env = envName && (process.env[envName] || process.env[legacy(envName)]);
  const raw = env || readFileSync(keyPath(file), "utf8");
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw)));
}

export const opsKeypair = () => loadKeypair("safecrack-ops.json", "SAFECRACK_OPS_KEY");

/** RPC_URLS="url1,url2" (preferred first), else the single `rpcUrl()`. Only the crank asks for failover. */
export function rpcUrls() {
  const list = (process.env.RPC_URLS ?? "").split(",").map((u) => u.trim()).filter(Boolean);
  return list.length ? list : [rpcUrl()];
}

export function connect(signer, { failover = false } = {}) {
  const urls = failover ? rpcUrls() : [rpcUrl()];
  const connection =
    urls.length > 1
      ? new Connection(urls[0], { commitment: "confirmed", fetch: failoverFetch(urls, { log: (m) => log(m) }) })
      : new Connection(urls[0], "confirmed");
  const provider = new AnchorProvider(connection, new Wallet(signer), {
    commitment: "confirmed",
  });
  const program = new Program(IDL, provider);
  return { connection, provider, program };
}

export function loadDeployment() {
  return existsSync(DEPLOYMENT_FILE) ? JSON.parse(readFileSync(DEPLOYMENT_FILE, "utf8")) : null;
}

export function saveDeployment(d) {
  writeFileSync(DEPLOYMENT_FILE, JSON.stringify(d, null, 2) + "\n");
}

const u16le = (n) => Buffer.from(new Uint16Array([n]).buffer);
const u64le = (n) => new BN(n).toArrayLike(Buffer, "le", 8);

export const poolPda = (creator, poolId) =>
  PublicKey.findProgramAddressSync([Buffer.from("pool"), creator.toBuffer(), u16le(poolId)], PROGRAM_ID)[0];
export const vaultPda = (pool) =>
  PublicKey.findProgramAddressSync([Buffer.from("vault"), pool.toBuffer()], PROGRAM_ID)[0];
export const roundPda = (pool, id) =>
  PublicKey.findProgramAddressSync([Buffer.from("round"), pool.toBuffer(), u64le(id)], PROGRAM_ID)[0];
export const ticketPda = (round, owner, picks) =>
  PublicKey.findProgramAddressSync(
    [Buffer.from("ticket"), round.toBuffer(), owner.toBuffer(), Buffer.from([picks])],
    PROGRAM_ID,
  )[0];

export function label(text) {
  const out = new Array(48).fill(0);
  Buffer.from(text, "utf8").subarray(0, 48).forEach((b, i) => (out[i] = b));
  return out;
}

export const labelText = (bytes) => Buffer.from(bytes).toString("utf8").replace(/\0+$/, "");

/** Small priority fee so crank transactions land when devnet is busy. */
export const priority = () => ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 20_000 });

export async function send(provider, ixs, signers = []) {
  const tx = new Transaction().add(priority(), ...ixs);
  return provider.sendAndConfirm(tx, signers, { commitment: "confirmed" });
}

/** All tickets of a round (offset 8 = Ticket.round). Needs an RPC that allows getProgramAccounts. */
export async function ticketsOfRound(program, round) {
  return program.account.ticket.all([{ memcmp: { offset: 8, bytes: round.toBase58() } }]);
}

export const now = () => Math.floor(Date.now() / 1000);
export const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
