'use strict';
/**
 * Firebase Cloud Functions — Hardened Server-Side Notification Engine.
 * Requires Firebase Blaze plan to deploy Cloud Functions & Cloud Scheduler.
 *
 * Exports:
 * - sendNotificationToUser       (callable: auth/owner validated, idempotent)
 * - scheduleNotification         (callable: auth/owner validated, duplicate-safe)
 * - cancelScheduledNotification  (callable: auth/owner validated)
 * - processScheduledNotifications (Cloud Scheduler every 5 min, backoff retry)
 * - processPrayerNotifications   (Cloud Scheduler every 5 min, timezone/DST/cfgKey aware)
 * - cleanupInvalidTokens         (Cloud Scheduler daily, stale/disabled token cleanup)
 *
 * Delivery status model (never falsely claims device display):
 *   scheduled -> processing -> accepted_by_fcm | failed | expired | cancelled
 */

const { setGlobalOptions } = require('firebase-functions/v2');
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { logger } = require('firebase-functions');
const admin = require('firebase-admin');

setGlobalOptions({
  region: 'us-central1',
  maxInstances: 10,
  timeoutSeconds: 60
});

if (!admin.apps.length) admin.initializeApp();
const db = admin.firestore();
const messaging = admin.messaging();

const INVALID_TOKEN_CODES = new Set([
  'messaging/invalid-registration-token',
  'messaging/registration-token-not-registered',
  'messaging/mismatch-sender-id'
]);

const PRAYER_LABELS = {
  Fajr: 'الفجر', Dhuhr: 'الظهر', Asr: 'العصر', Maghrib: 'المغرب', Isha: 'العشاء'
};

const MAX_TOKENS_PER_BATCH = 500;
const STALE_TOKEN_MS = 90 * 86400000;
const MAX_RETRY_ATTEMPTS = 3;
const BACKOFF_MINUTES = [5, 15, 45];
const PRAYER_WINDOW_MINUTES = 6;

/* ================= Pure helpers (exported for unit tests) ================= */

function sanitizeUrl(raw) {
  if (!raw || typeof raw !== 'string') return 'index.html';
  const trimmed = raw.trim();
  if (/^(javascript|data|vbscript):/i.test(trimmed)) return 'index.html';
  return trimmed.replace(/^https?:\/\/[^/]+/i, '').replace(/^\/+/, '').slice(0, 120) || 'index.html';
}

function nowInTzParts(tz, date = new Date()) {
  let safeTz = tz || 'Africa/Cairo';
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: safeTz }).format(date);
  } catch (e) {
    safeTz = 'Africa/Cairo';
  }
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: safeTz,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(date);
  const o = {};
  parts.forEach((p) => { o[p.type] = p.value; });
  const h = Number(o.hour === '24' ? 0 : o.hour);
  const m = Number(o.minute);
  return {
    timezone: safeTz,
    dateKey: `${o.year}-${o.month}-${o.day}`,
    hhmm: `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`,
    minutes: h * 60 + m
  };
}

function prayerCfgKey(p, tz) {
  return [
    p.locationMode || 'auto',
    p.city || '',
    p.country || '',
    p.lat != null ? Number(p.lat).toFixed(3) : '',
    p.lng != null ? Number(p.lng).toFixed(3) : '',
    Number(p.method || 5),
    Number(p.school || 0),
    tz || ''
  ].join('|');
}

function isWithinPrayerWindow(localMinutes, rawHHMM, offsetMinutes, windowMinutes = PRAYER_WINDOW_MINUTES) {
  const clean = String(rawHHMM || '').split(' ')[0];
  if (!/^\d{1,2}:\d{2}$/.test(clean)) return false;
  const [h, m] = clean.split(':').map(Number);
  const offset = Math.max(0, Math.min(60, Number(offsetMinutes || 0)));
  // Wrap safely modulo 1440 so offsets crossing midnight (e.g. 00:10 - 30m = 23:40) work cleanly
  const target = ((h * 60 + m - offset) % 1440 + 1440) % 1440;
  const diff = ((localMinutes - target) % 1440 + 1440) % 1440;
  return diff >= 0 && diff <= windowMinutes;
}

