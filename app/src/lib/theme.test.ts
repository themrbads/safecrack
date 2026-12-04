import { describe, expect, it } from "vitest";
import { media } from "../test/setup";
import * as theme from "./theme";

describe("theme", () => {
  it("follows the system until the player picks, and remembers the pick", () => {
    media.light = true;
    theme.setPref("system");
    expect(theme.getTheme()).toBe("light");
    expect(document.documentElement.dataset.theme).toBe("light");
    theme.toggle();
    expect(theme.getPref()).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(localStorage.getItem("safecrack.theme.v1")).toBe("dark");
    theme.setPref("system");
    expect(localStorage.getItem("safecrack.theme.v1")).toBeNull();
  });
  it("tells subscribers when it changes", () => {
    let heard = 0;
    const stop = theme.subscribe(() => heard++);
    theme.setPref("light");
    stop();
    theme.setPref("dark");
    expect(heard).toBe(1);
    theme.setPref("system");
  });
});
