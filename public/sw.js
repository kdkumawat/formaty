/* Formaty offline service worker.
   Pages are network-first (saved copy when offline). Files under /_next/static have a hash in their
   name, so a saved copy is always right. Everything else (RSC payloads, version.json, ...) is left alone.
   scripts/write-version.mjs stamps the build id below and writes /offline.json, the files that make the
   playground work offline. A page asks for them with the message "save-app" once it has loaded. */
const CACHE = "formaty-__BUILD_ID__";
const DONE = "/__saved__";

const OFFLINE_PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>You are offline - Formaty</title><style>body{font:16px/1.5 system-ui;display:grid;place-content:center;min-height:90vh;margin:0 24px;color-scheme:light dark}</style>
<main><h1>You are offline</h1><p>This page was not saved on this device. The <a href="/playground">playground</a> works without a connection.</p></main></html>`;

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      // The previous version stays: a tab opened before an update still loads its files from there.
      const old = (await caches.keys()).filter((k) => k.startsWith("formaty-") && k !== CACHE);
      await Promise.all(old.slice(0, -1).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

const canSave = (response) => response.status === 200 && response.type === "basic" && !response.redirected;

async function saveApp() {
  const cache = await caches.open(CACHE);
  if (await cache.match(DONE)) return;
  const files = await (await fetch("/offline.json")).json();
  const next = async () => {
    for (let url = files.shift(); url; url = files.shift()) {
      if (await cache.match(url)) continue;
      // An unchanged file from the previous version needs no download.
      const response = (url.startsWith("/_next/static/") && (await caches.match(url))) || (await fetch(url));
      if (!canSave(response)) throw new Error(`Could not save ${url}`);
      await cache.put(url, response);
    }
  };
  await Promise.all([next(), next(), next()]);
  await cache.put(DONE, new Response("1"));
}

let saving = null;
self.addEventListener("message", (event) => {
  if (event.data !== "save-app") return;
  saving ??= saveApp()
    .catch(() => {
      /* connection lost - the next page load tries again */
    })
    .finally(() => (saving = null));
  event.waitUntil(saving);
});

async function openPage(event, url) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(event.request);
    // Saved without the query: the HTML is the same for every one.
    if (canSave(response)) event.waitUntil(cache.put(url.pathname, response.clone()));
    return response;
  } catch {
    return (
      (await cache.match(url.pathname)) ??
      (await caches.match(url.pathname)) ??
      new Response(OFFLINE_PAGE, { status: 503, headers: { "content-type": "text/html; charset=utf-8" } })
    );
  }
}

async function openStatic(event) {
  const response = await savedOrFetched(event);
  if (event.request.destination !== "worker") return response;
  // A worker reads its settings from the #... of its address. Passed on as it is, the response would bring
  // its own address, without that part.
  return new Response(response.body, { status: response.status, headers: response.headers });
}

async function savedOrFetched(event) {
  const saved = await caches.match(event.request);
  if (saved) return saved;
  const response = await fetch(event.request);
  if (canSave(response)) {
    const copy = response.clone();
    event.waitUntil(caches.open(CACHE).then((c) => c.put(event.request, copy)));
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (request.mode === "navigate") event.respondWith(openPage(event, url));
  else if (url.pathname.startsWith("/_next/static/")) event.respondWith(openStatic(event));
});
