import { describe, expect, it } from "vitest";
import { AREAS, FEATURES, type Feature, featuresByStatus } from "./landing-features";
import { renderFeatures } from "./landing-tour";

const page = () => {
  document.body.innerHTML = `<a href="#tour">Tour</a><a href="#roadmap">Roadmap</a>
    <section id="tour"><ul id="tour-list"></ul></section><section id="roadmap"><div id="roadmap-list"></div></section>`;
  return document;
};

describe("landing feature list", () => {
  it("has unique ids, known areas and a blurb for every feature", () => {
    const ids = FEATURES.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const f of FEATURES) {
      expect(AREAS.map((a) => a.id)).toContain(f.area);
      expect(f.blurb.length).toBeGreaterThan(20);
      expect(["live", "soon"]).toContain(f.status);
    }
  });

  it("marks only the classic game live, and every live feature has art", () => {
    const live = featuresByStatus("live").map((f) => f.id);
    expect(live.sort()).toEqual(["faucet", "history", "tail", "tickets", "vaults", "verify"]);
    for (const f of featuresByStatus("live")) expect(f.art).toBeDefined();
  });

  it("keeps the brand words and makes no promises", () => {
    for (const f of FEATURES) {
      expect(`${f.title} ${f.blurb}`).not.toMatch(/\b(bet|wager|gamble|odds|market)\b|guarantee|!/i);
    }
  });
});

describe("renderFeatures", () => {
  it("shows live features in the tour and soon features in the roadmap", () => {
    const doc = page();
    const counts = renderFeatures(doc);
    expect(counts).toEqual({ live: featuresByStatus("live").length, soon: featuresByStatus("soon").length });
    expect(doc.querySelectorAll("#tour-list > li")).toHaveLength(counts.live);
    expect(doc.querySelectorAll("#roadmap-list li[data-feature]")).toHaveLength(counts.soon);
    expect(doc.querySelector('#roadmap-list [data-feature="profiles"]')).not.toBeNull();
    expect(doc.querySelector('#tour-list [data-feature="profiles"]')).toBeNull();
  });

  it("moves a feature from the roadmap to the tour when its status flips", () => {
    const doc = page();
    const flipped: Feature[] = FEATURES.map((f) => (f.id === "profiles" ? { ...f, status: "live", art: "history" } : f));
    renderFeatures(doc, flipped);
    expect(doc.querySelector('#tour-list [data-feature="profiles"]')).not.toBeNull();
    expect(doc.querySelector('#roadmap-list [data-feature="profiles"]')).toBeNull();
  });

  it("hides a section, and its nav link, when it has nothing to show", () => {
    const doc = page();
    renderFeatures(
      doc,
      FEATURES.map((f) => ({ ...f, status: "live" as const, art: f.art ?? "vault" })),
    );
    expect(doc.querySelector<HTMLElement>("#roadmap")?.hidden).toBe(true);
    expect(doc.querySelector<HTMLElement>('a[href="#roadmap"]')?.hidden).toBe(true);
    expect(doc.querySelector<HTMLElement>("#tour")?.hidden).toBe(false);
  });

  it("escapes text", () => {
    const doc = page();
    renderFeatures(doc, [{ id: "x", area: "play", title: "<b>x</b>", blurb: "a & b", status: "soon" }]);
    expect(doc.querySelector("#roadmap-list b")).toBeNull();
    expect(doc.querySelector("#roadmap-list")?.textContent).toContain("<b>x</b>");
  });
});
