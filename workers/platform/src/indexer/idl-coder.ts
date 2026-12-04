// Owned by workstream: indexer. A tiny Borsh decoder driven by idl/safecrack.json, so the
// indexer decodes instructions, Anchor events and accounts without a Solana SDK (bundle and
// CPU stay small). When chain-v2 adds instructions or events, updating the IDL is enough.
// TODO(indexer): switch account decoding to @safecrack/shared accounts.ts once platform-core
// merges it (`wt sync`); instructions and events stay here.
import idl from "../../../../idl/safecrack.json";

export const PROGRAM_ID: string = idl.address;

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const INDEX = new Map([...ALPHABET].map((c, i) => [c, i]));

export function base58Encode(bytes: Uint8Array): string {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  const digits: number[] = [];
  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i] as number;
    for (let j = 0; j < digits.length; j++) {
      carry += (digits[j] as number) << 8;
      digits[j] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }
  let out = "1".repeat(zeros);
  for (let i = digits.length - 1; i >= 0; i--) out += ALPHABET[digits[i] as number];
  return out;
}

export function base58Decode(text: string): Uint8Array {
  let zeros = 0;
  while (zeros < text.length && text[zeros] === "1") zeros++;
  const bytes: number[] = [];
  for (let i = zeros; i < text.length; i++) {
    const v = INDEX.get(text[i] as string);
    if (v === undefined) throw new Error("bad base58");
    let carry = v;
    for (let j = 0; j < bytes.length; j++) {
      carry += (bytes[j] as number) * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  const out = new Uint8Array(zeros + bytes.length);
  for (let i = 0; i < bytes.length; i++) out[zeros + i] = bytes[bytes.length - 1 - i] as number;
  return out;
}

export function base64Decode(text: string): Uint8Array {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

type IdlType =
  | string
  | { array: [IdlType, number] }
  | { defined: { name: string } }
  | { option: IdlType }
  | { vec: IdlType };
interface IdlField {
  name: string;
  type: IdlType;
}

const typeDefs = new Map<string, IdlField[]>(
  (idl.types as { name: string; type: { kind: string; fields?: IdlField[] } }[]).map((t) => [
    t.name,
    t.type.fields ?? [],
  ]),
);

/** Decoded values: integers up to 32 bits are numbers, 64-bit ones bigint, pubkeys base58. */
export type Value = number | bigint | boolean | string | Value[] | { [k: string]: Value } | null;

class Reader {
  private view: DataView;
  constructor(
    private bytes: Uint8Array,
    public offset = 0,
  ) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  private need(n: number) {
    if (this.offset + n > this.bytes.length) throw new Error("borsh: out of bounds");
  }

  read(type: IdlType): Value {
    if (typeof type === "string") return this.prim(type);
    if ("array" in type) {
      const [inner, len] = type.array;
      if (inner === "u8") {
        this.need(len);
        const out = Array.from(this.bytes.subarray(this.offset, this.offset + len));
        this.offset += len;
        return out;
      }
      return Array.from({ length: len }, () => this.read(inner));
    }
    if ("vec" in type) {
      const len = this.prim("u32") as number;
      return Array.from({ length: len }, () => this.read(type.vec));
    }
    if ("option" in type) return this.prim("u8") ? this.read(type.option) : null;
    return this.struct(type.defined.name);
  }

  struct(name: string): { [k: string]: Value } {
    const fields = typeDefs.get(name);
    if (!fields) throw new Error(`idl: unknown type ${name}`);
    return this.fields(fields);
  }

  fields(fields: IdlField[]): { [k: string]: Value } {
    const out: { [k: string]: Value } = {};
    for (const f of fields) out[f.name] = this.read(f.type);
    return out;
  }

  private prim(t: string): Value {
    const o = this.offset;
    const size: Record<string, number> = {
      u8: 1,
      i8: 1,
      bool: 1,
      u16: 2,
      i16: 2,
      u32: 4,
      i32: 4,
      u64: 8,
      i64: 8,
      pubkey: 32,
    };
    const n = size[t];
    if (n === undefined) throw new Error(`idl: unsupported type ${t}`);
    this.need(n);
    this.offset += n;
    switch (t) {
      case "u8":
        return this.view.getUint8(o);
      case "i8":
        return this.view.getInt8(o);
      case "bool":
        return this.view.getUint8(o) !== 0;
      case "u16":
        return this.view.getUint16(o, true);
      case "i16":
        return this.view.getInt16(o, true);
      case "u32":
        return this.view.getUint32(o, true);
      case "i32":
        return this.view.getInt32(o, true);
      case "u64":
        return this.view.getBigUint64(o, true);
      case "i64":
        return this.view.getBigInt64(o, true);
      default:
        return base58Encode(this.bytes.subarray(o, o + 32));
    }
  }
}

const discKey = (bytes: ArrayLike<number>) => Array.from(bytes).slice(0, 8).join(",");

interface IdlIx {
  name: string;
  discriminator: number[];
  accounts: { name: string }[];
  args: IdlField[];
}

const instructions = new Map(
  (idl.instructions as unknown as IdlIx[]).map((ix) => [discKey(ix.discriminator), ix]),
);
const events = new Map(
  (idl.events as { name: string; discriminator: number[] }[]).map((e) => [
    discKey(e.discriminator),
    e.name,
  ]),
);
const accountsByDisc = new Map(
  (idl.accounts as { name: string; discriminator: number[] }[]).map((a) => [
    discKey(a.discriminator),
    a.name,
  ]),
);

export interface DecodedIx {
  name: string;
  args: { [k: string]: Value };
  /** Account name (from the IDL) to address. Optional accounts that were omitted are absent. */
  accounts: Record<string, string>;
}

/** Decode program instruction data (base58, as in `getTransaction` json encoding). */
export function decodeInstruction(data: string, accountKeys: string[]): DecodedIx | null {
  const bytes = base58Decode(data);
  const ix = instructions.get(discKey(bytes));
  if (!ix) return null;
  const reader = new Reader(bytes, 8);
  const args = reader.fields(ix.args);
  const accounts: Record<string, string> = {};
  ix.accounts.forEach((a, i) => {
    const key = accountKeys[i];
    // Anchor marks an omitted optional account by passing the program id itself.
    if (key !== undefined && key !== PROGRAM_ID) accounts[a.name] = key;
  });
  return { name: ix.name, args, accounts };
}

/** Decode one Anchor event from a `Program data: <base64>` log line payload. */
export function decodeEvent(base64: string): { name: string; data: { [k: string]: Value } } | null {
  let bytes: Uint8Array;
  try {
    bytes = base64Decode(base64);
  } catch {
    return null;
  }
  const name = events.get(discKey(bytes));
  if (!name) return null;
  return { name, data: new Reader(bytes, 8).struct(name) };
}

/** Decode a program account (base64 data) into its IDL struct, or null if unknown. */
export function decodeAccount(
  base64: string,
): { name: string; data: { [k: string]: Value } } | null {
  const bytes = base64Decode(base64);
  const name = accountsByDisc.get(discKey(bytes));
  if (!name) return null;
  return { name, data: new Reader(bytes, 8).struct(name) };
}
