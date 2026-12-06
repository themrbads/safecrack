// The five instructions must be byte-for-byte what the Anchor client in ops/crank.mjs builds
// (fixture made by scripts/crank-golden.mjs from the real IDL, no network).
import { AccountRole, type Instruction } from "@solana/kit";
import { describe, expect, it } from "vitest";
import * as ix from "../src/chain/instructions";
import fixture from "./fixtures/anchor-instructions.json";
import { selfCheck } from "./world";

const flags = (i: Instruction) =>
  (i.accounts ?? []).map((a) => ({
    pubkey: a.address as string,
    isSigner: a.role === AccountRole.READONLY_SIGNER || a.role === AccountRole.WRITABLE_SIGNER,
    isWritable: a.role === AccountRole.WRITABLE || a.role === AccountRole.WRITABLE_SIGNER,
  }));
const hex = (d: Uint8Array | undefined) => Buffer.from(d ?? []).toString("hex");

type Case = {
  name: string;
  input: Record<string, unknown>;
  ix: { programId: string; data: string; keys: unknown[] };
};

async function build(c: Case): Promise<Instruction> {
  const i = c.input as Record<string, string | number | null>;
  switch (c.name) {
    case "open_round":
      return ix.openRound({
        pool: i.pool as string,
        roundId: i.roundId as number,
        payer: i.payer as string,
        authority: i.authority as string,
      });
    case "settle":
      return ix.settle({ pool: i.pool as string, round: i.round as string });
    case "void_round":
      return ix.voidRound({
        pool: i.pool as string,
        round: i.round as string,
        authority: i.authority as string,
      });
    case "create_ata_idempotent":
      return ix.createAtaIdempotent({
        payer: i.payer as string,
        ata: i.ata as string,
        owner: i.owner as string,
        mint: i.mint as string,
      });
    default:
      if (c.name.startsWith("record_price"))
        return ix.recordPrice({
          pool: i.pool as string,
          round: i.round as string,
          phase: i.phase as 0 | 1,
          feed0: i.feed0 as string,
          feed1: i.feed1 as string | null,
        });
      return ix.claim({
        pool: i.pool as string,
        round: i.round as string,
        ticket: i.ticket as string,
        rentPayer: i.rentPayer as string,
        vault: i.vault as string,
        mint: i.mint as string,
        ownerToken: i.ownerToken as string,
        posterToken: i.posterToken as string | null,
      });
  }
}

describe("instructions match the Anchor client", () => {
  for (const c of fixture.cases as Case[]) {
    it(c.name, async () => {
      const got = await build(c);
      expect(got.programAddress).toBe(c.ix.programId);
      expect(hex(got.data as Uint8Array)).toBe(c.ix.data);
      expect(flags(got)).toEqual(c.ix.keys);
    });
  }

  it("the ticket owner's token account is derived the same way", async () => {
    const claim = (fixture.cases as Case[]).find((c) => c.name === "claim_no_poster");
    const input = claim?.input as Record<string, string>;
    expect(
      await ix.ataOf(
        (fixture.cases as Case[]).find((c) => c.name === "create_ata_idempotent")?.input
          .owner as string,
        input.mint as string,
      ),
    ).toBe((fixture.cases as Case[]).find((c) => c.name === "create_ata_idempotent")?.input.ata);
  });
});

describe("test world", () => {
  it("patched account bytes decode back to the fields asked for", () => {
    const { p, r } = selfCheck();
    expect(p.nFeeds).toBe(2);
    expect(p.firstLockTs).toBe(5n);
    expect(p.carry).toBe(7n);
    expect(p.nextRound).toBe(9n);
    expect(p.lastOpened).toBe(8n);
    expect(p.lastClosed).toBe(0xffff_ffff_ffff_ffffn);
    expect(r.id).toBe(12n);
    expect(r.prev).toBe(11n);
    expect(r.state).toBe(1);
    expect(r.tickets).toBe(4);
    expect(r.start.every((x) => x.publishTs !== 0n)).toBe(true);
    expect(r.end.every((x) => x.publishTs === 0n)).toBe(true);
  });
});
