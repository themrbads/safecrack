// Landing page: the live board, the 32-ticket odds array, the practice round, and the
// product tour and roadmap (landing-features.ts says what is live and what is coming).
// The page reads fine without any of this; the board only fills in when the round
// server answers.

import "./lib/storage-keys"; // must run before anything reads localStorage
import "./tokens.css";
import "./components/ui/ui.css"; // the badge, used by the tour and roadmap cards
import "./landing.css";
import "./lib/sw-register";
import { renderFeatures } from "./landing-tour";
import { getState } from "./lib/api";
import { explorer, mmss, short, usdc } from "./lib/format";
import { renderRoll } from "./lib/roll";
import { setVault, type Lamp } from "./lib/vault";
import * as feel from "./lib/feel";
import * as theme from "./lib/theme";
import { initAnalytics, track } from "./lib/analytics";
import type { GameState, Round } from "./lib/types";

// Every id below is in index.html, so the lookups are typed as present.
const $ = (id: string) => document.getElementById(id) as HTMLElement;
const q = <T extends HTMLElement = HTMLElement>(el: Element, sel: string) => el.querySelector(sel) as T;
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

// Analytics loads after the page is up (and not at all without a key or with Do Not Track).
void initAnalytics();
track("landing_viewed", { referrer: document.referrer ? new URL(document.referrer).host : null });

/* ---------- light or dark ---------- */

const themeBtn = $("theme-btn");
const showTheme = () => {
  const dark = theme.getTheme() === "dark";
  themeBtn.setAttribute("aria-pressed", String(dark));
  themeBtn.setAttribute("aria-label", "Dark theme");
};
themeBtn.addEventListener("click", theme.toggle);
theme.subscribe(showTheme);
showTheme();

/* ---------- product tour and roadmap, from landing-features.ts ---------- */

renderFeatures();

/* ---------- live board ---------- */

const board = document.querySelector(".board") as HTMLElement;
const bVault = $("b-vault");
const chip = $("b-chip");
let state: GameState | null = null;
let offset = 0;
let lamps: Lamp[] = [];
setVault(bVault, {});

async function refresh() {
  try {
    state = await getState();
    offset = state.now - Date.now() / 1000;
    paint();
  } catch {
    if (!state) {
      board.dataset.state = "offline";
      $("b-status").textContent = "Vault server offline";
      $("b-foot").textContent = "The board fills in with the live vault when it's back. Everything below still works.";
    }
  }
}

function paint() {
  const s = state;
  if (!s) return;
  const next = s.taking[0];
  const run = s.running;
  board.dataset.state = "live";
  $("b-status").textContent = "";

  // The board follows the vault taking tickets; between rounds it shows the one running.
  const shown = next ?? run;
  $("b-round").textContent = shown ? `Vault #${shown.id}` : "Waiting for the next vault";
  chip.hidden = !shown;
  chip.textContent = next ? "Open" : "Locked";
  chip.dataset.kind = next ? "open" : "locked";

  const pot = next ? s.pool.carry + next.stakes : run ? (run.pot ?? s.pool.carry + run.stakes) : s.pool.carry;
  renderRoll($("b-pot"), usdc(pot));
  const held = s.pool.roundsWithoutWin;
  $("b-carry").textContent = held
    ? `Includes ${usdc(s.pool.carry)} carried over · ${held} of ${s.pool.valveRounds} before the safety valve`
    : s.pool.carry
      ? `Includes ${usdc(s.pool.carry)} carried over`
      : "Nothing carried over";

  // Windows on the door: where the running vault's five calls sit right now.
  const live = run?.liveMask;
  lamps = s.pool.legs.map((_, i): Lamp => (live == null ? "" : (live >> i) & 1 ? "y" : "n"));

  // Crowd lean per call, only once there are enough tickets for it to mean something.
  const rows = [...$("b-legs").children];
  const counts = next?.pickCounts ?? [];
  const total = next?.tickets ?? 0;
  const crowd = total >= 3;
  s.pool.legs.forEach((leg, i) => {
    const li = rows[i];
    if (!li) return;
    q(li, ".leg-q").textContent = leg.label;
    const yes = counts.reduce((sum, c, p) => sum + ((p >> i) & 1 ? c : 0), 0);
    const share = total ? Math.round((100 * yes) / total) : 50;
    q(li, ".lean i").style.width = `${share}%`;
    q(li, ".lean-v").textContent = crowd ? `${share}% yes` : "";
  });
  board.dataset.crowd = crowd ? "1" : "0";

  const foot: string[] = [];
  if (live != null && run) foot.push(`Windows show vault #${run.id}'s calls right now: filled is yes, outlined is no.`);
  if (crowd) foot.push(`Lean is how ${total} tickets set each call.`);
  else if (next) foot.push(total ? `${total} ticket${total === 1 ? "" : "s"} in so far.` : "No tickets in this vault yet.");
  $("b-foot").textContent = foot.join(" ");

  const pool = $("v-pool");
  pool.hidden = false;
  q<HTMLAnchorElement>(pool, "a").href = explorer(s.pool.address);
  q(pool, "a").textContent = short(s.pool.address);
  const played = $("v-played");
  played.hidden = false;
  q(played, "dd").textContent = String(s.pool.roundsPlayed);
  tick();
}

