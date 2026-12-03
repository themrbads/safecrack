// Live data for the landing page. The page reads fine without it; this only
// fills in the board when the round server answers.

import "./tokens.css";
import "./landing.css";
import "./sw-register.js";
import { getState, usdc, mmss, short, explorer } from "./api.js";
import { renderRoll } from "./roll.js";

const $ = (id) => document.getElementById(id);
const board = document.querySelector(".board");
let state = null;
let offset = 0;

async function refresh() {
  try {
    state = await getState();
    offset = state.now - Date.now() / 1000;
    paint();
  } catch {
    if (!state) {
      board.dataset.state = "offline";
      $("b-status").textContent = "The round server is offline right now";
      $("b-foot").textContent = "The board fills in with the live pot when it's back. You can still read how it works below.";
    }
  }
}

function paint() {
  const s = state;
  const next = s.taking[0];
  board.dataset.state = "live";
  $("b-status").textContent = s.running ? `Round #${s.running.id} is running` : "Taking tickets";
  $("b-round").textContent = next ? `next: #${next.id}` : "";
  renderRoll($("b-pot"), usdc(s.pool.carry + (next?.stakes ?? 0)));
  $("b-carry").textContent =
    s.pool.carry > 0 ? `${usdc(s.pool.carry)} rolled over` : next?.tickets ? `${next.tickets} ticket${next.tickets === 1 ? "" : "s"} in` : "Fresh pot";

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
    li.lastElementChild.title = total ? `${share}% say yes` : "No tickets yet";
  });
  board.dataset.crowd = total ? "1" : "0";
  $("b-foot").textContent = total
    ? `Bars show how this round's ${total} ticket${total === 1 ? "" : "s"} lean: yes on the left, no on the right.`
    : "No tickets in this round yet. Yours could be the first.";

  const pool = $("v-pool");
  pool.hidden = false;
  pool.querySelector("a").href = explorer(s.pool.address);
  pool.querySelector("a").textContent = short(s.pool.address);
  const played = $("v-played");
  played.hidden = false;
  played.querySelector("dd").textContent = String(s.pool.roundsPlayed);
  tick();
}

function tick() {
  const next = state?.taking[0];
  if (!next) return;
  const left = mmss(next.lock - (Date.now() / 1000 + offset));
  $("b-close").textContent = left;
  $("f-close").textContent = left;
}

refresh();
setInterval(refresh, 8000);
setInterval(tick, 1000);
