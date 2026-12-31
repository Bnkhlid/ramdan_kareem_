// FCM background handler — must live at the site root.
// Registered under its own isolated scope ('/firebase-cloud-messaging-push-scope')
// so it never collides with service-worker.js (which owns offline caching at '/').
// Keep this config in sync with js/firebase-config.js (service workers cannot
// read window.RAMADAN_FIREBASE_CONFIG). Web config is public; security comes
// from Firestore Rules + Auth + server-side validation.
importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging-compat.js');

firebase.initializeApp({
  apiKey: "AIzaSyBQA83JKiU_KuEN5huWrBQYFEI9Wnda45E",
  authDomain: "ramdan-karem-8466b.firebaseapp.com",
  projectId: "ramdan-karem-8466b",
  storageBucket: "ramdan-karem-8466b.firebasestorage.app",
  messagingSenderId: "599228405777",
  appId: "1:599228405777:web:3dc9ae3a791aac2ab239b0",
  measurementId: "G-64LV15P9K9"
});

const messaging = firebase.messaging();

function safeTargetUrl(raw) {
  const fallback = 'index.html';
  if (!raw || typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (/^(javascript|data|vbscript):/i.test(trimmed)) return fallback;
  try {
    const resolved = new URL(trimmed, self.location.origin);
    if (resolved.origin !== self.location.origin) return fallback;
    return resolved.pathname.replace(/^\/+/, '') + resolved.search + resolved.hash;
  } catch (e) {
    return fallback;
  }
}

messaging.onBackgroundMessage((payload) => {
  // IMPORTANT: When FCM includes a `notification` block, the browser displays
  // it automatically in the background. Skip manual showNotification to prevent
  // duplicate alerts; only render manually for data-only payloads.
  if (payload && payload.notification) return;

  const data = (payload && payload.data) || {};
  const title = data.title || 'رمضان كريم';
  const body = data.body || '';
  const tag = data.tag || data.idempotencyKey || 'ramadan-fcm';
  const url = safeTargetUrl(data.url || 'index.html');
  const options = {
    body,
    icon: data.icon || 'images/icon-192.png',
    badge: 'images/icon-192.png',
    tag,
    renotify: false,
    data: { url, category: data.category || 'general' },
    dir: 'rtl',
    lang: 'ar'
  };
  if (data.image && /^https:\/\//i.test(data.image)) {
    options.image = data.image;
  }
  return self.registration.showNotification(title, options);
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = safeTargetUrl(event.notification.data && event.notification.data.url);
  const fullUrl = new URL('/' + target, self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        try {
          if (new URL(client.url).origin === self.location.origin && 'focus' in client) {
            if ('navigate' in client) return client.navigate(fullUrl).then(() => client.focus());
            return client.focus();
          }
        } catch (e) {}
      }
      return self.clients.openWindow(fullUrl);
    })
  );
});
