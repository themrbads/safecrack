// The SDK's hand-written types must stay in step with the zod schemas in packages/shared. The
// type checks run in `tsc` (npm run typecheck), the runtime ones here.
import {
  WEBHOOK_EVENT_TYPES as SHARED_EVENTS,
  type WebhookData,
  webhookData,
  type zPingData,
} from "@safecrack/shared/webhooks";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import {
  WEBHOOK_EVENT_TYPES,
  type WebhookDataMap,
  type WebhookEvent,
  type WebhookEventType,
} from "../src/webhooks.js";

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Checks = { [T in WebhookEventType]: Same<WebhookData<T>, WebhookDataMap[T]> } & {
  Ping: Same<z.infer<typeof zPingData>, WebhookDataMap["Ping"]>;
};
// Fails to compile if any event's data differs from the server schema.
const everyEventMatches: Checks[keyof Checks] extends true ? true : false = true;

describe("contract with packages/shared", () => {
  it("lists the same events and the same data shapes", () => {
    expect([...WEBHOOK_EVENT_TYPES]).toEqual([...SHARED_EVENTS]);
    expect(everyEventMatches).toBe(true);
  });

  it("a body the server schema accepts is a WebhookEvent", () => {
    const data = webhookData.VaultSettled.parse({
      pool: "P".repeat(32),
      roundId: "1",
      resultMask: 3,
      paidScore: 255,
      winners: 0,
      share: "0",
      pot: "5",
    });
    const evt: WebhookEvent = {
      id: "sig:0:VaultSettled",
      type: "VaultSettled",
      version: 1,
      occurredAt: "2026-12-06T12:00:00.000Z",
      source: "chain",
      data,
    };
    expect(evt.type).toBe("VaultSettled");
  });
});
