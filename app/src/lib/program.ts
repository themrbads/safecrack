// The Safecrack program the app signs for, fixed at build time from deployments/devnet.json.
// The round server's `programId` is never trusted: a server picked with ?api= could otherwise
// name the Token or System program and have a wallet sign a transfer.

import deployment from "../../../deployments/devnet.json";

export const PROGRAM_ID: string = deployment.programId;

/** Anchor discriminator of `enter` (buy a ticket), from idl/safecrack.json. */
export const ENTER_DISCRIMINATOR = [139, 49, 209, 114, 88, 91, 77, 134] as const;
/** enter data: discriminator, picks (u8), poster (32-byte key; all zeros for none). */
export const ENTER_DATA_LEN = 8 + 1 + 32;
/** enter accounts: pool, round, ticket, owner (signer), payer (signer, fee payer), ... */
export const ENTER_OWNER = 3;
export const ENTER_PAYER = 4;
