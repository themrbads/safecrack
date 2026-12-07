// Product tour and roadmap sections. Both are drawn from the list in landing-features.ts, so
// flipping a feature's status there is the only edit needed at the freeze.

import { AREAS, type Feature, type FeatureArt, FEATURES, featuresByStatus } from "./landing-features";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// One char per pin: Y or N, a lowercase y or n for a call that hit, x for a miss.
const PIN: Record<string, [string, string]> = {
  Y: ["y", "Y"],
  N: ["n", "N"],
  y: ["y hit", "Y"],
  n: ["n hit", "N"],
  x: ["miss", "·"],
};
const pins = (marks: string, small = false) =>
  `<span class="pins${small ? " small" : ""}">${[...marks].map((m) => `<span class="pin ${PIN[m]?.[0]}">${PIN[m]?.[1]}</span>`).join("")}</span>`;

// Small drawings for the live cards. Decorative, so the card text carries the meaning.
// The ring is the five-arc logo mark.
const ART: Record<FeatureArt, string> = {
  vault: `<svg viewBox="0 0 64 64" width="88" height="88" fill="currentColor"><path d="M40.5 4.27A29 29 0 0 1 58.3 19.78L48.68 22.9A19 19 0 0 0 40.5 15.01ZM60.46 26.43A29 29 0 0 1 51.75 53.23L45.81 45.05A19 19 0 0 0 50.84 29.56ZM46.09 57.35A29 29 0 0 1 17.91 57.35L23.85 49.17A19 19 0 0 0 40.15 49.17ZM12.25 53.23A29 29 0 0 1 3.54 26.43L13.16 29.56A19 19 0 0 0 18.19 45.05ZM5.7 19.78A29 29 0 0 1 23.5 4.27L23.5 15.01A19 19 0 0 0 15.32 22.9Z"/><path class="tour-idx" d="M26.5 2H37.5L32 15Z"/></svg>`,
  ticket: `<div class="tour-stack">${pins("YNYYN")}<span class="muted num">5.00 play-USDC</span></div>`,
  tail: `<div class="tour-stack">${pins("YNNYY", true)}<span class="tour-arrow" aria-hidden="true">↓ one tap</span>${pins("YNNYY", true)}</div>`,
  faucet: `<div class="tour-stack"><span class="tour-figure num">50.00</span><span class="label">play-USDC</span></div>`,
  history: `<div class="tour-stack">${pins("ynxyn", true)}${pins("xyynx", true)}${pins("yxnyy", true)}</div>`,
  verify: `<div class="tour-stack"><span class="mono tour-addr">67nw…7S9n</span><span class="label">Solana devnet explorer</span></div>`,
};

const badge = (f: Feature) =>
  f.status === "live"
    ? `<span class="ui-badge" data-tone="ink"><span class="ui-badge-dot" aria-hidden="true"></span>Live now</span>`
    : `<span class="ui-badge" data-tone="outline"><span class="visually-hidden">Coming </span>Soon</span>`;

export const tourCard = (f: Feature) => `<li class="tour-card" data-feature="${esc(f.id)}">
  <div class="tour-art" aria-hidden="true">${ART[f.art ?? "vault"]}</div>
  <div class="tour-body"><h3>${esc(f.title)}</h3>${badge(f)}<p>${esc(f.blurb)}</p></div>
</li>`;

export const roadmapColumn = (
  area: (typeof AREAS)[number],
  items: Feature[],
) => `<section class="road-col" aria-labelledby="road-${area.id}">
  <h3 id="road-${area.id}">${esc(area.title)}</h3>
  <p class="road-sub">${esc(area.blurb)}</p>
  <ul class="road-list">${items
    .map((f) => `<li data-feature="${esc(f.id)}"><span class="road-t">${esc(f.title)}</span>${badge(f)}<p>${esc(f.blurb)}</p></li>`)
    .join("")}</ul>
</section>`;

/** Fills #tour-list and #roadmap-list from the list. A section with nothing to show is hidden, along with its nav link. */
export function renderFeatures(root: ParentNode = document, list: readonly Feature[] = FEATURES) {
  const live = featuresByStatus("live", list);
  const soon = featuresByStatus("soon", list);

  const show = (sectionId: string, count: number) => {
    const section = root.querySelector<HTMLElement>(`#${sectionId}`);
    if (section) section.hidden = count === 0;
    for (const a of root.querySelectorAll<HTMLElement>(`a[href="#${sectionId}"]`)) a.hidden = count === 0;
  };

  const tour = root.querySelector("#tour-list");
  if (tour) tour.innerHTML = live.map(tourCard).join("");
  show("tour", live.length);

  const road = root.querySelector("#roadmap-list");
  if (road)
    road.innerHTML = AREAS.map((a) => ({ a, items: soon.filter((f) => f.area === a.id) }))
      .filter((c) => c.items.length)
      .map((c) => roadmapColumn(c.a, c.items))
      .join("");
  show("roadmap", soon.length);

  return { live: live.length, soon: soon.length };
}
