/// <reference lib="webworker" />
// Keeps the app's own files on the phone, so it opens at once and without a connection.
// Dreams and logins (/api/) always go to the server.

declare const VERSION: string;
declare const FILES: string[];

const worker = self as unknown as ServiceWorkerGlobalScope;

worker.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(VERSION);
      await cache.addAll(FILES.map((file) => new Request(file, { cache: "reload" })));
      await worker.skipWaiting();
    })(),
  );
});

worker.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) if (name !== VERSION) await caches.delete(name);
      await worker.clients.claim();
    })(),
  );
});

worker.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) return;
  event.respondWith(caches.match(url.pathname).then((cached) => cached ?? fetch(event.request)));
});

// The reminder. It comes without any content, so what it says is up to the app.
worker.addEventListener("push", (event) => {
  event.waitUntil(
    worker.registration.showNotification("What did you dream?", {
      body: "Tap and tell it before it fades.",
      icon: "/icon-192.png",
      tag: "reminder",
      silent: true,
    }),
  );
});

worker.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const [open] = await worker.clients.matchAll({ type: "window", includeUncontrolled: true });
      if (!open) return worker.clients.openWindow("/");
      open.postMessage("record");
      return open.focus();
    })(),
  );
});
