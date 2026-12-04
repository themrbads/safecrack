// Landing page: the live board, the 32-combination grid and the practice round.
// The page reads fine without any of this; the board only fills in when the round
// server answers.

import "./storage-keys.js"; // must run before anything reads localStorage
import "./tokens.css";
import "./landing.css";
import "./sw-register.js";
import { getState, usdc, mmss, short, explorer } from "./api.js";
import { renderRoll } from "./roll.js";
import { setVault } from "./vault.js";
import * as feel from "./feel.js";
import * as theme from "./theme.js";

const $ = (id) => document.getElementById(id);
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const wait = (ms) => new Promise((r) => setTimeout(r, reduced ? Math.min(ms, 120) : ms));

/* ---------- light or dark ---------- */

const themeBtn = $("theme-btn");
const showTheme = () => themeBtn.setAttribute("aria-pressed", String(theme.getTheme() === "light"));
themeBtn.addEventListener("click", theme.toggle);
theme.subscribe(showTheme);
showTheme();

/* ---------- live board ---------- */

const board = document.querySelector(".board");
const bVault = $("b-vault");
let state = null;
let offset = 0;
setVault(bVault, {});

async function refresh() {
  try {
    state = await getState();
    offset = state.now - Date.now() / 1000;
    paint();
  } catch {
    if (!state) {
      board.dataset.state = "offline";
      $("b-status").textContent = "The vault server is offline right now";
      $("b-foot").textContent = "The board fills in with the live vault when it's back. Everything below still works.";
    }
  }
}

function paint() {
  const s = state;
  const next = s.taking[0];
  const run = s.running;
  board.dataset.state = "live";
  $("b-status").textContent = next ? "Taking tickets" : run ? `Vault #${run.id} is turning` : "Waiting for the next vault";
  $("b-round").textContent = next ? `vault #${next.id}` : "";
  renderRoll($("b-pot"), usdc(s.pool.carry + (next?.stakes ?? 0)));
  $("b-held").textContent = `${s.pool.roundsWithoutWin}/${s.pool.valveRounds}`;
  $("b-held").title = `Held ${s.pool.roundsWithoutWin} times in a row. The safety valve pays out after ${s.pool.valveRounds}.`;
  $("b-settled").textContent = String(s.pool.roundsPlayed);

  // Lamps on the door: where the running vault's five tumblers sit right now.
  const live = run?.liveMask;
  setVault(bVault, {
    lamps: s.pool.legs.map((_, i) => (live == null ? "" : (live >> i) & 1 ? "y" : "n")),
    progress: run ? progressOf(run) : null,
    spin: !!run,
  });

  // Crowd lean per call, only once there are enough tickets for it to mean something.
  const legs = [...$("b-legs").children];
  const counts = next?.pickCounts ?? [];
  const total = next?.tickets ?? 0;
  s.pool.legs.forEach((leg, i) => {
    const li = legs[i];
    if (!li) return;
    li.firstElementChild.textContent = leg.label;
    const yes = counts.reduce((sum, c, p) => sum + ((p >> i) & 1 ? c : 0), 0);
    const share = total ? Math.round((100 * yes) / total) : 50;
    li.lastElementChild.style.setProperty("--yes-share", `${share}%`);
    li.lastElementChild.title = `${share}% set yes`;
  });
  board.dataset.crowd = total >= 3 ? "1" : "0";

  const foot = [];
  if (live != null) foot.push(`Lamps show vault #${run.id}'s tumblers right now: teal is yes, rose is no.`);
  if (total >= 3) foot.push(`Bars show how ${total} tickets lean: yes from the left, no from the right.`);
  else if (next) foot.push(total ? `${total} ticket${total === 1 ? "" : "s"} in so far.` : "No tickets in this vault yet. Yours could be the first.");
  $("b-foot").textContent = foot.join(" ");

  const pool = $("v-pool");
  pool.hidden = false;
  pool.querySelector("a").href = explorer(s.pool.address);
  pool.querySelector("a").textContent = short(s.pool.address);
  const played = $("v-played");
  played.hidden = false;
  played.querySelector("dd").textContent = String(s.pool.roundsPlayed);
  tick();
}

const nowChain = () => Date.now() / 1000 + offset;
const progressOf = (r) => Math.min(1, Math.max(0, (nowChain() - r.lock) / (r.end - r.lock)));

let refreshing = false;
function tick() {
  if (!state) return;
  const next = state.taking[0];
  const left = next ? next.lock - nowChain() : 0;
  $("b-close").textContent = next ? mmss(left) : "--:--";
  $("f-close").textContent = next ? mmss(left) : "a few minutes";
  if (state.running) setVault(bVault, { lamps: lampStates(), progress: progressOf(state.running), spin: true });
  // The lock passed: fetch once so the board moves on to the next vault.
  if (next && left <= 0 && !refreshing) {
    refreshing = true;
    refresh().finally(() => (refreshing = false));
  }
}
const lampStates = () => [...bVault.querySelectorAll(".lamp")].map((g) => g.classList[1] ?? "");

refresh();
setInterval(refresh, 8000);
setInterval(tick, 1000);

/* ---------- 32 combinations, one opens the vault ---------- */