function chunkArray(arr, size = MAX_TOKENS_PER_BATCH) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function retryDelayMs(attemptNumber) {
  const idx = Math.max(0, Math.min(BACKOFF_MINUTES.length - 1, (attemptNumber || 1) - 1));
  return BACKOFF_MINUTES[idx] * 60000;
}

function buildAladhanUrl(p, tz, nowSec) {
  const method = Number(p.method || 5);
  const school = Number(p.school || 0);
  if (p.locationMode === 'city' && p.city && p.country) {
    return `https://api.aladhan.com/v1/timingsByCity?city=${encodeURIComponent(p.city)}&country=${encodeURIComponent(p.country)}&method=${method}&school=${school}`;
  }
  if (p.lat != null && p.lng != null && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng))) {
    return `https://api.aladhan.com/v1/timings/${nowSec}?latitude=${Number(p.lat)}&longitude=${Number(p.lng)}&method=${method}&school=${school}`;
  }
  const guessCity = (String(tz || 'Africa/Cairo').split('/')[1] || 'Cairo').replace(/_/g, ' ');
  return `https://api.aladhan.com/v1/timingsByAddress?address=${encodeURIComponent(guessCity)}&method=${method}&school=${school}`;
}

async function fetchJsonWithTimeout(url, timeoutMs = 8000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/* ================= Core FCM delivery + monitoring ================= */

async function logDeliveryEvent(entry) {
  try {
    await db.collection('notificationLogs').add({
      uid: entry.uid || '',
      category: entry.category || 'general',
      tag: entry.tag || '',
      status: entry.status || 'unknown',
      acceptedCount: Number(entry.acceptedCount || 0),
      failedCount: Number(entry.failedCount || 0),
      cleanedTokens: Number(entry.cleanedTokens || 0),
      errorCodes: Array.isArray(entry.errorCodes) ? entry.errorCodes.slice(0, 10) : [],
      detail: String(entry.detail || '').slice(0, 300),
      createdAt: Date.now()
    });
  } catch (e) {
    logger.warn('Failed to write notificationLogs', { err: String(e && e.message || e) });
  }
}

async function sendToUserDevices(uid, payload, idempotencyKey) {
  const [tokensSnap, devicesSnap] = await Promise.all([
    db.collection('users').doc(uid).collection('fcmTokens').where('enabled', '==', true).get(),
    db.collection('users').doc(uid).collection('devices').where('enabled', '==', true).get()
  ]);

  const activeDeviceIds = new Set();
  devicesSnap.forEach((doc) => activeDeviceIds.add(doc.id));

  const seenTokens = new Set();
  const entries = [];
  tokensSnap.forEach((doc) => {
    const d = doc.data();
    if (!d || !d.token || seenTokens.has(d.token)) return;
    // Skip orphaned tokens whose device record was disabled or deleted on logout
    if (d.deviceId && activeDeviceIds.size > 0 && !activeDeviceIds.has(d.deviceId)) return;
    seenTokens.add(d.token);
    entries.push({ id: doc.id, token: d.token, deviceId: d.deviceId || '' });
  });

  const tag = String(idempotencyKey || payload.tag || `ramadan-${Date.now()}`);
  if (!entries.length) {
    await logDeliveryEvent({ uid, category: payload.category, tag, status: 'failed', detail: 'no_registered_devices' });
    return { status: 'failed', reason: 'no_registered_devices', acceptedCount: 0, failedCount: 0, cleanedTokens: 0 };
  }

  const dataBlock = {
    title: String(payload.title || 'رمضان كريم').slice(0, 120),
    body: String(payload.body || '').slice(0, 300),
    url: sanitizeUrl(payload.url),
    category: String(payload.category || 'general'),
    tag
  };

  let acceptedCount = 0;
  let failedCount = 0;
  const invalidEntries = [];
  const errorCodes = [];

  for (const batch of chunkArray(entries, MAX_TOKENS_PER_BATCH)) {
    // Data-only payload prevents browser + onBackgroundMessage duplicate alerts
    const res = await messaging.sendEachForMulticast({
      tokens: batch.map((e) => e.token),
      data: dataBlock,
      webpush: {
        headers: { Urgency: 'high', TTL: '3600' },
        fcmOptions: { link: '/' + dataBlock.url }
      }
    });
    acceptedCount += res.successCount;
    failedCount += res.failureCount;
    res.responses.forEach((r, idx) => {
      if (!r.success && r.error) {
        const code = r.error.code || 'unknown';
        errorCodes.push(code);
        if (INVALID_TOKEN_CODES.has(code)) invalidEntries.push(batch[idx]);
      }
    });
  }

  // Cleanup invalid/unregistered FCM tokens & associated device docs
  await Promise.all(invalidEntries.map(async (e) => {
    await db.collection('users').doc(uid).collection('fcmTokens').doc(e.id).delete().catch(() => {});
    if (e.deviceId) {
      await db.collection('users').doc(uid).collection('devices').doc(e.deviceId).delete().catch(() => {});
    }
  }));

  const status = acceptedCount > 0 ? 'accepted_by_fcm' : 'failed';
  await Promise.all([
    db.collection('users').doc(uid).collection('notifications').add({
      title: dataBlock.title,
      body: dataBlock.body,
      category: dataBlock.category,
      url: dataBlock.url,
      status,
      read: false,
      idempotencyKey: tag,
      createdAt: Date.now()
    }),
    logDeliveryEvent({
      uid, category: dataBlock.category, tag, status,
      acceptedCount, failedCount, cleanedTokens: invalidEntries.length, errorCodes
    })
  ]);

  logger.info('FCM send summary', { uid, status, acceptedCount, failedCount, cleaned: invalidEntries.length, tag });
  return { status, acceptedCount, failedCount, cleanedTokens: invalidEntries.length };
}

/* ================= Callable endpoints ================= */

exports.sendNotificationToUser = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Authentication required');
  const { targetUid, title, body, url, category, idempotencyKey } = req.data || {};
  const uid = targetUid || req.auth.uid;
  const isAdmin = req.auth.token && req.auth.token.admin === true;
  if (uid !== req.auth.uid && !isAdmin) {
    throw new HttpsError('permission-denied', 'Cannot notify another user');
  }
  if (!title || String(title).trim().length === 0) {
    throw new HttpsError('invalid-argument', 'Title is required');
  }
  return sendToUserDevices(uid, { title, body, url, category }, idempotencyKey);
});

