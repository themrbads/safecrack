// Owned by workstream: realtime. Local demo page for the live vault (only with REALTIME_DEMO=1).
// Plain JS on purpose: it speaks the protocol directly so it needs no bundling.
export function demoPage(pool: string): string {
  return `<!doctype html>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Live vault demo</title>
<style>
  :root { --ink:#14181f; --steel:#5b6573; --line:#d9dee5; --bg:#f6f7f9; --yes:#1f7a4d; --warn:#a15c00; }
  body { margin:0; padding:16px; background:var(--bg); color:var(--ink);
    font:14px/1.4 "IBM Plex Sans", system-ui, sans-serif; }
  main { max-width:560px; margin:0 auto; display:grid; gap:12px; }
  .card { background:#fff; border:1px solid var(--line); border-radius:10px; padding:12px 14px; }
  .row { display:flex; justify-content:space-between; gap:8px; flex-wrap:wrap; }
  .num { font-family:"IBM Plex Mono", ui-monospace, monospace; }
  .big { font-size:28px; font-weight:600; }
  .muted { color:var(--steel); font-size:12px; }
  .bar { height:6px; background:var(--line); border-radius:3px; overflow:hidden; }
  .bar i { display:block; height:100%; background:var(--yes); }
  .pill { font-size:11px; padding:1px 8px; border-radius:99px; border:1px solid var(--line); }
  .live { color:var(--yes); } .warn { color:var(--warn); }
  ul { list-style:none; margin:0; padding:0; } li { padding:6px 0; border-top:1px solid var(--line); }
  li.new { animation: flash 1.5s ease-out; }
  @keyframes flash { from { background:#e6f4ec; } to { background:transparent; } }
</style>
<main>
  <div class="row"><b>Vault ${pool.slice(0, 4)}…${pool.slice(-4)}</b>
    <span><span id="status" class="pill">connecting</span> <span id="watchers" class="pill">0 watching</span></span></div>
  <div id="rounds"></div>
  <div class="card"><div class="row"><b>Tickets</b><span class="muted" id="lag"></span></div><ul id="tickets"></ul></div>
  <p class="muted">seq <span id="seq" class="num">-</span> · open this page in two tabs, then buy a ticket.</p>
</main>
<script>
const POOL = ${JSON.stringify(pool)};
const usdc = (s) => (Number(BigInt(s)) / 1e6).toFixed(2);
let view = null, seq = -1, epoch = null, offset = 0, ws = null, failures = 0, fresh = new Set();
const $ = (id) => document.getElementById(id);

function apply(m) {
  if (m.t === "ticket") {
    const i = view.tickets.findIndex((t) => t.ticket === m.ticket.ticket);
    if (i >= 0) view.tickets[i] = { ...m.ticket, at: view.tickets[i].at };
    else view.tickets = [m.ticket, ...view.tickets].slice(0, 30);
    fresh.add(m.ticket.ticket + m.ticket.status);
  } else if (m.t === "pot") {
    view.carry = m.carry;
    view.rounds = view.rounds.map((r) => r.roundId === m.roundId ? { ...r, stakes: m.stakes } : r);
  } else if (m.t === "crowd") {
    view.rounds = view.rounds.map((r) => r.roundId === m.roundId ? { ...r, tickets: m.tickets, pickCounts: m.pickCounts } : r);
  } else if (m.t === "round") {
    view.rounds = [...view.rounds.filter((r) => r.roundId !== m.round.roundId), m.round]
      .sort((a, b) => Number(BigInt(a.roundId) - BigInt(b.roundId)));
  }
}

function yes(pc) {
  const total = pc.reduce((a, b) => a + b, 0);
  return [0, 1, 2, 3, 4].map((l) => total ? Math.round(100 * pc.reduce((a, n, m) => a + (m & (1 << l) ? n : 0), 0) / total) : 0);
}

function render() {
  $("seq").textContent = seq;
  if (!view) return;
  $("watchers").textContent = view.watchers + " watching";
  $("rounds").innerHTML = view.rounds.map((r) => {
    const pot = r.pot ?? (BigInt(view.carry) + BigInt(r.stakes)).toString();
    const bars = yes(r.pickCounts).map((p, i) => '<div class="row muted"><span>call ' + (i + 1) + '</span><span class="num">' + p + '% yes</span></div><div class="bar"><i style="width:' + p + '%"></i></div>').join("");
    return '<div class="card"><div class="row"><span>Round ' + r.roundId + ' · ' + r.status + '</span><span class="muted">' + r.tickets + ' tickets</span></div>' +
      '<div class="big num">' + usdc(pot) + '</div><div class="muted">pot (carry ' + usdc(view.carry) + ')</div>' + (r.status === "open" || r.status === "locked" ? bars : "") + '</div>';
  }).join("");
  $("tickets").innerHTML = view.tickets.map((t) => {
    const cls = fresh.has(t.ticket + t.status) ? "new" : "";
    return '<li class="' + cls + '"><div class="row"><span class="num">' + t.owner.slice(0, 4) + '…' + t.owner.slice(-4) + ' · picks ' + t.picks.toString(2).padStart(5, "0") + '</span>' +
      '<span class="pill ' + (t.status === "confirmed" ? "live" : "warn") + '">' + t.status + '</span></div></li>';
  }).join("");
  fresh.clear();
  const t = view.tickets[0];
  if (t) $("lag").textContent = "newest ticket shown " + Math.max(0, Date.now() + offset - t.at) + " ms after the server saw it";
}

function setStatus(s) { $("status").textContent = s; $("status").className = "pill " + (s === "live" ? "live" : "warn"); }

function connect() {
  setStatus(failures ? "reconnecting" : "connecting");
  ws = new WebSocket(location.origin.replace(/^http/, "ws") + "/api/v1/vaults/" + POOL + "/live");
  ws.onopen = () => ws.send(JSON.stringify(seq >= 0 ? { t: "hello", v: 1, lastSeq: seq, epoch } : { t: "hello", v: 1 }));
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === "pong") return;
    if (m.t === "snapshot") { view = m.vault; seq = m.seq; epoch = m.epoch; offset = m.serverTime - Date.now(); }
    else if (m.t === "presence") { if (view) view.watchers = m.watchers; }
    else if (view && m.seq === seq + 1) { apply(m); seq = m.seq; }
    else if (view && m.seq > seq + 1) { ws.send(JSON.stringify({ t: "hello", v: 1, lastSeq: seq, epoch })); return; }
    failures = 0; setStatus("live"); render();
  };
  ws.onclose = () => { failures++; setStatus("reconnecting"); const cap = Math.min(30000, 500 * 2 ** failures); setTimeout(connect, cap / 2 + Math.random() * cap / 2); };
}
setInterval(() => ws && ws.readyState === 1 && ws.send('{"t":"ping"}'), 25000);
connect();
</script>`;
}
