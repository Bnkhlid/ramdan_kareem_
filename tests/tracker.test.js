// Unit tests for tracker pure logic. Run: node --test tests/
const { test } = require('node:test');
const assert = require('node:assert');
const T = require('../js/tracker.js');

const q = (days) => { // qualified day numbers -> boolean[30]
  const a = new Array(30).fill(false);
  days.forEach(d => { a[d - 1] = true; });
  return a;
};
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

test('streak: before Ramadan is 0', () => {
  assert.deepStrictEqual(T.computeStreaks(q(range(1, 10)), 0),
    { current: 0, longest: 0, todayQualified: false, todayPending: false });
});

test('streak: today qualified extends run', () => {
  const s = T.computeStreaks(q(range(1, 5)), 5);
  assert.strictEqual(s.current, 5);
  assert.strictEqual(s.longest, 5);
  assert.strictEqual(s.todayQualified, true);
});

test('streak: today pending does not break streak', () => {
  const s = T.computeStreaks(q(range(1, 5)), 6); // day 6 not done yet
  assert.strictEqual(s.current, 5);
  assert.strictEqual(s.longest, 5);
  assert.strictEqual(s.todayPending, true);
});

test('streak: yesterday missed breaks current, longest kept', () => {
  const s = T.computeStreaks(q([...range(1, 5), 7]), 7); // day 6 missed, day 7 done
  assert.strictEqual(s.current, 1);
  assert.strictEqual(s.longest, 5);
});

test('streak: gap in middle, current counts only tail run', () => {
  const s = T.computeStreaks(q([1, 2, 3, 5, 6, 7, 8]), 8);
  assert.strictEqual(s.current, 4);
  assert.strictEqual(s.longest, 4);
});

test('streak: full month after Ramadan ends', () => {
  const s = T.computeStreaks(q(range(1, 30)), 31);
  assert.strictEqual(s.current, 30);
  assert.strictEqual(s.longest, 30);
});

test('streak: last day missed after end -> current 0, longest preserved', () => {
  const s = T.computeStreaks(q(range(1, 29)), 31);
  assert.strictEqual(s.current, 0);
  assert.strictEqual(s.longest, 29);
});

test('streak: future edited days never count', () => {
  const s = T.computeStreaks(q(range(1, 30)), 3); // all pre-filled, today = day 3
  assert.strictEqual(s.current, 3);
  assert.strictEqual(s.longest, 3);
});

test('streak: day 1 pending -> 0 but not broken', () => {
  const s = T.computeStreaks(q([]), 1);
  assert.strictEqual(s.current, 0);
  assert.strictEqual(s.todayPending, true);
});

test('qualification: 6 of 11 tasks counts, 5 does not', () => {
  const state = T.emptyState('2027-02-08');
  state.days[1] = { t: { prayer: 1, quran: 1, taraweeh: 1, sunnah: 1, dhikr: 1, dua: 1 } };
  state.days[2] = { t: { prayer: 1, quran: 1, taraweeh: 1, sunnah: 1, dhikr: 1 } };
  const qualified = T.qualifiedDays(state);
  assert.strictEqual(qualified[0], true);
  assert.strictEqual(qualified[1], false);
});

test('khatma: daily pages sum to exactly 604*k over 30 days', () => {
  for (const k of [1, 2, 3]) {
    let sum = 0;
    for (let d = 1; d <= 30; d++) {
      sum += T.dailyPages(d, k);
      assert.strictEqual(T.pagesPerPrayer(d, k).reduce((a, b) => a + b, 0), T.dailyPages(d, k));
    }
    assert.strictEqual(sum, 604 * k);
  }
  assert.strictEqual(T.dailyPages(1, 1), 21); // 604 = 20*30 + 4
  assert.strictEqual(T.dailyPages(5, 1), 20);
});

test('ramadan day: Cairo boundary, not device timezone', () => {
  // 2027-02-08 00:30 Cairo = 2027-02-07 22:30 UTC (UTC+2) -> day 1
  assert.strictEqual(T.ramadanDayFor('2027-02-08', new Date('2027-02-07T22:30:00Z')), 1);
  // 2027-02-07 23:30 Cairo = 21:30 UTC -> still before Ramadan
  assert.strictEqual(T.ramadanDayFor('2027-02-08', new Date('2027-02-07T21:30:00Z')), 0);
  // day 30 / after
  assert.strictEqual(T.ramadanDayFor('2027-02-08', new Date('2027-03-09T10:00:00Z')), 30);
  assert.strictEqual(T.ramadanDayFor('2027-02-08', new Date('2027-03-10T10:00:00Z')), 31);
});

