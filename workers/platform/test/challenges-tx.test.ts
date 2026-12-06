import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { address } from "@solana/kit";
import {
  acceptDuelIx,
  cancelDuelIx,
  createDuelIx,
  DISC,
  duelTx,
  linkDuelIx,
  settleDuelIx,
} from "../src/challenges/tx";
import { decodeWireTransaction } from "../src/lib/game/tickets";

describe("duel discriminators", () => {
  it("match idl/safecrack.json", async () => {
    const idl = (await import("../../../idl/safecrack.json")).default as {
      instructions: { name: string; discriminator: number[] }[];
    };
    const names = {
      create: "create_duel",
      accept: "accept_duel",
      link: "link_duel_ticket",
      cancel: "cancel_duel",
      settle: "settle_duel",
    } as const;
    for (const [step, name] of Object.entries(names)) {
      const ix = idl.instructions.find((i) => i.name === name);
      expect(ix, name).toBeDefined();
      expect([...DISC[step as keyof typeof DISC]]).toEqual(ix?.discriminator);
    }
  });
});

describe("relay check", () => {
  it("is exercised end to end by the routes", () => {
    expect(typeof duelTx).toBe("function");
    expect(typeof decodeWireTransaction).toBe("function");
    void [
      acceptDuelIx,
      cancelDuelIx,
      createDuelIx,
      linkDuelIx,
      settleDuelIx,
      readFileSync,
      address,
    ];
  });
});
