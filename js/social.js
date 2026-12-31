/**
 * الطبقة الاجتماعية — زي تيك توك: بروفايل بـID فريد قابل للبحث، طلبات
 * إضافة، مراسلة لحظية بعلامات وصول وقراءة وكتابة وأونلاين، إرسال آيات
 * وأحاديث كبطاقات، واستريك شاتات محسوب بأيام القاهرة.
 *
 * Firestore model (Spark-free friendly, no server):
 *   profiles/{uid}            public profile + presence (lastSeen/online)
 *   usernames/{username}      {uid} — uniqueness claim
 *   friendRequests/{from_to}  {from,to,status,createdAt,updatedAt}
 *   blocks/{uid}/list/{other} block list (own write)
 *   chats/{uidA_uidB}         participants, lastMessage, unread{}, lastRead{},
 *                             delivered{}, typing{}, streakDays{day:{uid:1}}
 *   chats/{id}/messages/{mid} {sender,type,text,card,createdAt}
 * Push sending needs a server — FCM tokens are stored already; in-app
 * badges/toasts cover it until a sender exists (PARTIAL, by design).
 */
(function () {
  'use strict';

  /* ---------- pure helpers (exported for tests) ---------- */
  function cairoDayKey(ts) {
    try {
      var parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit'
      }).formatToParts(new Date(ts));
      var p = {};
      parts.forEach(function (x) { p[x.type] = x.value; });
      return p.year + '-' + p.month + '-' + p.day;
    } catch (e) {
      return new Date(ts).toISOString().slice(0, 10);
    }
  }
  function prevDayKey(key) {
    var d = new Date(key + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
  }
  function nextDayKey(key) {
    var d = new Date(key + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
  }
  function cairoMidnightTs(dayKey) {
    // Africa/Cairo midnight timestamp for a YYYY-MM-DD key
    var noon = Date.parse(dayKey + 'T12:00:00Z');
    var fmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Cairo', hour12: false,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    });
    var p = {};
    fmt.formatToParts(new Date(noon)).forEach(function (x) { p[x.type] = x.value; });
    var h = Number(p.hour) % 24, m = Number(p.minute), s = Number(p.second);
    return noon - ((h * 3600 + m * 60 + s) * 1000);
  }
  function hoursUntilCairoMidnight(nowTs) {
    var now = nowTs || Date.now();
    var todayKey = cairoDayKey(now);
    var nextMidnight = cairoMidnightTs(nextDayKey(todayKey));
    return Math.max(0, (nextMidnight - now) / 3600000);
  }
  var RESTORE_WINDOW_MS = 24 * 3600 * 1000;
  var RESTORE_COOLDOWN_MS = 30 * 24 * 3600 * 1000;

  // Streak = consecutive Cairo days (ending today, or yesterday if today
  // hasn't happened yet) where BOTH participants sent at least one message.
  function computeStreak(streakDays, uidA, uidB, nowTs) {
    if (!streakDays) return 0;
    var both = function (k) {
      var d = streakDays[k];
      return !!(d && d[uidA] && d[uidB]);
    };
    var cursor = cairoDayKey(nowTs || Date.now());
    if (!both(cursor)) {
      cursor = prevDayKey(cursor);
      if (!both(cursor)) return 0;
    }
    var n = 0;
    while (both(cursor)) { n++; cursor = prevDayKey(cursor); }
    return n;
  }

  function getStreakStatus(chat, uidA, uidB, nowTs) {
    var now = nowTs || Date.now();
    var days = (chat && chat.streakDays) || {};
    var both = function (k) { return !!(days[k] && days[k][uidA] && days[k][uidB]); };
    var todayKey = cairoDayKey(now);
    var yestKey = prevDayKey(todayKey);
    var mutualToday = both(todayKey);
    var count = computeStreak(days, uidA, uidB, now);

    // Find latest mutual day across history (for broken/restore detection)
    var mutualKeys = Object.keys(days).filter(both).sort();
    var lastMutualKey = mutualKeys.length ? mutualKeys[mutualKeys.length - 1] : '';

    var broken = false, prevCount = 0, restoreDeadline = 0;
    if (count === 0 && lastMutualKey && lastMutualKey < yestKey) {
      // Count run ending at lastMutualKey
      var c = lastMutualKey;
      while (both(c)) { prevCount++; c = prevDayKey(c); }
      // Streak broke when the day after lastMutualKey ended (Cairo midnight)
      var brokenAt = cairoMidnightTs(nextDayKey(nextDayKey(lastMutualKey)));
      restoreDeadline = brokenAt + RESTORE_WINDOW_MS;
      broken = prevCount > 0;
    }
    var restoreUsedAt = (chat && chat.restoreUsedAt) || 0;
    var nextRestoreAt = restoreUsedAt ? (restoreUsedAt + RESTORE_COOLDOWN_MS) : 0;
    var cooldownOk = !restoreUsedAt || now >= nextRestoreAt;
    var inWindow = broken && now <= restoreDeadline;
    var canRestore = inWindow && cooldownOk;

    var hoursLeft = hoursUntilCairoMidnight(now);
    var warning = count > 0 && !mutualToday && hoursLeft <= 4;
    var milestone = count >= 100 ? 100 : (count >= 30 ? 30 : (count >= 7 ? 7 : 0));

    return {
      count: count,
      mutualToday: mutualToday,
      warning: warning,
      hoursLeft: hoursLeft,
      broken: broken,
      prevCount: prevCount,
      inWindow: inWindow,
      canRestore: canRestore,
      restoreDeadline: restoreDeadline,
      restoreUsedAt: restoreUsedAt,
      nextRestoreAt: nextRestoreAt,
      cooldownBlocked: inWindow && !cooldownOk,
      milestone: milestone
    };
  }

  function applyRestoreStreak(chat, uidA, uidB, nowTs) {
    var now = nowTs || Date.now();
    var st = getStreakStatus(chat, uidA, uidB, now);
    if (!st.canRestore) {
      var err = new Error(st.cooldownBlocked ? 'restore-cooldown' : 'restore-expired');
      err.code = st.cooldownBlocked ? 'restore-cooldown' : 'restore-expired';
      throw err;
    }
    var yestKey = prevDayKey(cairoDayKey(now));
    var days = Object.assign({}, chat.streakDays || {});
    // Bridge the missed day(s) between lastMutual and yesterday so the exact count revives
    var mutualKeys = Object.keys(days).filter(function (k) { return days[k] && days[k][uidA] && days[k][uidB]; }).sort();
    var cursor = mutualKeys.length ? nextDayKey(mutualKeys[mutualKeys.length - 1]) : yestKey;
    var guard = 0;
    while (cursor <= yestKey && guard < 10) {
      days[cursor] = Object.assign({}, days[cursor] || {});
      days[cursor][uidA] = 1;
      days[cursor][uidB] = 1;
      cursor = nextDayKey(cursor);
      guard++;
    }
    var nextChat = Object.assign({}, chat, {
      streakDays: days,
      restoreUsedAt: now,
      updatedAt: now
    });
    return { chat: nextChat, restoredCount: computeStreak(days, uidA, uidB, now) };
  }
  function chatIdFor(a, b) { return [a, b].sort().join('_'); }
  function validUsername(u) { return /^[a-z0-9_.]{3,20}$/.test(String(u || '')); }
  function normalizeUsername(u) {
    return String(u || '').trim().toLowerCase().replace(/^@/, '').replace(/\s+/g, '');
  }
  function isOnline(profile, nowTs) {
    return !!(profile && profile.online && (nowTs || Date.now()) - (profile.lastSeen || 0) < 90000);
  }
  function presenceLabel(profile, nowTs) {
    var now = nowTs || Date.now();
    if (isOnline(profile, now)) return 'نشط الآن';
    if (!profile || !profile.lastSeen) return 'غير متصل';
    var mins = Math.floor((now - profile.lastSeen) / 60000);
    if (mins < 1) return 'آخر ظهور من لحظات';
    if (mins < 60) return 'آخر ظهور من ' + mins + ' دقيقة';
    var hrs = Math.floor(mins / 60);
    if (hrs < 24) return 'آخر ظهور من ' + hrs + ' ساعة';
    var days = Math.floor(hrs / 24);
    return 'آخر ظهور من ' + days + ' يوم';
  }
  // ticks: 'sent' | 'delivered' | 'read'
  function tickState(msg, chat, myUid) {
    if (!chat) return 'sent';
    var other = (chat.participants || []).filter(function (u) { return u !== myUid; })[0];
    if (other && chat.lastRead && (chat.lastRead[other] || 0) >= msg.createdAt) return 'read';
    if (other && chat.delivered && (chat.delivered[other] || 0) >= msg.createdAt) return 'delivered';
    return 'sent';
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      cairoDayKey: cairoDayKey, prevDayKey: prevDayKey, nextDayKey: nextDayKey,
      hoursUntilCairoMidnight: hoursUntilCairoMidnight,
      computeStreak: computeStreak, getStreakStatus: getStreakStatus,
      applyRestoreStreak: applyRestoreStreak,
      chatIdFor: chatIdFor,
      validUsername: validUsername, normalizeUsername: normalizeUsername,
      isOnline: isOnline, presenceLabel: presenceLabel, tickState: tickState
    };
  }
  if (typeof window === 'undefined') return;
  if (window.RamadanSocial) return;

  /* ---------- state ---------- */
  var me = null;            // auth user
  var myProfile = null;
  var db = null;
  var unsubs = [];
  var friends = {};         // uid -> profile
  var requestsIn = [];      // pending to me
  var requestsOut = {};     // uid -> request (pending from me)
  var blocked = {};         // uid -> true
  var chats = {};           // chatId -> chat doc
  var openChatId = null;
  var openMessages = [];
  var msgUnsub = null;
  var heartbeatTimer = null;
  var typingTimer = null;
  var profileCache = {};
  var seenMsgIds = {};      // for in-app toast on new message
  var firstChatsLoad = true;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function toast(text) {
    var old = document.querySelector('.social-toast');
    if (old) old.remove();
    var el = document.createElement('div');
    el.className = 'social-toast';
    el.textContent = text;
    document.body.appendChild(el);
    setTimeout(function () { el.remove(); }, 3400);
  }
  function flameSVG() {
    return '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2c1 4-3 5.5-3 9a3 3 0 0 0 6 0c0-1-.5-2-1-2.5C16 10 18 12 18 15a6 6 0 1 1-12 0c0-5 5-7 6-13z"/></svg>';
  }
  function avatarHTML(profile, small) {
    var name = (profile && (profile.displayName || profile.username)) || '؟';
    var on = isOnline(profile);
    return '<span class="social-avatar' + (small ? ' sm' : '') + '">' + esc(name.trim().charAt(0).toUpperCase()) +
      '<span class="presence-dot' + (on ? ' on' : '') + '"></span></span>';
  }
  function streakPill(chat, big) {
    if (!chat || !me) return '';
    var other = (chat.participants || []).filter(function (u) { return u !== me.uid; })[0];
    if (!other) return '';
    var st = getStreakStatus(chat, me.uid, other);
    if (!st.count) {
      if (st.inWindow && big) {
        return '<span class="streak-pill is-broken" title="انقطع الستريك">' + flameSVG() + ' ' + st.prevCount + '</span>';
      }
      return '';
    }
    var cls = 'streak-pill' + (big ? ' big' : '');
    if (st.warning) cls += ' is-warning';
    if (st.milestone) cls += ' ms-' + st.milestone;
    var label = st.warning
      ? (big ? (' ' + st.count + ' · الستريك هيخلص قريب') : (' ' + st.count))
      : (big ? (' ' + st.count + ' يوم ستريك') : (' ' + st.count));
    return '<span class="' + cls + '" title="' + (st.warning ? 'الستريك هيخلص قريب — ابعت رسالة دلوقتي' : ('ستريك الشات: ' + st.count + ' يوم')) + '">' + flameSVG() + label + '</span>';
  }
  async function restoreChatStreak(chatId) {
    var chat = chats[chatId];
    if (!chat || !me) return;
    var other = (chat.participants || []).filter(function (u) { return u !== me.uid; })[0];
    if (!other) return;
    if (mock) {
      var resMock = applyRestoreStreak(chat, me.uid, other, serverTs());
      mock.chats[chatId] = resMock.chat;
      chats[chatId] = resMock.chat;
      mock.emit();
      toast('تم استرجاع الستريك (' + resMock.restoredCount + ' يوم)');
      renderChatView();
      return;
    }
    await ensureDb();
    var ref = col('chats').doc(chatId);
    var restored = 0;
    await db.runTransaction(async function (tx) {
      var snap = await tx.get(ref);
      if (!snap.exists) throw new Error('missing-chat');
      var res = applyRestoreStreak(snap.data(), me.uid, other, serverTs());
      restored = res.restoredCount;
      tx.update(ref, { streakDays: res.chat.streakDays, restoreUsedAt: res.chat.restoreUsedAt, updatedAt: serverTs() });
      chats[chatId] = res.chat;
    });
    toast('تم استرجاع الستريك (' + restored + ' يوم)');
    renderChatView();
  }

  /* ---------- backend: Firestore (or in-memory mock for tests) ---------- */
  var mock = window.__SOCIAL_MOCK__ || null;
  function ensureDb() {
    if (mock) return Promise.resolve(true);
    if (db) return Promise.resolve(true);
    if (!window.RamadanAuth) return Promise.resolve(false);
    return RamadanAuth.ensureFirebase().then(function () {
      if (window.firebase && firebase.firestore) { db = firebase.firestore(); return true; }
      return false;
    });
  }
  function col(name) { return db.collection(name); }
  function serverTs() { return Date.now(); }

  /* ---------- profile setup (first login: choose your ID) ---------- */
  function suggestUsername() {
    var base = (me.displayName || (me.email || '').split('@')[0] || 'user')
      .toLowerCase().replace(/[^a-z0-9_.]/g, '').slice(0, 16);
    if (base.length < 3) base = 'ramadan_' + base;
    return base;
  }
  function showProfileSetup() {
    if (document.getElementById('socialSetup')) return;
    var wrap = document.createElement('div');
    wrap.id = 'socialSetup';
    wrap.className = 'social-overlay';
    wrap.innerHTML =
      '<div class="social-sheet" role="dialog" aria-label="إنشاء بروفايلك">' +
      '<h3>اعمل بروفايلك واختار الـID بتاعك</h3>' +
      '<p class="hint">الـID ده اللي صحابك هيبحثوا بيه عنك ويبعتولك طلبات إضافة ورسائل وآيات وأحاديث، زي تيك توك بالظبط. اختاره مرة واحدة ومش هيتغير.</p>' +
      '<label>الاسم اللي هيظهر للناس</label>' +
      '<input class="social-input" id="setupName" maxlength="40" value="' + esc(me.displayName || '') + '" placeholder="اسمك">' +
      '<label>الـID (إنجليزي وأرقام و . و _ بس)</label>' +
      '<input class="social-input" id="setupUsername" maxlength="20" dir="ltr" style="text-align:left" value="' + esc(suggestUsername()) + '" placeholder="your_id">' +
      '<label>نبذة قصيرة (اختياري)</label>' +
      '<input class="social-input" id="setupBio" maxlength="120" placeholder="مثال: بحب أشارك آية كل يوم">' +
      '<p class="social-error" id="setupError"></p>' +
      '<button type="button" class="social-btn" id="setupSave" style="width:100%">حفظ ودخول</button>' +
      '</div>';
    document.body.appendChild(wrap);
    document.getElementById('setupSave').addEventListener('click', async function () {
      var btn = this;
      var username = normalizeUsername(document.getElementById('setupUsername').value);
      var name = document.getElementById('setupName').value.trim();
      var bio = document.getElementById('setupBio').value.trim();
      var err = document.getElementById('setupError');
      if (!validUsername(username)) { err.textContent = 'الـID لازم ٣ لـ٢٠ حرف إنجليزي صغير أو رقم أو . أو _'; return; }
      if (!name) { err.textContent = 'اكتب اسمك اللي هيظهر للناس'; return; }
      btn.disabled = true;
      try {
        await claimUsername(username, name, bio);
        wrap.remove();
        toast('أهلاً بيك يا ' + name + ' — الـID بتاعك @' + username);
        startSocial();
        renderSocialPage();
      } catch (e) {
        btn.disabled = false;
        err.textContent = e && e.code === 'username-taken'
          ? 'الـID ده متاخد — جرّب واحد تاني' : 'حصلت مشكلة — جرّب تاني';
      }
    });
  }
  async function claimUsername(username, name, bio) {
    var profile = {
      uid: me.uid, username: username, displayName: name, bio: bio || '',
      createdAt: serverTs(), lastSeen: serverTs(), online: true
    };
    if (mock) {
      if (mock.usernames[username] && mock.usernames[username] !== me.uid) throw { code: 'username-taken' };
      mock.usernames[username] = me.uid;
      mock.profiles[me.uid] = profile;
      myProfile = profile;
      return;
    }
    await ensureDb();
    await db.runTransaction(async function (tx) {
      var unameRef = col('usernames').doc(username);
      var snap = await tx.get(unameRef);
      if (snap.exists && snap.data().uid !== me.uid) throw { code: 'username-taken' };
      tx.set(unameRef, { uid: me.uid, createdAt: serverTs() });
      tx.set(col('profiles').doc(me.uid), profile, { merge: true });
    });
    myProfile = profile;
  }

  /* ---------- presence ---------- */
  function setPresence(online) {
    if (!me || !myProfile) return;
    myProfile.online = online;
    myProfile.lastSeen = serverTs();
    if (mock) {
      if (mock.profiles[me.uid]) {
        mock.profiles[me.uid].online = online;
        mock.profiles[me.uid].lastSeen = myProfile.lastSeen;
      }
      return;
    }
    if (db) col('profiles').doc(me.uid).set(
      { online: online, lastSeen: myProfile.lastSeen }, { merge: true }).catch(function () {});
  }
  function startPresence() {
    stopPresence();
    setPresence(true);
    heartbeatTimer = setInterval(function () {
      if (document.visibilityState === 'visible') setPresence(true);
    }, 30000);
  }
  function stopPresence() {
    if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
  }
  document.addEventListener('visibilitychange', function () {
    if (!me) return;
    setPresence(document.visibilityState === 'visible');
  });
  window.addEventListener('beforeunload', function () { setPresence(false); });

  /* ---------- data operations (with in-flight dedupe + batching) ---------- */
  var profileInflight = {};
  var PROFILE_TTL_MS = 5 * 60 * 1000;
  var profileCacheTs = {};
  async function getProfile(uid) {
    if (!uid) return null;
    if (profileCache[uid] && (Date.now() - (profileCacheTs[uid] || 0) < PROFILE_TTL_MS)) {
      return profileCache[uid];
    }
    if (profileInflight[uid]) return profileInflight[uid];
    var work = (async function () {
      var p = null;
      if (mock) p = mock.profiles[uid] || null;
      else {
        await ensureDb();
        var snap = await col('profiles').doc(uid).get();
        p = snap.exists ? snap.data() : null;
      }
      if (p) { profileCache[uid] = p; profileCacheTs[uid] = Date.now(); }
      return p;
    })();
    profileInflight[uid] = work;
    try { return await work; }
    finally { delete profileInflight[uid]; }
  }
  async function batchGetProfiles(uids) {
    var missing = [];
    var seen = {};
    (uids || []).forEach(function (u) {
      if (!u || seen[u]) return;
      seen[u] = true;
      if (!profileCache[u] || (Date.now() - (profileCacheTs[u] || 0) >= PROFILE_TTL_MS)) missing.push(u);
    });
    if (!missing.length) return;
    if (mock) {
      missing.forEach(function (u) { if (mock.profiles[u]) { profileCache[u] = mock.profiles[u]; profileCacheTs[u] = Date.now(); } });
      return;
    }
    await ensureDb();
    if (!db || !window.firebase || !firebase.firestore.FieldPath) {
      await Promise.all(missing.map(getProfile));
      return;
    }
    // Batch into chunks of 10 (Firestore `in` limit) — kills N+1 reads
    for (var i = 0; i < missing.length; i += 10) {
      var chunk = missing.slice(i, i + 10);
      try {
        var qs = await col('profiles').where(firebase.firestore.FieldPath.documentId(), 'in', chunk).get();
        qs.forEach(function (d) {
          profileCache[d.id] = d.data();
          profileCacheTs[d.id] = Date.now();
        });
      } catch (e) {
        await Promise.all(chunk.map(getProfile));
      }
    }
  }
  async function searchByUsername(username) {
    username = normalizeUsername(username);
    if (!validUsername(username)) return null;
    var uid = null;
    if (mock) uid = mock.usernames[username] || null;
    else {
      await ensureDb();
      var snap = await col('usernames').doc(username).get();
      uid = snap.exists ? snap.data().uid : null;
    }
    if (!uid) return null;
    return getProfile(uid);
  }
  function requestId(from, to) { return from + '_' + to; }
  async function sendRequest(toUid) {
    var data = { from: me.uid, to: toUid, status: 'pending', createdAt: serverTs(), updatedAt: serverTs() };
    if (mock) { mock.requests[requestId(me.uid, toUid)] = data; mock.emit(); return; }
    await ensureDb();
    await col('friendRequests').doc(requestId(me.uid, toUid)).set(data);
  }
  async function respondRequest(fromUid, accept) {
    var id = requestId(fromUid, me.uid);
    if (mock) {
      if (mock.requests[id]) {
        mock.requests[id].status = accept ? 'accepted' : 'declined';
        mock.requests[id].updatedAt = serverTs();
      }
      mock.emit(); return;
    }
    await ensureDb();
    await col('friendRequests').doc(id).update(
      { status: accept ? 'accepted' : 'declined', updatedAt: serverTs() });
  }
  async function removeFriend(otherUid) {
    // Friendship lives in the accepted request doc (either direction).
    var ids = [requestId(me.uid, otherUid), requestId(otherUid, me.uid)];
    if (mock) { ids.forEach(function (id) { delete mock.requests[id]; }); mock.emit(); return; }
    await ensureDb();
    for (var i = 0; i < ids.length; i++) {
      try { await col('friendRequests').doc(ids[i]).delete(); } catch (e) {}
    }
  }
  async function setBlock(otherUid, block) {
    if (mock) {
      mock.blocks[me.uid] = mock.blocks[me.uid] || {};
      if (block) mock.blocks[me.uid][otherUid] = true; else delete mock.blocks[me.uid][otherUid];
      mock.emit(); return;
    }
    await ensureDb();
    var ref = col('blocks').doc(me.uid).collection('list').doc(otherUid);
    if (block) await ref.set({ createdAt: serverTs() }); else await ref.delete();
  }
  var openingChats = {};
  async function ensureChat(otherUid) {
    if (!me || !otherUid) throw new Error('missing-uid');
    var id = chatIdFor(me.uid, otherUid);
    if (chats[id]) return id;
    if (openingChats[id]) return openingChats[id];
    var work = (async function () {
      var data = {
        participants: [me.uid, otherUid].sort(),
        createdAt: serverTs(), updatedAt: serverTs(),
        lastMessage: '', lastAt: 0, lastSender: '',
        unread: {}, lastRead: {}, delivered: {}, typing: {}, streakDays: {}
      };
      data.unread[me.uid] = 0; data.unread[otherUid] = 0;
      if (mock) {
        if (!mock.chats[id]) { mock.chats[id] = data; mock.messages[id] = mock.messages[id] || []; }
        chats[id] = mock.chats[id];
        mock.emit();
        return id;
      }
      await ensureDb();
      var ref = col('chats').doc(id);
      var snap = await ref.get();
      if (!snap.exists) {
        await ref.set(data);
        chats[id] = data; // cache immediately so openChat never bounces back before snapshot
      } else {
        chats[id] = snap.data();
      }
      return id;
    })();
    openingChats[id] = work;
    try { return await work; }
    finally { delete openingChats[id]; }
  }
  async function sendMessage(chatId, type, text, card) {
    var chat = chats[chatId];
    var other = chat.participants.filter(function (u) { return u !== me.uid; })[0];
    var now = serverTs();
    var msg = { sender: me.uid, type: type, text: text || '', createdAt: now };
    if (card) msg.card = card;
    var preview = card ? ((card.kindLabel || (type === 'ayah' ? 'آية' : type === 'hadith' ? 'حديث' : 'مشاركة')) + ': ' + (card.ref || card.text || '').slice(0, 60)) : text;
    var dayKey = cairoDayKey(now);
    if (mock) {
      mock.messages[chatId] = mock.messages[chatId] || [];
      msg.id = 'm' + now + Math.random().toString(36).slice(2, 6);
      mock.messages[chatId].push(msg);
      var c = mock.chats[chatId];
      c.lastMessage = preview; c.lastAt = now; c.lastSender = me.uid; c.updatedAt = now;
      c.unread[other] = (c.unread[other] || 0) + 1;
      c.streakDays[dayKey] = c.streakDays[dayKey] || {};
      c.streakDays[dayKey][me.uid] = 1;
      if (c.typing) c.typing[me.uid] = 0;
      mock.emit();
      return msg;
    }
    await ensureDb();
    var ref = col('chats').doc(chatId);
    await ref.collection('messages').add(msg);
    var patch = {
      lastMessage: preview, lastAt: now, lastSender: me.uid, updatedAt: now
    };
    patch['unread.' + other] = firebase.firestore.FieldValue.increment(1);
    patch['streakDays.' + dayKey + '.' + me.uid] = 1;
    patch['typing.' + me.uid] = 0;
    await ref.update(patch);
    return msg;
  }
  async function markChatRead(chatId) {
    var chat = chats[chatId];
    var now = serverTs();
    if (mock) {
      var c = mock.chats[chatId];
      if (c) { c.unread[me.uid] = 0; c.lastRead[me.uid] = now; c.delivered[me.uid] = now; }
      mock.emit(); return;
    }
    if (!db) return;
    // Echo guard: skip write if nothing actually changed (prevents self-triggered snapshot loop)
    if (chat) {
      var curUnread = (chat.unread || {})[me.uid] || 0;
      var curRead = (chat.lastRead || {})[me.uid] || 0;
      var latestTs = chat.lastAt || 0;
      if (curUnread === 0 && curRead >= latestTs) return;
    }
    var patch = {};
    patch['unread.' + me.uid] = 0;
    patch['lastRead.' + me.uid] = now;
    patch['delivered.' + me.uid] = now;
    col('chats').doc(chatId).update(patch).catch(function () {});
  }
  function setTyping(chatId, typing) {
    if (mock) {
      var c = mock.chats[chatId];
      if (c) { c.typing[me.uid] = typing ? serverTs() : 0; mock.emit(); }
      return;
    }
    if (!db) return;
    var patch = {};
    patch['typing.' + me.uid] = typing ? serverTs() : 0;
    col('chats').doc(chatId).update(patch).catch(function () {});
  }

  /* ---------- listeners ---------- */
  function relationOf(uid) {
    if (uid === me.uid) return 'self';
    if (blocked[uid]) return 'blocked';
    if (friends[uid]) return 'friend';
    if (requestsOut[uid]) return 'sent';
    if (requestsIn.some(function (r) { return r.from === uid; })) return 'incoming';
    return 'none';
  }
  function totalBadge() {
    var unread = 0;
    Object.keys(chats).forEach(function (id) { unread += (chats[id].unread || {})[me.uid] || 0; });
    return unread + requestsIn.length;
  }
  function renderBadge() {
    var n = me && myProfile ? totalBadge() : 0;
    document.querySelectorAll('.nav-msg-badge').forEach(function (el) {
      el.textContent = n > 99 ? '99+' : String(n);
      el.style.display = n ? 'grid' : 'none';
    });
    var tabBadge = document.getElementById('requestsTabBadge');
    if (tabBadge) {
      tabBadge.textContent = String(requestsIn.length);
      tabBadge.style.display = requestsIn.length ? 'grid' : 'none';
    }
  }
  async function refreshFriendProfiles() {
    var uids = Object.keys(friends);
    if (!uids.length) return;
    await batchGetProfiles(uids);
    uids.forEach(function (u) {
      if (profileCache[u]) friends[u] = profileCache[u];
    });
  }
  function applyRequests(docs) {
    friends = {}; requestsIn = []; requestsOut = {};
    docs.forEach(function (r) {
      if (r.status === 'accepted') {
        var other = r.from === me.uid ? r.to : r.from;
        if (!blocked[other]) friends[other] = friends[other] || { uid: other };
      } else if (r.status === 'pending') {
        if (r.to === me.uid) requestsIn.push(r);
        else requestsOut[r.to] = r;
      }
    });
  }
  function onChatsChanged() {
    // In-app notification: toast for a brand-new incoming message when
    // the chat isn't open (push sending needs a server — PARTIAL).
    if (!firstChatsLoad) {
      Object.keys(chats).forEach(function (id) {
        var c = chats[id];
        if (c.lastSender && c.lastSender !== me.uid && id !== openChatId &&
            c.lastAt && !seenMsgIds[id + ':' + c.lastAt]) {
          seenMsgIds[id + ':' + c.lastAt] = 1;
          var other = c.participants.filter(function (u) { return u !== me.uid; })[0];
          var p = friends[other] || profileCache[other];
          toast('رسالة جديدة من ' + ((p && p.displayName) || 'صديق') + ': ' + (c.lastMessage || ''));
        }
      });
    }
    firstChatsLoad = false;
    renderBadge();
    renderSocialPage();
  }
  async function refreshFromMock() {
    if (!me) return;
    blocked = Object.assign({}, (mock.blocks[me.uid] || {}));
    var docs = Object.keys(mock.requests).map(function (k) { return mock.requests[k]; })
      .filter(function (r) { return r.from === me.uid || r.to === me.uid; });
    applyRequests(docs);
    chats = {};
    Object.keys(mock.chats).forEach(function (id) {
      if (mock.chats[id].participants.indexOf(me.uid) !== -1) chats[id] = mock.chats[id];
    });
    await refreshFriendProfiles();
    if (openChatId) openMessages = (mock.messages[openChatId] || []).slice();
    onChatsChanged();
  }
  function startSocial() {
    if (!me || !myProfile) return;
    startPresence();
    if (mock) {
      mock.onChange = refreshFromMock;
      refreshFromMock();
      return;
    }
    ensureDb().then(function () {
      if (!db) return;
      unsubs.forEach(function (u) { try { u(); } catch (e) {} });
      unsubs = [];
      var reqQuery = function (field) {
        return col('friendRequests').where(field, '==', me.uid).onSnapshot(function () {
          Promise.all([
            col('friendRequests').where('from', '==', me.uid).get(),
            col('friendRequests').where('to', '==', me.uid).get()
          ]).then(async function (snaps) {
            var docs = [];
            snaps.forEach(function (s) { s.forEach(function (d) { docs.push(d.data()); }); });
            applyRequests(docs);
            await refreshFriendProfiles();
            renderBadge(); renderSocialPage();
          }).catch(function () {});
        }, function () {});
      };
      unsubs.push(reqQuery('from'));
      unsubs.push(reqQuery('to'));
      unsubs.push(col('blocks').doc(me.uid).collection('list').onSnapshot(function (s) {
        blocked = {};
        s.forEach(function (d) { blocked[d.id] = true; });
        renderSocialPage();
      }, function () {}));
      unsubs.push(col('chats').where('participants', 'array-contains', me.uid)
        .onSnapshot(function (s) {
          chats = {};
          s.forEach(function (d) { chats[d.id] = d.data(); });
          // delivered receipts: seeing the chat list counts as delivered
          Object.keys(chats).forEach(function (id) {
            var c = chats[id];
            if (c.lastSender && c.lastSender !== me.uid &&
                ((c.delivered || {})[me.uid] || 0) < c.lastAt) {
              var patch = {};
              patch['delivered.' + me.uid] = serverTs();
              col('chats').doc(id).update(patch).catch(function () {});
            }
          });
          onChatsChanged();
        }, function () {}));
    });
  }
  function stopSocial() {
    stopPresence();
    unsubs.forEach(function (u) { try { u(); } catch (e) {} });
    unsubs = [];
    if (msgUnsub) { try { msgUnsub(); } catch (e) {} msgUnsub = null; }
    friends = {}; requestsIn = []; requestsOut = {}; chats = {}; blocked = {};
    openChatId = null; firstChatsLoad = true;
    renderBadge();
  }

  /* ---------- social page UI ---------- */
  var activeTab = 'chats';
  function profileCardHTML(p, actionsHTML, extraNameHTML) {
    return '<div class="social-profile-card">' +
      '<div class="social-identity-row">' + avatarHTML(p) +
        '<div class="social-identity-meta">' +
          '<div class="social-name">' + esc(p.displayName || '') + (extraNameHTML ? ' ' + extraNameHTML : '') + '</div>' +
          '<div class="social-id">@' + esc(p.username || '') + '</div>' +
          (p.bio ? '<div class="social-bio">' + esc(p.bio) + '</div>' : '') +
          '<div class="presence-label' + (isOnline(p) ? ' on' : '') + '">' + presenceLabel(p) + '</div>' +
        '</div>' +
      '</div>' +
      (actionsHTML ? '<div class="social-actions-row">' + actionsHTML + '</div>' : '') +
    '</div>';
  }
  function relationActionsHTML(p) {
    var rel = relationOf(p.uid);
    if (rel === 'self') return '<span class="presence-label">ده انت</span>';
    if (rel === 'blocked') return '<button class="social-btn ghost" data-act="unblock" data-uid="' + p.uid + '">إلغاء الحظر</button>';
    if (rel === 'friend') return '<button class="social-btn" data-act="chat" data-uid="' + p.uid + '">مراسلة</button>';
    if (rel === 'sent') return '<button class="social-btn ghost" disabled>تم إرسال الطلب</button>';
    if (rel === 'incoming') return '<button class="social-btn" data-act="accept" data-uid="' + p.uid + '">قبول</button>';
    return '<button class="social-btn" data-act="add" data-uid="' + p.uid + '">إضافة</button>';
  }
  function fmtTime(ts) {
    if (!ts) return '';
    var d = new Date(ts);
    var today = cairoDayKey(Date.now()) === cairoDayKey(ts);
    try {
      return today
        ? new Intl.DateTimeFormat('ar-EG', { hour: 'numeric', minute: '2-digit' }).format(d)
        : new Intl.DateTimeFormat('ar-EG', { day: 'numeric', month: 'short' }).format(d);
    } catch (e) { return ''; }
  }
  function renderSocialPage() {
    var root = document.getElementById('socialRoot');
    if (!root || !me || !myProfile) return;
    var page = root.closest('.social-page');
    if (page) page.classList.remove('chat-open');
    if (openChatId) { renderChatView(); return; }
    var html = '';
    html += '<div class="social-card social-me-card"><div class="social-profile-card">' +
      '<div class="social-identity-row">' + avatarHTML(myProfile) +
        '<div class="social-identity-meta">' +
          '<div class="social-name">' + esc(myProfile.displayName) + '</div>' +
          '<div class="social-id">@' + esc(myProfile.username) + '</div>' +
          (myProfile.bio ? '<div class="social-bio">' + esc(myProfile.bio) + '</div>' : '') +
        '</div>' +
      '</div>' +
      '<div class="social-actions-row">' +
        '<button type="button" class="social-btn ghost social-btn-sm" id="shareProfileBtn">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width:14px;height:14px" aria-hidden="true"><path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/></svg>' +
          '<span>مشاركة الـID</span>' +
        '</button>' +
      '</div>' +
    '</div></div>';
    html += '<div class="social-tabs" role="tablist">' +
      [['chats', 'المحادثات'], ['friends', 'الأصدقاء'], ['requests', 'الطلبات'], ['search', 'بحث بالـID']]
        .map(function (t) {
          return '<button type="button" class="social-tab' + (activeTab === t[0] ? ' is-active' : '') +
            '" data-tab="' + t[0] + '">' + t[1] +
            (t[0] === 'requests' ? '<span class="tab-badge" id="requestsTabBadge" style="display:none"></span>' : '') +
            '</button>';
        }).join('') + '</div>';
    html += '<div id="socialTabBody"></div>';
    root.innerHTML = html;
    ensureRootDelegation(root);
    renderTabBody();
    renderBadge();
  }
  async function renderTabBody() {
    var body = document.getElementById('socialTabBody');
    if (!body) return;
    if (activeTab === 'search') {
      body.innerHTML = '<div class="social-card"><div class="social-search">' +
        '<input class="social-input" id="searchInput" dir="ltr" style="text-align:left" placeholder="اكتب الـID مثال: mohamed_k">' +
        '<button class="social-btn" id="searchBtn">بحث</button></div>' +
        '<div id="searchResult" style="margin-top:12px"></div></div>';
      var doSearch = async function () {
        var q = document.getElementById('searchInput').value;
        var out = document.getElementById('searchResult');
        out.innerHTML = '<div class="social-empty">جاري البحث…</div>';
        var p = await searchByUsername(q);
        if (!p) { out.innerHTML = '<div class="social-empty">مفيش حد بالـID ده — اتأكد من الحروف وجرّب تاني</div>'; return; }
        profileCache[p.uid] = p;
        out.innerHTML = profileCardHTML(p, relationActionsHTML(p));
      };
      document.getElementById('searchBtn').addEventListener('click', doSearch);
      document.getElementById('searchInput').addEventListener('keydown', function (e) {
        if (e.key === 'Enter') doSearch();
      });
      return;
    }
    if (activeTab === 'requests') {
      if (!requestsIn.length) {
        body.innerHTML = '<div class="social-card social-empty">مفيش طلبات إضافة جديدة.<br>شارك الـID بتاعك <span class="social-id">@' +
          esc(myProfile.username) + '</span> مع صحابك عشان يضيفوك.</div>';
        return;
      }
      var cards = [];
      for (var i = 0; i < requestsIn.length; i++) {
        var p = await getProfile(requestsIn[i].from);
        if (!p) continue;
        cards.push('<div class="social-card">' + profileCardHTML(p,
          '<button type="button" class="social-btn social-btn-sm" data-act="accept" data-uid="' + p.uid + '">قبول</button>' +
          '<button type="button" class="social-btn danger social-btn-sm" data-act="decline" data-uid="' + p.uid + '">رفض</button>') + '</div>');
      }
      body.innerHTML = cards.join('') || '<div class="social-card social-empty">مفيش طلبات</div>';
      return;
    }
    if (activeTab === 'friends') {
      var uids = Object.keys(friends);
      if (!uids.length) {
        body.innerHTML = '<div class="social-card social-empty">لسه مفيش أصدقاء.<br>ابحث بالـID أو شارك الـID بتاعك <span class="social-id">@' +
          esc(myProfile.username) + '</span></div>';
        return;
      }
      body.innerHTML = uids.map(function (uid) {
        var p = friends[uid];
        var fChat = chats[chatIdFor(me.uid, uid)];
        var sBadge = fChat ? streakPill(fChat, false) : '';
        return '<div class="social-card">' + profileCardHTML(p,
          '<button type="button" class="social-btn social-btn-sm" data-act="chat" data-uid="' + uid + '">مراسلة</button>' +
          '<button type="button" class="social-btn ghost social-btn-sm" data-act="unfriend" data-uid="' + uid + '">إلغاء الصداقة</button>' +
          '<button type="button" class="social-btn danger social-btn-sm" data-act="block" data-uid="' + uid + '">حظر</button>', sBadge) + '</div>';
      }).join('');
      return;
    }
    // chats tab
    var ids = Object.keys(chats).filter(function (id) { return chats[id].lastAt; })
      .sort(function (a, b) { return (chats[b].lastAt || 0) - (chats[a].lastAt || 0); });
    if (!ids.length) {
      body.innerHTML = '<div class="social-card social-empty">مفيش محادثات لسه.<br>ضيف صحابك من البحث بالـID وابدأوا تبعتوا لبعض آيات وأحاديث كل يوم عشان الستريك يكبر.</div>';
      return;
    }
    var rows = [];
    for (var j = 0; j < ids.length; j++) {
      var c = chats[ids[j]];
      var other = c.participants.filter(function (u) { return u !== me.uid; })[0];
      var prof = friends[other] || await getProfile(other) || { uid: other, displayName: 'مستخدم', username: '' };
      var unread = (c.unread || {})[me.uid] || 0;
      var typing = c.typing && (Date.now() - (c.typing[other] || 0) < 6000);
      rows.push('<div class="social-card" style="padding:10px 14px"><button type="button" class="chat-list-item" data-open-chat="' + ids[j] + '">' +
        avatarHTML(prof, true) +
        '<span class="grow"><span class="social-name">' + esc(prof.displayName || '') + '</span> ' + streakPill(c) +
        '<span class="chat-last' + (unread ? ' unread' : '') + '" style="display:block">' +
        (typing ? 'بيكتب الآن…' : esc(c.lastMessage || '')) + '</span></span>' +
        '<span class="chat-meta"><span class="chat-time">' + fmtTime(c.lastAt) + '</span>' +
        (unread ? '<span class="unread-pill">' + unread + '</span>' : '') + '</span>' +
        '</button></div>');
    }
    body.innerHTML = rows.join('');
    body.querySelectorAll('[data-open-chat]').forEach(function (btn) {
      btn.addEventListener('click', function () { openChat(btn.dataset.openChat); });
    });
  }
  // Event delegation on #socialRoot so handlers survive every re-render & SPA nav
  function ensureRootDelegation(root) {
    if (!root || root.dataset.delegated === '1') return;
    root.dataset.delegated = '1';
    root.addEventListener('click', async function (ev) {
      var shareBtn = ev.target.closest('#shareProfileBtn');
      if (shareBtn) { shareProfile(); return; }

      var tabBtn = ev.target.closest('[data-tab]');
      if (tabBtn) { activeTab = tabBtn.dataset.tab; renderSocialPage(); return; }

      var openBtn = ev.target.closest('[data-open-chat]');
      if (openBtn) { openChat(openBtn.dataset.openChat); return; }

      var btn = ev.target.closest('[data-act]');
      if (!btn || btn.disabled) return;
      var act = btn.dataset.act;
      var uid = btn.dataset.uid;
      var origLabel = btn.textContent;
      btn.disabled = true;
      btn.classList.add('is-busy');
      if (act === 'chat') btn.textContent = 'جاري الفتح…';
      try {
        if (act === 'add') { await sendRequest(uid); toast('اتبعت طلب الإضافة'); }
        else if (act === 'accept') { await respondRequest(uid, true); toast('بقيتوا أصدقاء'); }
        else if (act === 'decline') { await respondRequest(uid, false); toast('اترفض الطلب'); }
        else if (act === 'unfriend') { await removeFriend(uid); toast('اتلغت الصداقة'); }
        else if (act === 'block') { await setBlock(uid, true); toast('اتحظر المستخدم'); }
        else if (act === 'unblock') { await setBlock(uid, false); toast('اتلغى الحظر'); }
        else if (act === 'chat') {
          var id = await ensureChat(uid);
          if (!document.getElementById('socialRoot')) { location.href = 'social.html?chat=' + encodeURIComponent(uid); return; }
          openChat(id);
          return;
        }
        renderSocialPage();
      } catch (e) {
        var code = (e && e.code) ? String(e.code) : '';
        console.error('[social] action failed:', act, code, e && e.message, e);
        btn.disabled = false;
        btn.classList.remove('is-busy');
        btn.textContent = origLabel;
        if (code === 'permission-denied') toast('مفيش صلاحية للمحادثة — جرّب تسجيل الدخول تاني');
        else toast(code ? ('تعذّر التنفيذ (' + code + ')') : 'حصلت مشكلة — جرّب تاني');
      }
    });
  }
  function wireActions() { /* kept for compatibility; handled via ensureRootDelegation */ }
  function shareProfile() {
    var link = location.origin + location.pathname.replace(/[^/]*$/, '') +
      'social.html?add=' + encodeURIComponent(myProfile.username);
    var text = 'ضيفني على رمضان كريم، الـID بتاعي @' + myProfile.username + '\n' + link;
    if (navigator.share) {
      navigator.share({ title: 'رمضان كريم', text: text, url: link }).catch(function () {});
    } else if (navigator.clipboard) {
      navigator.clipboard.writeText(text).then(function () { toast('اتنسخ الـID والرابط — ابعته لصحابك'); });
    } else toast(text);
  }

  /* ---------- chat view ---------- */
  var REACTION_LIST = ['❤️', '👍', '😂', '😮', '😢', '🙏'];
  var pendingMessages = {}; // chatId -> [optimistic msg]
  var chatCardsMap = {};    // msgId -> { kind, kindLabel, text, ref }
  var openChatEpoch = 0;

  async function toggleReaction(chatId, msgId, emoji) {
    if (!chatId || !msgId || !me || msgId.indexOf('tmp_') === 0) return;
    var m = openMessages.find(function (x) { return x.id === msgId; });
    if (!m) return;
    var cur = (m.reactions || {})[me.uid] || '';
    var next = cur === emoji ? '' : emoji;
    m.reactions = Object.assign({}, m.reactions || {});
    if (next) m.reactions[me.uid] = next; else delete m.reactions[me.uid];
    if (openChatId === chatId) patchChatMessages(chats[chatId]);
    if (mock) {
      var list = mock.messages[chatId] || [];
      var target = list.find(function (x) { return x.id === msgId; });
      if (target) { target.reactions = Object.assign({}, m.reactions); mock.emit(); }
      return;
    }
    try {
      await ensureDb();
      var patch = {};
      patch['reactions.' + me.uid] = next ? next : firebase.firestore.FieldValue.delete();
      await col('chats').doc(chatId).collection('messages').doc(msgId).update(patch);
    } catch (e) {
      console.error('[social] reaction update:', e && e.code, e);
      toast('تعذّر حفظ التفاعل');
    }
  }

  function openReactionBar(chatId, msgId) {
    if (!chatId || !msgId || msgId.indexOf('tmp_') === 0) return;
    var prev = document.querySelector('.rx-bar-overlay');
    if (prev) prev.remove();
    var m = openMessages.find(function (x) { return x.id === msgId; });
    var mine = m && m.reactions ? m.reactions[me.uid] : '';
    var copyText = '';
    if (m) {
      if (m.card && m.card.text) copyText = m.card.text + (m.card.ref ? '\n— ' + m.card.ref : '');
      else copyText = m.text || '';
    }
    var ov = document.createElement('div');
    ov.className = 'rx-bar-overlay';
    ov.innerHTML = '<div class="rx-bar" role="toolbar" aria-label="تفاعل مع الرسالة">' +
      REACTION_LIST.map(function (em) {
        return '<button type="button" class="rx-btn' + (mine === em ? ' is-active' : '') + '" data-rx="' + em + '">' + em + '</button>';
      }).join('') +
      (copyText ? '<span class="rx-sep" aria-hidden="true"></span>' +
        '<button type="button" class="rx-copy-btn" data-rx-copy="1" aria-label="نسخ">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>' +
          '<span>نسخ</span>' +
        '</button>' : '') +
      '</div>';
    document.body.appendChild(ov);
    ov.addEventListener('click', function (ev) {
      var cp = ev.target.closest('[data-rx-copy]');
      if (cp) {
        ov.remove();
        if (navigator.clipboard && copyText) {
          navigator.clipboard.writeText(copyText).then(function () { toast('تم نسخ الرسالة'); }).catch(function () {});
        }
        return;
      }
      var b = ev.target.closest('[data-rx]');
      ov.remove();
      if (b) toggleReaction(chatId, msgId, b.getAttribute('data-rx'));
    });
  }

  function routeForSharedCard(card) {
    var k = String(card.kind || card.type || '').toLowerCase();
    if (k === 'ayah' || k === 'quran') return { href: 'quran.html', label: 'افتح في المصحف' };
    if (k === 'hadith') return { href: 'hadith.html', label: 'افتح صفحة الأحاديث' };
    if (k === 'dhikr' || k === 'dua' || k === 'adhkar') return { href: 'adhkar.html', label: 'افتح الأذكار' };
    if (k === 'name' || k === 'names') return { href: 'names.html', label: 'افتح أسماء الله' };
    if (k === 'story' || k === 'seerah') return { href: 'seerah.html', label: 'افتح السيرة' };
    if (k === 'sadaqah') return { href: 'sadaqah.html', label: 'افتح صدقة جارية' };
    return { href: 'index.html', label: 'افتح الرئيسية' };
  }

  function openSharedCardModal(card) {
    if (!card || !card.text) return;
    var prev = document.querySelector('.shared-reader-overlay');
    if (prev) prev.remove();
    var dest = routeForSharedCard(card);
    var ov = document.createElement('div');
    ov.className = 'shared-reader-overlay';
    ov.innerHTML =
      '<div class="shared-reader-card" role="dialog" aria-modal="true">' +
        '<div class="shared-reader-head">' +
          '<span class="shared-reader-kind">' + esc(card.kindLabel || 'مشاركة من رمضان كريم') + '</span>' +
          '<button type="button" class="chat-back" data-sr-close aria-label="إغلاق"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" style="width:16px;height:16px"><path d="M6 6l12 12M18 6L6 18"/></svg></button>' +
        '</div>' +
        '<div class="shared-reader-text">' + esc(card.text) + '</div>' +
        (card.ref ? '<div class="shared-reader-ref">' + esc(card.ref) + '</div>' : '') +
        '<div class="shared-reader-actions">' +
          '<button type="button" class="social-btn" data-sr-explain>اشرح بالذكاء الاصطناعي</button>' +
          '<button type="button" class="social-btn ghost" data-sr-copy>نسخ</button>' +
          '<button type="button" class="social-btn ghost is-full" data-sr-open>' + esc(dest.label) + '</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(ov);
    function close() { ov.remove(); }
    ov.addEventListener('click', function (ev) { if (ev.target === ov) close(); });
    ov.querySelector('[data-sr-close]').addEventListener('click', close);
    ov.querySelector('[data-sr-copy]').addEventListener('click', function () {
      var full = card.text + (card.ref ? '\n— ' + card.ref : '');
      if (navigator.clipboard) navigator.clipboard.writeText(full).then(function () { toast('تم النسخ'); });
    });
    ov.querySelector('[data-sr-explain]').addEventListener('click', function () {
      close();
      if (window.RamadanAIChat && typeof window.RamadanAIChat.explain === 'function') {
        window.RamadanAIChat.explain(card.kind || card.type || 'ayah', card.text, card.ref || '');
      }
    });
    ov.querySelector('[data-sr-open]').addEventListener('click', function () {
      close();
      closeChat(true);
      var url = new URL(dest.href, location.href).href;
      if (window.spaCore && typeof window.spaCore.navigateTo === 'function') {
        window.spaCore.navigateTo(url);
      } else {
        location.href = url;
      }
    });
  }

  function reactionsHTML(m) {
    var rx = m.reactions;
    if (!rx || typeof rx !== 'object') return '';
    var counts = {};
    Object.keys(rx).forEach(function (uid) {
      var em = rx[uid];
      if (!em) return;
      counts[em] = counts[em] || { n: 0, mine: false };
      counts[em].n++;
      if (uid === me.uid) counts[em].mine = true;
    });
    var keys = Object.keys(counts);
    if (!keys.length) return '';
    return '<div class="msg-reactions">' + keys.map(function (em) {
      return '<button type="button" class="msg-rx-pill' + (counts[em].mine ? ' is-mine' : '') + '" data-rx-toggle="' + esc(em) + '" data-msg-id="' + esc(m.id || '') + '">' + em + (counts[em].n > 1 ? ' ' + counts[em].n : '') + '</button>';
    }).join('') + '</div>';
  }

  async function openChat(chatId) {
    var myEpoch = ++openChatEpoch;
    openChatId = chatId;
    openMessages = [];
    document.body.classList.add('full-chat-active');
    if (msgUnsub) { try { msgUnsub(); } catch (e) {} msgUnsub = null; }
    try {
      var cObj = chats[chatId];
      var otherUid = cObj && (cObj.participants || []).filter(function (u) { return u !== me.uid; })[0];
      if (otherUid && location.pathname.indexOf('social.html') !== -1) {
        var nextUrl = 'social.html?chat=' + encodeURIComponent(otherUid);
        if (location.search.indexOf('chat=') === -1) {
          history.pushState({ rkChat: chatId }, '', nextUrl);
        } else {
          history.replaceState({ rkChat: chatId }, '', nextUrl);
        }
      }
    } catch (e) {}
    renderChatView();
    try { await markChatRead(chatId); } catch (e) { console.error('[social] markChatRead:', e && e.code, e); }
    if (myEpoch !== openChatEpoch) return;
    if (mock) {
      openMessages = (mock.messages[chatId] || []).slice();
      renderChatView();
      return;
    }
    await ensureDb();
    if (myEpoch !== openChatEpoch) return;
    msgUnsub = col('chats').doc(chatId).collection('messages')
      .orderBy('createdAt', 'asc').limitToLast(200)
      .onSnapshot(function (s) {
        if (myEpoch !== openChatEpoch || openChatId !== chatId) return;
        var nextList = [];
        s.forEach(function (d) { var m = d.data(); m.id = d.id; nextList.push(m); });
        openMessages = nextList;
        // Reconcile optimistic pending messages that are now persisted
        if (pendingMessages[chatId] && pendingMessages[chatId].length) {
          pendingMessages[chatId] = pendingMessages[chatId].filter(function (pm) {
            return !nextList.some(function (rm) {
              return rm.sender === pm.sender && rm.text === pm.text && Math.abs((rm.createdAt || 0) - (pm.createdAt || 0)) < 15000;
            });
          });
        }
        markChatRead(chatId).catch(function () {});
        renderChatView();
      }, function (err) {
        console.error('[social] messages listener:', err && err.code, err && err.message, err);
        toast('تعذّر تحميل الرسائل');
      });
  }
  function closeChat(fromPopstate) {
    if (!fromPopstate && history.state && history.state.rkChat && location.search.indexOf('chat=') !== -1) {
      history.back();
      return;
    }
    openChatEpoch++;
    if (openChatId) setTyping(openChatId, false);
    openChatId = null;
    openMessages = [];
    activeTab = 'chats';
    document.body.classList.remove('full-chat-active');
    try {
      if (!fromPopstate && location.pathname.indexOf('social.html') !== -1 && location.search.indexOf('chat=') !== -1) {
        history.replaceState(null, '', 'social.html');
      }
    } catch (e) {}
    if (msgUnsub) { try { msgUnsub(); } catch (e) {} msgUnsub = null; }
    var rxOv = document.querySelector('.rx-bar-overlay'); if (rxOv) rxOv.remove();
    var srOv = document.querySelector('.shared-reader-overlay'); if (srOv) srOv.remove();
    renderSocialPage();
  }
  function handlePopState() {
    var srOv = document.querySelector('.shared-reader-overlay');
    if (srOv) srOv.remove();
    var rxOv = document.querySelector('.rx-bar-overlay');
    if (rxOv) rxOv.remove();
    if (openChatId && location.pathname.indexOf('social.html') !== -1 && location.search.indexOf('chat=') === -1) {
      closeChat(true);
      return true;
    }
    return false;
  }
  function combinedMessages(chatId) {
    var pend = (pendingMessages[chatId] || []);
    return pend.length ? openMessages.concat(pend) : openMessages;
  }
  function msgHTML(m, chat, isNew) {
    var mine = m.sender === me.uid;
    var mid = m.id || ('tmp_' + (m.createdAt || 0));
    var ticks = '';
    if (mine) {
      if (m.pending) {
        ticks = '<span class="msg-ticks" title="جاري الإرسال">◷</span>';
      } else {
        var st = tickState(m, chat, me.uid);
        ticks = '<span class="msg-ticks' + (st === 'read' ? ' read' : '') + '" title="' +
          (st === 'read' ? 'اتقرت' : st === 'delivered' ? 'وصلت' : 'اتبعتت') + '">' +
          (st === 'sent' ? '✓' : '✓✓') + '</span>';
      }
    }
    var time = '<span class="msg-time">' + fmtTime(m.createdAt) + ticks + '</span>';
    var reactTrigger = m.pending ? '' : '<button type="button" class="msg-react-trigger" data-rx-open="' + esc(mid) + '" aria-label="تفاعل" title="تفاعل">☺</button>';
    var inner = '';
    if (m.card || m.type === 'ayah' || m.type === 'hadith' || m.type === 'card') {
      var card = m.card || {};
      var kLabel = card.kindLabel || (m.type === 'ayah' ? 'آية من القرآن الكريم' : m.type === 'hadith' ? 'حديث نبوي' : 'مشاركة من رمضان كريم');
      chatCardsMap[mid] = { kind: m.type, type: m.type, kindLabel: kLabel, text: card.text || m.text || '', ref: card.ref || '' };
      inner = '<div class="msg msg-card ' + (mine ? 'mine' : 'theirs') + '" dir="rtl" role="button" tabindex="0" data-open-card="' + esc(mid) + '"><div class="msg-card-inner">' +
        '<div class="msg-card-kind">' + esc(kLabel) + '</div>' +
        '<div class="msg-card-text" dir="rtl">' + esc(card.text || m.text || '') + '</div>' +
        '<div class="msg-card-ref" dir="rtl">' + esc(card.ref || '') + '</div>' +
        '<div class="msg-card-open-hint"><span>اضغط للفتح</span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><polyline points="15 18 9 12 15 6"/></svg></div>' +
        '</div>' + time + '</div>';
    } else {
      inner = '<div class="msg ' + (mine ? 'mine' : 'theirs') + '" dir="rtl"><span class="msg-body" dir="rtl">' + esc(m.text) + '</span>' + time + '</div>';
    }
    return '<div class="msg-wrap ' + (mine ? 'mine' : 'theirs') + (m.pending ? ' is-pending' : '') + (isNew ? ' is-new' : '') + '" data-msg-id="' + esc(mid) + '">' +
      inner + reactTrigger + reactionsHTML(m) + '</div>';
  }
  function patchChatMessages(chat) {
    var box = document.getElementById('chatMsgs');
    if (!box) return;
    var list = combinedMessages(openChatId);
    if (!list.length) {
      box.innerHTML = '<div class="social-empty">ابدأوا الكلام — ابعت آية أو حديث النهاردة عشان الستريك يبدأ</div>';
      return;
    }
    var emptyEl = box.querySelector('.social-empty');
    if (emptyEl) emptyEl.remove();
    var nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 130;
    var existingMap = {};
    box.querySelectorAll('.msg-wrap[data-msg-id]').forEach(function (el) { existingMap[el.dataset.msgId] = el; });
    var wantedIds = {};
    list.forEach(function (m) {
      var mid = m.id || ('tmp_' + (m.createdAt || 0));
      wantedIds[mid] = true;
      var cur = existingMap[mid];
      var html = msgHTML(m, chat, !cur);
      var sig = (m.pending ? 'P' : 'S') + '|' + (m.text || '') + '|' + JSON.stringify(m.reactions || {}) + '|' + (m.sender === me.uid ? tickState(m, chat, me.uid) : '');
      if (!cur) {
        var holder = document.createElement('div');
        holder.innerHTML = html;
        var node = holder.firstElementChild;
        node.dataset.sig = sig;
        box.appendChild(node);
      } else if (cur.dataset.sig !== sig) {
        var holder2 = document.createElement('div');
        holder2.innerHTML = html;
        var updated = holder2.firstElementChild;
        updated.classList.remove('is-new');
        updated.dataset.sig = sig;
        cur.replaceWith(updated);
      }
    });
    Object.keys(existingMap).forEach(function (oldId) {
      if (!wantedIds[oldId]) existingMap[oldId].remove();
    });
    if (nearBottom) box.scrollTop = box.scrollHeight;
  }
  var lastTypingSentAt = 0;
  async function renderChatView() {
    var root = document.getElementById('socialRoot');
    if (!root || !openChatId) return;
    var page = root.closest('.social-page');
    if (page) page.classList.add('chat-open');
    var chat = chats[openChatId];
    if (!chat) { closeChat(); return; }
    var other = chat.participants.filter(function (u) { return u !== me.uid; })[0];
    var prof = friends[other] || profileCache[other] || await getProfile(other) ||
      { uid: other, displayName: 'مستخدم', username: '' };
    var typing = chat.typing && (Date.now() - (chat.typing[other] || 0) < 6000);
    var typingText = typing ? esc(prof.displayName || '') + ' بيكتب الآن…' : '';

    // CRITICAL: if this exact chat view is already mounted, patch messages incrementally without destroying #chatInput!
    var existingView = root.querySelector('.chat-view[data-chat-id="' + openChatId + '"]');
    var existingMsgs = document.getElementById('chatMsgs');
    var existingInput = document.getElementById('chatInput');
    if (existingView && existingMsgs && existingInput) {
      patchChatMessages(chat);
      var tLine = existingView.querySelector('.typing-line');
      if (tLine) tLine.textContent = typing ? (prof.displayName || '') + ' بيكتب الآن…' : '';
      var pLabel = existingView.querySelector('.chat-head .presence-label');
      if (pLabel) {
        pLabel.className = 'presence-label' + (isOnline(prof) ? ' on' : '');
        pLabel.innerHTML = (typing ? 'بيكتب الآن…' : presenceLabel(prof)) + ' · <span class="social-id">@' + esc(prof.username || '') + '</span>';
      }
      return;
    }

    var allMsgs = combinedMessages(openChatId);
    var msgsHtml = allMsgs.length
      ? allMsgs.map(function (m) { return msgHTML(m, chat, false); }).join('')
      : '<div class="social-empty">ابدأوا الكلام — ابعت آية أو حديث النهاردة عشان الستريك يبدأ</div>';
    var st = getStreakStatus(chat, me.uid, other);
    var streakBanner = '';
    if (st.warning) {
      streakBanner = '<div class="streak-banner is-warning">الستريك هيخلص قريب — ابعتوا لبعض رسالة قبل نهاية اليوم عشان ما يضيعش!</div>';
    } else if (st.canRestore) {
      streakBanner = '<div class="streak-banner is-broken"><span>انقطع الستريك (' + st.prevCount + ' يوم) — متاح استرجاعه خلال 24 ساعة</span>' +
        '<button type="button" class="social-btn social-btn-sm" id="restoreStreakBtn">استرجاع الستريك</button></div>';
    } else if (st.cooldownBlocked) {
      var nextDate = '';
      try { nextDate = new Intl.DateTimeFormat('ar-EG', { day: 'numeric', month: 'short' }).format(new Date(st.nextRestoreAt)); } catch (e) {}
      streakBanner = '<div class="streak-banner is-broken"><span>انقطع الستريك — استخدمت الاسترجاع المجاني، القادم متاح ' + esc(nextDate) + '</span></div>';
    }
    root.innerHTML =
      '<div class="social-card chat-view open" data-chat-id="' + esc(openChatId) + '">' +
      '<div class="chat-head"><button type="button" class="chat-back" id="chatBack" aria-label="رجوع"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="width:18px;height:18px"><polyline points="9 18 15 12 9 6"/></svg></button>' +
      avatarHTML(prof, true) +
      '<div style="flex:1;min-width:0"><div class="social-name">' + esc(prof.displayName || '') + ' ' + streakPill(chat, true) + '</div>' +
      '<div class="presence-label' + (isOnline(prof) ? ' on' : '') + '">' +
      (typing ? 'بيكتب الآن…' : presenceLabel(prof)) + ' · <span class="social-id">@' + esc(prof.username || '') + '</span></div></div></div>' +
      streakBanner +
      '<div class="chat-msgs-wrap"><div class="chat-msgs" id="chatMsgs">' + msgsHtml + '</div>' +
      '<button type="button" class="chat-scroll-down" id="chatScrollDown" hidden aria-label="آخر رسالة"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" style="width:18px;height:18px"><polyline points="6 9 12 15 18 9"/></svg></button></div>' +
      '<div class="typing-line">' + typingText + '</div>' +
      '<div class="chat-compose">' +
      '<button type="button" class="social-btn ghost chat-attach" id="chatAttach" aria-label="ابعت آية أو حديث" title="ابعت آية أو حديث"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" style="width:18px;height:18px"><path d="M12 5v14M5 12h14"/></svg></button>' +
      '<textarea class="social-input" id="chatInput" dir="rtl" rows="1" maxlength="2000" placeholder="اكتب رسالة…"></textarea>' +
      '<button type="button" class="social-btn chat-send" id="chatSend" aria-label="إرسال"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width:17px;height:17px"><path d="M22 2 11 13"/><path d="M22 2 15 22l-4-9-9-4 20-7z"/></svg></button>' +
      '</div></div>';
    var msgs = document.getElementById('chatMsgs');
    var scrollDownBtn = document.getElementById('chatScrollDown');
    msgs.scrollTop = msgs.scrollHeight;
    msgs.addEventListener('scroll', function () {
      var away = msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight > 180;
      if (scrollDownBtn) scrollDownBtn.hidden = !away;
    }, { passive: true });
    if (scrollDownBtn) scrollDownBtn.addEventListener('click', function () {
      msgs.scrollTo({ top: msgs.scrollHeight, behavior: 'smooth' });
    });

    // Interactions inside messages: click shared card, reaction trigger, reaction pill toggle, long-press for reaction bar
    msgs.addEventListener('click', function (ev) {
      var pill = ev.target.closest('[data-rx-toggle]');
      if (pill) { toggleReaction(openChatId, pill.getAttribute('data-msg-id'), pill.getAttribute('data-rx-toggle')); return; }
      var trig = ev.target.closest('[data-rx-open]');
      if (trig) { openReactionBar(openChatId, trig.getAttribute('data-rx-open')); return; }
      var cardEl = ev.target.closest('[data-open-card]');
      if (cardEl) {
        var cData = chatCardsMap[cardEl.getAttribute('data-open-card')];
        if (cData) openSharedCardModal(cData);
      }
    });
    // Prevent native OS Copy/Select menu from hijacking long-press on messages
    var lpTimer = null, lpX = 0, lpY = 0, lpWrap = null, lpFired = false;
    function clearLP() {
      clearTimeout(lpTimer);
      lpTimer = null;
      if (lpWrap) { lpWrap.classList.remove('is-holding'); lpWrap = null; }
    }
    function beginLP(wrap, x, y) {
      if (!wrap) return;
      var mid = wrap.getAttribute('data-msg-id');
      if (!mid || mid.indexOf('tmp_') === 0) return;
      clearLP();
      lpFired = false;
      lpX = x; lpY = y;
      lpWrap = wrap;
      lpWrap.classList.add('is-holding');
      lpTimer = setTimeout(function () {
        lpFired = true;
        setTimeout(function () { lpFired = false; }, 650);
        if (lpWrap) lpWrap.classList.remove('is-holding');
        lpWrap = null;
        lpTimer = null;
        if (navigator.vibrate) try { navigator.vibrate(14); } catch (e) {}
        openReactionBar(openChatId, mid);
      }, 320);
    }
    msgs.addEventListener('contextmenu', function (ev) {
      var wrap = ev.target.closest('.msg-wrap[data-msg-id]');
      if (!wrap) return;
      ev.preventDefault();
      ev.stopPropagation();
      var mid = wrap.getAttribute('data-msg-id');
      if (mid && mid.indexOf('tmp_') !== 0 && !document.querySelector('.rx-bar-overlay')) {
        clearLP();
        openReactionBar(openChatId, mid);
      }
    });
    // Suppress accidental click right after a long-press opened the reaction bar
    msgs.addEventListener('click', function (ev) {
      if (lpFired) { ev.preventDefault(); ev.stopPropagation(); lpFired = false; }
    }, true);
    msgs.addEventListener('touchstart', function (ev) {
      if (ev.touches.length !== 1 || ev.target.closest('button')) return;
      var wrap = ev.target.closest('.msg-wrap[data-msg-id]');
      beginLP(wrap, ev.touches[0].clientX, ev.touches[0].clientY);
    }, { passive: true });
    msgs.addEventListener('touchmove', function (ev) {
      if (lpTimer && ev.touches.length === 1 &&
          (Math.abs(ev.touches[0].clientX - lpX) > 12 || Math.abs(ev.touches[0].clientY - lpY) > 12)) {
        clearLP();
      }
    }, { passive: true });
    msgs.addEventListener('touchend', clearLP, { passive: true });
    msgs.addEventListener('touchcancel', clearLP, { passive: true });
    msgs.addEventListener('pointerdown', function (ev) {
      if (ev.pointerType === 'touch' || ev.button !== 0 || ev.target.closest('button')) return;
      beginLP(ev.target.closest('.msg-wrap[data-msg-id]'), ev.clientX, ev.clientY);
    });
    msgs.addEventListener('pointermove', function (ev) {
      if (ev.pointerType === 'touch') return;
      if (lpTimer && (Math.abs(ev.clientX - lpX) > 10 || Math.abs(ev.clientY - lpY) > 10)) clearLP();
    });
    msgs.addEventListener('pointerup', function (ev) { if (ev.pointerType !== 'touch') clearLP(); });
    msgs.addEventListener('pointercancel', function (ev) { if (ev.pointerType !== 'touch') clearLP(); });
    msgs.addEventListener('dblclick', function (ev) {
      var wrap = ev.target.closest('.msg-wrap[data-msg-id]');
      if (wrap) openReactionBar(openChatId, wrap.getAttribute('data-msg-id'));
    });

    document.getElementById('chatBack').addEventListener('click', function () { closeChat(false); });
    var restoreBtn = document.getElementById('restoreStreakBtn');
    if (restoreBtn) {
      restoreBtn.addEventListener('click', async function () {
        restoreBtn.disabled = true;
        try { await restoreChatStreak(openChatId); }
        catch (e) {
          console.error('[social] restoreStreak:', e && e.code, e);
          toast(e && e.code === 'restore-cooldown' ? 'استخدمت الاسترجاع المجاني هذا الشهر' : 'انتهت مهلة استرجاع الستريك');
          restoreBtn.disabled = false;
        }
      });
    }
    var input = document.getElementById('chatInput');
    function autoGrow() {
      input.style.height = 'auto';
      input.style.height = Math.min(input.scrollHeight, 110) + 'px';
    }
    var send = async function () {
      var text = input.value.trim();
      if (!text) return;
      var targetChatId = openChatId;
      input.value = '';
      autoGrow();
      lastTypingSentAt = 0;
      // Optimistic instant display
      var tmpId = 'tmp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5);
      var opt = { id: tmpId, sender: me.uid, type: 'text', text: text, createdAt: Date.now(), pending: true };
      pendingMessages[targetChatId] = pendingMessages[targetChatId] || [];
      pendingMessages[targetChatId].push(opt);
      patchChatMessages(chats[targetChatId]);
      var box = document.getElementById('chatMsgs');
      if (box) box.scrollTop = box.scrollHeight;
      try {
        await sendMessage(targetChatId, 'text', text);
      } catch (e) {
        pendingMessages[targetChatId] = (pendingMessages[targetChatId] || []).filter(function (x) { return x.id !== tmpId; });
        patchChatMessages(chats[targetChatId]);
        toast('الرسالة ما اتبعتتش — جرّب تاني');
        input.value = text;
        autoGrow();
      }
      if (mock) renderChatView();
    };
    document.getElementById('chatSend').addEventListener('click', send);
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
    });
    input.addEventListener('input', function () {
      autoGrow();
      var now = Date.now();
      if (now - lastTypingSentAt > 2500) {
        lastTypingSentAt = now;
        setTyping(openChatId, true);
      }
      if (typingTimer) clearTimeout(typingTimer);
      typingTimer = setTimeout(function () { lastTypingSentAt = 0; setTyping(openChatId, false); }, 3500);
    });
    document.getElementById('chatAttach').addEventListener('click', function () {
      openCardPicker(openChatId);
    });
  }

  /* ---------- ayah / hadith card picker + share-to-friend ---------- */
  var hadithCache = null;
  async function randomHadithCard() {
    if (!hadithCache) {
      var res = await fetch('data/hadith-short.json');
      hadithCache = await res.json();
    }
    var h = hadithCache[Math.floor(Math.random() * hadithCache.length)];
    return { text: h.text, ref: h.source || 'حديث نبوي' };
  }
  async function ayahCard(ref) { // ref: number 1..6236 or "surah:ayah"
    var res = await fetchWithTimeout(
      'https://api.alquran.cloud/v1/ayah/' + ref + '/quran-uthmani', {}, 12000);
    var data = await res.json();
    var d = data.data;
    return {
      text: d.text,
      ref: 'سورة ' + d.surah.name.replace(/^سورة\s*/, '') + ' — الآية ' + d.numberInSurah
    };
  }
  function openCardPicker(chatId) {
    var wrap = document.createElement('div');
    wrap.className = 'social-overlay';
    wrap.innerHTML = '<div class="social-sheet" role="dialog" aria-label="ابعت آية أو حديث">' +
      '<h3>ابعت آية أو حديث</h3><p class="hint">هيتبعت كبطاقة جميلة في الشات.</p>' +
      '<div class="picker-grid">' +
      '<button type="button" class="picker-opt" data-pick="random-ayah">آية عشوائية</button>' +
      '<button type="button" class="picker-opt" data-pick="random-hadith">حديث عشوائي</button></div>' +
      '<label>أو آية معينة (رقم السورة : رقم الآية)</label>' +
      '<div class="social-search"><input class="social-input" id="ayahRefInput" dir="ltr" style="text-align:left" placeholder="2:255">' +
      '<button type="button" class="social-btn" id="ayahRefBtn">إرسال الآية</button></div>' +
      '<p class="social-error" id="pickerError"></p>' +
      '<button type="button" class="social-btn ghost" id="pickerClose" style="width:100%">إلغاء</button></div>';
    document.body.appendChild(wrap);
    var close = function () { wrap.remove(); };
    wrap.addEventListener('click', function (e) { if (e.target === wrap) close(); });
    document.getElementById('pickerClose').addEventListener('click', close);
    async function deliver(kind, cardPromise) {
      var err = document.getElementById('pickerError');
      err.textContent = 'جاري التجهيز…';
      try {
        var card = await cardPromise;
        await sendMessage(chatId, kind, '', card);
        close();
        if (mock) renderChatView();
      } catch (e) { err.textContent = 'معرفناش نجيبها — اتأكد من النت أو الرقم وجرّب تاني'; }
    }
    wrap.querySelector('[data-pick="random-ayah"]').addEventListener('click', function () {
      deliver('ayah', ayahCard(1 + Math.floor(Math.random() * 6236)));
    });
    wrap.querySelector('[data-pick="random-hadith"]').addEventListener('click', function () {
      deliver('hadith', randomHadithCard());
    });
    document.getElementById('ayahRefBtn').addEventListener('click', function () {
      var ref = document.getElementById('ayahRefInput').value.trim();
      if (!/^\d{1,3}:\d{1,3}$/.test(ref)) {
        document.getElementById('pickerError').textContent = 'اكتبها كده: 2:255';
        return;
      }
      deliver('ayah', ayahCard(ref));
    });
  }

  var KIND_LABELS = {
    ayah: 'آية من القرآن الكريم', hadith: 'حديث نبوي', dhikr: 'ذكر',
    dua: 'دعاء', name: 'اسم من أسماء الله الحسنى', story: 'من السيرة',
    card: 'مشاركة من رمضان كريم', sadaqah: 'صدقة جارية',
    achievement: 'إنجاز', radio: 'إذاعة وقراء', page: 'من رمضان كريم'
  };
  // Friend-picker share sheet: anything he likes, send it to friends.
  function shareCard(kind, text, ref) {
    kind = kind || 'card';
    text = String(text || '').trim();
    if (!text) { toast('مفيش محتوى يتبعت'); return; }
    var kindLabel = KIND_LABELS[kind] || KIND_LABELS.card;
    var uids = Object.keys(friends).sort(function (a, b) {
      var oa = isOnline(friends[a]) ? 0 : 1, ob = isOnline(friends[b]) ? 0 : 1;
      if (oa !== ob) return oa - ob;
      return String(friends[a].displayName || '').localeCompare(String(friends[b].displayName || ''), 'ar');
    });
    var wrap = document.createElement('div');
    wrap.className = 'social-overlay share-overlay';
    function friendRow(uid) {
      var p = friends[uid];
      return '<button type="button" class="share-friend" data-send-to="' + uid + '">' +
        avatarHTML(p) +
        '<span class="share-friend-meta"><span class="social-name">' + esc(p.displayName || '') + '</span>' +
        '<span class="presence-label' + (isOnline(p) ? ' on' : '') + '">' + presenceLabel(p) +
        ' · <span class="social-id">@' + esc(p.username || '') + '</span></span></span>' +
        '<span class="share-send-ic" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width:17px;height:17px"><path d="M22 2 11 13"/><path d="M22 2 15 22l-4-9-9-4 20-7z"/></svg></span></button>';
    }
    var list = (me && myProfile)
      ? (uids.length ? uids.map(friendRow).join('')
        : '<div class="social-empty">لسه مفيش أصدقاء — ضيف صحابك من صفحة الرسائل بالـID بتاعهم وهتقدر تبعتلهم أي حاجة تعجبك</div>')
      : '<div class="social-empty">سجّل دخولك واعمل بروفايلك الأول عشان تبعت لصحابك</div>';
    wrap.innerHTML = '<div class="social-sheet share-sheet" role="dialog" aria-label="ابعتها لحد من صحابك">' +
      '<div class="share-grab" aria-hidden="true"></div>' +
      '<h3>ابعتها لحد من صحابك</h3>' +
      '<div class="share-preview"><div class="msg-card-kind">' + esc(kindLabel) + '</div>' +
      '<div class="share-preview-text">' + esc(text.slice(0, 280)) + '</div>' +
      (ref ? '<div class="msg-card-ref">' + esc(ref) + '</div>' : '') + '</div>' +
      (uids.length > 0 ? '<input class="social-input share-search" id="shareFriendSearch" placeholder="دوّر على صديق بالاسم أو @username">' : '') +
      '<div class="share-friends" id="shareFriends">' + list + '</div>' +
      '<div class="share-external">' +
      '<button type="button" class="social-btn ghost" id="shareClose">إغلاق</button></div></div>';
    document.body.appendChild(wrap);
    requestAnimationFrame(function () { wrap.classList.add('show'); });
    var close = function () { wrap.remove(); };
    wrap.addEventListener('click', function (e) { if (e.target === wrap) close(); });
    document.getElementById('shareClose').addEventListener('click', close);
    var search = document.getElementById('shareFriendSearch');
    if (search) search.addEventListener('input', function () {
      var q = search.value.trim().toLowerCase();
      wrap.querySelectorAll('[data-send-to]').forEach(function (row) {
        var p = friends[row.dataset.sendTo] || {};
        var hay = ((p.displayName || '') + ' @' + (p.username || '')).toLowerCase();
        row.style.display = !q || hay.indexOf(q) !== -1 ? '' : 'none';
      });
    });
    wrap.querySelectorAll('[data-send-to]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        btn.disabled = true;
        btn.classList.add('sending');
        try {
          var chatId = await ensureChat(btn.dataset.sendTo);
          await sendMessage(chatId, kind === 'ayah' || kind === 'hadith' ? kind : 'card', '',
            { text: text, ref: ref || '', kindLabel: kindLabel });
          var p = friends[btn.dataset.sendTo];
          close();
          toast('اتبعتت لـ' + ((p && p.displayName) || 'صديقك'));
        } catch (e) { btn.disabled = false; btn.classList.remove('sending'); toast('ما اتبعتتش — جرّب تاني'); }
      });
    });
  }

  // Unified Share triggers ONLY for modals/cards that don't have a Share button yet.
  // Duplicate "ابعت لصديق" buttons have been removed everywhere.
  function shareIconSVG() {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/></svg>';
  }
  function triggerUnifiedShare(kind, text, ref) {
    if (typeof window.openUnifiedShareSheet === 'function') {
      window.openUnifiedShareSheet({ kind: kind, text: text, source: ref, storyShare: true });
    } else {
      shareCard(kind, text, ref);
    }
  }
  function scanShareTargets() {
    // Clean up any legacy injected "ابعت لصديق" buttons if present
    document.querySelectorAll('.share-to-friend-btn').forEach(function (el) { el.remove(); });

    // names of Allah meaning modal (single unified Share button)
    var nameModal = document.getElementById('nameMeaningModal');
    if (nameModal && !nameModal.dataset.unifiedShare) {
      nameModal.dataset.unifiedShare = '1';
      var nb = document.createElement('button');
      nb.type = 'button'; nb.className = 'unified-share-trigger unified-share-modal-btn';
      nb.innerHTML = shareIconSVG() + '<span>مشاركة</span>';
      nb.addEventListener('click', function () {
        var t = document.getElementById('nameMeaningTitle');
        var x = document.getElementById('nameMeaningText');
        triggerUnifiedShare('name',
          (t ? t.textContent.trim() + '\n' : '') + (x ? x.textContent.trim() : ''),
          'أسماء الله الحسنى');
      });
      (nameModal.querySelector('.name-modal-card, .name-meaning-card, .glass-effect, div') || nameModal).appendChild(nb);
    }
    // seerah / prophet / sahaba detail modal (single unified Share button)
    var detail = document.getElementById('detailModal');
    if (detail && !detail.dataset.unifiedShare) {
      detail.dataset.unifiedShare = '1';
      var db2 = document.createElement('button');
      db2.type = 'button'; db2.className = 'unified-share-trigger unified-share-modal-btn';
      db2.innerHTML = shareIconSVG() + '<span>مشاركة</span>';
      db2.addEventListener('click', function (ev) {
        ev.stopPropagation();
        var content = document.getElementById('modalContent') || detail;
        triggerUnifiedShare('story',
          content.textContent.trim().replace(/\s+/g, ' ').slice(0, 600),
          'السيرة والأنبياء');
      });
      (detail.querySelector('.modal-content, .glass-effect, #modalContent') || detail).appendChild(db2);
    }
    // tracker streak card (single unified Share button)
    var streakCard = document.getElementById('streakCard');
    if (streakCard && !streakCard.dataset.unifiedShare) {
      streakCard.dataset.unifiedShare = '1';
      var tb = document.createElement('button');
      tb.type = 'button'; tb.className = 'unified-share-trigger';
      tb.innerHTML = shareIconSVG() + '<span>مشاركة إنجازك</span>';
      tb.addEventListener('click', function () {
        var n = document.getElementById('streakCount');
        triggerUnifiedShare('achievement',
          'ستريك مسار رمضان بتاعي وصل ' + (n ? n.textContent.trim() : '0') + ' يوم متتالية. تعالى نكمل مع بعض ونبعت لبعض آية أو حديث كل يوم.',
          'مسار رمضان — رمضان كريم');
      });
      streakCard.appendChild(tb);
    }
  }

  /* ---------- boot ---------- */
  async function onAuth(user) {
    me = user;
    if (!user) { myProfile = null; stopSocial(); return; }
    var p = null;
    if (mock) p = mock.profiles[user.uid] || null;
    else {
      await ensureDb();
      if (db) {
        try {
          var snap = await col('profiles').doc(user.uid).get();
          p = snap.exists ? snap.data() : null;
        } catch (e) { /* rules not redeployed yet: setup will surface it */ }
      }
    }
    myProfile = p;
    if (p) {
      profileCache[user.uid] = p;
      startSocial();
      renderSocialPage();
      handleDeepLink();
    } else {
      showProfileSetup();
    }
  }
  async function handleDeepLink() {
    var params = new URLSearchParams(location.search);
    var add = params.get('add');
    var chatUid = params.get('chat');
    if (add && document.getElementById('socialRoot')) {
      activeTab = 'search';
      renderSocialPage();
      var input = document.getElementById('searchInput');
      if (input) {
        input.value = add;
        document.getElementById('searchBtn').click();
      }
    }
    if (chatUid && document.getElementById('socialRoot')) {
      var id = await ensureChat(chatUid);
      openChat(id);
    }
  }
  function boot() {
    if (!document.querySelector('link[href*="css/social.css"]')) {
      var link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = 'css/social.css?v=nafha57';
      document.head.appendChild(link);
    }
    scanShareTargets();
    var scanTimer = null;
    new MutationObserver(function () {
      if (scanTimer) clearTimeout(scanTimer);
      scanTimer = setTimeout(scanShareTargets, 400);
    }).observe(document.body, { childList: true, subtree: true });
    if (mock && mock.user) { onAuth(mock.user); return; }
    document.addEventListener('authStateChanged', function (e) { onAuth(e.detail.user); });
    if (window.RamadanAuth && RamadanAuth.user()) onAuth(RamadanAuth.user());
    window.addEventListener('spaPageUnload', function () {
      if (openChatId) {
        openChatEpoch++;
        setTyping(openChatId, false);
        openChatId = null;
        openMessages = [];
        document.body.classList.remove('full-chat-active');
        if (msgUnsub) { try { msgUnsub(); } catch (e) {} msgUnsub = null; }
      }
      var rxOv = document.querySelector('.rx-bar-overlay'); if (rxOv) rxOv.remove();
      var srOv = document.querySelector('.shared-reader-overlay'); if (srOv) srOv.remove();
    });
    window.addEventListener('spaPageLoaded', function () {
      scanShareTargets();
      renderBadge();
      if (document.getElementById('socialRoot')) renderSocialPage();
    });
  }
  window.RamadanSocial = {
    shareCard: shareCard,
    shareContent: shareCard,
    openCardPicker: openCardPicker,
    handlePopState: handlePopState,
    profile: function () { return myProfile; },
    badge: totalBadge,
    _test: {
      onAuth: onAuth, sendRequest: sendRequest, respondRequest: respondRequest,
      ensureChat: ensureChat, sendMessage: sendMessage, openChat: openChat,
      searchByUsername: searchByUsername, setBlock: setBlock,
      state: function () {
        return { friends: friends, requestsIn: requestsIn, chats: chats, myProfile: myProfile };
      }
    }
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
