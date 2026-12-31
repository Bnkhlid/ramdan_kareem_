// Unified Notification Engine — Prayer Times (all 5, timezone-aware), Adhkar,
// Categories, Tracker Reminder, History, Diagnostics & Firestore Sync.
//
// Honest delivery model:
//  - Open / background tab: keyed timers, re-armed on launch, SPA nav, visibility return.
//  - Installed Chromium PWA: Notification Triggers (TimestampTrigger) + Periodic Sync.
//  - Fully closed browser / app: requires server push via FCM (see functions/index.js;
//    Firebase Cloud Functions + Cloud Scheduler require the Blaze plan).

var notificationPermission = 'default';
var prayerTimes = null;

var meaningfulVerses = [
  { text: "فَإِنَّ مَعَ ٱلْعُسْرِ يُسْرًا", source: "الشرح: 5" },
  { text: "إِنَّ ٱللَّهَ مَعَ ٱلصَّٰبِرِينَ", source: "البقرة: 153" },
  { text: "وَقَالَ رَبُّكُمُ ٱدْعُونِىٓ أَسْتَجِبْ لَكُمْ", source: "غافر: 60" },
  { text: "أَلَا بِذِكْرِ ٱللَّهِ تَطْمَئِنُّ ٱلْقُلُوبُ", source: "الرعد: 28" },
  { text: "وَمَن يَتَوَكَّلْ عَلَى ٱللَّهِ فَهُوَ حَسْبُهُۥ", source: "الطلاق: 3" },
  { text: "لَئِن شَكَرْتُمْ لَأَزِيدَنَّكُمْ", source: "إبراهيم: 7" },
  { text: "وَٱللَّهُ يُحِبُّ ٱلْمُحْسِنِينَ", source: "آل عمران: 134" },
  { text: "قُلْ يَٰعِبَادِىَ ٱلَّذِينَ أَسْرَفُواْ عَلَىٰٓ أَنفُسِهِمْ لَا تَقْنَطُواْ مِن رَّحْمَةِ ٱللَّهِ", source: "الزمر: 53" },
  { text: "وَإِذَا سَأَلَكَ عِبَادِى عَنِّى فَإِنِّى قَرِيبٌ", source: "البقرة: 186" },
  { text: "إِنَّ ٱلْحَسَنَٰتِ يُذْهِبْنَ ٱلسَّيِّـَٔاتِ", source: "هود: 114" }
];

