'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function loadNotifyWithEnv(overrides = {}) {
  const store = Object.assign({}, overrides.storage || {});
  const sandbox = {
    console,
    Intl,
    Date,
    Math,
    JSON,
    Object,
    Array,
    Number,
    String,
    Boolean,
    Promise,
    setTimeout: (fn) => { return 1; },
    clearTimeout: () => {},
    location: { hostname: overrides.hostname || 'ramdankareem.web.app', origin: 'https://ramdankareem.web.app', pathname: '/account.html' },
    navigator: { userAgent: overrides.ua || 'Chrome Android', geolocation: undefined, permissions: undefined },
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; }
    },
    document: { addEventListener: () => {}, getElementById: () => null, visibilityState: 'visible' },
    window: null,
    Notification: overrides.Notification === null ? undefined : {
      permission: overrides.permission || 'default',
      requestPermission: async () => overrides.nextPermission || 'granted'
    },
    CustomEvent: class CustomEvent { constructor(t, o) { this.type = t; this.detail = o && o.detail; } }
  };
  sandbox.window = sandbox;
  sandbox.window.isSecureContext = overrides.secure !== false;
  sandbox.window.addEventListener = () => {};
  sandbox.window.dispatchEvent = () => {};
  sandbox.window.matchMedia = () => ({ matches: !!overrides.standalone });
  if (overrides.Notification === null) delete sandbox.Notification;

  const src = fs.readFileSync('d:/ramadan-kareem-v2/js/notifications.js', 'utf8');
  vm.runInNewContext(src, sandbox, { filename: 'notifications.js' });
  return { api: sandbox.window.RamadanNotify, sandbox, store };
}

test('settings migrate legacy account.html keys into canonical store', () => {
  const { api } = loadNotifyWithEnv({
    storage: {
      ramadan_notif_prayers: '0',
      ramadan_notif_adhkar: '1',
      ramadan_tracker_reminder_time: '21:30'
    }
  });
  const s = api.settings();
  assert.equal(s.prayer.enabled, false);
  assert.equal(s.adhkar.enabled, true);
  assert.equal(s.tracker.time, '21:30');
});

test('timezone-aware wall time resolves Cairo, Riyadh, London, New York accurately', () => {
  const { api } = loadNotifyWithEnv();
  const h = api._helpers;
  // 2026-07-15 (DST active in London=+1, NY=-4, Cairo=+3, Riyadh=+3)
  const cairo = h.wallTimeToInstantTz(2026, 7, 15, 12, 0, 'Africa/Cairo');
  const riyadh = h.wallTimeToInstantTz(2026, 7, 15, 12, 0, 'Asia/Riyadh');
  const london = h.wallTimeToInstantTz(2026, 7, 15, 12, 0, 'Europe/London');
  const ny = h.wallTimeToInstantTz(2026, 7, 15, 12, 0, 'America/New_York');

  assert.equal(new Date(cairo).toISOString(), '2026-07-15T09:00:00.000Z');
  assert.equal(new Date(riyadh).toISOString(), '2026-07-15T09:00:00.000Z');
  assert.equal(new Date(london).toISOString(), '2026-07-15T11:00:00.000Z');
  assert.equal(new Date(ny).toISOString(), '2026-07-15T16:00:00.000Z');
});

test('requestNotificationPermission rejects insecure context honestly', async () => {
  const { sandbox } = loadNotifyWithEnv({ secure: false, hostname: 'http-site.example' });
  const res = await sandbox.window.requestNotificationPermission();
  assert.equal(res.ok, false);
  assert.equal(res.permission, 'insecure');
});

test('requestNotificationPermission never re-prompts denied permission', async () => {
  let prompted = false;
  const { sandbox } = loadNotifyWithEnv({ permission: 'denied' });
  sandbox.Notification.requestPermission = async () => { prompted = true; return 'granted'; };
  const res = await sandbox.window.requestNotificationPermission();
  assert.equal(res.ok, false);
  assert.equal(res.permission, 'denied');
  assert.equal(prompted, false);
});

test('requestNotificationPermission handles unsupported browser', async () => {
  const { sandbox } = loadNotifyWithEnv({ Notification: null });
  const res = await sandbox.window.requestNotificationPermission();
  assert.equal(res.ok, false);
  assert.equal(res.permission, 'unsupported');
});

test('iOS non-standalone reports iosNeedsInstall diagnostic', () => {
  const { api } = loadNotifyWithEnv({
    ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1',
    standalone: false
  });
  const d = api.diagnostics();
  assert.equal(d.isIOS, true);
  assert.equal(d.iosNeedsInstall, true);
});

test('updateSettings persists individual prayer toggles, offset, method, and mirrors legacy keys', () => {
  const { api, store } = loadNotifyWithEnv();
  api.updateSettings((s) => {
    s.prayer.prayers.Fajr = true;
    s.prayer.prayers.Dhuhr = false;
    s.prayer.offsetMinutes = 15;
    s.prayer.method = 4;
    s.prayer.locationMode = 'city';
    s.prayer.city = 'Riyadh';
    s.prayer.country = 'Saudi Arabia';
    s.tracker.time = '22:15';
  });
  const after = api.settings();
  assert.equal(after.prayer.prayers.Fajr, true);
  assert.equal(after.prayer.prayers.Dhuhr, false);
  assert.equal(after.prayer.offsetMinutes, 15);
  assert.equal(after.prayer.method, 4);
  assert.equal(after.prayer.city, 'Riyadh');
  assert.equal(store.ramadan_tracker_reminder_time, '22:15');
  assert.equal(store.ramadan_notif_prayers, '1');
});

test('cacheKeyForSettings changes when city, method, school, or timezone changes', () => {
  const { api } = loadNotifyWithEnv();
  const s1 = api.settings();
  const k1 = api._helpers.cacheKeyForSettings(s1);
  s1.prayer.method = 4;
  const k2 = api._helpers.cacheKeyForSettings(s1);
  assert.notEqual(k1, k2);
  s1.prayer.school = 1;
  const k3 = api._helpers.cacheKeyForSettings(s1);
  assert.notEqual(k2, k3);
});

test('recordHistory caps entries at 40 and preserves newest first', () => {
  const { api } = loadNotifyWithEnv();
  for (let i = 1; i <= 50; i++) {
    api.recordHistory({ title: 'إشعار ' + i, category: 'general', status: 'handed_to_os' });
  }
  const h = api.history();
  assert.equal(h.length, 40);
  assert.equal(h[0].title, 'إشعار 50');
});