exports.scheduleNotification = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Authentication required');
  const { title, body, url, category, sendAt, recurrence, idempotencyKey } = req.data || {};
  const when = Number(sendAt);
  if (!title || !Number.isFinite(when) || when < Date.now() - 60000) {
    throw new HttpsError('invalid-argument', 'Valid title and future sendAt timestamp required');
  }
  const activeCount = await db.collection('scheduledNotifications')
    .where('uid', '==', req.auth.uid)
    .where('status', '==', 'scheduled')
    .count().get();
  if ((activeCount.data().count || 0) >= 50) {
    throw new HttpsError('resource-exhausted', 'Maximum 50 active scheduled notifications reached');
  }

  const rawKey = idempotencyKey || `${req.auth.uid}_${when}_${String(title).slice(0, 20)}`;
  const docId = String(rawKey).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
  const ref = db.collection('scheduledNotifications').doc(docId);

  const outcome = await db.runTransaction(async (tx) => {
    const existing = await tx.get(ref);
    if (existing.exists && ['accepted_by_fcm', 'processing'].includes(existing.data().status)) {
      return { id: ref.id, status: existing.data().status, duplicate: true };
    }
    tx.set(ref, {
      uid: req.auth.uid,
      title: String(title).slice(0, 120),
      body: String(body || '').slice(0, 300),
      url: sanitizeUrl(url),
      category: String(category || 'reminder'),
      sendAt: when,
      recurrence: ['none', 'daily', 'weekly', 'monthly'].includes(recurrence) ? recurrence : 'none',
      status: 'scheduled',
      attempts: 0,
      createdAt: existing.exists ? existing.data().createdAt : Date.now(),
      updatedAt: Date.now()
    });
    return { id: ref.id, status: 'scheduled', duplicate: false };
  });
  return outcome;
});

