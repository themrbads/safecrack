// The vault door: one SVG used by the landing page hero, the app's pot board and the reveal.
// Flat and engraved, like a machined plate: a brass progress ring on the rim, twelve bolts,
// five tumbler windows (call 1 to call 5, left to right) and a dial whose scale turns to the
// round's progress. The dial never spins on its own; it only moves as time passes.
// Built once per element and then updated in place, so window and ring changes animate.
//   lamps:    five states, "" (unset), "y", "n", "hit" (matched), "miss"
//   progress: 0..1 for the ring and the dial, or null to hide the ring and park the dial

const C = 100;
const R_RING = 96;
const RING_LEN = 2 * Math.PI * R_RING;

const ticks = Array.from({ length: 60 }, (_, i) => {
  const long = i % 5 === 0;
  return `<line x1="${C}" y1="${C - 34}" x2="${C}" y2="${C - (long ? 27 : 30.5)}" transform="rotate(${i * 6} ${C} ${C})"${long ? ' class="t-long"' : ""}/>`;
}).join("");

const bolts = Array.from({ length: 12 }, (_, i) => {
  const deg = i * 30 + 15;
  return `<rect x="${C - 2}" y="${C - 87}" width="4" height="9" rx="1" transform="rotate(${deg} ${C} ${C})"/>`;
}).join("");

// Windows sit on an arc above the dial, from -150° to -30°.
const windows = Array.from({ length: 5 }, (_, i) => {
  const a = ((-150 + i * 30) * Math.PI) / 180;
  const x = (C + 56 * Math.cos(a)).toFixed(2);
  const y = (C + 56 * Math.sin(a)).toFixed(2);
  return `<g class="win" transform="translate(${x} ${y})"><rect x="-6.5" y="-8.5" width="13" height="17" rx="2" class="win-frame"/><rect x="-3.5" y="-5.5" width="7" height="11" rx="1" class="win-pin"/></g>`;
}).join("");

const SVG = `<svg class="vault-svg" width="200" height="200" viewBox="0 0 200 200" aria-hidden="true">
<circle cx="${C}" cy="${C}" r="${R_RING}" class="v-track"/>
<circle cx="${C}" cy="${C}" r="${R_RING}" class="v-ring" stroke-dasharray="${RING_LEN.toFixed(1)}" stroke-dashoffset="${RING_LEN.toFixed(1)}" transform="rotate(-90 ${C} ${C})"/>
<circle cx="${C}" cy="${C}" r="90" class="v-face"/>
<circle cx="${C}" cy="${C}" r="76" class="v-engrave"/>
<g class="v-bolts">${bolts}</g>
<circle cx="${C}" cy="${C}" r="72" class="v-engrave"/>
${windows}
<circle cx="${C}" cy="${C}" r="36" class="v-dial-face"/>
<g class="v-scale">${ticks}</g>
<circle cx="${C}" cy="${C}" r="14" class="v-hub"/>
<rect x="${C - 2.5}" y="${C - 22}" width="5" height="14" rx="2.5" class="v-grip"/>
<path d="M${C} ${C - 36.5} l-4.5 -8 h9 z" class="v-index"/>
</svg>`;

export type Lamp = "" | "y" | "n" | "hit" | "miss";

export function setVault(el: HTMLElement, { lamps: states = [], progress = null }: { lamps?: Lamp[]; progress?: number | null } = {}) {
  if (!el.querySelector(".vault-svg")) el.insertAdjacentHTML("afterbegin", SVG);
  el.querySelectorAll(".win").forEach((g, i) => g.setAttribute("class", `win ${states[i] ?? ""}`));
  const p = Math.min(1, Math.max(0, progress ?? 0));
  const ring = el.querySelector<SVGCircleElement>(".v-ring");
  const scale = el.querySelector<SVGGElement>(".v-scale");
  if (!ring || !scale) return;
  ring.style.opacity = progress == null ? "0" : "1";
  ring.style.strokeDashoffset = String(RING_LEN * (1 - p));
  scale.style.transform = `rotate(${(p * 360).toFixed(1)}deg)`;
}
