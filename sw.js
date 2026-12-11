const CACHE = 'money-pwa-v198';
const NUDGE_CACHE = 'money-nudges';
const SHARED_CACHE = 'money-shared';
const ASSETS = ['./', 'index.html', 'style.css', 'boot.js', 'db-worker.mjs', 'vendor/sqlite/sqlite3.mjs', 'vendor/sqlite/sqlite3.wasm', 'capsule.js', 'tabs.js', 'import.js', 'app.js', 'metrics.js', 'split.js', 'transactions.js', 'recurring.js', 'personal.js', 'allocation.js', 'limits.js', 'checkin.js', 'engine.js', 'feed.js', 'whatif.js', 'now.js', 'forecast.js', 'discover.js', 'accounts.js', 'embed.js', 'bills.js', 'sorting.js', 'grouping.js', 'safe.js', 'rules.js', 'triggers.js', 'ml.js', 'classify.js', 'sheet.js', 'import-ui.js', 'backup.js', 'learn.js', 'taste.js', 'weekly.js', 'nudges.js', 'health.js', 'live.js', 'evolve.js', 'pipeline.js', 'main.js', 'pwa.js', 'manifest.json', 'icon.svg'];

// Fetched past the browser's HTTP cache, so a new version never stores an old copy of a file
// (GitHub Pages lets browsers keep files for 10 minutes).
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(ASSETS.map(url => new Request(url, { cache: 'reload' })))));
});

// A new version waits until the page asks for it (the "Update available" banner), so it never swaps mid-session.
self.addEventListener('message', event => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

// Old app versions go; the reminder plan and a file waiting to be imported stay.
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => ![CACHE, NUDGE_CACHE, SHARED_CACHE].includes(k)).map(k => caches.delete(k))))
  );
  self.clients.claim();
});

// A bank CSV shared from another app is kept for the page, which imports it as soon as it opens.
async function receiveShare(request) {
  try {
    const data = await request.formData();
    const file = data.getAll('file').find(f => f && typeof f !== 'string');
    if (file) {
      const cache = await caches.open(SHARED_CACHE);
      await cache.put('shared-file', new Response(file, { headers: { 'x-file-name': encodeURIComponent(file.name || 'shared.csv') } }));
    }
  } catch (err) { /* nothing usable was shared */ }
  return Response.redirect(new URL('./?shared=1', self.registration.scope).href, 303);
}

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method === 'POST' && url.pathname.endsWith('/share-target')) {
    event.respondWith(receiveShare(event.request));
    return;
  }
  // Opening the app with ?shared=1 or ?nudge=… still works offline.
  const options = event.request.mode === 'navigate' ? { ignoreSearch: true } : undefined;
  event.respondWith(caches.match(event.request, options).then(cached => cached || fetch(event.request)));
});

/* ---------- Reminders in the background ---------- */

// The page writes the plan (already timed to your habits); here the due ones are shown once.
async function showDueNudges() {
  const cache = await caches.open(NUDGE_CACHE);
  const planRes = await cache.match('plan.json');
  if (!planRes) return;
  const plan = await planRes.json();
  const shownRes = await cache.match('shown.json');
  const shown = shownRes ? await shownRes.json() : [];
  const now = Date.now();
  for (const n of plan) {
    const t = new Date(n.at).getTime();
    if (shown.includes(n.id) || t > now || now - t > 12 * 3600 * 1000) continue;
    await self.registration.showNotification(n.title, { body: n.body, tag: n.id, icon: 'icon.svg', badge: 'icon.svg', data: { id: n.id, type: n.type } });
    shown.push(n.id);
  }
  await cache.put('shown.json', new Response(JSON.stringify(shown.slice(-100))));
}

self.addEventListener('periodicsync', event => {
  if (event.tag === 'money-nudges') event.waitUntil(showDueNudges());
});

// Opening a reminder brings the app up and tells it which kind of reminder was useful.
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const type = (event.notification.data && event.notification.data.type) || '';
  const url = `./?nudge=${encodeURIComponent(type)}`;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const open = list.find(c => 'focus' in c);
    return open ? open.navigate(url).then(c => (c || open).focus()) : self.clients.openWindow(url);
  }));
});
