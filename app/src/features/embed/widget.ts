// The vault widget: the script of /embed/vault (built to /embed/widget.js).
// Plain TypeScript, no framework, no cookies and no storage of any kind. It reads its settings
// from the page's JSON block (already cleaned by the Worker, cleaned again here), polls one public
// route every 10 s while it is on screen, and tells the parent page its height with a postMessage
// addressed to that page's own origin. The only link out opens Safecrack in a new tab.
import "./widget.css";
import { type EmbedConfig, EMBED_MESSAGE, type EmbedPayload, embedDeepLink, parseEmbedConfig } from "@safecrack/shared/embed";
import { WORDS, type Words } from "./i18n";
import { clock, IDLE_MS, liveState, money, nextDelay, onAccent, rough, serverNow } from "./logic";

type View =
  | { kind: "loading" }
  | { kind: "data"; payload: EmbedPayload; stale: boolean }
  | { kind: "empty" }
  | { kind: "notfound" }
  | { kind: "error"; reason: "network" | "offline" | "slow"; last: EmbedPayload | null }
  | { kind: "paused"; last: EmbedPayload | null };

const SVG = "http://www.w3.org/2000/svg";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** The Safecrack mark: a dial with one index tick. Decorative, so hidden from screen readers. */
function mark(): SVGSVGElement {
  const s = document.createElementNS(SVG, "svg");
  s.setAttribute("viewBox", "0 0 24 24");
  s.setAttribute("class", "w-mark");
  s.setAttribute("aria-hidden", "true");
  const c = document.createElementNS(SVG, "circle");
  for (const [k, v] of Object.entries({ cx: "12", cy: "12", r: "9", fill: "none", stroke: "currentColor", "stroke-width": "2" }))
    c.setAttribute(k, v);
  const t = document.createElementNS(SVG, "path");
  t.setAttribute("d", "M12 5v5");
  t.setAttribute("stroke", "currentColor");
  t.setAttribute("stroke-width", "2");
  t.setAttribute("stroke-linecap", "round");
  s.append(c, t);
  return s;
}