const win = Math.floor(Math.random() * 32);
$("odds-grid").innerHTML = Array.from(
  { length: 32 },
  (_, m) => `<span${m === win ? ' class="win"' : ""}>${[0, 1, 2, 3, 4].map((i) => `<i class="${(m >> i) & 1 ? "u" : "d"}"></i>`).join("")}</span>`,
).join("");

/* ---------- practice round ---------- */

const LABELS = [...$("b-legs").children].map((li) => li.firstElementChild.textContent);
const tLegs = $("t-legs");
const tPins = $("t-pins");
const tGo = $("t-go");
const tResult = $("t-result");
const tVault = $("t-vault");
let picks = Array(5).fill(null);
let phase = "set"; // set → turning → done

tLegs.innerHTML = LABELS.map(
  (label, i) => `<li data-i="${i}">
  <span class="dial" aria-hidden="true"><i></i></span>
  <span><span class="t-label">${label}</span><span class="t-out"></span></span>
  <div class="keys" role="group" aria-label="${label}">
    <button type="button" class="key y" data-v="1" aria-pressed="false">Yes</button>
    <button type="button" class="key n" data-v="0" aria-pressed="false">No</button>
  </div>
</li>`,
).join("");
tPins.innerHTML = '<span class="pin"></span>'.repeat(5);

function paintTry() {
  const rows = [...tLegs.children];
  picks.forEach((p, i) => {
    const li = rows[i];
    li.querySelector(".dial").className = `dial${p === null ? "" : p ? " y" : " n"}`;
    li.querySelectorAll(".key").forEach((k) => {
      k.setAttribute("aria-pressed", String(p !== null && Number(k.dataset.v) === Number(p)));
      k.disabled = phase !== "set";
    });
    const pin = tPins.children[i];
    pin.className = `pin${p === null ? "" : p ? " y" : " n"}`;
    pin.textContent = p === null ? "" : p ? "Y" : "N";
  });
  const left = picks.filter((p) => p === null).length;
  if (phase === "set") {
    tGo.disabled = left > 0;
    tGo.textContent = left ? `Set ${left} more` : "Turn the dial";
    setVault(tVault, { lamps: picks.map((p) => (p === null ? "" : p ? "y" : "n")) });
  }
}

tLegs.addEventListener("click", (e) => {
  const key = e.target.closest(".key");
  if (!key || phase !== "set") return;
  const i = Number(key.closest("li").dataset.i);
  const v = key.dataset.v === "1";
  if (picks[i] === v) return; // pressing the chosen key again keeps the pick
  picks[i] = v;
  feel.tick(v);
  tPins.children[i].classList.add("set");
  tPins.children[i].addEventListener("animationend", (ev) => ev.target.classList.remove("set"), { once: true });
  tResult.textContent = "";
  paintTry();
});

tGo.addEventListener("click", async () => {
  if (phase === "done") return reset();
  phase = "turning";
  paintTry();
  tGo.disabled = true;
  tGo.textContent = "Turning…";
  tResult.className = "try-result";
  tResult.textContent = "The dial is turning…";
  const lamps = picks.map((p) => (p ? "y" : "n"));
  setVault(tVault, { lamps, progress: 0, spin: true });
  const rows = [...tLegs.children];
  let hits = 0;
  await wait(700);
  for (let i = 0; i < 5; i++) {
    // Honest pacing: 0.65 s per tumbler, 1.6 s for the fifth only when it decides the vault,
    // and once one misses the rest settle quickly, since the outcome is already known.
    if (i > 0) await wait(hits < i ? 300 : i === 4 ? 1600 : 650);
    // Every tumbler is its own coin flip, settled one at a time. Nothing is decided ahead.
    const landed = Math.random() < 0.5;
    const hit = landed === picks[i];
    hits += hit;
    lamps[i] = hit ? "hit" : "miss";
    rows[i].classList.add(hit ? "hit" : "miss");
    const out = rows[i].querySelector(".t-out");
    out.textContent = `landed ${landed ? "YES" : "NO"}`;
    out.classList.toggle("hit", hit);
    tPins.children[i].className = `pin ${hit ? (picks[i] ? "y" : "n") : "miss"}`;
    setVault(tVault, { lamps, progress: (i + 1) / 5, spin: i < 4 });
    feel.resolve(hit);
    if (!hit && hits === i) tResult.textContent = "Vault held. The rest of the tumblers settle anyway.";
  }
  phase = "done";
  if (hits === 5) {
    tVault.classList.add("open");
    feel.fanfare();
    tResult.className = "try-result win";
    tResult.textContent = "Cracked. All five lined up. In a real vault you'd split everything inside.";
  } else {
    feel.thud();
    tResult.textContent = `Held at ${hits} of 5. In a real vault, everything inside rolls into the next one.`;
  }
  tGo.disabled = false;
  tGo.textContent = "Reset the tumblers";
});

function reset() {
  phase = "set";
  picks = Array(5).fill(null);
  tVault.classList.remove("open");
  [...tLegs.children].forEach((li) => {
    li.classList.remove("hit", "miss");
    li.querySelector(".t-out").textContent = "";
  });
  tResult.textContent = "";
  setVault(tVault, { lamps: [], progress: null });
  paintTry();
}

reset();