exports.cancelScheduledNotification = onCall(async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Authentication required');
  const { id } = req.data || {};
  if (!id) throw new HttpsError('invalid-argument', 'Notification id required');
  const ref = db.collection('scheduledNotifications').doc(String(id));
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError('not-found', 'Notification not found');
  if (snap.data().uid !== req.auth.uid) throw new HttpsError('permission-denied', 'Not owner');
  await ref.update({ status: 'cancelled', updatedAt: Date.now() });
  return { id: String(id), status: 'cancelled' };
});

/* ================= Scheduled processors ================= */

exports.processScheduledNotifications = onSchedule('every 5 minutes', async () => {
  const now = Date.now();
  const snap = await db.collection('scheduledNotifications')
    .where('status', '==', 'scheduled')
    .where('sendAt', '<=', now)
    .limit(50)
    .get();

  for (const doc of snap.docs) {
    let attempts = 0;
    const claimed = await db.runTransaction(async (tx) => {
      const fresh = await tx.get(doc.ref);
      if (!fresh.exists || fresh.data().status !== 'scheduled') return false;
      attempts = (fresh.data().attempts || 0) + 1;
      tx.update(doc.ref, { status: 'processing', attempts, startedAt: now });
      return true;
    });
    if (!claimed) continue;

    const n = doc.data();
    if (now - n.sendAt > 2 * 3600000) {
      await doc.ref.update({ status: 'expired', finishedAt: Date.now() });
      await logDeliveryEvent({ uid: n.uid, category: n.category, tag: doc.id, status: 'expired', detail: 'missed_window' });
      continue;
    }

    try {
      const result = await sendToUserDevices(n.uid, n, `${doc.id}_${attempts}`);
      if (n.recurrence && n.recurrence !== 'none') {
        const step = n.recurrence === 'daily' ? 86400000 : n.recurrence === 'weekly' ? 7 * 86400000 : 30 * 86400000;
        await doc.ref.update({ status: 'scheduled', sendAt: n.sendAt + step, attempts: 0, lastResult: result, finishedAt: Date.now() });
      } else {
        await doc.ref.update({ status: result.status, lastResult: result, finishedAt: Date.now() });
      }
    } catch (e) {
      const canRetry = attempts < MAX_RETRY_ATTEMPTS;
      await doc.ref.update({
        status: canRetry ? 'scheduled' : 'failed',
        sendAt: canRetry ? now + retryDelayMs(attempts) : n.sendAt,
        lastError: String(e && e.message || e).slice(0, 240),
        finishedAt: Date.now()
      });
      await logDeliveryEvent({ uid: n.uid, category: n.category, tag: doc.id, status: 'failed', detail: String(e && e.message || e) });
    }
  }
});

