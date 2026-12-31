const test = require('node:test');
const assert = require('node:assert');
const s = require('../js/social.js');

test('username validation + normalization', () => {
  assert.ok(s.validUsername('mohamed_k'));
  assert.ok(s.validUsername('a.b2'));
  assert.ok(!s.validUsername('ab'));
  assert.ok(!s.validUsername('Mohamed'));
  assert.ok(!s.validUsername('محمد'));
  assert.strictEqual(s.normalizeUsername('@Mohamed_K '), 'mohamed_k');
});

test('chat id is order-independent', () => {
  assert.strictEqual(s.chatIdFor('b', 'a'), s.chatIdFor('a', 'b'));
});

test('streak needs both sides, consecutive Cairo days', () => {
  const now = Date.parse('2026-12-28T12:00:00Z'); // 14:00 Cairo
  const days = {
    '2026-12-26': { a: 1, b: 1 },
    '2026-12-27': { a: 1, b: 1 },
    '2026-12-28': { a: 1 } // only one side today -> streak still alive from yesterday
  };
  assert.strictEqual(s.computeStreak(days, 'a', 'b', now), 2);
  days['2026-12-28'].b = 1;
  assert.strictEqual(s.computeStreak(days, 'a', 'b', now), 3);
  delete days['2026-12-27'];
  assert.strictEqual(s.computeStreak(days, 'a', 'b', now), 1);
  assert.strictEqual(s.computeStreak({}, 'a', 'b', now), 0);
});

test('presence: online window + labels', () => {
  const now = 1000000000000;
  assert.ok(s.isOnline({ online: true, lastSeen: now - 30000 }, now));
  assert.ok(!s.isOnline({ online: true, lastSeen: now - 200000 }, now));
  assert.strictEqual(s.presenceLabel({ online: true, lastSeen: now }, now), 'نشط الآن');
  assert.match(s.presenceLabel({ online: false, lastSeen: now - 5 * 60000 }, now), /5 دقيقة/);
});

test('ticks: sent -> delivered -> read', () => {
  const msg = { sender: 'a', createdAt: 1000 };
  const chat = { participants: ['a', 'b'], delivered: {}, lastRead: {} };
  assert.strictEqual(s.tickState(msg, chat, 'a'), 'sent');
  chat.delivered.b = 1500;
  assert.strictEqual(s.tickState(msg, chat, 'a'), 'delivered');
  chat.lastRead.b = 2000;
  assert.strictEqual(s.tickState(msg, chat, 'a'), 'read');
});

test('streak warning activates within 4 hours of Cairo midnight', () => {
  // 2026-12-28 21:00 UTC = 23:00 Africa/Cairo (1 hour left before midnight)
  const nearMidnight = Date.parse('2026-12-28T21:00:00Z');
  const chat = {
    streakDays: { '2026-12-26': { a: 1, b: 1 }, '2026-12-27': { a: 1, b: 1 } }
  };
  const stWarn = s.getStreakStatus(chat, 'a', 'b', nearMidnight);
  assert.strictEqual(stWarn.count, 2);
  assert.strictEqual(stWarn.warning, true);
  // Once both send today, warning disappears
  chat.streakDays['2026-12-28'] = { a: 1, b: 1 };
  const stOk = s.getStreakStatus(chat, 'a', 'b', nearMidnight);
  assert.strictEqual(stOk.count, 3);
  assert.strictEqual(stOk.warning, false);
});

test('streak break + 24h restore window + 30-day cooldown', () => {
  // Last mutual day = 2026-12-25. Day 26 missed -> breaks at start of Dec 27 Cairo.
  // Restore window lasts 24h (through end of Dec 27 Cairo).
  const inWindow = Date.parse('2026-12-27T12:00:00Z');
  const afterWindow = Date.parse('2026-12-28T12:00:00Z');
  const baseChat = {
    streakDays: {
      '2026-12-23': { a: 1, b: 1 },
      '2026-12-24': { a: 1, b: 1 },
      '2026-12-25': { a: 1, b: 1 }
    }
  };
  const stIn = s.getStreakStatus(baseChat, 'a', 'b', inWindow);
  assert.strictEqual(stIn.count, 0);
  assert.strictEqual(stIn.broken, true);
  assert.strictEqual(stIn.prevCount, 3);
  assert.strictEqual(stIn.canRestore, true);

  // Restore inside window revives exact count (3 + bridged missed day)
  const res = s.applyRestoreStreak(baseChat, 'a', 'b', inWindow);
  assert.ok(res.restoredCount >= 3);
  assert.strictEqual(res.chat.restoreUsedAt, inWindow);

  // After 24h window -> restore fails
  const stOut = s.getStreakStatus(baseChat, 'a', 'b', afterWindow);
  assert.strictEqual(stOut.canRestore, false);
  assert.throws(() => s.applyRestoreStreak(baseChat, 'a', 'b', afterWindow), /restore-expired/);

  // Second restore within 30 days -> blocked by cooldown
  const usedChat = Object.assign({}, baseChat, { restoreUsedAt: inWindow - 5 * 86400000 });
  const stCool = s.getStreakStatus(usedChat, 'a', 'b', inWindow);
  assert.strictEqual(stCool.canRestore, false);
  assert.strictEqual(stCool.cooldownBlocked, true);
  assert.throws(() => s.applyRestoreStreak(usedChat, 'a', 'b', inWindow), /restore-cooldown/);
});
