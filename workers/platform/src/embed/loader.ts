// Owned by workstream: embed-portal. The source of /embed.js, served as-is (no build step, no
// dependencies, under 3 KB gzipped: test/embed.test.ts measures it).
//
// What it does: turns <div data-safecrack="vault" ...> into a lazy iframe pointing at
// /embed/vault, sizes it from the frame's postMessage (checked: right window, right origin, a
// number in a sane range), and swaps in a plain link if the frame says nothing for 10 s.
// What it never does: read or write cookies or storage, load anything else, touch the host page
// outside the divs it was asked to fill, or use eval or innerHTML.
// Written in plain ES5 so it runs on any site. The frame page validates every setting again,
// so the checks here only keep junk out of the URL.
export const LOADER_JS = String.raw`(function () {
  var NAME = "safecrack:embed";
  var script = document.currentScript;
  if (!script || !script.src) {
    var all = document.getElementsByTagName("script");
    for (var i = all.length - 1; i >= 0; i--) {
      if (/\/embed\.js(\?|$)/.test(all[i].src)) { script = all[i]; break; }
    }
  }
  if (!script || !script.src) return;
  var ORIGIN = new URL(script.src).origin;
  var KEYS = ["vault", "layout", "theme", "accent", "brand", "logo", "lang", "ref"];
  var RULES = {
    vault: /^(current|\d{1,10})$/,
    layout: /^(compact|full)$/,
    theme: /^(light|dark|auto)$/,
    accent: /^#?[0-9a-fA-F]{6}$/,
    lang: /^(en|es|fr|pt)$/,
    ref: /^[A-Za-z0-9_-]{3,32}$/
  };
  var frames = [];

  function plainLink(el, label) {
    var a = document.createElement("a");
    a.href = ORIGIN + "/play/?ref=embed&host=" + encodeURIComponent(location.hostname);
    a.target = "_blank";
    a.rel = "noopener";
    a.textContent = label || "Play on Safecrack";
    el.textContent = "";
    el.appendChild(a);
  }

  function mount(el) {
    if (el.getAttribute("data-sc-ready")) return;
    el.setAttribute("data-sc-ready", "1");
    var q = [];
    for (var i = 0; i < KEYS.length; i++) {
      var k = KEYS[i], v = el.getAttribute("data-" + k);
      if (v === null || v === "") continue;
      if (RULES[k] ? !RULES[k].test(v) : v.length > 300) continue;
      q.push(k + "=" + encodeURIComponent(v));
    }
    q.push("host=" + encodeURIComponent(location.hostname));
    // A page with no usable origin (file://, or sandboxed without allow-same-origin) has nothing the
    // frame could post its height to. The widget still works there at its default height.
    var opaque = location.origin === "null" || !/^https?:$/.test(location.protocol);
    if (!opaque) q.push("parent=" + encodeURIComponent(location.origin));
    var f = document.createElement("iframe");
    f.src = ORIGIN + "/embed/vault?" + q.join("&");
    f.title = "Safecrack vault";
    f.loading = "lazy";
    f.setAttribute("sandbox", "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox");
    f.setAttribute("referrerpolicy", "no-referrer");
    f.style.cssText = "display:block;width:100%;max-width:100%;border:0;height:" +
      (el.getAttribute("data-layout") === "full" ? "420" : "260") + "px;color-scheme:normal";
    var rec = { frame: f, ok: false };
    frames.push(rec);
    el.textContent = "";
    el.appendChild(f);
    // No message in 10 s: the frame is blocked (ad blocker, CSP) or the service is down. Not for an
    // opaque page: it never gets a message, so silence proves nothing and the frame stays.
    if (!opaque) setTimeout(function () { if (!rec.ok && f.parentNode === el) plainLink(el); }, 10000);
  }

  function scan() {
    var els = document.querySelectorAll('[data-safecrack="vault"]');
    for (var i = 0; i < els.length; i++) mount(els[i]);
  }

  window.addEventListener("message", function (e) {
    var d = e.data;
    if (e.origin !== ORIGIN || !d || d.type !== NAME) return;
    var h = d.height;
    if (typeof h !== "number" || !(h >= 60 && h <= 1200)) return;
    for (var i = 0; i < frames.length; i++) {
      if (frames[i].frame.contentWindow === e.source) {
        frames[i].ok = true;
        frames[i].frame.style.height = Math.ceil(h) + "px";
      }
    }
  });

  window.SafecrackEmbed = { scan: scan };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", scan);
  else scan();
})();
`;
