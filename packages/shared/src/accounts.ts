/** Decoders for the Safecrack program accounts (Borsh, Anchor 8-byte discriminator first).
 * Field order mirrors programs/safecrack/src/state.rs exactly; the account layouts are
 * append-only (AGENTS.md), so a new field only ever goes at the end. */
import {
  type Decoder,
  fixDecoderSize,
  getAddressDecoder,
  getArrayDecoder,
  getBooleanDecoder,
  getBytesDecoder,
  getI32Decoder,
  getI64Decoder,
  getStructDecoder,
  getU8Decoder,
  getU16Decoder,
  getU32Decoder,
  getU64Decoder,
  getUtf8Decoder,
  type ReadonlyUint8Array,
} from "@solana/kit";
import {
  LABEL_LEN,
  LEGS,
  type Leg,
  MAX_FEEDS,
  type Pool,
  type PricePoint,
  type Round,
  type Ticket,
} from "./domain";

export const ACCOUNT_DISCRIMINATORS = {
  Pool: [241, 154, 109, 4, 17, 177, 109, 188],
  Round: [87, 127, 165, 51, 73, 78, 116, 174],
  Ticket: [41, 228, 24, 165, 78, 90, 235, 200],
} as const;

/** Byte offsets used in getProgramAccounts memcmp filters. */
export const TICKET_ROUND_OFFSET = 8;
export const TICKET_OWNER_OFFSET = 40;

const bytes = (n: number) => fixDecoderSize(getBytesDecoder(), n);
const toArray = (b: ReadonlyUint8Array) => Array.from(b);

const legDecoder = getStructDecoder([
  ["kind", getU8Decoder()],
  ["a", getU8Decoder()],
  ["b", getU8Decoder()],
  ["bps", getU16Decoder()],
  ["label", bytes(LABEL_LEN)],
]);

const pricePointDecoder: Decoder<PricePoint> = getStructDecoder([
  ["price", getI64Decoder()],
  ["expo", getI32Decoder()],
  ["publishTs", getI64Decoder()],
]);

const poolDecoder = getStructDecoder([
  ["creator", getAddressDecoder()],
  ["poolId", getU16Decoder()],
  ["kind", getU8Decoder()],
  ["mint", getAddressDecoder()],
  ["vault", getAddressDecoder()],
  ["stake", getU64Decoder()],
  ["posterCutBps", getU16Decoder()],
  ["roundSecs", getU32Decoder()],
  ["priceWindowSecs", getU32Decoder()],
  ["maxConfBps", getU16Decoder()],
  ["valveRounds", getU8Decoder()],
  ["nFeeds", getU8Decoder()],
  ["feedIds", getArrayDecoder(bytes(32), { size: MAX_FEEDS })],
  ["feedAccounts", getArrayDecoder(getAddressDecoder(), { size: MAX_FEEDS })],
  ["legs", getArrayDecoder(legDecoder, { size: LEGS })],
  ["resolver", getAddressDecoder()],
  ["firstLockTs", getI64Decoder()],
  ["carry", getU64Decoder()],
  ["nextRound", getU64Decoder()],
  ["lastOpened", getU64Decoder()],
  ["lastClosed", getU64Decoder()],
  ["roundsWithoutWin", getU8Decoder()],
  ["bump", getU8Decoder()],
]);

const roundDecoder: Decoder<Round> = getStructDecoder([
  ["pool", getAddressDecoder()],
  ["id", getU64Decoder()],
  ["prev", getU64Decoder()],
  ["lockTs", getI64Decoder()],
  ["endTs", getI64Decoder()],
  ["state", getU8Decoder()],
  ["start", getArrayDecoder(pricePointDecoder, { size: MAX_FEEDS })],
  ["end", getArrayDecoder(pricePointDecoder, { size: MAX_FEEDS })],
  ["hasResult", getBooleanDecoder()],
  ["resultMask", getU8Decoder()],
  ["pickCounts", getArrayDecoder(getU32Decoder(), { size: 32 })],
  ["tickets", getU32Decoder()],
  ["stakes", getU64Decoder()],
  ["pot", getU64Decoder()],
  ["paidScore", getU8Decoder()],
  ["winners", getU32Decoder()],
  ["share", getU64Decoder()],
  ["bump", getU8Decoder()],
]);

const ticketDecoder: Decoder<Ticket> = getStructDecoder([
  ["round", getAddressDecoder()],
  ["owner", getAddressDecoder()],
  ["picks", getU8Decoder()],
  ["hasPoster", getBooleanDecoder()],
  ["poster", getAddressDecoder()],
  ["rentPayer", getAddressDecoder()],
  ["bump", getU8Decoder()],
]);

function body(
  kind: keyof typeof ACCOUNT_DISCRIMINATORS,
  data: ReadonlyUint8Array,
): ReadonlyUint8Array {
  const disc = ACCOUNT_DISCRIMINATORS[kind];
  if (data.length < 8 || disc.some((b, i) => data[i] !== b)) {
    throw new Error(`not a ${kind} account`);
  }
  return data.subarray(8);
}

export function decodePool(data: ReadonlyUint8Array): Pool {
  const p = poolDecoder.decode(body("Pool", data));
  return {
    ...p,
    feedIds: p.feedIds.map(toArray),
    legs: p.legs.map((l): Leg => ({ ...l, label: toArray(l.label) })),
  };
}

export const decodeRound = (data: ReadonlyUint8Array): Round =>
  roundDecoder.decode(body("Round", data));

export const decodeTicket = (data: ReadonlyUint8Array): Ticket =>
  ticketDecoder.decode(body("Ticket", data));

/** A leg label is a zero-padded UTF-8 string. */
export function labelText(label: ArrayLike<number>): string {
  return getUtf8Decoder().decode(Uint8Array.from(label)).replace(/\0+$/, "");
}