const nowChain = () => Date.now() / 1000 + offset;
const progressOf = (r: Round) => Math.min(1, Math.max(0, (nowChain() - r.lock) / (r.end - r.lock)));

let refreshing = false;
function tick() {
  if (!state) return;
  const next = state.taking[0];
  const run = state.running;
  const left = next ? next.lock - nowChain() : run ? run.end - nowChain() : 0;
  const last = next && left > 0 && left <= 60;
  $("b-timer-label").textContent = next ? "Closes in" : run ? "Settles in" : "Next vault";
  $("b-timer").textContent = next || run ? mmss(left) : "--:--";
  board.dataset.last = last ? "1" : "0";
  $("f-close").textContent = next ? mmss(left) : "a few minutes";
  setVault(bVault, { lamps, progress: run ? progressOf(run) : null });
  // The lock or the end passed: fetch once so the board moves on.
  if ((next || run) && left <= 0 && !refreshing) {
    refreshing = true;
    refresh().finally(() => (refreshing = false));
  }
}

refresh();
setInterval(refresh, 8000);
setInterval(tick, 1000);

/* ---------- 32 tickets, one opens the vault ---------- */

const win = Math.floor(Math.random() * 32);
$("odds-grid").innerHTML = Array.from({ length: 32 }, (_, m) => `<span${m === win ? ' class="win"' : ""}></span>`).join("");

/* ---------- practice round ---------- */

const LABELS = [...$("b-legs").children].map((li) => li.querySelector(".leg-q")?.textContent ?? "");
const tLegs = $("t-legs");
const tPins = $("t-pins");
const tGo = $("t-go") as HTMLButtonElement;
const tSkip = $("t-skip");
const tNote = $("t-note");
const tResult = $("t-result");
const tVault = $("t-vault");
let picks: (boolean | null)[] = Array(5).fill(null);
let phase = "set"; // set → turning → done

// Reveal pacing: about 700 ms per call and 300 ms more for the last, so the whole reveal
// takes under 4 s. Once a call misses the outcome is known, so the rest run at 40% speed.
// Skip settles everything left at once.
const STEP = 700;
let skipping = false;
let wake: (() => void) | null = null;
const pause = (ms: number) =>
  skipping || reduced
    ? Promise.resolve()
    : new Promise<void>((r) => {
        const t = setTimeout(r, ms);
        wake = () => (clearTimeout(t), r());
      });

tLegs.innerHTML = LABELS.map(
  (label, i) => `<li data-i="${i}">
  <span class="leg-n num">0${i + 1}</span>
  <span class="t-q"><span class="t-label">${label}</span><span class="t-out"></span></span>
  <div class="keys" role="group" aria-label="${label}">
    <button type="button" class="key" data-v="1" aria-pressed="false">Yes</button>
    <button type="button" class="key" data-v="0" aria-pressed="false">No</button>
  </div>
</li>`,
).join("");
tPins.innerHTML = '<span class="pin"></span>'.repeat(5);

