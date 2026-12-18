// @vitest-environment node
// web3.js's seed checks fail under jsdom (Uint8Array from another realm), so this runs in node.
import { roundPda, ticketPda } from "@safecrack/shared/pdas";
import { address } from "@solana/kit";
import { expect, it } from "vitest";
import { ticketAddress } from "./ticketAddress";

const PROGRAM = "67nwVm5dXGVisTGkMoNLTa1wNu8uPeciFGuCe8mF7S9n";
const POOL = "4yF8dthFGGqmy6rQoPkUdL3C71gpgXjNVveW7tS6Ttns";
const OWNER = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";

it("ticket links derive the same ticket address as the program's seeds", async () => {
  const round = await roundPda(address(PROGRAM), address(POOL), 76);
  const expected = await ticketPda(address(PROGRAM), round, address(OWNER), 21);
  expect(ticketAddress(PROGRAM, POOL, 76, OWNER, 21)).toBe(expected);
});
