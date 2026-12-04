import { describe, expect, it } from "vitest";
import idl from "../../../idl/safecrack.json";
import { CHAIN_EVENT_TYPE, PROGRAM_EVENTS, programEventName } from "./chain-events";
import { EVENT_TYPES } from "./events";

describe("program events", () => {
  it("match the IDL exactly", () => {
    expect([...PROGRAM_EVENTS].sort()).toEqual(idl.events.map((e) => e.name).sort());
  });

  it("map only to shared event types", () => {
    for (const t of Object.values(CHAIN_EVENT_TYPE)) if (t) expect(EVENT_TYPES).toContain(t);
  });

  it("read Anchor's camelCase names", () => {
    expect(programEventName("ticketEntered")).toBe("TicketEntered");
    expect(programEventName("TournamentReclaimed")).toBe("TournamentReclaimed");
    expect(programEventName("notAnEvent")).toBeNull();
  });
});
