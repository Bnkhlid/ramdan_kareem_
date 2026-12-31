'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fn = require('../functions/index.js')._test;

test('sanitizeUrl strips external origins and blocks dangerous schemes', () => {
  assert.equal(fn.sanitizeUrl('prayer.html'), 'prayer.html');
  assert.equal(fn.sanitizeUrl('/tracker.html?day=5'), 'tracker.html?day=5');
  assert.equal(fn.sanitizeUrl('https://evil.example/account.html'), 'account.html');
  assert.equal(fn.sanitizeUrl('javascript:alert(1)'), 'index.html');
  assert.equal(fn.sanitizeUrl('data:text/html,hi'), 'index.html');
  assert.equal(fn.sanitizeUrl(''), 'index.html');
});

test('nowInTzParts handles DST timezones and invalid tz fallback', () => {
  const summer = new Date('2026-07-15T09:00:00Z');
  const cairo = fn.nowInTzParts('Africa/Cairo', summer);
  const riyadh = fn.nowInTzParts('Asia/Riyadh', summer);
  const london = fn.nowInTzParts('Europe/London', summer);
  const ny = fn.nowInTzParts('America/New_York', summer);
  const bad = fn.nowInTzParts('Not/A_Timezone', summer);

  assert.equal(cairo.hhmm, '12:00');
  assert.equal(riyadh.hhmm, '12:00');
  assert.equal(london.hhmm, '10:00');
  assert.equal(ny.hhmm, '05:00');
  assert.equal(bad.timezone, 'Africa/Cairo');
});

test('prayerCfgKey changes on city, coords, method, school, or timezone change', () => {
  const base = fn.prayerCfgKey({ locationMode: 'city', city: 'Cairo', country: 'Egypt', method: 5, school: 0 }, 'Africa/Cairo');
  assert.notEqual(base, fn.prayerCfgKey({ locationMode: 'city', city: 'Riyadh', country: 'Saudi Arabia', method: 5, school: 0 }, 'Asia/Riyadh'));
  assert.notEqual(base, fn.prayerCfgKey({ locationMode: 'city', city: 'Cairo', country: 'Egypt', method: 4, school: 0 }, 'Africa/Cairo'));
  assert.notEqual(base, fn.prayerCfgKey({ locationMode: 'city', city: 'Cairo', country: 'Egypt', method: 5, school: 1 }, 'Africa/Cairo'));
});

test('isWithinPrayerWindow handles exact match, 6m window, offset, and midnight wrap', () => {
  assert.equal(fn.isWithinPrayerWindow(300, '05:00', 0), true);
  assert.equal(fn.isWithinPrayerWindow(306, '05:00', 0), true);
  assert.equal(fn.isWithinPrayerWindow(307, '05:00', 0), false);
  // 15 minutes before 05:00 = 04:45 (285)
  assert.equal(fn.isWithinPrayerWindow(285, '05:00', 15), true);
  assert.equal(fn.isWithinPrayerWindow(280, '05:00', 15), false);
  // Midnight wrap: 00:10 minus 30 min = 23:40 (1420)
  assert.equal(fn.isWithinPrayerWindow(1420, '00:10', 30), true);
  assert.equal(fn.isWithinPrayerWindow(1425, '00:10', 30), true);
  assert.equal(fn.isWithinPrayerWindow(1419, '00:10', 30), false);
});

test('chunkArray splits large token arrays into <= 500 batches', () => {
  const tokens = Array.from({ length: 1205 }, (_, i) => i);
  const chunks = fn.chunkArray(tokens, 500);
  assert.equal(chunks.length, 3);
  assert.equal(chunks[0].length, 500);
  assert.equal(chunks[1].length, 500);
  assert.equal(chunks[2].length, 205);
});

test('retryDelayMs escalates 5m -> 15m -> 45m', () => {
  assert.equal(fn.retryDelayMs(1), 5 * 60000);
  assert.equal(fn.retryDelayMs(2), 15 * 60000);
  assert.equal(fn.retryDelayMs(3), 45 * 60000);
  assert.equal(fn.retryDelayMs(9), 45 * 60000);
});

test('buildAladhanUrl handles city, GPS, and auto timezone fallback', () => {
  const city = fn.buildAladhanUrl({ locationMode: 'city', city: 'Riyadh', country: 'Saudi Arabia', method: 4, school: 0 }, 'Asia/Riyadh', 1700000000);
  assert.match(city, /timingsByCity\?city=Riyadh&country=Saudi%20Arabia&method=4&school=0/);

  const gps = fn.buildAladhanUrl({ locationMode: 'gps', lat: 30.0444, lng: 31.2357, method: 5, school: 1 }, 'Africa/Cairo', 1700000000);
  assert.match(gps, /timings\/1700000000\?latitude=30\.0444&longitude=31\.2357&method=5&school=1/);

  const auto = fn.buildAladhanUrl({ locationMode: 'auto', method: 3, school: 0 }, 'Europe/London', 1700000000);
  assert.match(auto, /timingsByAddress\?address=London&method=3&school=0/);
});
