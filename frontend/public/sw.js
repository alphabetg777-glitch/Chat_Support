/* Alphabet-777 service worker — app-shell caching, offline fallback,
   and Web Push handling.
   Never caches /api, /ws, /admin, or any user-specific data. */

// Bump this on every deploy that changes the precached assets: clients keep
// serving anything already in the named cache until the name changes.
const CACHE = "alphabet777-v3";
const APP_SHELL = ["/", "/index.html", "/manifest.webmanifest",
                   "/icons/icon-192.png", "/icons/icon-512.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(APP_SHELL)));
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  // Never cache API, websockets, or admin — always go to the network.
  if (url.pathname.startsWith("/api") || url.pathname.startsWith("/ws") || url.pathname.startsWith("/admin"))
    return;

  // Navigations: network first, offline fallback to the app shell.
  if (e.request.mode === "navigate") {
    e.respondWith(
      fetch(e.request).then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put("/", copy));
        return res;
      }).catch(() => caches.match("/"))
    );
    return;
  }

  // Static assets: cache first, then network.
  e.respondWith(
    caches.match(e.request).then((hit) => hit || fetch(e.request).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
      }
      return res;
    }))
  );
});

/* ---- Web Push ---- */

self.addEventListener("push", (e) => {
  let data = {};
  try { data = e.data ? e.data.json() : {}; } catch { /* keep defaults */ }
  e.waitUntil(
    self.registration.showNotification(data.title || "Alphabet-777", {
      body: data.body || "You have a new message.",
      icon: data.icon || "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      // A newer one with the same tag takes its place, and alerts again
      ...(data.tag && { tag: data.tag, renotify: true }),
      data: { url: data.url || "/" },
    })
  );
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = e.notification.data?.url || "/";
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      const existing = clients.find((c) => c.url.includes(self.registration.scope));
      if (existing) return existing.focus().then((c) => c.navigate(url));
      return self.clients.openWindow(url);
    })
  );
});