(function () {
  'use strict';
  if (typeof window === 'undefined' || window.RamadanNotify) return;

  var SETTINGS_KEY = 'ramadan_notif_settings_v1';
  var FIRED_KEY = 'ramadan_notif_fired_v1';
  var PRAYER_CACHE_KEY = 'ramadan_prayer_cache_v2';
  var HISTORY_KEY = 'ramadan_notif_history_v1';
  var timers = {};
  var registration = null;
  var armed = false;

  var PRAYER_NAMES = {
    Fajr: 'الفجر', Dhuhr: 'الظهر', Asr: 'العصر', Maghrib: 'المغرب', Isha: 'العشاء'
  };

  var CALC_METHODS = [
    { id: 5, label: 'الهيئة المصرية العامة للمساحة' },
    { id: 4, label: 'أم القرى (مكة المكرمة)' },
    { id: 3, label: 'رابطة العالم الإسلامي (MWL)' },
    { id: 2, label: 'الجمعية الإسلامية لأمريكا الشمالية (ISNA)' },
    { id: 1, label: 'جامعة العلوم الإسلامية بكراتشي' },
    { id: 9, label: 'الكويت' },
    { id: 10, label: 'قطر' },
    { id: 16, label: 'دبي' }
  ];

  function deviceTimezone() {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Africa/Cairo'; }
    catch (e) { return 'Africa/Cairo'; }
  }

  var DEFAULTS = {
    enabled: false,
    pausedUntil: 0,
    categories: {
      general: true,
      announcements: true,
      reminders: true,
      updates: true
    },
    tracker: { enabled: true, time: '20:00' },
    adhkar: { enabled: true, morning: '07:00', evening: '17:00' },
    prayer: {
      enabled: true,
      prayers: { Fajr: true, Dhuhr: true, Asr: true, Maghrib: true, Isha: true },
      offsetMinutes: 0, // minutes BEFORE prayer
      method: 5,
      school: 0, // 0 Shafi'i/majority, 1 Hanafi
      locationMode: 'auto', // 'auto' | 'gps' | 'city'
      city: '',
      country: '',
      lat: null,
      lng: null,
      timezone: deviceTimezone()
    }
  };

  function deepClone(x) { return JSON.parse(JSON.stringify(x)); }

  function loadSettings() {
    try {
      var raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null') || {};
      var d = deepClone(DEFAULTS);
      var out = {
        enabled: typeof raw.enabled === 'boolean' ? raw.enabled : d.enabled,
        pausedUntil: Number(raw.pausedUntil || 0),
        categories: Object.assign({}, d.categories, raw.categories || {}),
        tracker: Object.assign({}, d.tracker, raw.tracker || {}),
        adhkar: Object.assign({}, d.adhkar, raw.adhkar || {}),
        prayer: Object.assign({}, d.prayer, raw.prayer || {})
      };
      out.prayer.prayers = Object.assign({}, d.prayer.prayers, (raw.prayer && raw.prayer.prayers) || {});
      if (!out.prayer.timezone) out.prayer.timezone = deviceTimezone();

      // Migrate legacy account.html keys if present and canonical store was empty
      if (!Object.keys(raw).length) {
        if (localStorage.getItem('ramadan_notif_prayers') === '0') out.prayer.enabled = false;
        if (localStorage.getItem('ramadan_notif_adhkar') === '0') out.adhkar.enabled = false;
        var lt = localStorage.getItem('ramadan_tracker_reminder_time');
        if (lt && /^\d{2}:\d{2}$/.test(lt)) out.tracker.time = lt;
      }
      return out;
    } catch (e) { return deepClone(DEFAULTS); }
  }

  function mirrorLegacyKeys(s) {
    try {
      localStorage.setItem('ramadan_notif_prayers', s.prayer.enabled ? '1' : '0');
      localStorage.setItem('ramadan_notif_adhkar', s.adhkar.enabled ? '1' : '0');
      localStorage.setItem('ramadan_tracker_reminder_time', s.tracker.time || '20:00');
    } catch (e) {}
  }

  function saveSettings(s, skipCloud) {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch (e) {}
    mirrorLegacyKeys(s);
    writeScheduleCache(s);
    if (!skipCloud) syncSettingsToCloud(s);
  }

  function updateSettings(mutator) {
    var s = loadSettings();
    mutator(s);
    saveSettings(s);
    return s;
  }

  async function syncSettingsToCloud(s) {
    try {
      var u = window.RamadanAuth && window.RamadanAuth.user && window.RamadanAuth.user();
      if (!u || !window.firebase || !firebase.firestore) return;
      await firebase.firestore().collection('users').doc(u.uid)
        .collection('notificationSettings').doc('prefs')
        .set(Object.assign({}, s, { updatedAt: Date.now() }), { merge: true });
    } catch (e) {
      console.warn('[Notify] settings cloud sync skipped:', e && e.code);
    }
  }

  async function pullSettingsFromCloud() {
    try {
      var u = window.RamadanAuth && window.RamadanAuth.user && window.RamadanAuth.user();
      if (!u || !window.firebase || !firebase.firestore) return;
      var snap = await firebase.firestore().collection('users').doc(u.uid)
        .collection('notificationSettings').doc('prefs').get();
      if (!snap.exists) return;
      var remote = snap.data() || {};
      var local = loadSettings();
      var merged = {
        enabled: typeof remote.enabled === 'boolean' ? remote.enabled : local.enabled,
        pausedUntil: Number(remote.pausedUntil || local.pausedUntil || 0),
        categories: Object.assign({}, local.categories, remote.categories || {}),
        tracker: Object.assign({}, local.tracker, remote.tracker || {}),
        adhkar: Object.assign({}, local.adhkar, remote.adhkar || {}),
        prayer: Object.assign({}, local.prayer, remote.prayer || {})
      };
      merged.prayer.prayers = Object.assign({}, local.prayer.prayers, (remote.prayer && remote.prayer.prayers) || {});
      saveSettings(merged, true);
    } catch (e) {}
  }

  /* ---------- History & Fired Deduplication ---------- */

  function loadHistory() {
    try { return JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]') || []; }
    catch (e) { return []; }
  }
  function recordHistory(entry) {
    try {
      var list = loadHistory();
      list.unshift({
        id: 'h_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        title: String(entry.title || 'إشعار'),
        category: String(entry.category || 'general'),
        status: String(entry.status || 'handed_to_os'),
        url: String(entry.url || 'index.html'),
        at: Date.now()
      });
      localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, 40)));
    } catch (e) {}
  }

  function firedLog() {
    try { return JSON.parse(localStorage.getItem(FIRED_KEY) || '{}'); } catch (e) { return {}; }
  }
  function markFired(tag) {
    var log = firedLog();
    log[tag] = Date.now();
    var cutoff = Date.now() - 7 * 86400000;
    Object.keys(log).forEach(function (k) { if (log[k] < cutoff) delete log[k]; });
    try { localStorage.setItem(FIRED_KEY, JSON.stringify(log)); } catch (e) {}
  }
  function alreadyFired(tag) { return !!firedLog()[tag]; }

  /* ---------- Timezone-aware wall-clock helpers ---------- */

  function dateKeyInTz(tz, date) {
    try {
      return new Intl.DateTimeFormat('en-CA', {
        timeZone: tz || deviceTimezone(), year: 'numeric', month: '2-digit', day: '2-digit'
      }).format(date || new Date());
    } catch (e) {
      return new Date(date || Date.now()).toISOString().slice(0, 10);
    }
  }

  function wallTimeToInstantTz(year, month, day, hour, minute, tz) {
    if (typeof window.wallTimeToInstant === 'function') {
      return window.wallTimeToInstant(year, month, day, hour, minute, tz);
    }
    var target = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
    var guess = target;
    try {
      var fmt = new Intl.DateTimeFormat('en-US', {
        timeZone: tz, hourCycle: 'h23',
        year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
      });
      for (var i = 0; i < 3; i++) {
        var parts = fmt.formatToParts(new Date(guess));
        var p = {}; parts.forEach(function (x) { p[x.type] = Number(x.value); });
        var asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour === 24 ? 0 : p.hour, p.minute, 0, 0);
        var diff = target - asUtc;
        if (!diff) break;
        guess += diff;
      }
      return guess;
    } catch (e) {
      var d = new Date(); d.setHours(hour, minute, 0, 0); return d.getTime();
    }
  }

  function timeTodayInTz(hhmm, tz) {
    var parts = String(hhmm || '00:00').split(':').map(Number);
    var key = dateKeyInTz(tz).split('-').map(Number);
    return wallTimeToInstantTz(key[0], key[1], key[2], parts[0] || 0, parts[1] || 0, tz);
  }

  /* ---------- Capabilities & Diagnostics ---------- */

  function permission() {
    return ('Notification' in window) ? Notification.permission : 'unsupported';
  }
  function isSecureEnv() {
    return !!(window.isSecureContext || location.hostname === 'localhost' || location.hostname === '127.0.0.1');
  }
  function triggersSupported() {
    return 'Notification' in window && !!Notification.prototype &&
      'showTrigger' in Notification.prototype &&
      typeof window.TimestampTrigger !== 'undefined';
  }
  function getDiagnostics() {
    var ua = navigator.userAgent || '';
    var isIOS = /iPhone|iPad|iPod/i.test(ua);
    var isStandalone = !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      window.navigator.standalone === true;
    return {
      secureContext: isSecureEnv(),
      notificationApi: 'Notification' in window,
      serviceWorkerApi: 'serviceWorker' in navigator,
      pushManagerApi: 'PushManager' in window,
      triggersSupported: triggersSupported(),
      permission: permission(),
      isIOS: isIOS,
      isAndroid: /Android/i.test(ua),
      isStandalone: isStandalone,
      iosNeedsInstall: isIOS && !isStandalone,
      timezone: deviceTimezone()
    };
  }
  function isPaused(s) { return !!(s.pausedUntil && s.pausedUntil > Date.now()); }

  async function ensureRegistration() {
    if (!('serviceWorker' in navigator)) return null;
    if (registration) return registration;
    try {
      registration = await navigator.serviceWorker.register('service-worker.js');
      await navigator.serviceWorker.ready;
    } catch (e) { registration = null; }
    return registration;
  }

  async function showNow(title, body, tag, url, category) {
    if (permission() !== 'granted') return false;
    var options = {
      body: body, icon: 'images/icon-192.png', badge: 'images/icon-192.png',
      vibrate: [200, 100, 200], tag: tag || ('rk-' + Date.now()), renotify: false,
      data: { url: url || 'index.html', category: category || 'general' }, dir: 'rtl', lang: 'ar'
    };
    var reg = await ensureRegistration();
    var ok = false;
    if (reg && reg.showNotification) {
      try { await reg.showNotification(title, options); ok = true; } catch (e) {}
    }
    if (!ok) {
      try { new Notification(title, options); ok = true; } catch (e) { ok = false; }
    }
    if (ok) {
      if (tag) markFired(tag);
      recordHistory({ title: title, category: category || 'general', status: 'handed_to_os', url: url || 'index.html' });
    }
    return ok;
  }

  async function scheduleTrigger(title, body, tag, url, whenMs) {
    if (!triggersSupported() || permission() !== 'granted') return false;
    var reg = await ensureRegistration();
    if (!reg) return false;
    try {
      await reg.showNotification(title, {
        body: body, icon: 'images/icon-192.png', badge: 'images/icon-192.png',
        tag: tag, data: { url: url }, dir: 'rtl', lang: 'ar',
        showTrigger: new window.TimestampTrigger(whenMs)
      });
      return true;
    } catch (e) { return false; }
  }

  function setKeyedTimer(key, delayMs, fn) {
    if (timers[key]) clearTimeout(timers[key]);
    timers[key] = setTimeout(function () { delete timers[key]; fn(); }, Math.max(0, delayMs));
  }
  function clearKeyedTimer(key) {
    if (timers[key]) { clearTimeout(timers[key]); delete timers[key]; }
  }

  /* ---------- Tracker reminder ---------- */

  function trackerTodayQualified(tz) {
    try {
      var start = localStorage.getItem('ramadan_start_date');
      var year = start ? parseInt(start.slice(0, 4), 10) : new Date().getFullYear();
      var raw = localStorage.getItem('ramadan_' + year + '_state_v2');
      if (!raw || !start) return false;
      var state = JSON.parse(raw);
      var s = start.split('-').map(Number);
      var today = dateKeyInTz(tz).split('-').map(Number);
      var day = Math.round((Date.UTC(today[0], today[1] - 1, today[2]) -
        Date.UTC(s[0], s[1] - 1, s[2])) / 86400000) + 1;
      if (day < 1 || day > 30) return false;
      var ds = state.days && state.days[day];
      if (!ds || !ds.t) return false;
      return Object.keys(ds.t).length >= 6;
    } catch (e) { return false; }
  }

  function armTrackerReminder(settings) {
    clearKeyedTimer('tracker');
    if (isPaused(settings) || !settings.tracker.enabled || permission() !== 'granted') return;
    var tz = settings.prayer.timezone || deviceTimezone();
    var when = timeTodayInTz(settings.tracker.time, tz);
    var tag = 'tracker-' + dateKeyInTz(tz);
    var fire = function () {
      if (alreadyFired(tag)) return;
      if (trackerTodayQualified(tz)) { markFired(tag); return; }
      showNow('مسار رمضان', 'لسه يومك ما اتحسبش — كمّل مهامك وخلي الستريك يكبر', tag, 'tracker.html', 'tracker');
    };
    var now = Date.now();
    if (when > now) {
      setKeyedTimer('tracker', when - now, fire);
      scheduleTrigger('مسار رمضان', 'لسه يومك ما اتحسبش — كمّل مهامك وخلي الستريك يكبر', tag, 'tracker.html', when);
    } else if (now - when < 2 * 3600000) {
      fire();
    }
  }

  /* ---------- Adhkar reminders ---------- */

  function armAdhkar(settings) {
    var tz = settings.prayer.timezone || deviceTimezone();
    ['morning', 'evening'].forEach(function (slot) {
      var key = 'adhkar-' + slot;
      clearKeyedTimer(key);
      if (isPaused(settings) || !settings.adhkar.enabled || permission() !== 'granted') return;
      var when = timeTodayInTz(settings.adhkar[slot], tz);
      var tag = key + '-' + dateKeyInTz(tz);
      var title = slot === 'morning' ? 'أذكار الصباح' : 'أذكار المساء';
      var body = slot === 'morning' ? 'ابدأ يومك بأذكار الصباح' : 'اختم يومك بأذكار المساء';
      var now = Date.now();
      if (when > now) {
        setKeyedTimer(key, when - now, function () {
          if (!alreadyFired(tag)) showNow(title, body, tag, 'adhkar.html', 'adhkar');
        });
        scheduleTrigger(title, body, tag, 'adhkar.html', when);
      } else if (now - when < 3600000 && !alreadyFired(tag)) {
        showNow(title, body, tag, 'adhkar.html', 'adhkar');
      }
    });
  }

  /* ---------- Prayer notifications (all 5, method/madhhab/location/offset/timezone) ---------- */

  function cacheKeyForSettings(s) {
    var p = s.prayer;
    return [p.locationMode, p.city, p.country, p.lat || '', p.lng || '', p.method, p.school, p.timezone || ''].join('|');
  }

  function cachedPrayerTimes(settings) {
    try {
      var c = JSON.parse(localStorage.getItem(PRAYER_CACHE_KEY) || 'null');
      var tz = settings.prayer.timezone || deviceTimezone();
      if (c && c.date === dateKeyInTz(tz) && c.cfg === cacheKeyForSettings(settings) && c.timings) {
        return c;
      }
    } catch (e) {}
    return null;
  }

  async function requestGpsCoords() {
    if (!navigator.geolocation) throw new Error('المتصفح لا يدعم تحديد الموقع');
    return await new Promise(function (resolve, reject) {
      navigator.geolocation.getCurrentPosition(
        function (pos) { resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }); },
        function (err) { reject(err || new Error('تعذّر تحديد الموقع')); },
        { timeout: 10000, maximumAge: 600000 }
      );
    });
  }

  async function fetchPrayerTimes(forceRefresh) {
    var settings = loadSettings();
    var p = settings.prayer;
    if (!forceRefresh) {
      var cached = cachedPrayerTimes(settings);
      if (cached) { prayerTimes = cached.timings; return cached.timings; }
    }
    var method = Number(p.method || 5);
    var school = Number(p.school || 0);
    var url = '';
    var ts = Math.floor(Date.now() / 1000);
    if (p.locationMode === 'city' && p.city && p.country) {
      url = 'https://api.aladhan.com/v1/timingsByCity?city=' + encodeURIComponent(p.city) +
        '&country=' + encodeURIComponent(p.country) + '&method=' + method + '&school=' + school;
    } else if (p.lat != null && p.lng != null) {
      url = 'https://api.aladhan.com/v1/timings/' + ts + '?latitude=' + p.lat +
        '&longitude=' + p.lng + '&method=' + method + '&school=' + school;
    } else {
      // Non-blocking fallback using browser timezone default city only if GPS wasn't requested
      var tz = p.timezone || deviceTimezone();
      var guessCity = (tz.split('/')[1] || 'Cairo').replace(/_/g, ' ');
      url = 'https://api.aladhan.com/v1/timingsByAddress?address=' + encodeURIComponent(guessCity) +
        '&method=' + method + '&school=' + school;
    }

    try {
      var res = await (window.fetchWithTimeout ? fetchWithTimeout(url) : fetch(url));
      var data = await res.json();
      if (data && data.code === 200 && data.data && data.data.timings) {
        prayerTimes = data.data.timings;
        var resolvedTz = (data.data.meta && data.data.meta.timezone) || p.timezone || deviceTimezone();
        if (resolvedTz !== p.timezone) {
          settings.prayer.timezone = resolvedTz;
          saveSettings(settings);
        }
        try {
          localStorage.setItem(PRAYER_CACHE_KEY, JSON.stringify({
            date: dateKeyInTz(resolvedTz),
            cfg: cacheKeyForSettings(settings),
            timezone: resolvedTz,
            timings: prayerTimes
          }));
        } catch (e) {}
        return prayerTimes;
      }
    } catch (e) {
      console.warn('[Notify] prayer times fetch failed:', e && e.message);
    }
    return null;
  }

  async function armPrayer(settings) {
    Object.keys(PRAYER_NAMES).forEach(function (k) { clearKeyedTimer('prayer-' + k); });
    if (isPaused(settings) || !settings.prayer.enabled || permission() !== 'granted') return;
    var timings = await fetchPrayerTimes(false);
    if (!timings) return;
    var tz = settings.prayer.timezone || deviceTimezone();
    var offsetMs = Math.max(0, Number(settings.prayer.offsetMinutes || 0)) * 60000;
    var now = Date.now();
    var dateKey = dateKeyInTz(tz);

    Object.keys(PRAYER_NAMES).forEach(function (k) {
      if (settings.prayer.prayers && settings.prayer.prayers[k] === false) return;
      var rawTime = String(timings[k] || '').split(' ')[0];
      if (!/^\d{1,2}:\d{2}$/.test(rawTime)) return;
      var prayerAt = timeTodayInTz(rawTime, tz);
      var when = prayerAt - offsetMs;
      var tag = 'prayer-' + dateKey + '-' + k + '-o' + (offsetMs / 60000);
      var title = offsetMs > 0
        ? ('اقترب وقت ' + PRAYER_NAMES[k] + ' (بعد ' + (offsetMs / 60000) + ' د)')
        : ('حان وقت ' + PRAYER_NAMES[k]);
      var body = offsetMs > 0 ? 'استعد للصلاة — حي على الصلاة' : 'حي على الصلاة، حي على الفلاح';
      if (when > now) {
        setKeyedTimer('prayer-' + k, when - now, function () {
          if (!alreadyFired(tag)) showNow(title, body, tag, 'prayer.html', 'prayer');
        });
        scheduleTrigger(title, body, tag, 'prayer.html', when);
      } else if (now - when < 30 * 60000 && !alreadyFired(tag)) {
        showNow(title, body, tag, 'prayer.html', 'prayer');
      }
    });
  }

  /* ---------- Periodic sync + schedule cache for the SW ---------- */

  function writeScheduleCache(settings) {
    if (!('caches' in window)) return;
    settings = settings || loadSettings();
    var payload = JSON.stringify({
      trackerEnabled: !isPaused(settings) && settings.tracker.enabled,
      trackerTime: settings.tracker.time,
      updatedAt: Date.now()
    });
    caches.open('ramadan-notif').then(function (cache) {
      return cache.put('/notif-schedule.json',
        new Response(payload, { headers: { 'Content-Type': 'application/json' } }));
    }).catch(function () {});
  }

  async function armPeriodicSync() {
    var reg = await ensureRegistration();
    if (!reg || !('periodicSync' in reg)) return false;
    try {
      var status = await navigator.permissions.query({ name: 'periodic-background-sync' });
      if (status.state !== 'granted') return false;
      await reg.periodicSync.register('ramadan-daily', { minInterval: 12 * 3600000 });
      return true;
    } catch (e) { return false; }
  }

  function armAll() {
    var settings = loadSettings();
    writeScheduleCache(settings);
    if (permission() !== 'granted') return;
    armTrackerReminder(settings);
    armAdhkar(settings);
    armPrayer(settings);
    armPeriodicSync();

    // Re-arm shortly after local midnight in the user's configured timezone
    var tz = settings.prayer.timezone || deviceTimezone();
    try {
      var p = new Intl.DateTimeFormat('en-CA', {
        timeZone: tz, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
      }).formatToParts(new Date());
      var o = {}; p.forEach(function (x) { o[x.type] = parseInt(x.value, 10); });
      var msToMidnight = 86400000 - (((o.hour * 60 + o.minute) * 60 + o.second) * 1000) + 5000;
      setKeyedTimer('midnight-rearm', msToMidnight, armAll);
    } catch (e) {}
  }

  /* ---------- Tracker card UI sync (kept compatible) ---------- */

  function syncTrackerCard() {
    var card = document.getElementById('notifCard');
    if (!card) return;
    var settings = loadSettings();
    var status = document.getElementById('notifStatus');
    var enableBtn = document.getElementById('notifEnableBtn');
    var perm = permission();
    if (status) {
      if (perm === 'granted') {
        status.textContent = 'الإشعارات مفعّلة ✓ تذكير المسار الساعة ' + settings.tracker.time +
          '، ومواقيت الصلاة والأذكار متسلّحة (' + (settings.prayer.timezone || deviceTimezone()) + ').';
      } else if (perm === 'denied') {
        status.textContent = 'الإشعارات محظورة من المتصفح. افتح إعدادات الموقع (أيقونة القفل ← الإشعارات ← سماح) ثم اضغط إعادة الفحص.';
      } else if (perm === 'unsupported') {
        status.textContent = 'المتصفح لا يدعم الإشعارات هنا. ثبّت التطبيق على الشاشة الرئيسية.';
      } else {
        status.textContent = 'الإشعارات لسه مش مفعّلة — دوس تفعيل عشان توصلك تذكيرات المسار والصلاة والأذكار.';
      }
    }
    if (enableBtn) enableBtn.style.display = perm === 'granted' ? 'none' : '';
    var time = document.getElementById('notifTrackerTime');
    var tT = document.getElementById('notifTrackerToggle');
    var pT = document.getElementById('notifPrayerToggle');
    var aT = document.getElementById('notifAdhkarToggle');
    if (time) time.value = settings.tracker.time;
    if (tT) tT.checked = settings.tracker.enabled;
    if (pT) pT.checked = settings.prayer.enabled;
    if (aT) aT.checked = settings.adhkar.enabled;

    if (!card.dataset.bound) {
      card.dataset.bound = '1';
      card.addEventListener('click', async function (e) {
        if (e.target.id === 'notifEnableBtn') {
          await window.requestNotificationPermission();
          syncTrackerCard();
        } else if (e.target.id === 'notifTestBtn') {
          var ok = await showNow('إشعار تجريبي', 'الإشعارات شغالة بنجاح — مسار رمضان جاهز',
            'test-' + Date.now(), 'tracker.html', 'general');
          if (!ok && status) {
            status.textContent = permission() === 'granted'
              ? 'المتصفح رفض عرض الإشعار — جرّب من التطبيق المثبّت.'
              : 'فعّل الإشعارات الأول وبعدين جرّب.';
          }
        }
      });
      card.addEventListener('change', function () {
        updateSettings(function (s) {
          if (time && time.value) s.tracker.time = time.value;
          if (tT) s.tracker.enabled = tT.checked;
          if (pT) s.prayer.enabled = pT.checked;
          if (aT) s.adhkar.enabled = aT.checked;
        });
        armAll();
        syncTrackerCard();
      });
    }
  }

  /* ---------- Public API / legacy globals ---------- */

  window.RamadanNotify = {
    armAll: armAll,
    syncTrackerCard: syncTrackerCard,
    showNow: showNow,
    permission: permission,
    diagnostics: getDiagnostics,
    settings: loadSettings,
    saveSettings: saveSettings,
    updateSettings: updateSettings,
    pullSettingsFromCloud: pullSettingsFromCloud,
    fetchPrayerTimes: fetchPrayerTimes,
    requestGpsCoords: requestGpsCoords,
    history: loadHistory,
    recordHistory: recordHistory,
    triggersSupported: triggersSupported,
    CALC_METHODS: CALC_METHODS,
    PRAYER_NAMES: PRAYER_NAMES,
    _helpers: { dateKeyInTz: dateKeyInTz, wallTimeToInstantTz: wallTimeToInstantTz, timeTodayInTz: timeTodayInTz, cacheKeyForSettings: cacheKeyForSettings },
    _timers: timers
  };

  window.initNotifications = async function () {
    notificationPermission = permission();
    await ensureRegistration();
    if (notificationPermission === 'granted') armAll();
    if (!armed) {
      armed = true;
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible') {
          notificationPermission = permission();
          if (notificationPermission === 'granted') armAll();
          window.dispatchEvent(new CustomEvent('notificationPermissionChanged', { detail: { permission: notificationPermission } }));
        }
      });
      window.addEventListener('spaPageLoaded', function () { armAll(); syncTrackerCard(); });
      document.addEventListener('authStateChanged', function (e) {
        if (e.detail && e.detail.user) pullSettingsFromCloud().then(armAll);
      });
    }
    syncTrackerCard();
    return notificationPermission !== 'unsupported';
  };

  window.requestNotificationPermission = async function () {
    if (!isSecureEnv()) {
      return { ok: false, permission: 'insecure', error: 'المتصفح يتطلب اتصال HTTPS لتفعيل الإشعارات' };
    }
    if (!('Notification' in window)) {
      return { ok: false, permission: 'unsupported', error: 'المتصفح لا يدعم الإشعارات' };
    }
    if (Notification.permission === 'denied') {
      return { ok: false, permission: 'denied', error: 'الإشعارات مرفوضة — افتح إعدادات المتصفح لتفعيلها' };
    }
    try {
      var perm = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
      notificationPermission = perm;
      if (window.RamadanAnalytics) RamadanAnalytics.track('notification_permission', { result: perm });
      window.dispatchEvent(new CustomEvent('notificationPermissionChanged', { detail: { permission: perm } }));
      if (perm === 'granted') {
        updateSettings(function (s) { s.enabled = true; });
        await ensureRegistration();
        armAll();
        return { ok: true, permission: 'granted' };
      }
      return { ok: false, permission: perm, error: perm === 'denied' ? 'تم رفض الإذن من المتصفح' : 'لم يتم اختيار سماح' };
    } catch (e) {
      return { ok: false, permission: permission(), error: (e && e.message) || 'permission-error' };
    }
  };

  window.showNotification = function (title, body, tag, url) {
    return showNow(title, body, tag || 'ramadan', url || 'index.html', 'general');
  };
  window.areNotificationsEnabled = function () { return permission() === 'granted'; };
  window.fetchPrayerTimesForNotifications = function () { return fetchPrayerTimes(false); };
})();