export function mountWidget(root: HTMLElement, cfg: EmbedConfig, doc: Document = document): () => void {
  const words: Words = WORDS[cfg.lang];
  const win = doc.defaultView as Window;
  const origin = win.location.origin;
  let view: View = { kind: "loading" };
  let skewMs = 0;
  let failures = 0;
  let timer: number | undefined;
  let inFlight = false;
  let onScreen = true;
  let lastTouch = Date.now();
  let lastFetch = 0;
  let last: EmbedPayload | null = null;

  const host = cfg.host ?? (cfg.parent ? new URL(cfg.parent).host : null);
  const link = embedDeepLink(origin, { ref: cfg.ref, host });

  // Theme and accent: set through the style object, which a strict style-src allows.
  const apply = () => {
    if (cfg.theme === "auto") {
      doc.documentElement.dataset.theme = win.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    } else doc.documentElement.dataset.theme = cfg.theme;
  };
  apply();
  const mq = win.matchMedia("(prefers-color-scheme: dark)");
  if (cfg.theme === "auto") mq.addEventListener("change", apply);
  if (cfg.accent) {
    doc.documentElement.style.setProperty("--accent", cfg.accent);
    doc.documentElement.style.setProperty("--on-accent", onAccent(cfg.accent));
  }
  doc.documentElement.lang = cfg.lang;
  doc.title = words.title;

  // ---- static skeleton ----
  const main = el("main", "w");
  main.dataset.layout = cfg.layout;
  main.setAttribute("aria-label", words.title);
  const head = el("header", "w-head");
  const brand = el("div", "w-brand");
  if (cfg.logo) {
    const img = el("img", "w-logo");
    img.alt = "";
    img.src = cfg.logo;
    img.referrerPolicy = "no-referrer";
    img.decoding = "async";
    img.addEventListener("error", () => img.remove());
    brand.append(img);
  } else if (!cfg.brand) brand.append(mark());
  brand.append(el("span", undefined, cfg.brand ?? "Safecrack"));
  const chip = el("span", "w-state");
  head.append(brand, chip);

  const top = el("section", "w-top");
  const potBox = el("div");
  potBox.append(el("p", "w-label", words.pot));
  const fig = el("p", "w-fig");
  const sub = el("p", "w-sub");
  potBox.append(fig, sub);
  const clockBox = el("div");
  const clockLabel = el("p", "w-label");
  const count = el("time", "w-count");
  count.setAttribute("aria-live", "off");
  const note = el("p", "w-note");
  clockBox.append(clockLabel, count, note);
  top.append(potBox, clockBox);

  const callsBox = el("section");
  const callsTitle = el("h2", "w-label", words.calls);
  callsTitle.style.marginBottom = "var(--s-3)";
  const calls = el("ul", "w-calls");
  const hint = el("p", "w-hint");
  hint.style.marginTop = "var(--s-3)";
  callsBox.append(callsTitle, calls, hint);

  const tour = el("section", "w-tour");
  const msg = el("div", "w-msg");
  const cta = el("a", "w-cta");
  cta.href = link;
  cta.target = "_blank";
  cta.rel = "noopener";
  cta.append(
    el("span", undefined, words.play),
    (() => {
      const a = el("span");
      a.textContent = "↗";
      a.setAttribute("aria-hidden", "true");
      return a;
    })(),
  );
  const foot = el("p", "w-foot", words.devnet);
  const status = el("p", "sr");
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  main.append(head, msg, top, callsBox, tour, cta, foot, status);
  root.replaceChildren(main);

  // ---- drawing ----
  const setStatus = (text: string) => {
    if (status.textContent !== text) status.textContent = text;
  };
  const stateWord = (s: "open" | "locked" | "settled" | "void") => words[s];

  function showMessage(text: string, tone: "info" | "error", button?: { label: string; run: () => void }) {
    msg.hidden = false;
    msg.dataset.tone = tone;
    msg.replaceChildren(el("span", undefined, text));
    if (button) {
      const b = el("button", "w-btn", button.label);
      b.type = "button";
      b.addEventListener("click", button.run);
      msg.append(b);
    }
  }

  function skeleton() {
    msg.hidden = true;
    top.hidden = false;
    callsBox.hidden = true;
    tour.hidden = true;
    chip.textContent = "";
    fig.replaceChildren(Object.assign(el("span", "w-skel"), { style: "" }));
    const bar = fig.firstElementChild as HTMLElement;
    bar.style.display = "block";
    bar.style.width = "8ch";
    bar.style.height = "1em";
    sub.textContent = words.loading;
    clockLabel.textContent = "";
    count.textContent = "";
    note.textContent = "";
    main.setAttribute("aria-busy", "true");
  }

  function drawData(p: EmbedPayload, stale: boolean) {
    main.removeAttribute("aria-busy");
    const v = p.vault;
    if (!v) return;
    msg.hidden = true;
    top.hidden = false;
    main.dataset.stale = String(stale);
    const now = serverNow(skewMs, Date.now());
    const st = liveState(v.state, v.lockTs, now);
    main.dataset.state = st;
    chip.textContent = stateWord(st);
    fig.textContent = money(v.pot, cfg.lang);
    sub.textContent = `play-USDC · ${words.tickets(v.tickets)} · ${money(v.ticketPrice, cfg.lang)} ${words.each}`;
    drawClock(v.lockTs, st, v.winners);
    callsBox.hidden = false;
    const rows = v.calls.map((c) => {
      const li = el("li", "w-call");
      li.append(el("span", "w-call-name", c.label));
      let val: string;
      if (c.hit !== null) val = c.hit ? `✓ ${words.hit}` : `✗ ${words.missed}`;
      else val = c.yesPct === null ? "—" : `${c.yesPct}% ${words.yes}`;
      const out = el("span", "w-call-val", val);
      if (c.hit !== null) out.dataset.hit = String(c.hit);
      li.append(out);
      const bar = el("div", "w-bar");
      bar.setAttribute("role", "img");
      bar.setAttribute("aria-label", `${c.label}: ${val}`);
      const fill = el("i");
      fill.style.width = `${c.yesPct ?? 0}%`;
      bar.append(fill);
      li.append(bar);
      return li;
    });
    calls.replaceChildren(...rows);
    hint.hidden = !(v.tickets < 5 && st !== "settled" && st !== "void");
    hint.textContent = words.crowdWait;
    if (p.tournament) {
      tour.hidden = false;
      tour.replaceChildren(
        el("b", undefined, `${words.tournament}: ${p.tournament.name}`),
        el("span", undefined, `${words.players(p.tournament.players)} · ${rough(p.tournament.endsTs - now)}`),
      );
    } else tour.hidden = true;
  }

  function drawClock(lockTs: number, st: "open" | "locked" | "settled" | "void", winners: number | null) {
    if (st === "open") {
      clockLabel.textContent = words.locksIn;
      const left = lockTs - serverNow(skewMs, Date.now());
      count.textContent = clock(left);
      count.setAttribute("datetime", `PT${Math.max(0, left)}S`);
      note.textContent = "";
    } else {
      clockLabel.textContent = stateWord(st);
      count.textContent = "";
      count.removeAttribute("datetime");
      note.textContent =
        st === "locked"
          ? words.lockedNote
          : st === "void"
            ? words.voidNote
            : winners && winners > 0
              ? words.winners(winners)
              : words.noWinners;
    }
  }

  function render() {
    msg.hidden = true;
    main.removeAttribute("data-stale");
    switch (view.kind) {
      case "loading":
        main.dataset.state = "loading";
        skeleton();
        break;
      case "data":
        drawData(view.payload, view.stale);
        break;
      case "empty":
        main.dataset.state = "empty";
        top.hidden = true;
        callsBox.hidden = true;
        tour.hidden = true;
        chip.textContent = "";
        main.removeAttribute("aria-busy");
        showMessage(words.empty, "info");
        break;
      case "notfound":
        main.dataset.state = "empty";
        top.hidden = true;
        callsBox.hidden = true;
        tour.hidden = true;
        chip.textContent = "";
        main.removeAttribute("aria-busy");
        showMessage(words.notFound, "info");
        break;
      case "error":
      case "paused": {
        const lastData = view.last;
        if (lastData?.vault) drawData(lastData, true);
        else {
          top.hidden = true;
          callsBox.hidden = true;
          tour.hidden = true;
          main.removeAttribute("aria-busy");
        }
        if (view.kind === "paused") showMessage(words.paused, "info", { label: words.resume, run: resume });
        else {
          const text = view.reason === "offline" ? words.offline : view.reason === "slow" ? words.slow : words.error;
          showMessage(text, view.reason === "network" ? "error" : "info", { label: words.retry, run: () => void load(true) });
        }
        break;
      }
    }
    announce();
    sendHeight();
  }

  let lastAnnounced = "";
  function announce() {
    if (view.kind === "data" && view.payload.vault) {
      const v = view.payload.vault;
      const st = liveState(v.state, v.lockTs, serverNow(skewMs, Date.now()));
      // Only the changes are spoken: the countdown itself is never read out every second.
      if (st !== lastAnnounced) {
        lastAnnounced = st;
        setStatus(`${stateWord(st)}. ${words.pot} ${money(v.pot, cfg.lang)} play-USDC.`);
      }
    } else if (view.kind === "error") setStatus(msg.textContent ?? "");
  }

  // ---- loading data ----
  async function load(manual = false) {
    if (inFlight) return;
    inFlight = true;
    window.clearTimeout(timer);
    let retryAfter: number | undefined;
    try {
      if (!manual && !win.navigator.onLine) {
        view = { kind: "error", reason: "offline", last };
        failures += 1;
        return;
      }
      const q = new URLSearchParams({ vault: cfg.vault });
      if (host) q.set("host", host);
      const res = await win.fetch(`/api/v1/embed/vault?${q}`, { credentials: "omit", cache: "default" });
      lastFetch = Date.now();
      if (res.status === 429) {
        retryAfter = Number(res.headers.get("retry-after")) || undefined;
        view = { kind: "error", reason: "slow", last };
        failures += 1;
        return;
      }
      if (res.status === 404) {
        view = { kind: "notfound" };
        failures = 2; // check again, but slowly: a missing vault may appear later
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      const p = (await res.json()) as EmbedPayload;
      skewMs = p.now * 1000 - Date.now();
      failures = 0;
      last = p;
      view = p.vault ? { kind: "data", payload: p, stale: false } : { kind: "empty" };
    } catch {
      view = { kind: "error", reason: "network", last };
      failures += 1;
    } finally {
      inFlight = false;
      render();
      schedule(retryAfter);
    }
  }

  function active() {
    return !doc.hidden && onScreen;
  }
  function schedule(retryAfter?: number) {
    window.clearTimeout(timer);
    if (view.kind === "paused") return;
    timer = window.setTimeout(poll, nextDelay(failures, retryAfter));
  }
  function poll() {
    if (Date.now() - lastTouch > IDLE_MS) {
      view = { kind: "paused", last };
      render();
      return;
    }
    // Hidden or scrolled away: do not ask. visibility and scroll bring us back below.
    if (!active()) return;
    void load();
  }
  function resume() {
    lastTouch = Date.now();
    void load(true);
  }
  function wake() {
    if (view.kind === "paused" || inFlight || !active()) return;
    // Back on screen: refresh if the data is older than one poll gap.
    if (Date.now() - lastFetch > 9_000) void load();
    else schedule();
  }

  // ---- the second hand ----
  const ticker = win.setInterval(() => {
    if (!active() || view.kind !== "data" || !view.payload.vault) return;
    const v = view.payload.vault;
    const st = liveState(v.state, v.lockTs, serverNow(skewMs, Date.now()));
    if (st !== main.dataset.state) {
      drawData(view.payload, false);
      announce();
      sendHeight();
    } else if (st === "open") drawClock(v.lockTs, st, v.winners);
  }, 1000);

  // ---- parent page ----
  let sent = 0;
  function sendHeight() {
    if (!cfg.parent) return;
    win.requestAnimationFrame(() => {
      const h = Math.ceil(doc.documentElement.scrollHeight);
      if (h === sent || h < 60) return;
      sent = h;
      // Addressed to the one origin the loader reported: any other page would never receive it.
      win.parent.postMessage({ type: EMBED_MESSAGE, height: h }, cfg.parent as string);
    });
  }
  const ro = new ResizeObserver(sendHeight);
  ro.observe(main);

  const touch = () => {
    lastTouch = Date.now();
  };
  for (const ev of ["pointerdown", "keydown", "touchstart", "pointermove"] as const) doc.addEventListener(ev, touch, { passive: true });
  doc.addEventListener("visibilitychange", wake);
  win.addEventListener("online", () => void load(true));
  const io = new IntersectionObserver((entries) => {
    onScreen = entries.some((e) => e.isIntersecting);
    wake();
  });
  io.observe(main);

  render();
  void load();

  return () => {
    window.clearTimeout(timer);
    win.clearInterval(ticker);
    ro.disconnect();
    io.disconnect();
    mq.removeEventListener("change", apply);
    doc.removeEventListener("visibilitychange", wake);
  };
}

function readConfig(): EmbedConfig {
  try {
    const raw = document.getElementById("sc-config")?.textContent ?? "{}";
    return parseEmbedConfig(JSON.parse(raw) as Record<string, string | null>);
  } catch {
    return parseEmbedConfig(new URLSearchParams(location.search));
  }
}

const rootEl = document.getElementById("root");
if (rootEl) mountWidget(rootEl, readConfig());