test('ramadan start derived from Hijri calendar', () => {
  assert.strictEqual(T.findRamadanStartISO(new Date('2026-12-27T12:00:00Z')), '2027-02-08');
  assert.strictEqual(T.findRamadanStartISO(new Date('2027-02-20T12:00:00Z')), '2027-02-08'); // inside Ramadan
});

test('migration: legacy per-key data folds into state document', () => {
  const data = {
    'ramadan_2027_day_3_task_prayer': 'true',
    'ramadan_2027_day_3_task_quran': 'true',
    'ramadan_2027_day_3_note': 'يوم جميل',
    'ramadan_2027_day_4_missed_fast': 'true',
    'ramadan_2027_khatmah_target': '2',
    'ramadan_2027_pages_read': '120',
    'ramadan_2027_khatmah_count': '1'
  };
  const storage = { getItem: (k) => (k in data ? data[k] : null) };
  const { state, migrated } = T.loadState(storage, '2027-02-08');
  assert.strictEqual(migrated, true);
  assert.strictEqual(state.days[3].t.prayer, 1);
  assert.strictEqual(state.days[3].note, 'يوم جميل');
  assert.strictEqual(state.days[4].missed, 1);
  assert.strictEqual(state.khatmahTarget, 2);
  assert.strictEqual(state.pagesRead, 120);
});

test('migration: unscoped legacy keys only for 2026', () => {
  const data = { 'ramadan_day_1_task_prayer': 'true' };
  const storage = { getItem: (k) => (k in data ? data[k] : null) };
  assert.strictEqual(T.loadState(storage, '2026-02-18').state.days[1].t.prayer, 1);
  assert.strictEqual(T.loadState(storage, '2027-02-08').state.days[1], undefined);
});

test('corrupted state document falls back cleanly', () => {
  const data = { 'ramadan_2027_state_v2': '{broken json' };
  const storage = { getItem: (k) => (k in data ? data[k] : null) };
  const { state } = T.loadState(storage, '2027-02-08');
  assert.deepStrictEqual(state.days, {});
});

const A = require('../js/auth.js');

test('merge tracker: per-day last-write-wins, nothing lost', () => {
  const local = { v: 2, days: { 1: { t: { prayer: 1 }, u: 100 }, 2: { t: { quran: 1 }, u: 300 } }, pagesRead: 50, metaU: 300 };
  const remote = { v: 2, days: { 1: { t: { prayer: 1, dua: 1 }, u: 200 }, 3: { t: { dhikr: 1 }, u: 50 } }, pagesRead: 20, metaU: 100 };
  const m = A.mergeTracker(local, remote);
  assert.deepStrictEqual(Object.keys(m.days[1].t).sort(), ['dua', 'prayer']); // remote newer wins day 1
  assert.strictEqual(m.days[2].t.quran, 1); // local-only day kept
  assert.strictEqual(m.days[3].t.dhikr, 1); // remote-only day kept
  assert.strictEqual(m.pagesRead, 50); // newer meta wins
});

test('merge tracker: timestamp tie unions tasks (legacy data)', () => {
  const m = A.mergeTracker(
    { days: { 1: { t: { prayer: 1 }, note: 'محلي' } } },
    { days: { 1: { t: { quran: 1 }, missed: 1 } } }
  );
  assert.deepStrictEqual(Object.keys(m.days[1].t).sort(), ['prayer', 'quran']);
  assert.strictEqual(m.days[1].note, 'محلي');
  assert.strictEqual(m.days[1].missed, 1);
});

test('merge bookmarks: union by type+id, no duplicates, nothing lost', () => {
  const m = A.mergeBookmarks(
    [{ type: 'quran', id: 1 }, { type: 'adhkar', id: 5 }],
    [{ type: 'quran', id: 1 }, { type: 'hadith', id: 9 }]
  );
  assert.strictEqual(m.length, 3);
});