function paintTry() {
  const rows = [...tLegs.children];
  picks.forEach((p, i) => {
    rows[i]?.querySelectorAll<HTMLButtonElement>(".key").forEach((k) => {
      k.setAttribute("aria-pressed", String(p !== null && Number(k.dataset.v) === Number(p)));
      k.disabled = phase !== "set";
    });
    const pin = tPins.children[i] as HTMLElement;
    pin.className = `pin${p === null ? "" : p ? " y" : " n"}`;
    pin.textContent = p === null ? "" : p ? "Y" : "N";
  });
  const left = picks.filter((p) => p === null).length;
  if (phase === "set") {
    tGo.disabled = left > 0;
    tGo.textContent = left ? `Set ${left} more` : "Open the vault";
    setVault(tVault, { lamps: picks.map((p) => (p === null ? "" : p ? "y" : "n")) });
  }
}

tLegs.addEventListener("click", (e) => {
  const key = (e.target as Element).closest<HTMLElement>(".key");
  if (!key || phase !== "set") return;
  const i = Number(key.closest("li")?.dataset.i);
  const v = key.dataset.v === "1";
  if (picks[i] === v) return; // pressing the chosen key again keeps the pick
  if (picks.every((p) => p === null)) track("practice_started");
  picks[i] = v;
  feel.tick(v);
  tResult.textContent = "";
  paintTry();
});

tSkip.addEventListener("click", () => {
  skipping = true;
  wake?.();
});

tGo.addEventListener("click", async () => {
  if (phase === "done") return reset();
  phase = "turning";
  skipping = false;
  paintTry();
  tGo.disabled = true;
  tGo.textContent = "Opening…";
  tSkip.hidden = false;
  tSkip.focus();
  tResult.textContent = "";
  const lamps = picks.map((p): Lamp => (p ? "y" : "n"));
  setVault(tVault, { lamps, progress: 0 });
  const rows = [...tLegs.children] as HTMLElement[];
  const lines: string[] = [];
  let firstMiss = -1;
  for (let i = 0; i < 5; i++) {
    const step = i === 4 ? STEP + 300 : STEP;
    await pause(firstMiss >= 0 ? step * 0.4 : step);
    // Every call is its own coin flip, settled one at a time. Nothing is decided ahead.
    const landed = Math.random() < 0.5;
    const hit = landed === picks[i];
    lamps[i] = hit ? "hit" : "miss";
    const row = rows[i] as HTMLElement;
    row.classList.add("settled", hit ? "hit" : "miss");
    q(row, ".t-out").textContent = `Landed ${landed ? "yes" : "no"} · ${hit ? "✓ Hit" : "✗ Miss"}`;
    tPins.children[i]?.classList.add(hit ? "hit" : "miss");
    setVault(tVault, { lamps, progress: (i + 1) / 5 });
    if (!skipping) feel.resolve(hit);
    lines.push(`Call ${i + 1} ${hit ? "hit" : "missed"}.`);
    if (!hit && firstMiss < 0) {
      firstMiss = i;
      tNote.textContent = `Missed call ${i + 1} of 5`;
    }
  }
  phase = "done";
  wake = null;
  tSkip.hidden = true;
  tNote.textContent = "";
  const hits = lamps.filter((l) => l === "hit").length;
  track("practice_completed", { hits, skipped: skipping });
  // One message for screen readers, read when focus lands here: every call, then the result.
  tResult.innerHTML = `<span class="visually-hidden">${lines.join(" ")} </span>${
    hits === 5
      ? "All five right. In a real vault you would split everything inside with any other ticket that got all five."
      : `${hits} of 5 right. In a real vault nobody with fewer than five is paid, and everything inside carries into the next vault.`
  }`;
  tGo.disabled = false;
  tGo.textContent = "Reset the calls";
  tResult.focus();
});

function reset() {
  phase = "set";
  picks = Array(5).fill(null);
  [...tLegs.children].forEach((li) => {
    li.classList.remove("settled", "hit", "miss");
    q(li, ".t-out").textContent = "";
  });
  tResult.textContent = "";
  setVault(tVault, { lamps: [], progress: null });
  paintTry();
}

reset();
