'use strict';

const CACHE_NAME = 'ramadan-kareem-nafha-v57';
const CORE_ASSETS = [
  'index.html',
  'css/style.css?v=nafha57',
  'js/main.js?v=nafha57',
  'js/ai-config.js?v=nafha57',
  'js/ai-chat.js?v=nafha57',
  'js/mascot-3d.js?v=nafha57',
  'ai.html',
  'social.html',
  'css/social.css?v=nafha57',
  'js/social.js?v=nafha57',
  'js/tracker.js?v=nafha57',
  'js/notifications.js?v=nafha57',
  'tracker.html',
  'manifest.json',
  'images/assistant-mascot.webp',
  'images/mascot/body.webp',
  'images/mascot/arm.webp',
  'images/mascot/head.webp',
  'images/mascot/lantern.webp',
  'images/icon-192.png',
  'images/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(CORE_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((n) => n !== CACHE_NAME).map((n) => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  // Three.js من CDN مثبّت الإصدار: كاش وقت التشغيل عشان الشخصية تشتغل أوفلاين
  const isThreeCdn = url.origin === 'https://cdn.jsdelivr.net' &&
    url.pathname.startsWith('/npm/three@0.160.0/');
  if (url.origin !== self.location.origin && !isThreeCdn) return; // APIs: network only

  // الموديل ومكتبة Three: كاش أولاً (ملفات ثابتة ومثبتة الإصدار)
  if (isThreeCdn || url.pathname.endsWith('.glb')) {
    event.respondWith(
      caches.match(request, { ignoreSearch: true }).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((response) => {
          if (response && (response.ok || response.type === 'opaque')) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        });
      })
    );
    return;
  }

  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(request, { ignoreSearch: true });
        if (cached) return cached;
        if (request.mode === 'navigate') {
          const home = await caches.match('index.html', { ignoreSearch: true });
          if (home) return home;
        }
        return new Response('غير متصل بالإنترنت', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || 'index.html';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) {
          client.navigate(new URL(target, self.registration.scope).href);
          return client.focus();
        }
      }
      return self.clients.openWindow(new URL(target, self.registration.scope).href);
    })
  );
});

// Periodic Background Sync (installed PWA, permission-gated): roughly daily
// wake-up to deliver the tracker reminder if its time passed unfired.
// Schedule comes from the page via Cache Storage (SW cannot read localStorage).
self.addEventListener('periodicsync', (event) => {
  if (event.tag !== 'ramadan-daily') return;
  event.waitUntil((async () => {
    try {
      const cache = await caches.open('ramadan-notif');
      const res = await cache.match('/notif-schedule.json');
      if (!res) return;
      const schedule = await res.json();
      if (!schedule.trackerEnabled) return;
      const now = new Date();
      const [h, m] = String(schedule.trackerTime || '20:00').split(':').map(Number);
      const due = new Date(now); due.setHours(h || 20, m || 0, 0, 0);
      const todayKey = now.toISOString().slice(0, 10);
      if (now >= due && schedule.lastPeriodicFired !== todayKey) {
        await self.registration.showNotification('مسار رمضان', {
          body: 'لسه يومك ما اتحسبش — كمّل مهامك وخلي الستريك يكبر',
          icon: 'images/assistant-mascot.webp', badge: 'images/icon-192.png',
          tag: 'tracker-periodic-' + todayKey,
          data: { url: 'tracker.html' }, dir: 'rtl', lang: 'ar'
        });
        schedule.lastPeriodicFired = todayKey;
        await cache.put('/notif-schedule.json',
          new Response(JSON.stringify(schedule), { headers: { 'Content-Type': 'application/json' } }));
      }
    } catch (e) { /* never throw in SW */ }
  })());
});

// Server push (future backend): payload {title, body, url, tag}
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { data = { body: event.data && event.data.text() }; }
  event.waitUntil(self.registration.showNotification(data.title || 'رمضان كريم', {
    body: data.body || '', icon: 'images/assistant-mascot.webp', badge: 'images/icon-192.png',
    tag: data.tag || 'ramadan-push', data: { url: data.url || 'index.html' }, dir: 'rtl', lang: 'ar'
  }));
});
