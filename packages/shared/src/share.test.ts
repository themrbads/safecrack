import { describe, expect, it } from "vitest";
import {
  cardIdOf,
  intentUrl,
  normalizeReferralCode,
  pasteText,
  shareTarget,
  sharePath,
  tailParam,
} from "./share";

const TICKET = "4wfxWP5brkrcrd7MqtLNAdZxfo3oswMDYGYjFBDuK2Ti";

describe("share targets", () => {
  it("builds deep links under /play from the origin it is given", () => {
    expect(sharePath({ kind: "vault_result", roundId: 76 })).toBe("/play/vault/76");
    expect(sharePath({ kind: "ticket", roundId: 76, ticket: TICKET, tail: "abc-5" })).toBe(
      `/play/vault/76?t=${TICKET}&tail=abc-5`,
    );
    expect(sharePath({ kind: "profile", handle: 'a"<b>' })).toBe("/play/u/a%22%3Cb%3E");
    expect(sharePath({ kind: "invite", code: "ABCD2345" })).toBe("/play/r/ABCD2345");
    const t = shareTarget("https://safecrack-staging.playsafecrack.workers.dev", {
      kind: "win",
      roundId: 9,
      ticket: TICKET,
    });
    expect(t.url).toBe(
      `https://safecrack-staging.playsafecrack.workers.dev/play/vault/9?t=${TICKET}`,
    );
    expect(t.cardId).toBe(`ticket/${TICKET}`);
    expect(cardIdOf({ kind: "achievement", handle: "x", achievementId: "first-crack" })).toBe(
      "u/x/first-crack",
    );
  });

  it("leaves the owner's address out of the link when the wallet is hidden or unchecked", () => {
    const OWNER = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
    const link = (tail: string | undefined) =>
      shareTarget("https://s.test", { kind: "ticket", roundId: 7, ticket: TICKET, tail }).url;
    expect(link(tailParam(OWNER, 21, true))).toBe(
      `https://s.test/play/vault/7?t=${TICKET}&tail=${OWNER}-21`,
    );
    const hidden = link(tailParam(OWNER, 21, false));
    expect(hidden).toBe(`https://s.test/play/vault/7?t=${TICKET}`);
    expect(hidden).not.toContain(OWNER);
  });

  it("makes X and Telegram intents, and paste text for Discord", () => {
    const t = { url: "https://s.test/play/vault/1", text: "My calls & more" };
    expect(intentUrl("x", t)).toBe(
      "https://x.com/intent/tweet?text=My%20calls%20%26%20more&url=https%3A%2F%2Fs.test%2Fplay%2Fvault%2F1",
    );
    expect(intentUrl("telegram", t)).toBe(
      "https://t.me/share/url?url=https%3A%2F%2Fs.test%2Fplay%2Fvault%2F1&text=My%20calls%20%26%20more",
    );
    expect(intentUrl("discord", t)).toBeNull();
    expect(pasteText(t)).toBe("My calls & more\nhttps://s.test/play/vault/1");
  });

  it("accepts only codes from the referral alphabet", () => {
    expect(normalizeReferralCode(" abcd2345 ")).toBe("ABCD2345");
    for (const bad of [
      "ABCD234",
      "ABCD23450",
      "ABCD0345",
      "ABCDI345",
      "<script>",
      null,
      undefined,
    ]) {
      expect(normalizeReferralCode(bad)).toBeNull();
    }
  });
});
