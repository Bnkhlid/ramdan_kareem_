/**
 * مسار رمضان — Ramadan tracker module.
 *
 * Architecture:
 *  - Single source of truth: one versioned state document per Ramadan year
 *    in localStorage (`ramadan_<year>_state_v2`), loaded once into memory.
 *    Legacy per-key data (year-scoped and pre-2026 unscoped) is migrated
 *    into it on first load; old keys are left untouched as a backup.
 *  - Persistence is debounced/batched; flushed on pagehide / tab hide /
 *    SPA unload so nothing is lost.
 *  - Rendering is targeted: the day strip is built once, a task toggle
 *    updates only that day's button + the streak card. No full re-renders,
 *    no localStorage reads on the interaction path.
 *  - One delegated listener set per mount, torn down via AbortController
 *    on SPA unload; one midnight timer, always cleared before re-arming.
 *
 * Streak definition (also shown in the UI):
 *  A day "counts" when at least 6 of the 11 daily tasks are done (>=50%).
 *  Current streak = consecutive counting days ending today, or ending
 *  yesterday while today is still pending (today never breaks the streak
 *  until the day ends). Day boundaries are Africa/Cairo. Future days
 *  never count, even if edited in advance.
 */
(function () {
  'use strict';

  /* ================= Pure logic (unit-tested in Node) ================= */

  var TASKS = ['prayer', 'quran', 'taraweeh', 'sunnah', 'dhikr', 'istighfar',
    'tasbih', 'dua', 'charity', 'silah', 'iftar'];
  var QUALIFY_TASKS = 6; // >= 50% of 11
  var MILESTONES = [7, 14, 21, 30];
  var TOTAL_PAGES = 604;

  function dayTaskCount(dayState) {
    if (!dayState || !dayState.t) return 0;
    var n = 0;
    for (var i = 0; i < TASKS.length; i++) if (dayState.t[TASKS[i]]) n++;
    return n;
  }

  function qualifiedDays(state) {
    var out = new Array(30).fill(false);
    if (!state || !state.days) return out;
    for (var d = 1; d <= 30; d++) out[d - 1] = dayTaskCount(state.days[d]) >= QUALIFY_TASKS;
    return out;
  }

  /**
   * @param {boolean[]} qualified length-30, index 0 = Ramadan day 1
   * @param {number} elapsedDay 0 = before Ramadan, 1..30 = today is that
   *   Ramadan day, 31 = Ramadan finished (all 30 days elapsed).
   */
  function computeStreaks(qualified, elapsedDay) {
    var elapsed = Math.max(0, Math.min(31, elapsedDay | 0));
    if (elapsed === 0) return { current: 0, longest: 0, todayQualified: false, todayPending: false };
    var todayQualified = elapsed <= 30 && !!qualified[elapsed - 1];
    var todayPending = elapsed <= 30 && !todayQualified;
    // While today is pending it neither extends nor breaks a run.
    var end = todayPending ? elapsed - 1 : Math.min(elapsed, 30);

    var current = 0;
    for (var i = end; i >= 1; i--) {
      if (qualified[i - 1]) current++; else break;
    }
    var longest = 0, run = 0;
    for (var j = 1; j <= end; j++) {
      run = qualified[j - 1] ? run + 1 : 0;
      if (run > longest) longest = run;
    }
    // A qualified today is already inside `end`, so longest covers it.
    return { current: current, longest: longest, todayQualified: todayQualified, todayPending: todayPending };
  }

  function nextMilestone(current) {
    for (var i = 0; i < MILESTONES.length; i++) if (current < MILESTONES[i]) return MILESTONES[i];
    return 30;
  }

  /** Exact khatma plan: daily pages sum to exactly 604 * khatmahs over 30 days. */
  function dailyPages(day, khatmahs) {
    var total = TOTAL_PAGES * khatmahs;
    var base = Math.floor(total / 30);
    var remainder = total % 30;
    return base + (day >= 1 && day <= remainder ? 1 : 0);
  }

  function pagesPerPrayer(day, khatmahs) {
    var perDay = dailyPages(day, khatmahs);
    var base = Math.floor(perDay / 5);
    var remainder = perDay % 5;
    var out = [];
    for (var i = 0; i < 5; i++) out.push(base + (i < remainder ? 1 : 0));
    return out;
  }

  /* ---- Cairo day boundary ---- */
  function cairoParts(date) {
    var parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    }).formatToParts(date || new Date());
    var p = {};
    parts.forEach(function (x) { p[x.type] = parseInt(x.value, 10); });
    return p;
  }

  /** Whole days from startISO (yyyy-mm-dd) to today in Cairo, +1 => Ramadan day. */
  function ramadanDayFor(startISO, now) {
    var s = String(startISO).split('-').map(Number);
    var p = cairoParts(now);
    var startUTC = Date.UTC(s[0], s[1] - 1, s[2]);
    var todayUTC = Date.UTC(p.year, p.month - 1, p.day);
    return Math.round((todayUTC - startUTC) / 86400000) + 1;
  }

  function msUntilCairoMidnight(now) {
    var p = cairoParts(now);
    var elapsedToday = ((p.hour * 60 + p.minute) * 60 + p.second) * 1000;
    return 86400000 - elapsedToday + 1000; // +1s safety past midnight
  }

  /* ---- Ramadan start from Hijri calendar (Umm al-Qura) ---- */
  function hijriParts(date) {
    var parts = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura', {
      day: 'numeric', month: 'numeric', year: 'numeric', timeZone: 'Africa/Cairo'
    }).formatToParts(date);
    var p = {};
    parts.forEach(function (x) { p[x.type] = parseInt(x.value, 10); });
    return p;
  }

  function isoOf(y, m, d) {
    return y + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0');
  }

  /** Current Ramadan if we are inside it, otherwise the next one. Returns ISO date. */
  function findRamadanStartISO(now) {
    var p = cairoParts(now);
    var base = Date.UTC(p.year, p.month - 1, p.day, 12); // noon UTC: safe for Cairo date
    for (var offset = -40; offset <= 370; offset++) {
      var d = new Date(base + offset * 86400000);
      var h = hijriParts(d);
      if (h.month === 9 && h.day === 1 && offset >= -30) {
        var c = cairoParts(d);
        return isoOf(c.year, c.month, c.day);
      }
    }
    return isoOf(p.year, 2, 19);
  }

  /* ================= State store ================= */

  function emptyState(startISO) {
    return { v: 2, start: startISO, khatmahTarget: 1, pagesRead: 0, khatmahCount: 1, days: {} };
  }

  function stateKey(year) { return 'ramadan_' + year + '_state_v2'; }

  function migrateLegacy(storage, year, state) {
    var prefix = 'ramadan_' + year + '_';
    var legacyPrefix = year === 2026 ? 'ramadan_' : null; // unscoped keys belong to 2026
    function get(suffix) {
      var v = storage.getItem(prefix + suffix);
      if (v === null && legacyPrefix) v = storage.getItem(legacyPrefix + suffix);
      return v;
    }
    var found = false;
    for (var d = 1; d <= 30; d++) {
      var day = null;
      for (var i = 0; i < TASKS.length; i++) {
        if (get('day_' + d + '_task_' + TASKS[i]) === 'true') {
          day = day || { t: {} };
          day.t[TASKS[i]] = 1;
        }
      }
      var note = get('day_' + d + '_note');
      if (note) { day = day || { t: {} }; day.note = note; }
      if (get('day_' + d + '_missed_fast') === 'true') { day = day || { t: {} }; day.missed = 1; }
      if (day) { state.days[d] = day; found = true; }
    }
    var kt = parseInt(get('khatmah_target'), 10);
    if (kt >= 1 && kt <= 3) { state.khatmahTarget = kt; found = true; }
    var pr = parseInt(get('pages_read'), 10);
    if (!isNaN(pr)) { state.pagesRead = Math.max(0, Math.min(TOTAL_PAGES, pr)); found = true; }
    var kc = parseInt(get('khatmah_count'), 10);
    if (kc >= 1) { state.khatmahCount = kc; found = true; }
    return found;
  }

  function loadState(storage, startISO) {
    var year = parseInt(String(startISO).slice(0, 4), 10);
    var raw = null;
    try { raw = storage.getItem(stateKey(year)); } catch (e) { /* private mode */ }
    if (raw) {
      try {
        var parsed = JSON.parse(raw);
        if (parsed && parsed.v === 2 && parsed.days) {
          parsed.start = startISO;
          return { state: parsed, year: year, migrated: false };
        }
      } catch (e) { /* corrupted: fall through to migration/fresh */ }
    }
    var state = emptyState(startISO);
    var migrated = false;
    try { migrated = migrateLegacy(storage, year, state); } catch (e) { /* ignore */ }
    return { state: state, year: year, migrated: migrated };
  }

  var Pure = {
    TASKS: TASKS, QUALIFY_TASKS: QUALIFY_TASKS, MILESTONES: MILESTONES,
    dayTaskCount: dayTaskCount, qualifiedDays: qualifiedDays,
    computeStreaks: computeStreaks, nextMilestone: nextMilestone,
    dailyPages: dailyPages, pagesPerPrayer: pagesPerPrayer,
    cairoParts: cairoParts, ramadanDayFor: ramadanDayFor,
    msUntilCairoMidnight: msUntilCairoMidnight,
    findRamadanStartISO: findRamadanStartISO,
    emptyState: emptyState, loadState: loadState, stateKey: stateKey
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = Pure;
  if (typeof window === 'undefined') return;

  /* ================= Browser controller ================= */

  if (window.__trackerModule) { window.__trackerModule.init(); return; }

  var store = {
    state: null, year: null, dirty: false, timer: null,
    load: function (startISO) {
      var r = loadState(window.localStorage, startISO);
      this.state = r.state; this.year = r.year;
      if (r.migrated) this.persistNow();
    },
    schedulePersist: function () {
      this.dirty = true;
      if (this.timer) return;
      var self = this;
      this.timer = setTimeout(function () { self.timer = null; self.persistNow(); }, 250);
    },
    persistNow: function () {
      if (this.timer) { clearTimeout(this.timer); this.timer = null; }
      if (!this.state) return;
      try { window.localStorage.setItem(stateKey(this.year), JSON.stringify(this.state)); } catch (e) { /* quota/private */ }
      this.dirty = false;
      // Let the sync layer (auth.js) push in the background when signed in.
      try { window.dispatchEvent(new CustomEvent('trackerStatePersisted', { detail: { year: this.year } })); } catch (e) {}
    }
  };

  // Flush once, globally — not per mount.
  window.addEventListener('pagehide', function () { if (store.dirty) store.persistNow(); });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden' && store.dirty) store.persistNow();
  });

  var ui = {
    root: null, abort: null, midnightTimer: null,
    activeDay: 1, elapsedDay: 0, startISO: null,
    dayButtons: [], checkboxes: {}, els: {}
  };

  function $(id) { return document.getElementById(id); }
  var dayDateFmt = new Intl.DateTimeFormat('ar-EG', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  function dayState(d, create) {
    var s = store.state.days[d];
    if (!s && create) { s = { t: {} }; store.state.days[d] = s; }
    return s;
  }

  function resolveStartISO() {
    var saved = null;
    try { saved = window.localStorage.getItem('ramadan_start_date'); } catch (e) {}
    if (saved && /^\d{4}-\d{2}-\d{2}$/.test(saved)) return saved;
    return findRamadanStartISO(new Date());
  }

  function init() {
    var root = $('tracker');
    if (!root) return;
    teardown();
    ui.root = root;
    if (typeof injectNav === 'function') injectNav('tracker');
    if (typeof injectFooter === 'function') injectFooter();

    ui.startISO = resolveStartISO();
    store.load(ui.startISO);
    ui.elapsedDay = ramadanDayFor(ui.startISO, new Date()); // <=0 before, 1..30, >=31 after
    ui.activeDay = ui.elapsedDay >= 1 && ui.elapsedDay <= 30 ? ui.elapsedDay : 1;

    cacheEls();
    buildStrip();
    bindEvents();
    renderHeader();
    loadDay(ui.activeDay, false);
    renderKhatmah();
    renderProgress();
    renderStreak();
    renderQada();
    armMidnight();
    if (window.RamadanNotify) window.RamadanNotify.syncTrackerCard();
  }

  function teardown() {
    if (ui.abort) { ui.abort.abort(); ui.abort = null; }
    if (ui.midnightTimer) { clearTimeout(ui.midnightTimer); ui.midnightTimer = null; }
    if (store.dirty) store.persistNow();
  }

  window.addEventListener('spaPageUnload', teardown);

  function armMidnight() {
    if (ui.midnightTimer) clearTimeout(ui.midnightTimer);
    ui.midnightTimer = setTimeout(function () {
      if (!document.getElementById('tracker')) return;
      var wasToday = ui.activeDay === Math.min(Math.max(ui.elapsedDay, 1), 30);
      ui.elapsedDay = ramadanDayFor(ui.startISO, new Date());
      refreshStripStates();
      renderStreak();
      if (wasToday && ui.elapsedDay >= 1 && ui.elapsedDay <= 30) loadDay(ui.elapsedDay, false);
      armMidnight();
    }, msUntilCairoMidnight(new Date()));
  }

  function cacheEls() {
    ui.els = {
      strip: $('daysStrip'), title: $('currentDayTitle'), date: $('currentDate'),
      note: $('dayNote'), missed: $('missedFastToggle'), qada: $('qadaCountBadge'),
      startInput: $('ramadanStartDate'), displayStart: $('displayStartDate'),
      scheduleDay: $('scheduleDayNum'), totalDaily: $('totalDailyPages'),
      badge: $('khatmahBadge'), bar: $('khatmahProgress'), pct: $('khatmahPercent'),
      pagesRead: $('pagesRead'), pagesInput: $('pagesReadInput'), completeBtn: $('completeKhatmahBtn'),
      streakCount: $('streakCount'), streakLongest: $('streakLongest'),
      streakToday: $('streakToday'), streakDefinition: $('streakDefinition'),
      dayProgressText: $('dayProgressText'), dayProgressState: $('dayProgressState'), dayProgressBar: $('dayProgressBar'),
      streakRing: $('streakRingFg'), streakCard: $('streakCard'),
      weekDots: $('streakWeek'), milestones: $('streakMilestones'),
      scheduleEls: ['pages-fajr', 'pages-dhuhr', 'pages-asr', 'pages-maghrib', 'pages-isha'].map($)
    };
    ui.checkboxes = {};
    ui.root.querySelectorAll('.task-checkbox').forEach(function (box) {
      ui.checkboxes[box.dataset.task] = box;
    });
  }

  function renderHeader() {
    if (ui.els.startInput) ui.els.startInput.value = ui.startISO;
    if (ui.els.displayStart) {
      var s = ui.startISO.split('-').map(Number);
      ui.els.displayStart.textContent = new Date(s[0], s[1] - 1, s[2])
        .toLocaleDateString('ar-EG-u-nu-latn', { day: 'numeric', month: 'long', year: 'numeric' });
    }
  }

  /* ---- Day strip: built once, updated in place ---- */
  function buildStrip() {
    var strip = ui.els.strip;
    if (!strip) return;
    strip.textContent = '';
    ui.dayButtons = [];
    var frag = document.createDocumentFragment();
    for (var d = 1; d <= 30; d++) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tracker-day';
      btn.dataset.day = d;
      btn.innerHTML = '<span class="tracker-day-num">' + d + '</span><span class="tracker-day-check" aria-hidden="true">✓</span><span class="tracker-day-today">النهاردة</span>';
      frag.appendChild(btn);
      ui.dayButtons.push(btn);
    }
    strip.appendChild(frag);
    refreshStripStates();
  }

  function refreshDayButton(d) {
    var btn = ui.dayButtons[d - 1];
    if (!btn) return;
    var count = dayTaskCount(dayState(d));
    btn.classList.toggle('is-qualified', count >= QUALIFY_TASKS);
    btn.classList.toggle('is-started', count > 0 && count < QUALIFY_TASKS);
    btn.classList.toggle('is-today', d === ui.elapsedDay);
    btn.classList.toggle('is-active', d === ui.activeDay);
    btn.setAttribute('aria-label', 'اليوم ' + d + ' — ' + count + ' من ' + TASKS.length + ' مهام');
    btn.setAttribute('aria-current', d === ui.activeDay ? 'true' : 'false');
  }

  function refreshStripStates() {
    for (var d = 1; d <= 30; d++) refreshDayButton(d);
    var active = ui.dayButtons[ui.activeDay - 1];
    if (active && ui.els.strip) {
      ui.els.strip.scrollTo({ left: active.offsetLeft - ui.els.strip.clientWidth / 2 + active.clientWidth / 2, behavior: 'auto' });
    }
  }

  /* ---- Day view ---- */
  function loadDay(day, scrollStrip) {
    var prev = ui.activeDay;
    ui.activeDay = Math.max(1, Math.min(30, day));
    if (ui.els.title) ui.els.title.textContent = 'اليوم ' + ui.activeDay + ' من رمضان';
    if (ui.els.scheduleDay) ui.els.scheduleDay.textContent = ui.activeDay;
    if (ui.els.date) {
      var s = ui.startISO.split('-').map(Number);
      var date = new Date(s[0], s[1] - 1, s[2] + ui.activeDay - 1);
      ui.els.date.textContent = date.toLocaleDateString('ar-EG-u-nu-latn', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    }
    var ds = dayState(ui.activeDay);
    TASKS.forEach(function (t) {
      if (ui.checkboxes[t]) ui.checkboxes[t].checked = !!(ds && ds.t && ds.t[t]);
    });
    if (ui.els.note) ui.els.note.value = (ds && ds.note) || '';
    if (ui.els.missed) ui.els.missed.checked = !!(ds && ds.missed);
    renderSchedule();
    renderDayProgress();
    refreshDayButton(prev);
    refreshDayButton(ui.activeDay);
    if (scrollStrip !== false) {
      var btn = ui.dayButtons[ui.activeDay - 1];
      if (btn && ui.els.strip) {
        // Only scroll when the active day is outside the visible strip —
        // avoids layout/animation work on every day switch.
        var strip = ui.els.strip;
        var viewLeft = -strip.scrollLeft; // RTL: scrollLeft is negative in Chromium
        var btnLeft = btn.offsetLeft, btnRight = btnLeft + btn.clientWidth;
        var visible = btnRight > viewLeft && btnLeft < viewLeft + strip.clientWidth;
        if (!visible) {
          strip.scrollTo({ left: btnLeft - strip.clientWidth / 2 + btn.clientWidth / 2, behavior: 'smooth' });
        }
      }
    }
  }

  function needText(need) {
    if (need <= 0) return '';
    if (need === 1) return 'مهمة واحدة';
    if (need === 2) return 'مهمتين';
    if (need <= 10) return need + ' مهام';
    return need + ' مهمة';
  }

  function renderDayProgress() {
    var count = dayTaskCount(dayState(ui.activeDay));
    if (ui.els.dayProgressText) ui.els.dayProgressText.textContent = 'أنجزت ' + count + ' من ' + TASKS.length;
    if (ui.els.dayProgressBar) ui.els.dayProgressBar.style.width = Math.round(count / TASKS.length * 100) + '%';
    if (ui.els.dayProgressState) {
      ui.els.dayProgressState.textContent = count >= QUALIFY_TASKS
        ? 'اليوم اتحسب ✓'
        : 'باقي ' + needText(QUALIFY_TASKS - count) + ' ويتحسب';
      ui.els.dayProgressState.classList.toggle('is-done', count >= QUALIFY_TASKS);
    }
  }

  function renderSchedule() {
    var pages = pagesPerPrayer(ui.activeDay, store.state.khatmahTarget);
    ui.els.scheduleEls.forEach(function (el, i) {
      if (el) el.textContent = pages[i] + ' صفحات';
    });
    if (ui.els.totalDaily) ui.els.totalDaily.textContent = dailyPages(ui.activeDay, store.state.khatmahTarget);
  }

  /* ---- Streak card ---- */
  function renderStreak() {
    var qualified = qualifiedDays(store.state);
    var s = computeStreaks(qualified, ui.elapsedDay);
    if (ui.els.streakCount) ui.els.streakCount.textContent = s.current;
    if (ui.els.streakLongest) ui.els.streakLongest.textContent = s.longest;
    var next = nextMilestone(s.current);
    if (ui.els.streakRing) {
      var C = 2 * Math.PI * 52;
      var pct = next ? Math.min(1, s.current / next) : 1;
      ui.els.streakRing.style.strokeDasharray = C.toFixed(1);
      ui.els.streakRing.style.strokeDashoffset = (C * (1 - pct)).toFixed(1);
    }
    if (ui.els.streakCard) {
      var reached = 0;
      MILESTONES.forEach(function (m) { if (s.current >= m) reached = m; });
      ui.els.streakCard.dataset.milestone = reached;
      ui.els.streakCard.classList.toggle('is-lit', s.current > 0);
    }
    if (ui.els.milestones) {
      ui.els.milestones.querySelectorAll('[data-milestone]').forEach(function (chip) {
        chip.classList.toggle('is-reached', s.current >= parseInt(chip.dataset.milestone, 10));
      });
    }
    if (ui.els.weekDots) {
      if (!ui.els.weekDots.children.length) {
        for (var k = 0; k < 7; k++) {
          var item = document.createElement('span');
          item.className = 'streak-week-item';
          item.innerHTML = '<span class="streak-dot"></span><span class="streak-week-label"></span>';
          ui.els.weekDots.appendChild(item);
        }
      }
      var initials = ['ح', 'ن', 'ث', 'ر', 'خ', 'ج', 'س']; // الأحد..السبت
      var fullNames = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
      var startParts = ui.startISO.split('-').map(Number);
      var endDay = Math.max(1, Math.min(30, ui.elapsedDay));
      for (var i = 0; i < 7; i++) {
        var d = endDay - 6 + i;
        var itemEl = ui.els.weekDots.children[i];
        if (!itemEl) break;
        var dot = itemEl.querySelector('.streak-dot');
        var label = itemEl.querySelector('.streak-week-label');
        dot.className = 'streak-dot';
        itemEl.classList.toggle('is-today', d === ui.elapsedDay);
        if (d < 1) { dot.classList.add('is-empty'); label.textContent = '·'; itemEl.title = ''; }
        else {
          var date = new Date(startParts[0], startParts[1] - 1, startParts[2] + d - 1);
          label.textContent = d === ui.elapsedDay ? 'اليوم' : initials[date.getDay()];
          itemEl.title = fullNames[date.getDay()] + ' — اليوم ' + d;
          if (qualified[d - 1]) dot.classList.add('is-done');
          else if (d === ui.elapsedDay) dot.classList.add('is-today-pending');
          else if (d < ui.elapsedDay) dot.classList.add('is-missed');
        }
      }
    }
    if (ui.els.streakToday) {
      var msg;
      if (ui.elapsedDay < 1) msg = 'رمضان لسه ما بدأش — جهّز نفسك من اليوم الأول';
      else if (ui.elapsedDay > 30) msg = 'انتهى رمضان — ده ستريكك النهائي، تقبّل الله';
      else if (s.todayQualified) msg = 'اليوم اتحسب ✓ كمّل على كده';
      else {
        var need = QUALIFY_TASKS - dayTaskCount(dayState(ui.elapsedDay));
        msg = 'باقي ' + needText(need) + ' ويتحسب النهاردة';
      }
      ui.els.streakToday.textContent = msg;
    }
    return s;
  }

  function renderQada() {
    var count = 0;
    for (var d = 1; d <= 30; d++) { var ds = dayState(d); if (ds && ds.missed) count++; }
    if (ui.els.qada) ui.els.qada.textContent = 'عليك ' + count + ' أيام';
  }

  /* ---- Khatma ---- */
  function renderKhatmah() {
    ui.root.querySelectorAll('.khatmah-btn').forEach(function (btn) {
      var active = parseInt(btn.dataset.khatmah, 10) === store.state.khatmahTarget;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    renderSchedule();
  }

  function renderProgress() {
    var st = store.state;
    if (ui.els.badge) ui.els.badge.textContent = 'الختمة ' + st.khatmahCount;
    var pct = Math.min(100, (st.pagesRead / TOTAL_PAGES) * 100);
    if (ui.els.bar) ui.els.bar.style.width = pct + '%';
    if (ui.els.pct) ui.els.pct.textContent = Math.round(pct) + '%';
    if (ui.els.pagesRead) ui.els.pagesRead.textContent = st.pagesRead;
    if (ui.els.pagesInput && document.activeElement !== ui.els.pagesInput) ui.els.pagesInput.value = st.pagesRead;
    if (ui.els.completeBtn) ui.els.completeBtn.classList.toggle('hidden', st.pagesRead < TOTAL_PAGES);
  }

  function toast(title) {
    if (typeof Swal !== 'undefined') {
      Swal.fire({ title: title, icon: 'success', timer: 1000, showConfirmButton: false, background: '#160227', color: '#fff' });
    }
  }

  /* ---- Events: one delegated set, aborted on unmount ---- */
  function bindEvents() {
    ui.abort = new AbortController();
    var opts = { signal: ui.abort.signal };

    ui.root.addEventListener('click', function (e) {
      var dayBtn = e.target.closest('.tracker-day');
      if (dayBtn) { loadDay(parseInt(dayBtn.dataset.day, 10)); return; }
      var actionEl = e.target.closest('[data-action]');
      if (!actionEl) return;
      var action = actionEl.dataset.action;
      if (action === 'toggle-streak-info') {
        var def = ui.els.streakDefinition;
        if (def) {
          def.hidden = !def.hidden;
          actionEl.setAttribute('aria-expanded', def.hidden ? 'false' : 'true');
        }
      }
      else if (action === 'toggle-start-settings') {
        var panel = $('startSettings');
        if (panel) {
          panel.hidden = !panel.hidden;
          actionEl.setAttribute('aria-expanded', panel.hidden ? 'false' : 'true');
        }
      }
      else if (action === 'reset-start') {
        try { window.localStorage.removeItem('ramadan_start_date'); } catch (e) {}
        store.persistNow();
        init();
        toast('رجعنا للحساب التلقائي');
      }
      else if (action === 'go-today') {
        var today = Math.max(1, Math.min(30, ui.elapsedDay));
        loadDay(today);
        var btn = ui.dayButtons[today - 1];
        if (btn && ui.els.strip) {
          ui.els.strip.scrollTo({ left: btn.offsetLeft - ui.els.strip.clientWidth / 2 + btn.clientWidth / 2, behavior: 'smooth' });
        }
      }
      else if (action === 'apply-start') applyStart();
      else if (action === 'set-khatmah') setKhatmah(parseInt(actionEl.dataset.khatmah, 10));
      else if (action === 'save-progress') saveProgress();
      else if (action === 'complete-khatmah') completeKhatmah();
      else if (action === 'continue-reading') continueReading();
    }, opts);

    ui.root.addEventListener('change', function (e) {
      var t = e.target;
      if (t.classList.contains('task-checkbox')) toggleTask(t);
      else if (t.id === 'missedFastToggle') toggleQada(t);
    }, opts);

    ui.root.addEventListener('input', function (e) {
      if (e.target.id === 'dayNote') {
        var ds = dayState(ui.activeDay, true);
        ds.note = e.target.value;
        ds.u = Date.now();
        store.schedulePersist(); // batched: 100 keystrokes -> ~1 write
      }
    }, opts);
  }

  function toggleTask(box) {
    var ds = dayState(ui.activeDay, true);
    var wasQualified = dayTaskCount(ds) >= QUALIFY_TASKS;
    var streakBefore = computeStreaks(qualifiedDays(store.state), ui.elapsedDay).current;
    if (box.checked) ds.t[box.dataset.task] = 1; else delete ds.t[box.dataset.task];
    ds.u = Date.now(); // per-day timestamp for merge-on-login (last-write-wins)
    store.schedulePersist();
    refreshDayButton(ui.activeDay);
    renderDayProgress();
    var streak = renderStreak();
    if (window.RamadanAnalytics) {
      if (!wasQualified && dayTaskCount(ds) >= QUALIFY_TASKS) {
        RamadanAnalytics.track('tracker_day_complete', { day: ui.activeDay });
      }
      if (MILESTONES.indexOf(streak.current) !== -1 && streak.current > streakBefore) {
        RamadanAnalytics.track('streak_milestone', { streak: streak.current });
      }
    }
  }

  function toggleQada(box) {
    var ds = dayState(ui.activeDay, true);
    if (box.checked) ds.missed = 1; else delete ds.missed;
    ds.u = Date.now();
    store.schedulePersist();
    renderQada();
  }

  function applyStart() {
    var val = ui.els.startInput && ui.els.startInput.value;
    if (!val) return;
    try { window.localStorage.setItem('ramadan_start_date', val); } catch (e) {}
    store.persistNow();
    init();
    toast('تم التحديث');
  }

  function setKhatmah(type) {
    if (!(type >= 1 && type <= 3)) return;
    store.state.khatmahTarget = type;
    store.state.metaU = Date.now();
    store.schedulePersist();
    renderKhatmah();
  }

  function saveProgress() {
    var val = parseInt(ui.els.pagesInput && ui.els.pagesInput.value, 10);
    if (isNaN(val) || val < 0) return;
    store.state.pagesRead = Math.min(TOTAL_PAGES, val);
    store.state.metaU = Date.now();
    store.schedulePersist();
    renderProgress();
    toast('تم الحفظ');
  }

  function completeKhatmah() {
    var done = function () {
      store.state.khatmahCount++;
      store.state.pagesRead = 0;
      store.state.metaU = Date.now();
      store.schedulePersist();
      renderProgress();
      toast('مبارك! بدأت ختمة جديدة');
    };
    if (typeof Swal !== 'undefined') {
      Swal.fire({
        title: 'إتمام الختمة؟', text: 'سيتم تسجيل الختمة وبدء عداد جديد.', icon: 'question',
        showCancelButton: true, confirmButtonColor: '#A5DDFB', confirmButtonText: 'نعم، أتممتها',
        cancelButtonText: 'إلغاء', background: '#160227', color: '#fff'
      }).then(function (r) { if (r.isConfirmed) done(); });
    } else done();
  }

  function continueReading() {
    try {
      var last = JSON.parse(window.localStorage.getItem('ramadan_last_read'));
      if (last && last.suraNumber) {
        sessionStorage.setItem('open_surah_on_load', last.suraNumber);
        window.location.href = 'quran.html';
        return;
      }
    } catch (e) { /* fall through */ }
    if (typeof Swal !== 'undefined') {
      Swal.fire({ title: 'تنبيه', text: 'لم تحفظ علامة بعد', icon: 'info', background: '#160227', color: '#fff' });
    }
  }

  window.__trackerModule = { init: init, teardown: teardown, store: store, ui: ui, pure: Pure };
  // Back-compat globals (other pages / inline handlers may reference them)
  window.initTracker = init;
  window.loadDayData = function (d) { loadDay(d, false); };
  window.updateStreak = renderStreak;
  window.renderDaysStrip = refreshStripStates;

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
