import { describe, expect, it } from "vitest";
import {
  capExempt,
  DEFAULT_SETTINGS,
  groupKeyFor,
  inQuietHours,
  KIND_SPECS,
  NOTIFY_KINDS,
  notifyInputSchema,
  prefEnabled,
  safeAppPath,
  renderNotification,
} from "./notifications";

const W = "4wfxWP5brkrcrd7MqtLNAdZxfo3oswMDYGYjFBDuK2Ti";

describe("notification kinds", () => {
  it("every kind has a spec that renders short text and an app path", () => {
    for (const kind of NOTIFY_KINDS) {
      const r = renderNotification(kind, {
        actor: "ana",
        count: 3,
        data: {},
        ref: { type: "x", id: "1" },
      });
      expect(r.title.length).toBeGreaterThan(0);
      expect(r.url.startsWith("/")).toBe(true);
      expect(KIND_SPECS[kind].defaults).toBeDefined();
    }
  });

  it("team_invite names the team and links to its page", () => {
    const v = { actor: "ana", count: 1, data: { team: "Red Foxes", slug: "red-foxes" } };
    expect(renderNotification("team_invite", v).title).toBe("ana invited you to Red Foxes");
    expect(renderNotification("team_invite", v).url).toBe("/team/red-foxes");
    expect(renderNotification("team_invite", { actor: "ana", count: 1, data: {} }).url).toBe(
      "/teams",
    );
  });

  it("never puts an outside URL in a deep link", () => {
    const r = renderNotification("mention", {
      actor: "a",
      count: 1,
      data: { url: "//evil.example" },
    });
    expect(r.url).toBe("/");
  });

  it("hides DM text unless previews are on", () => {
    const v = { actor: "a", count: 1, data: { preview: "secret" } };
    expect(renderNotification("dm", v).body).not.toContain("secret");
    expect(renderNotification("dm", { ...v, showPreviews: true }).body).toBe("secret");
  });

  it("groups by ref for grouped kinds and by dedupe key otherwise", () => {
    const ref = { type: "post", id: "9" };
    expect(groupKeyFor({ kind: "reaction_summary", ref, dedupeKey: "a" })).toBe(
      "reaction_summary:post:9",
    );
    expect(groupKeyFor({ kind: "mention", ref, dedupeKey: "a" })).toBe("mention#a");
    expect(groupKeyFor({ kind: "mention", dedupeKey: "a", groupKey: "g" })).toBe("mention:g");
  });

  it("validates input and keeps data small", () => {
    expect(notifyInputSchema.safeParse({ kind: "dm", to: W, dedupeKey: "k" }).success).toBe(true);
    expect(
      notifyInputSchema.safeParse({
        kind: "dm",
        to: W,
        dedupeKey: "k",
        data: { x: "y".repeat(2000) },
      }).success,
    ).toBe(false);
  });
});

describe("preferences", () => {
  it("defaults apply until overridden; required in-app rows stay on", () => {
    expect(prefEnabled([], "new_vault", "push")).toBe(false);
    expect(
      prefEnabled([{ kind: "new_vault", channel: "push", enabled: true }], "new_vault", "push"),
    ).toBe(true);
    expect(prefEnabled([{ kind: "dm", channel: "inapp", enabled: false }], "dm", "inapp")).toBe(
      true,
    );
    expect(prefEnabled([], "dm", "email")).toBe(false);
  });

  it("quiet hours wrap midnight and use the offset", () => {
    const s = { ...DEFAULT_SETTINGS, quietStart: 22 * 60, quietEnd: 7 * 60, tzOffset: 60 };
    const at = (h: number, m = 0) => (h * 60 + m) * 60; // UTC time on day 0
    expect(inQuietHours(s, at(21, 30))).toBe(true); // 22:30 local
    expect(inQuietHours(s, at(5, 59))).toBe(true); // 06:59 local
    expect(inQuietHours(s, at(6, 0))).toBe(false); // 07:00 local
    expect(inQuietHours(DEFAULT_SETTINGS, at(3))).toBe(false);
  });
});

describe("safe links and cap exemptions", () => {
  it("a link is an app path or '/': never another origin", () => {
    for (const bad of [
      "//evil.example",
      "/\\evil.example",
      "https://evil.example",
      "javascript:1",
      "",
    ])
      expect(safeAppPath(bad), bad).toBe("/");
    expect(safeAppPath("/vault/7")).toBe("/vault/7");
    expect(
      renderNotification("system", { actor: "x", count: 1, data: { url: "//evil.example" } }).url,
    ).toBe("/");
  });

  it("account kinds and direct messages are exempt from the daily caps", () => {
    expect(capExempt("moderation_notice")).toBe(true);
    expect(capExempt("appeal_result")).toBe(true);
    expect(capExempt("dm")).toBe(true);
    expect(capExempt("mention")).toBe(false);
    expect(capExempt("reaction_summary")).toBe(false);
  });
});
