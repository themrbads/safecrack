// The vault door: one SVG used by the landing page hero, the app's pot board and the reveal.
// It is built once per element and then updated in place, so lamp and ring changes animate.
//   lamps:    five states, "" (unset), "y", "n", "hit" (matched), "miss"
//   progress: 0..1 for the brass ring around the rim, or null to hide it
//   spin:     the dial turns slowly while a round is running

const C = 100;
const R_RING = 96;
const RING_LEN = 2 * Math.PI * R_RING;

const ticks = Array.from({ length: 60 }, (_, i) => {
  const long = i % 5 === 0;
  return `<line x1="${C}" y1="${C - 33}" x2="${C}" y2="${C - (long ? 27 : 30)}" transform="rotate(${i * 6} ${C} ${C})" class="${long ? "t-long" : ""}"/>`;
}).join("");

const bolts = Array.from({ length: 12 }, (_, i) => {
  const a = ((i * 30 + 15) * Math.PI) / 180;
  return `<circle cx="${(C + 80 * Math.cos(a)).toFixed(2)}" cy="${(C + 80 * Math.sin(a)).toFixed(2)}" r="3.4"/>`;
}).join("");

// Five lamps on an arc over the dial, left to right: call 1 to call 5.
const lamps = Array.from({ length: 5 }, (_, i) => {
  const a = ((-150 + i * 30) * Math.PI) / 180;
  return `<g class="lamp" transform="translate(${(C + 56 * Math.cos(a)).toFixed(2)} ${(C + 56 * Math.sin(a)).toFixed(2)})"><circle r="7.5" class="lamp-well"/><circle r="5" class="lamp-glass"/></g>`;
}).join("");

const SVG = `<svg class="vault-svg" width="200" height="200" viewBox="0 0 200 200" aria-hidden="true">
<defs>
  <radialGradient id="vg-face" cx="50%" cy="32%" r="75%"><stop offset="0" style="stop-color:var(--hw-face-1)"/><stop offset="0.6" style="stop-color:var(--hw-face-2)"/><stop offset="1" style="stop-color:var(--hw-face-3)"/></radialGradient>
  <radialGradient id="vg-dial" cx="50%" cy="30%" r="80%"><stop offset="0" style="stop-color:var(--hw-dial-1)"/><stop offset="1" style="stop-color:var(--hw-dial-2)"/></radialGradient>
  <linearGradient id="vg-brass" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="oklch(0.93 0.08 92)"/><stop offset="0.45" stop-color="oklch(0.83 0.13 82)"/><stop offset="1" stop-color="oklch(0.6 0.11 68)"/></linearGradient>
</defs>
<circle cx="${C}" cy="${C}" r="${R_RING}" class="v-track"/>
<circle cx="${C}" cy="${C}" r="${R_RING}" class="v-ring" stroke-dasharray="${RING_LEN.toFixed(1)}" stroke-dashoffset="${RING_LEN.toFixed(1)}" transform="rotate(-90 ${C} ${C})"/>
<circle cx="${C}" cy="${C}" r="90" fill="url(#vg-face)" class="v-face"/>
<circle cx="${C}" cy="${C}" r="86" class="v-edge"/>
<g class="v-bolts">${bolts}</g>
<circle cx="${C}" cy="${C}" r="70" class="v-recess"/>
${lamps}
<g class="v-dial">
  <circle cx="${C}" cy="${C}" r="36" fill="url(#vg-dial)" class="v-dial-face"/>
  <g class="v-ticks">${ticks}</g>
  <circle cx="${C}" cy="${C}" r="15" class="v-hub"/>
  <rect x="${C - 3}" y="${C - 24}" width="6" height="15" rx="3" fill="url(#vg-brass)"/>
</g>
<path d="M${C} ${C - 44} l-4 -6 h8 z" class="v-index"/>
</svg>`;

export function setVault(el, { lamps: states = [], progress = null, spin = false } = {}) {
  if (!el.querySelector(".vault-svg")) el.insertAdjacentHTML("afterbegin", SVG);
  el.classList.toggle("spin", spin);
  el.querySelectorAll(".lamp").forEach((g, i) => g.setAttribute("class", `lamp ${states[i] ?? ""}`));
  const ring = el.querySelector(".v-ring");
  ring.style.opacity = progress == null ? "0" : "1";
  ring.style.strokeDashoffset = String(RING_LEN * (1 - Math.min(1, Math.max(0, progress ?? 0))));
}