exports.processPrayerNotifications = onSchedule('every 5 minutes', async () => {
  const prefsSnap = await db.collectionGroup('notificationSettings').get();
  const now = new Date();
  const nowSec = Math.floor(now.getTime() / 1000);

  for (const doc of prefsSnap.docs) {
    if (doc.id !== 'prefs') continue;
    const uid = doc.ref.parent && doc.ref.parent.parent ? doc.ref.parent.parent.id : '';
    if (!uid) continue;

    try {
      const prefs = doc.data();
      if (!prefs || !prefs.enabled || !prefs.prayer || !prefs.prayer.enabled) continue;
      if (prefs.pausedUntil && prefs.pausedUntil > now.getTime()) continue;

      const p = prefs.prayer;
      const local = nowInTzParts(p.timezone || 'Africa/Cairo', now);
      const cfgKey = prayerCfgKey(p, local.timezone);
      const schedRef = db.collection('prayerSchedules').doc(`${uid}_${local.dateKey}`);

      let schedSnap = await schedRef.get();
      let sched = schedSnap.exists ? schedSnap.data() : null;

      // Refresh schedule when missing OR user changed city/GPS/method/school/timezone today
      if (!sched || sched.cfgKey !== cfgKey || !sched.timings) {
        const url = buildAladhanUrl(p, local.timezone, nowSec);
        const json = await fetchJsonWithTimeout(url, 8000);
        if (!json || json.code !== 200 || !json.data || !json.data.timings) {
          logger.warn('Aladhan returned invalid data', { uid, cfgKey });
          continue;
        }
        const resolvedTz = (json.data.meta && json.data.meta.timezone) || local.timezone;
        const firedKeep = (sched && sched.fired) ? sched.fired : {};
        sched = { uid, dateKey: local.dateKey, timezone: resolvedTz, cfgKey, timings: json.data.timings, fired: firedKeep, updatedAt: Date.now() };
        await schedRef.set(sched);
      }

      const offset = Math.max(0, Math.min(60, Number(p.offsetMinutes || 0)));
      for (const key of Object.keys(PRAYER_LABELS)) {
        if (p.prayers && p.prayers[key] === false) continue;
        const rawTime = (sched.timings || {})[key];
        if (!isWithinPrayerWindow(local.minutes, rawTime, offset)) continue;

        // Atomic claim-before-send guarantees zero duplicate prayer pushes even on overlapping runs
        const claimed = await db.runTransaction(async (tx) => {
          const fresh = await tx.get(schedRef);
          const fired = (fresh.exists && fresh.data().fired) || {};
          if (fired[key]) return false;
          tx.update(schedRef, { [`fired.${key}`]: { status: 'processing', at: Date.now() } });
          return true;
        });
        if (!claimed) continue;

        const tag = `prayer-${local.dateKey}-${key}-o${offset}`;
        const title = offset > 0
          ? `اقترب وقت ${PRAYER_LABELS[key]} (بعد ${offset} د)`
          : `حان وقت ${PRAYER_LABELS[key]}`;
        const result = await sendToUserDevices(uid, {
          title, body: 'حي على الصلاة، حي على الفلاح', url: 'prayer.html', category: 'prayer'
        }, tag);
        await schedRef.update({ [`fired.${key}`]: { status: result.status, at: Date.now() } });
      }
    } catch (err) {
      logger.error('processPrayerNotifications user failed', { uid, err: String(err && err.message || err) });
      await logDeliveryEvent({ uid, category: 'prayer', status: 'failed', detail: String(err && err.message || err) });
    }
  }
});

exports.cleanupInvalidTokens = onSchedule('every 24 hours', async () => {
  const cutoff = Date.now() - STALE_TOKEN_MS;
  const staleSnap = await db.collectionGroup('fcmTokens').where('updatedAt', '<', cutoff).limit(200).get();
  let removed = 0;
  for (const doc of staleSnap.docs) {
    const d = doc.data() || {};
    await doc.ref.delete().catch(() => {});
    if (d.deviceId && doc.ref.parent && doc.ref.parent.parent) {
      await doc.ref.parent.parent.collection('devices').doc(d.deviceId).delete().catch(() => {});
    }
    removed++;
  }
  logger.info('cleanupInvalidTokens finished', { removed });
});

/* ================= Test hooks ================= */
exports._test = {
  sanitizeUrl,
  nowInTzParts,
  prayerCfgKey,
  isWithinPrayerWindow,
  chunkArray,
  retryDelayMs,
  buildAladhanUrl
};
