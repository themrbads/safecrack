// Small formatters for the partner screens.
import { usdc } from "../../lib/format";

/** Atomic play-USDC (a string from the API, 6 decimals) as "1,000.00". */
export const atomic = (v: string | number) => usdc(Number(v));
export const day = (unix: number) =>
  new Date(unix * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
export const dayRange = (a: number, b: number) => `${day(a)} to ${day(b)}`;
/** A count the server hid because fewer than 5 players were behind it. */
export const maybe = (n: number | null) => (n === null ? "Under 5 players" : n.toLocaleString());
