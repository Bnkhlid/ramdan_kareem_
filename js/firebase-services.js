/**
 * خدمات Firebase الإضافية: Analytics + Performance + Remote Config + FCM Web Push.
 *
 * الإصلاحات الرئيسية في البنية الجديدة:
 * - التحقق من Secure Context (HTTPS/localhost) ودعم المتصفح قبل التسجيل.
 * - تسجيل firebase-messaging-sw.js في scope معزول (/firebase-cloud-messaging-push-scope)
 *   حتى لا يتعارض مع service-worker.js الخاص بالكاش والأوفلاين.
 * - انتظار تفعيل Service Worker (active) بالكامل قبل استدعاء getToken() لمنع خطأ
 *   "Subscription failed - no active Service Worker".
 * - تخزين بيانات الجهاز بشكل آمن في users/{uid}/devices/{deviceId} بدون كشف التوكن في الواجهة.
 * - تنظيف التوكن عند تسجيل الخروج (logout) لمنع وصول إشعارات حساب سابق لمستخدم آخر.
 * - عدم استدعاء getToken تلقائياً في كل تحميل إلا إذا كان الإذن granted بالفعل.
 */
(function () {
  'use strict';
  if (typeof window === 'undefined' || window.RamadanAnalytics) return;

  var SDK = 'https://www.gstatic.com/firebasejs/10.14.1/';
  var FCM_SW_URL = 'firebase-messaging-sw.js';
  var FCM_SW_SCOPE = '/firebase-cloud-messaging-push-scope';
  var DEVICE_ID_KEY = 'ramadan_device_id_v1';
  var TOKEN_KEY = 'ramadan_fcm_token';
  var LAST_SYNC_KEY = 'ramadan_fcm_last_sync';
  var CONSENT_KEY = 'ramadan_analytics_enabled';

  var analytics = null;
  var queue = [];

  function config() {
    var c = window.RAMADAN_FIREBASE_CONFIG;
    return (c && c.apiKey && c.projectId) ? c : null;
  }
  function consentOn() {
    try { return localStorage.getItem(CONSENT_KEY) !== '0'; } catch (e) { return true; }
  }
  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      if (document.querySelector('script[src="' + src + '"]')) { resolve(); return; }
      var s = document.createElement('script');
      s.src = src; s.onload = resolve; s.onerror = reject;
      document.head.appendChild(s);
    });
  }

  function track(name, params) {
    if (!consentOn()) return;
    var clean = {};
    Object.keys(params || {}).forEach(function (k) {
      var v = params[k];
      if (typeof v === 'number' || typeof v === 'boolean') clean[k] = v;
      else if (typeof v === 'string' && v.length <= 40 && !/@/.test(v)) clean[k] = v;
    });
    if (analytics) { try { analytics.logEvent(name, clean); } catch (e) {} }
    else if (queue.length < 50) queue.push([name, clean]);
  }

  function pageView() {
    track('page_view', {
      page_path: location.pathname.split('/').pop() || 'index.html',
      page_title: document.title
    });
  }

  window.RamadanAnalytics = {
    track: track,
    setEnabled: function (on) {
      try { localStorage.setItem(CONSENT_KEY, on ? '1' : '0'); } catch (e) {}
      if (!on && analytics) { try { analytics.setAnalyticsCollectionEnabled(false); } catch (e) {} }
      if (on) init();
    },
    enabled: consentOn
  };

  window.addEventListener('spaPageLoaded', pageView);

  /* ================= Capability & Device Helpers ================= */

  function isSecureEnv() {
    return !!(window.isSecureContext || location.hostname === 'localhost' || location.hostname === '127.0.0.1');
  }

  function detectBrowserInfo() {
    var ua = navigator.userAgent || '';
    var browser = 'متصفح';
    if (/Edg\//.test(ua)) browser = 'Edge';
    else if (/Chrome\//.test(ua) && !/Edg\//.test(ua)) browser = 'Chrome';
    else if (/Firefox\//.test(ua)) browser = 'Firefox';
    else if (/Safari\//.test(ua) && !/Chrome\//.test(ua)) browser = 'Safari';

    var os = 'جهاز';
    if (/Android/i.test(ua)) os = 'Android';
    else if (/iPhone|iPad|iPod/i.test(ua)) os = 'iOS';
    else if (/Windows/i.test(ua)) os = 'Windows';
    else if (/Mac OS X/i.test(ua)) os = 'macOS';
    else if (/Linux/i.test(ua)) os = 'Linux';

    var isIOS = /iPhone|iPad|iPod/i.test(ua);
    var isStandalone = !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      window.navigator.standalone === true;

    return {
      browser: browser,
      os: os,
      label: browser + ' · ' + os + (isStandalone ? ' (PWA)' : ''),
      isIOS: isIOS,
      isAndroid: /Android/i.test(ua),
      isStandalone: isStandalone
    };
  }

  function getDeviceId() {
    try {
      var existing = localStorage.getItem(DEVICE_ID_KEY);
      if (existing && /^[a-z0-9_-]{8,40}$/i.test(existing)) return existing;
      var rand = 'dev_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
      localStorage.setItem(DEVICE_ID_KEY, rand);
      return rand;
    } catch (e) {
      return 'dev_temp_' + Math.random().toString(36).slice(2, 10);
    }
  }

  function tokenDocId(token) {
    var h = 0;
    for (var i = 0; i < token.length; i++) h = ((h << 5) - h + token.charCodeAt(i)) | 0;
    return 'tok_' + Math.abs(h).toString(36);
  }

  function maskToken(token) {
    if (!token || token.length < 16) return '••••';
    return token.slice(0, 6) + '…' + token.slice(-4);
  }

  function waitForActiveSW(reg, timeoutMs) {
    if (reg.active && reg.active.state === 'activated') return Promise.resolve(reg);
    return new Promise(function (resolve, reject) {
      var sw = reg.installing || reg.waiting || reg.active;
      if (!sw) { reject(new Error('no-service-worker-instance')); return; }
      var done = false;
      var timer = setTimeout(function () {
        if (done) return;
        done = true;
        if (reg.active) resolve(reg);
        else reject(new Error('sw-activate-timeout'));
      }, timeoutMs || 10000);
      var onChange = function () {
        if (done) return;
        if (sw.state === 'activated' || (reg.active && reg.active.state === 'activated')) {
          done = true; clearTimeout(timer);
          sw.removeEventListener('statechange', onChange);
          resolve(reg);
        } else if (sw.state === 'redundant') {
          done = true; clearTimeout(timer);
          sw.removeEventListener('statechange', onChange);
          reject(new Error('sw-redundant'));
        }
      };
      sw.addEventListener('statechange', onChange);
      onChange();
    });
  }

  /* ================= FCM State & Registration ================= */

  var messaging = null;
  var onMessageBound = false;
  var fcmInFlight = null;
  var fcmState = 'idle'; // idle | insecure | no-config | no-vapid | denied | ios-needs-pwa | unsupported | registered | error
  var lastError = '';

  async function ensureMessaging() {
    if (!window.firebase) await loadScript(SDK + 'firebase-app-compat.js');
    if (!firebase.apps.length) firebase.initializeApp(config());
    if (!firebase.messaging) await loadScript(SDK + 'firebase-messaging-compat.js');
    if (!await firebase.messaging.isSupported()) return null;
    if (!messaging) messaging = firebase.messaging();
    return messaging;
  }

  function bindForegroundListener(msg) {
    if (onMessageBound || !msg) return;
    onMessageBound = true;
    msg.onMessage(function (payload) {
      var n = payload.notification || {};
      var d = payload.data || {};
      var title = n.title || d.title || 'رمضان كريم';
      var body = n.body || d.body || '';
      var url = d.url || 'index.html';
      var tag = d.tag || d.idempotencyKey || ('fcm-' + Date.now());
      if (window.RamadanNotify && typeof RamadanNotify.recordHistory === 'function') {
        RamadanNotify.recordHistory({ title: title, category: d.category || 'general', status: 'foreground', url: url });
      }
      if (window.RamadanNotify && typeof RamadanNotify.showNow === 'function') {
        RamadanNotify.showNow(title, body, tag, url);
      }
      if (typeof Swal !== 'undefined') {
        Swal.fire({
          title: title, text: body, icon: 'info', toast: true, position: 'top',
          showConfirmButton: false, timer: 4500, background: '#160227', color: '#fff'
        });
      }
    });
  }

  async function registerFcm(forceSync) {
    if (fcmInFlight && !forceSync) return fcmInFlight;
    fcmInFlight = (async function () {
      lastError = '';
      if (!isSecureEnv()) { fcmState = 'insecure'; return { state: fcmState, ok: false, error: 'يتطلب HTTPS أو localhost' }; }
      if (!('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window)) {
        var bInfo = detectBrowserInfo();
        fcmState = (bInfo.isIOS && !bInfo.isStandalone) ? 'ios-needs-pwa' : 'unsupported';
        return { state: fcmState, ok: false, error: fcmState };
      }
      if (!config()) { fcmState = 'no-config'; return { state: fcmState, ok: false, error: 'missing-firebase-config' }; }
      if (!window.RAMADAN_VAPID_KEY) { fcmState = 'no-vapid'; return { state: fcmState, ok: false, error: 'missing-vapid-key' }; }
      if (Notification.permission !== 'granted') {
        fcmState = Notification.permission === 'denied' ? 'denied' : 'idle';
        return { state: fcmState, ok: false, error: 'permission-' + Notification.permission };
      }

      try {
        var msg = await ensureMessaging();
        if (!msg) { fcmState = 'unsupported'; return { state: fcmState, ok: false, error: 'fcm-not-supported' }; }

        // Isolated scope so service-worker.js (offline cache at '/') is never replaced
        var swReg = await navigator.serviceWorker.register(FCM_SW_URL, { scope: FCM_SW_SCOPE });
        swReg = await waitForActiveSW(swReg, 12000);
        if (swReg.update) { try { swReg.update().catch(function () {}); } catch (e) {} }

        var token = await msg.getToken({
          vapidKey: window.RAMADAN_VAPID_KEY,
          serviceWorkerRegistration: swReg
        });
        if (!token) {
          fcmState = 'error';
          lastError = 'لم يرجع الخادم رمز تسجيل للجهاز (Token)';
          return { state: fcmState, ok: false, error: lastError };
        }

        var devId = getDeviceId();
        var info = detectBrowserInfo();
        var now = Date.now();
        try {
          localStorage.setItem(TOKEN_KEY, token);
          localStorage.setItem(LAST_SYNC_KEY, String(now));
        } catch (e) {}

        var u = window.RamadanAuth && window.RamadanAuth.user && window.RamadanAuth.user();
        if (u && firebase.firestore) {
          var db = firebase.firestore();
          var tokenId = tokenDocId(token);
          await db.collection('users').doc(u.uid).collection('fcmTokens').doc(tokenId).set({
            token: token,
            deviceId: devId,
            label: info.label,
            platform: info.os,
            browser: info.browser,
            standalone: info.isStandalone,
            enabled: true,
            updatedAt: now
          }, { merge: true });
          await db.collection('users').doc(u.uid).collection('devices').doc(devId).set({
            deviceId: devId,
            tokenId: tokenId,
            tokenHint: maskToken(token),
            label: info.label,
            platform: info.os,
            browser: info.browser,
            standalone: info.isStandalone,
            permission: Notification.permission,
            enabled: true,
            timezone: (Intl.DateTimeFormat && Intl.DateTimeFormat().resolvedOptions().timeZone) || 'UTC',
            updatedAt: now,
            lastSyncAt: now
          }, { merge: true });
        }

        bindForegroundListener(msg);
        fcmState = 'registered';
        return { state: fcmState, ok: true, tokenHint: maskToken(token), deviceId: devId, lastSyncAt: now };
      } catch (e) {
        lastError = (e && (e.code || e.message)) ? String(e.code || e.message) : 'fcm-error';
        console.warn('[FCM] registration failed:', lastError, e);
        fcmState = 'error';
        return { state: fcmState, ok: false, error: lastError };
      } finally {
        fcmInFlight = null;
      }
    })();
    return fcmInFlight;
  }

  async function unregisterDevice(uidOverride, devIdOverride) {
    var devId = devIdOverride || getDeviceId();
    var isCurrent = !devIdOverride || devIdOverride === getDeviceId();
    var u = window.RamadanAuth && window.RamadanAuth.user && window.RamadanAuth.user();
    var uid = uidOverride || (u && u.uid);
    var savedToken = '';
    try { savedToken = localStorage.getItem(TOKEN_KEY) || ''; } catch (e) {}

    if (uid && window.firebase && firebase.firestore) {
      var db = firebase.firestore();
      try {
        var devDoc = await db.collection('users').doc(uid).collection('devices').doc(devId).get();
        var tId = (devDoc.exists && devDoc.data() && devDoc.data().tokenId) || (savedToken ? tokenDocId(savedToken) : '');
        if (tId) {
          await db.collection('users').doc(uid).collection('fcmTokens').doc(tId).delete().catch(function () {});
        }
        await db.collection('users').doc(uid).collection('devices').doc(devId).delete().catch(function () {});
      } catch (e) {
        console.warn('[FCM] Firestore device cleanup warning:', e && e.code);
      }
    }

    if (isCurrent) {
      try {
        if (messaging && typeof messaging.deleteToken === 'function') {
          await messaging.deleteToken();
        }
      } catch (e) {}
      try {
        localStorage.removeItem(TOKEN_KEY);
        localStorage.removeItem(LAST_SYNC_KEY);
      } catch (e) {}
      fcmState = 'idle';
    }
    return true;
  }

  async function listDevices() {
    var u = window.RamadanAuth && window.RamadanAuth.user && window.RamadanAuth.user();
    if (!u || !window.firebase || !firebase.firestore) return [];
    try {
      var snap = await firebase.firestore().collection('users').doc(u.uid).collection('devices')
        .orderBy('updatedAt', 'desc').limit(15).get();
      var out = [];
      var curId = getDeviceId();
      snap.forEach(function (d) {
        var data = d.data() || {};
        out.push({
          deviceId: data.deviceId || d.id,
          label: data.label || 'جهاز',
          tokenHint: data.tokenHint || '••••',
          lastSyncAt: data.lastSyncAt || data.updatedAt || 0,
          enabled: data.enabled !== false,
          isCurrent: (data.deviceId || d.id) === curId
        });
      });
      return out;
    } catch (e) {
      console.warn('[FCM] listDevices failed:', e && e.code);
      return [];
    }
  }

  window.RamadanPush = {
    register: registerFcm,
    unregisterCurrent: function () { return unregisterDevice(); },
    unregisterOnLogout: function (uid) { return unregisterDevice(uid); },
    removeDevice: function (devId) { return unregisterDevice(null, devId); },
    listDevices: listDevices,
    deviceId: getDeviceId,
    deviceInfo: detectBrowserInfo,
    isSecure: isSecureEnv,
    lastSyncAt: function () { try { return Number(localStorage.getItem(LAST_SYNC_KEY) || 0); } catch (e) { return 0; } },
    lastError: function () { return lastError; },
    state: function () { return fcmState; },
    statusText: function () {
      switch (fcmState) {
        case 'registered': return 'مسجّل ونشط عبر FCM ✓';
        case 'insecure': return 'المتصفح يتطلب HTTPS لتفعيل إشعارات الخلفية';
        case 'no-vapid': return 'بانتظار مفتاح VAPID في إعدادات المشروع';
        case 'denied': return 'الإذن مرفوض من إعدادات المتصفح';
        case 'ios-needs-pwa': return 'على iPhone/iPad: أضف التطبيق للشاشة الرئيسية أولاً';
        case 'unsupported': return 'المتصفح لا يدعم Web Push / FCM — الإشعارات المحلية متاحة';
        case 'error': return 'تعذّر تسجيل FCM' + (lastError ? ' (' + lastError + ')' : '');
        default: return 'جاهز للتفعيل';
      }
    }
  };

  // Only silently re-sync FCM if user is signed in AND permission is already granted
  document.addEventListener('authStateChanged', function (e) {
    if (e.detail && e.detail.user && ('Notification' in window) && Notification.permission === 'granted' && window.RAMADAN_VAPID_KEY) {
      registerFcm(false);
    }
  });

  /* ================= Init: Analytics + Performance + Remote Config ================= */

  var initStarted = false;
  async function init() {
    if (initStarted || !config() || !consentOn()) return;
    initStarted = true;
    try {
      if (!window.firebase) await loadScript(SDK + 'firebase-app-compat.js');
      if (!firebase.apps.length) firebase.initializeApp(config());
      await loadScript(SDK + 'firebase-analytics-compat.js');
      if (await firebase.analytics.isSupported()) {
        analytics = firebase.analytics();
        queue.splice(0).forEach(function (e) { try { analytics.logEvent(e[0], e[1]); } catch (err) {} });
        pageView();
      }
      try {
        await loadScript(SDK + 'firebase-performance-compat.js');
        firebase.performance();
      } catch (e) {}
      try {
        await loadScript(SDK + 'firebase-remote-config-compat.js');
        var rc = firebase.remoteConfig();
        rc.defaultConfig = {
          tracker_reminder_default_time: '20:00',
          show_sadaqah_banner: true
        };
        rc.settings.minimumFetchIntervalMillis = 3600000;
        window.RamadanFlags = {
          get: function (key) { try { return rc.getValue(key).asString(); } catch (e) { return null; } },
          getBool: function (key) { try { return rc.getValue(key).asBoolean(); } catch (e) { return false; } }
        };
        rc.fetchAndActivate().catch(function () {});
      } catch (e) {}
    } catch (e) {
      console.warn('Firebase services init failed, guest mode continues', e);
      initStarted = false;
    }
  }

  window.RamadanServices = { init: init };
  init();
})();
