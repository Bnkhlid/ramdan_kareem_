/**
 * الحساب والمزامنة — Firebase Auth (email/password + Google) and
 * per-user Firestore sync for the Ramadan tracker + bookmarks.
 *
 * Registration is MANDATORY (Mohamed, 2026-12-28): signed-out visitors
 * see a full-screen auth gate and cannot enter the site. Email
 * verification is allow-entry + prompt-to-verify (banner with resend),
 * not a hard block. Local data still merges into the account on login.
 * On sign-in, local and cloud data are MERGED — local data is never
 * lost: tracker days merge last-write-wins per day (day.u timestamp),
 * bookmarks union by type+id. After that, changes sync both ways
 * (Firestore offline persistence + local fallback).
 */
(function () {
  'use strict';
  if (typeof window !== 'undefined' && window.RamadanAuth) return;

  var SDK = 'https://www.gstatic.com/firebasejs/10.14.1/';
  var user = null;
  var db = null;
  var authReady = null;
  var unsubscribers = [];
  var pushTimer = null;
  var bookmarksHash = '';
  var bookmarksPoll = null;
  var authResolved = false;

  function config() {
    var c = window.RAMADAN_FIREBASE_CONFIG;
    return (c && c.apiKey && c.projectId) ? c : null;
  }
  function configured() { return !!config(); }

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = src; s.onload = resolve; s.onerror = reject;
      document.head.appendChild(s);
    });
  }

  function ensureFirebase() {
    if (authReady) return authReady;
    if (!configured()) return Promise.resolve(false);
    authReady = (async function () {
      if (!window.firebase) {
        await loadScript(SDK + 'firebase-app-compat.js');
        await loadScript(SDK + 'firebase-auth-compat.js');
        await loadScript(SDK + 'firebase-firestore-compat.js');
      }
      if (!firebase.apps.length) firebase.initializeApp(config());
      db = firebase.firestore();
      try { await db.enablePersistence({ synchronizeTabs: true }); } catch (e) { /* multi-tab/unsupported: online-only sync */ }
      firebase.auth().onAuthStateChanged(function (u) {
        user = u;
        authResolved = true;
        renderSlot();
        applyGate();
        document.dispatchEvent(new CustomEvent('authStateChanged', { detail: { user: u } }));
        if (u) startSync(); else stopSync();
      });
      return true;
    })().catch(function (e) {
      console.warn('Firebase init failed', e);
      authResolved = true;
      showGate('تعذر الاتصال بخدمة تسجيل الدخول — اتأكد من النت وجرّب تاني');
      authReady = null;
      return false;
    });
    return authReady;
  }

  /* ================= Merge logic (pure, exported for tests) ================= */

  function mergeTracker(local, remote) {
    if (!local) return remote;
    if (!remote) return local;
    var out = JSON.parse(JSON.stringify(local));
    out.days = out.days || {};
    var remoteDays = remote.days || {};
    Object.keys(remoteDays).forEach(function (d) {
      var r = remoteDays[d];
      var l = out.days[d];
      if (!l) { out.days[d] = r; return; }
      var lu = l.u || 0, ru = r.u || 0;
      if (ru > lu) out.days[d] = r;
      else if (ru === lu) {
        // Tie (e.g. legacy data without timestamps): union, lose nothing.
        var merged = { t: Object.assign({}, r.t || {}, l.t || {}), u: lu };
        merged.note = l.note || r.note || undefined;
        if (l.missed || r.missed) merged.missed = 1;
        if (!merged.note) delete merged.note;
        out.days[d] = merged;
      }
    });
    if ((remote.metaU || 0) > (local.metaU || 0)) {
      out.khatmahTarget = remote.khatmahTarget;
      out.pagesRead = remote.pagesRead;
      out.khatmahCount = remote.khatmahCount;
      out.metaU = remote.metaU;
    }
    return out;
  }

  function bookmarkKey(b) {
    return (b.type || '') + ':' + (b.id != null ? b.id : (b.text || '').slice(0, 80));
  }

  function mergeBookmarks(local, remote) {
    var seen = {};
    var out = [];
    (remote || []).concat(local || []).forEach(function (b) {
      var k = bookmarkKey(b);
      if (!seen[k]) { seen[k] = 1; out.push(b); }
    });
    return out;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { mergeTracker: mergeTracker, mergeBookmarks: mergeBookmarks };
  }
  if (typeof window === 'undefined') return;

  /* ================= Sync ================= */

  function trackerYears() {
    var years = [];
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var m = /^ramadan_(\d{4})_state_v2$/.exec(localStorage.key(i) || '');
        if (m) years.push(m[1]);
      }
    } catch (e) {}
    if (!years.length) years.push(String(new Date().getFullYear()));
    return years;
  }

  function localTracker(year) {
    try { return JSON.parse(localStorage.getItem('ramadan_' + year + '_state_v2') || 'null'); }
    catch (e) { return null; }
  }

  function saveLocalTracker(year, state) {
    try { localStorage.setItem('ramadan_' + year + '_state_v2', JSON.stringify(state)); } catch (e) {}
    if (window.__trackerModule && window.__trackerModule.store.year === parseInt(year, 10)) {
      window.__trackerModule.init(); // re-render with merged data
    }
  }

  function docRef(name) {
    return db.collection('users').doc(user.uid).collection('data').doc(name);
  }

  async function syncTrackerYear(year) {
    var ref = docRef('tracker_' + year);
    var snap = await ref.get();
    var remote = snap.exists ? snap.data().state : null;
    var merged = mergeTracker(localTracker(year), remote);
    if (merged) {
      saveLocalTracker(year, merged);
      await ref.set({ state: merged, updatedAt: Date.now() }, { merge: true });
    }
    var unsub = ref.onSnapshot(function (s) {
      if (!s.exists || s.metadata.hasPendingWrites) return;
      var remoteState = s.data().state;
      var mergedNow = mergeTracker(localTracker(year), remoteState);
      if (JSON.stringify(mergedNow) !== JSON.stringify(localTracker(year))) {
        saveLocalTracker(year, mergedNow);
      }
    }, function () { /* offline: local fallback keeps working */ });
    unsubscribers.push(unsub);
  }

  function localBookmarks() {
    try { return JSON.parse(localStorage.getItem('ramadan_bookmarks') || '[]'); } catch (e) { return []; }
  }

  async function syncBookmarks() {
    var ref = docRef('bookmarks');
    var snap = await ref.get();
    var remote = snap.exists ? (snap.data().items || []) : [];
    var merged = mergeBookmarks(localBookmarks(), remote);
    try { localStorage.setItem('ramadan_bookmarks', JSON.stringify(merged)); } catch (e) {}
    bookmarksHash = JSON.stringify(merged);
    await ref.set({ items: merged, updatedAt: Date.now() }, { merge: true });
    var unsub = ref.onSnapshot(function (s) {
      if (!s.exists || s.metadata.hasPendingWrites) return;
      var items = s.data().items || [];
      var mergedNow = mergeBookmarks(localBookmarks(), items);
      if (JSON.stringify(mergedNow) !== JSON.stringify(localBookmarks())) {
        try { localStorage.setItem('ramadan_bookmarks', JSON.stringify(mergedNow)); } catch (e) {}
        bookmarksHash = JSON.stringify(mergedNow);
        document.dispatchEvent(new CustomEvent('bookmarksSynced'));
      }
    }, function () {});
    unsubscribers.push(unsub);
    // Local bookmark edits happen in several pages without a shared API:
    // watch for changes cheaply and push them.
    if (bookmarksPoll) clearInterval(bookmarksPoll);
    bookmarksPoll = setInterval(function () {
      var current = JSON.stringify(localBookmarks());
      if (current !== bookmarksHash) {
        bookmarksHash = current;
        if (user && db) docRef('bookmarks').set({ items: localBookmarks(), updatedAt: Date.now() }, { merge: true }).catch(function () {});
      }
    }, 4000);
  }

  async function startSync() {
    if (!db || !user) return;
    try {
      await db.collection('users').doc(user.uid).set({
        name: user.displayName || '', email: user.email || '',
        photoURL: user.photoURL || '', updatedAt: Date.now()
      }, { merge: true });
      for (var i = 0; i < trackerYears().length; i++) await syncTrackerYear(trackerYears()[i]);
      await syncBookmarks();
      setSyncStatus('متزامن مع حسابك ✓');
    } catch (e) {
      console.warn('Sync failed, local data intact', e);
      setSyncStatus('المزامنة متوقفة مؤقتاً — بياناتك محفوظة على الجهاز');
    }
  }

  function stopSync() {
    unsubscribers.forEach(function (u) { try { u(); } catch (e) {} });
    unsubscribers = [];
    if (bookmarksPoll) { clearInterval(bookmarksPoll); bookmarksPoll = null; }
  }

  // Push tracker changes (debounced) after the tracker persists locally.
  window.addEventListener('trackerStatePersisted', function (e) {
    if (!user || !db) return;
    var year = String(e.detail.year);
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = setTimeout(function () {
      var state = localTracker(year);
      if (state) {
        docRef('tracker_' + year).set({ state: state, updatedAt: Date.now() }, { merge: true })
          .then(function () { setSyncStatus('متزامن مع حسابك ✓'); })
          .catch(function () { setSyncStatus('هيتزامن لما النت يرجع'); });
      }
    }, 1200);
  });

  function setSyncStatus(text) {
    var el = document.getElementById('syncStatus');
    if (el) el.textContent = text;
    window.__syncStatus = text;
  }

  /* ================= UI: top-bar slot + auth modal ================= */

  function initials(u) {
    var name = (u && (u.displayName || u.email)) || '؟';
    return name.trim().charAt(0).toUpperCase();
  }

  function renderSlot() {
    var slot = document.getElementById('auth-slot');
    if (!slot) return;
    if (user) {
      // Designed initial in site identity — Google's default teal-letter
      // photo clashed with the violet/sky identity (Mohamed: "حرف ال m
      // مش متظبط في الشكل"), so the top bar always shows our initial.
      slot.innerHTML = '<a href="account.html" class="auth-avatar" aria-label="حسابي" title="' +
        (user.displayName || user.email || 'حسابي') + '"><span class="auth-avatar-initial">' +
        initials(user) + '</span><span class="auth-avatar-dot" aria-hidden="true"></span></a>';
    } else {
      slot.innerHTML = '<button type="button" class="auth-login-btn" id="authLoginBtn">تسجيل الدخول</button>';
      var btn = document.getElementById('authLoginBtn');
      if (btn) btn.addEventListener('click', openModal);
    }
  }

  var ERROR_AR = {
    'auth/invalid-email': 'البريد الإلكتروني مش صحيح',
    'auth/user-not-found': 'مفيش حساب بالبريد ده — اعمل حساب جديد',
    'auth/wrong-password': 'كلمة المرور غلط',
    'auth/invalid-credential': 'البريد أو كلمة المرور غلط',
    'auth/email-already-in-use': 'البريد ده مسجل قبل كده — سجّل دخول',
    'auth/weak-password': 'كلمة المرور ضعيفة — ٦ حروف على الأقل',
    'auth/popup-closed-by-user': 'اتقفلت نافذة جوجل قبل ما تكمل',
    'auth/network-request-failed': 'مفيش نت — جرّب تاني لما الاتصال يرجع',
    'auth/too-many-requests': 'محاولات كتير — استنى شوية وجرّب تاني',
    'auth/operation-not-allowed': 'تسجيل الدخول لسه مش مفعّل من إعدادات المشروع',
    'auth/configuration-not-found': 'تسجيل الدخول لسه مش مفعّل من إعدادات المشروع',
    'auth/unauthorized-domain': 'الدومين ده مش مضاف في الدومينات المسموحة في إعدادات Firebase'
  };

  /* ================= Mandatory auth gate =================
   * Signed out = full-screen landing (mascot + login/register/Google),
   * no guest entry. The overlay sits over whatever page was opened, so
   * deep links survive: after login the gate lifts on the same page.
   * Email verification: entry allowed, prompt banner with resend. */

  function gateHTML(loading, notice) {
    return '<div class="auth-gate-inner">' +
      '<div class="auth-gate-mascot"><img src="images/assistant-mascot.webp" alt="" onerror="this.onerror=null;this.src=\'images/assistant-mascot.png\'">' +
      '<span class="auth-gate-glow" aria-hidden="true"></span></div>' +
      '<h1 class="auth-gate-title">رمضان كريم</h1>' +
      '<p class="auth-gate-sub">أهلاً بيك. سجّل دخولك أو اعمل حساب عشان تدخل، ' +
      'ومسارك وستريكك ومفضلتك يتحفظوا ويتزامنوا على كل أجهزتك.</p>' +
      (loading
        ? '<div class="auth-gate-loading" role="status"><span class="auth-gate-spinner"></span>جاري التحقق من حسابك…</div>'
        : '<div class="auth-tabs" role="tablist">' +
          '<button type="button" data-auth-tab="login" class="is-active">تسجيل الدخول</button>' +
          '<button type="button" data-auth-tab="register">حساب جديد</button></div>' +
          '<form id="authForm">' +
          '<input type="text" id="authName" placeholder="الاسم" autocomplete="name" class="auth-input" style="display:none">' +
          '<input type="email" id="authEmail" placeholder="البريد الإلكتروني" autocomplete="email" required class="auth-input">' +
          '<input type="password" id="authPassword" placeholder="كلمة المرور" autocomplete="current-password" required class="auth-input">' +
          '<p class="auth-error" id="authError" role="alert">' + (notice || '') + '</p>' +
          '<button type="submit" class="auth-submit" id="authSubmit">تسجيل الدخول</button>' +
          '<button type="button" class="auth-guest" id="authForgot">نسيت كلمة المرور؟</button></form>' +
          '<div class="auth-divider"><span>أو</span></div>' +
          '<button type="button" class="auth-google" id="authGoogle">' +
          '<svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true"><path fill="#4285F4" d="M23.5 12.3c0-.9-.1-1.5-.3-2.2H12v4.1h6.5c-.1 1.1-.8 2.7-2.4 3.8l3.7 2.9c2.2-2.1 3.7-5.1 3.7-8.6z"/><path fill="#34A853" d="M12 24c3.2 0 5.9-1.1 7.9-2.9l-3.7-2.9c-1 .7-2.4 1.2-4.2 1.2-3.2 0-5.9-2.1-6.8-5L1.3 17.2C3.3 21.2 7.3 24 12 24z"/><path fill="#FBBC05" d="M5.2 14.4c-.2-.7-.4-1.5-.4-2.4s.1-1.7.4-2.4L1.3 6.8C.5 8.4 0 10.1 0 12s.5 3.6 1.3 5.2l3.9-2.8z"/><path fill="#EA4335" d="M12 4.7c1.8 0 3 .8 3.7 1.4l3.3-3.2C17.9 1.1 15.2 0 12 0 7.3 0 3.3 2.8 1.3 6.8l3.9 2.8c.9-2.8 3.6-4.9 6.8-4.9z"/></svg>' +
          '<span>المتابعة بجوجل</span></button>') +
      '</div>';
  }

  function showGate(notice) {
    document.documentElement.classList.remove('auth-pending');
    document.documentElement.classList.add('auth-gated');
    var gate = document.getElementById('authGate');
    if (!gate) {
      gate = document.createElement('div');
      gate.id = 'authGate';
      gate.className = 'auth-gate';
      gate.setAttribute('role', 'dialog');
      gate.setAttribute('aria-label', 'تسجيل الدخول مطلوب');
      document.body.appendChild(gate);
    }
    gate.innerHTML = gateHTML(!authResolved, notice);
    if (authResolved) wireGateForm(gate);
  }

  function hideGate() {
    document.documentElement.classList.remove('auth-pending', 'auth-gated');
    var gate = document.getElementById('authGate');
    if (gate) gate.remove();
  }

  function applyGate() {
    if (user) { hideGate(); renderVerifyBanner(); }
    else { removeVerifyBanner(); showGate(); }
  }

  /* Email verification: allow entry, prompt with one-tap resend. */
  function renderVerifyBanner() {
    removeVerifyBanner();
    if (!user || user.emailVerified) return;
    var providers = (user.providerData || []).map(function (p) { return p.providerId; });
    if (providers.indexOf('password') === -1) return; // Google accounts are verified
    var bar = document.createElement('div');
    bar.id = 'verifyBanner';
    bar.className = 'verify-banner';
    bar.innerHTML = '<span>فعّل بريدك الإلكتروني عشان حسابك يبقى مؤكد.</span>' +
      '<button type="button" id="verifyResend">إعادة إرسال رابط التفعيل</button>' +
      '<button type="button" id="verifyDismiss" aria-label="إخفاء">✕</button>';
    document.body.appendChild(bar);
    document.getElementById('verifyResend').addEventListener('click', async function () {
      this.disabled = true;
      try { await resendVerification(); this.textContent = 'اتبعت ✓ شوف بريدك'; }
      catch (e) { this.textContent = 'حاول تاني بعد شوية'; this.disabled = false; }
    });
    document.getElementById('verifyDismiss').addEventListener('click', removeVerifyBanner);
  }
  function removeVerifyBanner() {
    var bar = document.getElementById('verifyBanner');
    if (bar) bar.remove();
  }

  function wireGateForm(wrap) {
    var mode = 'login';
    wrap.querySelectorAll('[data-auth-tab]').forEach(function (tab) {
      tab.addEventListener('click', function () {
        mode = tab.dataset.authTab;
        wrap.querySelectorAll('[data-auth-tab]').forEach(function (t) { t.classList.toggle('is-active', t === tab); });
        document.getElementById('authName').style.display = mode === 'register' ? '' : 'none';
        document.getElementById('authSubmit').textContent = mode === 'register' ? 'إنشاء الحساب والدخول' : 'تسجيل الدخول';
        document.getElementById('authPassword').autocomplete = mode === 'register' ? 'new-password' : 'current-password';
      });
    });

    function showError(err) {
      var el = document.getElementById('authError');
      if (el) { el.style.color = ''; el.textContent = ERROR_AR[err && err.code] || 'حصلت مشكلة — جرّب تاني'; }
    }

    document.getElementById('authForm').addEventListener('submit', async function (e) {
      e.preventDefault();
      var email = document.getElementById('authEmail').value.trim();
      var pass = document.getElementById('authPassword').value;
      var name = document.getElementById('authName').value.trim();
      var submit = document.getElementById('authSubmit');
      submit.disabled = true;
      try {
        await ensureFirebase();
        if (mode === 'register') {
          var cred = await firebase.auth().createUserWithEmailAndPassword(email, pass);
          if (name) await cred.user.updateProfile({ displayName: name });
          try { await cred.user.sendEmailVerification(); } catch (e) { /* banner offers resend */ }
          if (window.RamadanAnalytics) RamadanAnalytics.track('sign_up', { method: 'email' });
        } else {
          await firebase.auth().signInWithEmailAndPassword(email, pass);
          if (window.RamadanAnalytics) RamadanAnalytics.track('login', { method: 'email' });
        }
        // onAuthStateChanged lifts the gate on this same page (deep link kept)
      } catch (err) { showError(err); submit.disabled = false; }
    });

    document.getElementById('authForgot').addEventListener('click', async function () {
      var email = document.getElementById('authEmail').value.trim();
      var errEl = document.getElementById('authError');
      if (!email) { if (errEl) errEl.textContent = 'اكتب بريدك الإلكتروني الأول وبعدين دوس نسيت كلمة المرور'; return; }
      try {
        await ensureFirebase();
        await firebase.auth().sendPasswordResetEmail(email);
        if (errEl) { errEl.style.color = '#A5DDFB'; errEl.textContent = 'اتبعت رابط استعادة كلمة المرور على بريدك ✓'; }
      } catch (err) { showError(err); }
    });

    document.getElementById('authGoogle').addEventListener('click', async function () {
      this.disabled = true;
      try {
        await ensureFirebase();
        await firebase.auth().signInWithPopup(new firebase.auth.GoogleAuthProvider());
        if (window.RamadanAnalytics) RamadanAnalytics.track('login', { method: 'google' });
      } catch (err) { showError(err); this.disabled = false; }
    });
  }

  // Legacy entry point (account page etc.): signed out -> the gate;
  // signed in -> nothing to open.
  function openModal() { if (!user) showGate(); }
  function closeModal() { /* gate only lifts on sign-in */ }

  async function logout() {
    var prevUid = user && user.uid;
    if (prevUid && window.RamadanPush && typeof window.RamadanPush.unregisterOnLogout === 'function') {
      try { await window.RamadanPush.unregisterOnLogout(prevUid); } catch (e) {}
    }
    stopSync();
    if (configured() && window.firebase) {
      try { await firebase.auth().signOut(); } catch (e) {}
    }
    user = null;
    renderSlot();
    applyGate(); // logout returns to the mandatory gate
    document.dispatchEvent(new CustomEvent('authStateChanged', { detail: { user: null } }));
  }

  async function resendVerification() {
    if (!user) return false;
    await user.sendEmailVerification();
    return true;
  }

  async function deleteAccount(password) {
    if (!user || !db) return false;
    // Re-authenticate (Firebase requires a recent login for deletion)
    var providerId = user.providerData && user.providerData[0] && user.providerData[0].providerId;
    if (providerId === 'google.com') {
      await user.reauthenticateWithPopup(new firebase.auth.GoogleAuthProvider());
    } else if (password) {
      var cred = firebase.auth.EmailAuthProvider.credential(user.email, password);
      await user.reauthenticateWithCredential(cred);
    } else {
      throw { code: 'auth/requires-recent-login' };
    }
    // Delete cloud data first, then the account. Local guest data stays.
    var uid = user.uid;
    for (var sub of ['data', 'fcmTokens']) {
      var snap = await db.collection('users').doc(uid).collection(sub).get();
      var batch = db.batch();
      snap.forEach(function (d) { batch.delete(d.ref); });
      await batch.commit();
    }
    await db.collection('users').doc(uid).delete();
    stopSync();
    await user.delete();
    user = null;
    renderSlot();
    applyGate();
    document.dispatchEvent(new CustomEvent('authStateChanged', { detail: { user: null } }));
    return true;
  }

  window.RamadanAuth = {
    init: function () {
      renderSlot();
      showGate(); // loading state until auth resolves — no content flash
      if (configured()) ensureFirebase();
      else { authResolved = true; showGate('تسجيل الدخول لسه مش مفعّل من إعدادات المشروع'); }
    },
    ensureFirebase: ensureFirebase,
    resendVerification: resendVerification,
    deleteAccount: deleteAccount,
    renderSlot: renderSlot,
    openModal: openModal,
    showGate: showGate,
    logout: logout,
    user: function () { return user; },
    configured: configured,
    mergeTracker: mergeTracker,
    mergeBookmarks: mergeBookmarks
  };
})();
