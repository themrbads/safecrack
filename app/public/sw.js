// Safecrack service worker: makes the site installable and opens fast on repeat visits.
// Pages are network-first so a new deploy shows up at once; hashed build files are cache-first.
// Round data comes from the round server on another origin and is never cached here.
const CACHE = "safecrack-v4";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin) return;
  // The Worker serves /api/ from this origin too: account and inbox data are never cached here.
  if (url.pathname.includes("/api/")) return;

  if (req.mode === "navigate") {
    e.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
          return res;
        })
        .catch(() => caches.match(req)),
    );
    return;
  }
  e.respondWith(
    caches.match(req).then(
      (hit) =>
        hit ||
        fetch(req).then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy));
          }
          return res;
        }),
    ),
  );
});

// Web Push (notifications workstream). The Worker sends JSON {title, body, url, tag}; `tag` makes
// a newer alert replace an older one in the same group. Tapping focuses an open tab or opens one.
// Only paths on this site: not "//host" or "/\host", which browsers read as another origin.
const appPath = (url) =>
  typeof url === "string" && url.startsWith("/") && !url.startsWith("//") && !url.startsWith("/\\")
    ? url
    : "/play/";
self.addEventListener("push", (e) => {
  let n = {};
  try {
    n = e.data ? e.data.json() : {};
  } catch {
    n = { body: e.data ? e.data.text() : "" };
  }
  e.waitUntil(
    self.registration.showNotification(n.title || "Safecrack", {
      body: n.body || "",
      tag: n.tag,
      // Urgent kinds (a message, a moderation notice) alert again even when they replace a shown one.
      renotify: !!(n.urgent && n.tag),
      icon: "icon-192.png",
      data: { url: appPath(n.url) },
    }),
  );
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL(appPath(e.notification.data?.url), self.location.origin).href;
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((all) => {
      const open = all.find((c) => new URL(c.url).origin === self.location.origin);
      return open ? open.focus().then((c) => c.navigate(url)) : self.clients.openWindow(url);
    }),
  );
});
