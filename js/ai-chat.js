/**
 * المساعد الرمضاني — شات كامل + شخصية صغيرة قاعدة في الشريط العلوي
 * جنب اسم الموقع في كل الشاشات، دوسة عليها تفتح اللوحة + شرح آية/حديث.
 * الكلام بيروح لـCloudflare Worker (js/ai-config.js) وهو اللي معاه المفاتيح
 * كأسرار وبيعمل failover بين Gemini وGroq. مفيش أي مفتاح في المتصفح.
 * المحادثة بتتحفظ محلياً بس على الجهاز.
 */
(function () {
  'use strict';
  if (typeof window === 'undefined' || window.RamadanAIChat) return;

  var STORE_KEY = 'ramadan_ai_chat_v1';
  var MASCOT = 'images/assistant-mascot.webp';
  var DEFAULT_WORKER_URL = 'https://ramadan-ai.saknk-app-2026.workers.dev';
  var MAX_SAVED = 60;
  var MAX_SENT = 16;
  var WELCOME = 'أهلاً بيك في رمضان، أنا رفيقك هنا: اسألني عن موعظة تلمس قلبك، خطة لليلة القدر، أذكار، أو إزاي تثبّت على عبادة. تحب نبدأ بإيه؟';
  var FATWA_WELCOME = 'أهلاً بيك في مساعد الفتاوى: اسألني عن أي حكم عام في الصيام أو زكاة الفطر أو التراويح أو الاعتكاف، وهرد عليك من فتاوى دار الإفتاء المصرية المنشورة مع المصادر.';
  var SUGGESTIONS = [
    ['crescent', 'موعظة اليوم', 'اديني موعظة اليوم'],
    ['star', 'خطة ليلة القدر', 'اعملي خطة لليلة القدر'],
    ['beads', 'أذكار بعد الفجر', 'إيه أذكار بعد الفجر؟'],
    ['book', 'كيف أختم القرآن في رمضان؟', 'إزاي أختم القرآن في رمضان؟']
  ];
  var activeMode = 'chat'; // 'chat' | 'fatwa'
  var FATWA_SUGGESTIONS = [
    ['book', 'أحكام الصيام', 'ما حكم الأكل أو الشرب ناسياً في نهار رمضان؟'],
    ['star', 'زكاة الفطر', 'ما حكم ومقدار ووقت إخراج زكاة الفطر؟'],
    ['crescent', 'التراويح', 'ما حكم صلاة التراويح وعدد ركعاتها؟'],
    ['beads', 'الاعتكاف', 'ما حكم الاعتكاف وشروطه في العشر الأواخر؟']
  ];
  function setMode(mode) {
    var nextMode = mode === 'fatwa' ? 'fatwa' : 'chat';
    var modeChanged = nextMode !== activeMode;
    activeMode = nextMode;
    document.querySelectorAll('[data-ai-mode]').forEach(function (b) {
      b.classList.toggle('is-active', b.dataset.aiMode === activeMode);
    });
    var note = document.getElementById('fatwaDisclaimerNote');
    if (note) note.hidden = activeMode !== 'fatwa';
    var titleEl = document.getElementById('aiHeaderTitle');
    var subEl = document.getElementById('aiHeaderSub');
    if (titleEl) titleEl.textContent = activeMode === 'fatwa' ? 'مساعد الفتاوى' : 'المساعد الرمضاني';
    if (subEl) subEl.textContent = activeMode === 'fatwa' ? 'من فتاوى دار الإفتاء المصرية المنشورة' : 'رفيقك في رمضان: نصيحة وموعظة وخطة عبادة';
    var sug = document.getElementById('aiSuggestions');
    if (sug) {
      var arr = activeMode === 'fatwa' ? FATWA_SUGGESTIONS : SUGGESTIONS;
      sug.innerHTML = arr.map(function (s) {
        return '<button type="button" class="ai-chip" data-prompt="' + esc(s[2]) + '">' + svgIcon(s[0]) + '<span>' + esc(s[1]) + '</span></button>';
      }).join('');
    }
    var inp = document.getElementById('aiInput');
    if (inp) inp.placeholder = activeMode === 'fatwa' ? 'اسأل عن حكم شرعي من فتاوى دار الإفتاء…' : 'اسأل المساعد… مثلاً: إزاي أثبّت على قيام الليل؟';
    if (modeChanged) {
      context = null;
      var hist = document.getElementById('aiHistoryPanel');
      if (hist) hist.hidden = true;
      load();
      renderHistory();
      render();
    }
  }


  /* أيقونات SVG بهوية الموقع بدل الإيموجي */
  function svgIcon(name) {
    var paths = {
      crescent: '<path d="M20 13.2A8.5 8.5 0 1 1 10.8 4a7 7 0 0 0 9.2 9.2z"/>',
      star: '<path d="M12 3l1.9 5.6L19.5 10l-5.6 1.9L12 17.5l-1.9-5.6L4.5 10l5.6-1.4z"/><circle cx="18.5" cy="17.5" r="1.3"/>',
      beads: '<circle cx="12" cy="12" r="7.5" stroke-dasharray="0.1 4.4" stroke-linecap="round" stroke-width="2.6"/><path d="M12 19.5v2.2"/><circle cx="12" cy="22.6" r="1.1"/>',
      book: '<path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.7A1.7 1.7 0 0 0 5 19.7z"/><path d="M5 19.5A1.5 1.5 0 0 1 6.5 18H19v3H6.5A1.5 1.5 0 0 1 5 19.5z"/>',
      scroll: '<path d="M7 4h11a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H7"/><path d="M7 4a2 2 0 0 0-2 2v1h4V6a2 2 0 0 0-2-2z"/><path d="M10 9h6M10 13h6"/>',
      pin: '<path d="M9 4h6l-1 6 3 3H7l3-3z"/><path d="M12 13v7"/>',
      close: '<path d="M6 6l12 12M18 6L6 18"/>',
      lantern: '<path d="M10 3h4M12 3v2"/><path d="M8 9l1.5-4h5L16 9"/><rect x="7.5" y="9" width="9" height="9" rx="2"/><path d="M10.5 18l1.5 3 1.5-3"/><path d="M13.8 15.2a2.6 2.6 0 1 1-3.4-3.4 2.1 2.1 0 0 0 3.4 3.4z"/>'
    };
    return '<svg class="ai-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
      'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      (paths[name] || paths.crescent) + '</svg>';
  }
  function avatarMark() {
    return '<span class="ai-avatar" aria-hidden="true"><img src="' + MASCOT + '" alt="" draggable="false"></span>';
  }
  /* الشخصية المصممة مقصوصة طبقات وبتتحرك كريج 2.5D:
     جسم + ذراع بتلوّح + رأس بتميل وبترمش + فانوس بيتمرجح */
  function rigHTML() {
    return '<span class="ai-rig" aria-hidden="true">' +
      '<span class="ai-rig-glow"></span>' +
      '<img class="ai-rig-layer ai-rig-body" src="images/mascot/body.webp" alt="" draggable="false">' +
      '<img class="ai-rig-layer ai-rig-arm" src="images/mascot/arm.webp" alt="" draggable="false">' +
      '<span class="ai-rig-head"><img class="ai-rig-layer" src="images/mascot/head.webp" alt="" draggable="false">' +
        '<span class="ai-rig-lid ai-rig-lid-l"></span><span class="ai-rig-lid ai-rig-lid-r"></span></span>' +
      '<img class="ai-rig-layer ai-rig-lantern" src="images/mascot/lantern.webp" alt="" draggable="false">' +
    '</span>';
  }

  var messages = [];
  var threads = [];       // [{ id, title, updatedAt, messages }]
  var activeThreadId = null;
  var busy = false;
  var context = null; // {kind:'ayah'|'hadith'|..., text, ref}
  var views = []; // {list, input, send, suggestions, chipWrap}

  function threadsKey() {
    var uid = '';
    try {
      var u = window.RamadanAuth && RamadanAuth.user && RamadanAuth.user();
      uid = u && u.uid ? u.uid : 'guest';
    } catch (e) { uid = 'guest'; }
    return (activeMode === 'fatwa' ? 'ramadan_fatwa_threads_v1_' : 'ramadan_ai_threads_v1_') + uid;
  }
  function makeThreadTitle(msgs) {
    var firstUser = (msgs || []).filter(function (m) { return m.role === 'user'; })[0];
    if (!firstUser) return 'محادثة جديدة';
    var t = String(firstUser.content || '').trim().replace(/\s+/g, ' ');
    return t.length > 36 ? t.slice(0, 36) + '…' : t;
  }
  function fmtThreadDate(ts) {
    if (!ts) return '';
    try { return new Intl.DateTimeFormat('ar-EG', { day: 'numeric', month: 'short' }).format(new Date(ts)); }
    catch (e) { return ''; }
  }

  /* ---------- storage (per-user threads + legacy migration) ---------- */
  function load() {
    try {
      var raw = JSON.parse(localStorage.getItem(threadsKey()) || 'null');
      if (raw && Array.isArray(raw.threads)) {
        threads = raw.threads.filter(function (t) { return t && t.id && Array.isArray(t.messages); });
        activeThreadId = raw.activeId || (threads[0] && threads[0].id) || null;
      } else if (activeMode === 'chat') {
        var legacy = JSON.parse(localStorage.getItem(STORE_KEY) || '[]');
        var cleanLegacy = Array.isArray(legacy) ? legacy.filter(function (m) {
          return m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string';
        }).slice(-MAX_SAVED) : [];
        if (cleanLegacy.length) {
          var id = 't_' + Date.now();
          threads = [{ id: id, title: makeThreadTitle(cleanLegacy), updatedAt: Date.now(), messages: cleanLegacy }];
          activeThreadId = id;
        } else {
          threads = []; activeThreadId = null;
        }
      } else {
        threads = []; activeThreadId = null;
      }
      var cur = threads.find(function (t) { return t.id === activeThreadId; });
      messages = cur ? cur.messages.slice(-MAX_SAVED) : [];
    } catch (e) { threads = []; messages = []; activeThreadId = null; }
  }
  function save() {
    try {
      if (messages.length) {
        if (!activeThreadId) activeThreadId = 't_' + Date.now();
        var existing = threads.find(function (t) { return t.id === activeThreadId; });
        var title = makeThreadTitle(messages);
        if (existing) {
          existing.messages = messages.slice(-MAX_SAVED);
          existing.title = title;
          existing.updatedAt = Date.now();
        } else {
          threads.unshift({ id: activeThreadId, title: title, updatedAt: Date.now(), messages: messages.slice(-MAX_SAVED) });
        }
        threads = threads.sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); }).slice(0, 30);
      }
      localStorage.setItem(threadsKey(), JSON.stringify({ activeId: activeThreadId, threads: threads }));
      if (activeMode === 'chat') localStorage.setItem(STORE_KEY, JSON.stringify(messages.slice(-MAX_SAVED)));
    } catch (e) {}
    renderHistory();
  }
  function startNewConversation() {
    activeThreadId = null;
    messages = [];
    context = null;
    save();
    render();
    var hist = document.getElementById('aiHistoryPanel');
    if (hist) hist.hidden = true;
    var input = document.getElementById('aiInput');
    if (input) input.focus();
  }
  function switchThread(id) {
    var t = threads.find(function (x) { return x.id === id; });
    if (!t) return;
    activeThreadId = t.id;
    messages = t.messages.slice(-MAX_SAVED);
    context = null;
    save();
    render();
    var hist = document.getElementById('aiHistoryPanel');
    if (hist) hist.hidden = true;
  }
  function deleteThread(id) {
    threads = threads.filter(function (x) { return x.id !== id; });
    if (activeThreadId === id) {
      activeThreadId = threads[0] ? threads[0].id : null;
      messages = threads[0] ? threads[0].messages.slice(-MAX_SAVED) : [];
    }
    save();
    render();
  }
  function renderHistory() {
    var listEl = document.getElementById('aiHistoryList');
    if (!listEl) return;
    if (!threads.length) {
      listEl.innerHTML = '<div class="ai-history-empty">لا توجد محادثات محفوظة بعد</div>';
      return;
    }
    listEl.innerHTML = threads.map(function (t) {
      var active = t.id === activeThreadId;
      return '<div class="ai-history-item' + (active ? ' is-active' : '') + '">' +
        '<button type="button" class="ai-history-open" data-thread-open="' + esc(t.id) + '">' +
          '<span class="ai-history-title">' + esc(t.title || 'محادثة') + '</span>' +
          '<span class="ai-history-date">' + esc(fmtThreadDate(t.updatedAt)) + '</span>' +
        '</button>' +
        '<button type="button" class="ai-history-del" data-thread-del="' + esc(t.id) + '" aria-label="حذف المحادثة">' +
          svgIcon('close') +
        '</button>' +
      '</div>';
    }).join('');
  }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function format(text) {
    return esc(text)
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .split(/\n{2,}/).map(function (p) { return '<p>' + p.replace(/\n/g, '<br>') + '</p>'; }).join('');
  }
  function providerLabel(p) { return p === 'gemini' ? 'Gemini' : p === 'groq' ? 'Groq' : ''; }

  /* ---------- rendering (page + panel share state) ---------- */
  function bubble(m) {
    var wrap = document.createElement('div');
    wrap.className = 'ai-msg ' + (m.role === 'user' ? 'ai-msg-user' : 'ai-msg-assistant');
    if (m.contextRef) {
      var chip = document.createElement('div');
      chip.className = 'ai-msg-context';
      chip.innerHTML = svgIcon('pin') + '<span></span>';
      chip.querySelector('span').textContent = m.contextRef;
      wrap.appendChild(chip);
    }
    if (m.role === 'assistant') {
      var av = document.createElement('span');
      av.innerHTML = avatarMark();
      wrap.appendChild(av.firstChild);
    }
    var body = document.createElement('div');
    body.className = 'ai-bubble';
    body.setAttribute('dir', 'rtl');
    body.innerHTML = format(m.content);
    if (Array.isArray(m.sources) && m.sources.length) {
      var srcWrap = document.createElement('div');
      srcWrap.className = 'fatwa-sources';
      srcWrap.innerHTML = m.sources.map(function (s) {
        return '<a class="fatwa-src-card" href="' + esc(s.url) + '" target="_blank" rel="noopener noreferrer">' +
          '<div class="fatwa-src-title">[' + esc(s.index) + '] ' + esc(s.title) + '</div>' +
          '<div class="fatwa-src-meta">فتوى رقم ' + esc(s.number) + ' · ' + esc(s.mufti) + ' · ' + esc(s.category) + '</div>' +
        '</a>';
      }).join('');
      body.appendChild(srcWrap);
    }
    if (m.haseenUrl) {
      var hBtn = document.createElement('a');
      hBtn.className = 'fatwa-haseen-btn';
      hBtn.href = m.haseenUrl;
      hBtn.target = '_blank';
      hBtn.rel = 'noopener noreferrer';
      hBtn.textContent = 'اطلب فتوى شخصية من حصين';
      body.appendChild(hBtn);
    }
    wrap.appendChild(body);
    return wrap;
  }
  function render() {
    views = views.filter(function (v) { return document.body.contains(v.list); });
    views.forEach(function (v) {
      v.list.innerHTML = '';
      if (!messages.length) {
        var hero = document.createElement('div');
        hero.className = 'ai-empty-hero';
        hero.innerHTML = '<img class="ai-empty-mascot" src="' + MASCOT + '" alt="" draggable="false">';
        v.list.appendChild(hero);
        v.list.appendChild(bubble({ role: 'assistant', content: activeMode === 'fatwa' ? FATWA_WELCOME : WELCOME }));
      }
      else messages.forEach(function (m) { v.list.appendChild(bubble(m)); });
      if (busy) {
        var t = document.createElement('div');
        t.className = 'ai-msg ai-msg-assistant';
        t.innerHTML = '<div class="ai-bubble ai-typing" aria-label="المساعد بيكتب"><span></span><span></span><span></span></div>';
        v.list.appendChild(t);
      }
      v.list.scrollTop = messages.length ? v.list.scrollHeight : 0;
      if (v.suggestions) v.suggestions.style.display = messages.length ? 'none' : '';
      if (v.send) v.send.disabled = busy;
      renderChip(v);
    });
  }
  function renderChip(v) {
    if (!v.chipWrap) return;
    v.chipWrap.innerHTML = '';
    if (!context) { v.chipWrap.style.display = 'none'; return; }
    v.chipWrap.style.display = '';
    var chip = document.createElement('div');
    chip.className = 'ai-context-chip';
    chip.innerHTML = '<span class="ai-context-ico"></span><span class="ai-context-text"></span>' +
      '<button type="button" class="ai-context-remove" aria-label="إزالة السياق">' + svgIcon('close') + '</button>';
    chip.querySelector('.ai-context-ico').innerHTML = svgIcon(context.kind === 'ayah' ? 'book' : 'scroll');
    chip.querySelector('.ai-context-text').textContent =
      context.ref + ' — ' +
      (context.text.length > 90 ? context.text.slice(0, 90) + '…' : context.text);
    chip.querySelector('.ai-context-remove').addEventListener('click', function () {
      context = null; render();
    });
    v.chipWrap.appendChild(chip);
  }

  function buildView(list, input, send, suggestions, chipWrap) {
    var view = { list: list, input: input, send: send, suggestions: suggestions, chipWrap: chipWrap };
    views.push(view);
    return view;
  }
  function suggestionsHTML() {
    return SUGGESTIONS.map(function (s) {
      return '<button type="button" class="ai-chip" data-prompt="' + esc(s[2]) + '">' +
        svgIcon(s[0]) + '<span>' + esc(s[1]) + '</span></button>';
    }).join('');
  }
  function wireComposer(view, form) {
    function autoGrow() {
      if (!view.input) return;
      view.input.style.height = 'auto';
      view.input.style.height = Math.min(view.input.scrollHeight, 120) + 'px';
    }
    view.autoGrow = autoGrow;
    if (form) form.addEventListener('submit', function (ev) {
      ev.preventDefault(); send(view.input.value); view.input.value = ''; autoGrow();
    });
    if (view.input) {
      view.input.addEventListener('input', autoGrow);
      view.input.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' && !ev.shiftKey) {
          ev.preventDefault(); send(view.input.value); view.input.value = ''; autoGrow();
        }
      });
    }
    if (view.suggestions) view.suggestions.addEventListener('click', function (ev) {
      var btn = ev.target.closest('[data-prompt]');
      if (btn) send(btn.getAttribute('data-prompt'));
    });
  }

  /* ---------- sending ---------- */
  async function authHeader() {
    try {
      var u = window.RamadanAuth && RamadanAuth.user && RamadanAuth.user();
      if (u && u.getIdToken) {
        var tok = await Promise.race([
          u.getIdToken(),
          new Promise(function (_, rej) { setTimeout(function () { rej(new Error('token-timeout')); }, 3000); })
        ]);
        if (tok) return { Authorization: 'Bearer ' + tok };
      }
    } catch (e) {}
    return {};
  }
  async function send(text) {
    text = String(text || '').trim();
    if (!text || busy) return;
    var sentContext = context;
    var userMsg = { role: 'user', content: text, ts: Date.now() };
    if (sentContext) userMsg.contextRef = sentContext.ref;
    messages.push(userMsg);
    context = null;
    save(); render();

    var workerUrl = (window.RAMADAN_AI_WORKER_URL || DEFAULT_WORKER_URL || '').replace(/\/+$/, '');
    if (!workerUrl) {
      messages.push({ role: 'assistant', ts: Date.now(), content: 'المساعد لسه بيتجهّز على السيرفر جرّب تاني قريب، ولحد وقتها صفحات الأذكار والمسار والمصحف شغالة زي ما هي. تقبل الله منك.' });
      save(); render();
      return;
    }
    // السياق بيتبعت مع آخر رسالة بس، والمحادثة بتحتفظ بالمرجع
    var payload = messages.slice(-MAX_SENT).map(function (m) { return { role: m.role, content: m.content }; });
    if (sentContext && payload.length) {
      var kindNames = {
        ayah: 'الآية', hadith: 'الحديث', dhikr: 'الذكر', dua: 'الدعاء',
        name: 'اسم الله', story: 'السيرة', sadaqah: 'الصدقة', achievement: 'الإنجاز'
      };
      var kindAr = kindNames[sentContext.kind] || 'المحتوى';
      payload[payload.length - 1] = {
        role: 'user',
        content: text + '\n\n[' + kindAr + ' المقصود — ' + sentContext.ref + ']\n«' + sentContext.text + '»'
      };
    }
    busy = true; render();
    try {
      var headers = Object.assign({ 'Content-Type': 'application/json' }, await authHeader());
      var ctrl = new AbortController();
      var timer = setTimeout(function () { ctrl.abort(); }, 35000);
      var endpoint = activeMode === 'fatwa' ? '/fatwa' : '/chat';
      var reqBody = activeMode === 'fatwa' ? { question: text } : { messages: payload };
      var res = await fetch(workerUrl + endpoint, {
        method: 'POST', headers: headers, signal: ctrl.signal,
        body: JSON.stringify(reqBody)
      });
      clearTimeout(timer);
      var data = null;
      try { data = await res.json(); } catch (e) {}
      if (activeMode === 'fatwa' && res.ok && data) {
        if (data.found && data.reply) {
          messages.push({ role: 'assistant', content: data.reply, sources: data.sources || [], ts: Date.now() });
        } else {
          messages.push({
            role: 'assistant',
            content: data.message || 'ملقيتش فتوى منشورة تجاوب سؤالك بدقة. يمكنك طلب فتوى شخصية من دار الإفتاء المصرية عبر حصين.',
            haseenUrl: data.haseenUrl || 'https://haseen.dar-alifta.org/ar',
            ts: Date.now()
          });
        }
      } else if (res.ok && data && data.reply) {
        messages.push({ role: 'assistant', content: data.reply, provider: data.provider || '', ts: Date.now() });
        if (window.RamadanAnalytics) RamadanAnalytics.track('ai_chat_message', { provider: data.provider || 'unknown' });
      } else if (res.status === 429) {
        console.warn('[ai-chat] rate limited', endpoint);
        messages.push({ role: 'assistant', ts: Date.now(), content: 'وصلنا لحد الرسايل المسموح بيه دلوقتي استنى شوية وجرّب تاني، أو سجّل دخولك عشان حدّك يبقى أكبر.' });
      } else {
        console.error('[ai-chat] error', endpoint, res.status, data);
        messages.push({ role: 'assistant', ts: Date.now(), content: 'حصلت مشكلة وأنا بحاول أرد عليك (' + res.status + ')، جرّب تاني بعد لحظات.' });
      }
    } catch (e) {
      console.error('[ai-chat] fetch failed', endpoint, e);
      messages.push({ role: 'assistant', ts: Date.now(), content: 'مش قادر أوصل للمساعد دلوقتي، شكله النت أو الخدمة مشغولة جرّب تاني بعد لحظات.' });
    } finally {
      busy = false; save(); render();
    }
  }

  /* ---------- full page ---------- */
  function initPage() {
    var list = document.getElementById('aiMessages');
    if (!list || list.__aiBound) return;
    list.__aiBound = true;
    load();
    var view = buildView(
      list,
      document.getElementById('aiInput'),
      document.getElementById('aiSendBtn'),
      document.getElementById('aiSuggestions'),
      document.getElementById('aiContextChipWrap')
    );
    if (view.suggestions && !view.suggestions.children.length) view.suggestions.innerHTML = suggestionsHTML();
    wireComposer(view, document.getElementById('aiForm'));
    var clear = document.getElementById('aiClearBtn');
    if (clear) clear.addEventListener('click', clearChat);
    var newBtn = document.getElementById('aiNewChatBtn');
    if (newBtn) newBtn.addEventListener('click', startNewConversation);
    var histNewBtn = document.getElementById('aiHistoryNewBtn');
    if (histNewBtn) histNewBtn.addEventListener('click', startNewConversation);
    var histToggle = document.getElementById('aiHistoryToggle');
    var histPanel = document.getElementById('aiHistoryPanel');
    if (histToggle && histPanel) {
      histToggle.addEventListener('click', function () {
        histPanel.hidden = !histPanel.hidden;
        if (!histPanel.hidden) renderHistory();
      });
    }
    var histList = document.getElementById('aiHistoryList');
    if (histList) {
      histList.addEventListener('click', function (ev) {
        var delBtn = ev.target.closest('[data-thread-del]');
        if (delBtn) { deleteThread(delBtn.dataset.threadDel); return; }
        var openBtn = ev.target.closest('[data-thread-open]');
        if (openBtn) switchThread(openBtn.dataset.threadOpen);
      });
    }
    renderHistory();
    document.body.classList.add('full-chat-active');
    document.querySelectorAll('[data-ai-mode]').forEach(function (b) {
      b.addEventListener('click', function () { setMode(b.dataset.aiMode); });
    });
    var params = new URLSearchParams(location.search);
    setMode(params.get('mode') === 'fatwa' ? 'fatwa' : 'chat');
    render();
    try {
      var pending = sessionStorage.getItem('ramadan_ai_pending_explain');
      if (pending) {
        sessionStorage.removeItem('ramadan_ai_pending_explain');
        var pObj = JSON.parse(pending);
        if (pObj && pObj.text) {
          var pKind = pObj.kind || 'ayah';
          context = { kind: pKind, text: pObj.text, ref: pObj.ref || '' };
          setMode('chat');
          if (pObj.reply) {
            // Instant handoff from quick-explain popup: seed a fresh thread with zero re-fetch
            activeThreadId = null;
            messages = [
              { role: 'user', content: explainPromptFor(pKind) + (pObj.ref ? ' (' + pObj.ref + ')' : '') },
              { role: 'assistant', content: String(pObj.reply) }
            ];
            save();
            render();
          } else {
            render();
            send(explainPromptFor(pKind));
          }
        }
      }
    } catch (e) {}
  }
  function clearChat() {
    if (activeThreadId) deleteThread(activeThreadId);
    else { messages = []; context = null; render(); }
  }

  /* حياة الشخصية: رمش عشوائي + قفزة فرح */
  function startRigLife(el) {
    (function blink() {
      setTimeout(function () {
        el.classList.add('blink');
        setTimeout(function () { el.classList.remove('blink'); blink(); }, 150);
      }, 2400 + Math.random() * 2600);
    })();
  }
  function rigJump() {
    if (!fab) return;
    fab.classList.remove('jump');
    void fab.offsetWidth;
    fab.classList.add('jump');
    setTimeout(function () { fab.classList.remove('jump'); }, 680);
  }

  /* الشخصية 3D الحقيقية: تتحمّل كسولاً فوق الريج، ولو فشلت الريج يفضل */
  var mascot3d = null;
  function loadMascot3D() {
    if (mascot3d || !fab) return;
    function mount() {
      if (!window.RamadanMascot3D || mascot3d) return;
      mascot3d = RamadanMascot3D.mount(fab, {});
      if (mascot3d.setBar) mascot3d.setBar(true);
    }
    if (window.RamadanMascot3D) { mount(); return; }
    var sc = document.createElement('script');
    sc.src = 'js/mascot-3d.js?v=nafha57';
    sc.onload = mount;
    sc.onerror = function () {}; // الريج الطبقي هو البديل
    document.head.appendChild(sc);
  }

  /* ---------- app-bar mascot + panel (every screen) ----------
   * الشخصية صغيرة خالص وقاعدة في الشريط العلوي جنب اسم الموقع
   * (مكانها #aiMascotSlot اللي main.js بيحقنه في الشريط)، ثابتة
   * وحركة خفيفة بس، ودوسة عليها تفتح لوحة الشات. مفيش ركن على
   * الجنب ولا سحب. */
  var fab = null, panel = null, panelView = null;

  function attachFabToBar() {
    // تم إزالة الزر العائم الجانبي نهائياً — المساعد متاح من الشريط السفلي والـexplain والشير الموحد
    var stray = document.getElementById('aiFab');
    if (stray && stray.parentNode) stray.parentNode.removeChild(stray);
  }

  function mountFloating() {
    if (panel || !document.body) return;
    load();
    attachFabToBar();

    panel = document.createElement('div');
    panel.id = 'aiPanel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'المساعد الرمضاني');
    panel.hidden = true;
    panel.innerHTML =
      '<div class="ai-panel-head">' +
        '<div class="ai-panel-title">' + avatarMark() + ' المساعد الرمضاني</div>' +
        '<div class="ai-panel-actions">' +
          '<button type="button" class="ai-panel-btn" data-act="clear" aria-label="مسح المحادثة"><i class="fas fa-trash-can"></i></button>' +
          '<a class="ai-panel-btn" href="ai.html" aria-label="فتح الشاشة الكاملة"><i class="fas fa-expand"></i></a>' +
          '<button type="button" class="ai-panel-btn" data-act="close" aria-label="إغلاق"><i class="fas fa-xmark"></i></button>' +
        '</div>' +
      '</div>' +
      '<div class="ai-messages ai-panel-messages"></div>' +
      '<div class="ai-context-wrap"></div>' +
      '<div class="ai-suggestions">' + suggestionsHTML() + '</div>' +
      '<form class="ai-composer ai-panel-composer">' +
        '<textarea class="ai-input" dir="rtl" rows="1" maxlength="2000" placeholder="اسأل المساعد…" aria-label="رسالتك للمساعد"></textarea>' +
        '<button type="submit" class="ai-send-btn" aria-label="إرسال"><i class="fas fa-paper-plane"></i></button>' +
      '</form>';
    document.body.appendChild(panel);
    panelView = buildView(
      panel.querySelector('.ai-panel-messages'),
      panel.querySelector('.ai-input'),
      panel.querySelector('.ai-send-btn'),
      panel.querySelector('.ai-suggestions'),
      panel.querySelector('.ai-context-wrap')
    );
    wireComposer(panelView, panel.querySelector('form'));
    panel.querySelector('[data-act="close"]').addEventListener('click', closePanel);
    panel.querySelector('[data-act="clear"]').addEventListener('click', clearChat);
    render();
  }
  function openPanel() {
    if (!panel) mountFloating();
    panel.hidden = false;
    if (fab) {
      fab.classList.add('panel-open');
      fab.setAttribute('aria-expanded', 'true');
    }
    render();
    requestAnimationFrame(function () { panel.classList.add('open'); });
    var input = panel.querySelector('.ai-input');
    if (input && !context) setTimeout(function () { input.focus(); }, 250);
  }
  function closePanel() {
    if (!panel) return;
    panel.classList.remove('open');
    if (fab) {
      fab.classList.remove('panel-open');
      fab.setAttribute('aria-expanded', 'false');
    }
    setTimeout(function () {
      panel.hidden = true;
      if (mascot3d) mascot3d.resume();
    }, 220);
  }

  /* ---------- explain ayah / hadith / any shared content ---------- */
  function explainPromptFor(kind) {
    var map = {
      ayah: 'اشرح لي هذه الآية شرحاً مبسطاً',
      hadith: 'اشرح لي هذا الحديث شرحاً مبسطاً',
      dhikr: 'اشرح لي فضل ومعنى هذا الذكر شرحاً مبسطاً',
      dua: 'اشرح لي معنى هذا الدعاء شرحاً مبسطاً',
      name: 'اشرح لي معنى هذا الاسم من أسماء الله الحسنى وكيف نعيش به',
      story: 'لخّص لي هذه القصة وما الدروس المستفادة منها',
      sadaqah: 'حدثني باختصار عن فضل هذه الصدقة الجارية',
      achievement: 'شجعني وقدم لي نصيحة عملية للاستمرار على هذا الإنجاز في رمضان'
    };
    return map[kind] || 'اشرح لي هذا المحتوى شرحاً مبسطاً';
  }
  var EXPLAIN_CACHE_KEY = 'ramadan_ai_explain_cache_v1';
  function readExplainCache() {
    try { return JSON.parse(localStorage.getItem(EXPLAIN_CACHE_KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  function saveExplainCache(key, reply) {
    try {
      var c = readExplainCache();
      c[key] = { reply: reply, ts: Date.now() };
      var keys = Object.keys(c);
      if (keys.length > 80) {
        keys.sort(function (a, b) { return (c[a].ts || 0) - (c[b].ts || 0); });
        keys.slice(0, keys.length - 80).forEach(function (k) { delete c[k]; });
      }
      localStorage.setItem(EXPLAIN_CACHE_KEY, JSON.stringify(c));
    } catch (e) {}
  }

  function explainTitleFor(kind) {
    var titles = {
      ayah: 'تفسير الآية', hadith: 'شرح الحديث', dhikr: 'معنى وفضل الذكر',
      dua: 'معنى الدعاء', name: 'معنى اسم الله', story: 'ملخص ودروس السيرة',
      sadaqah: 'فضل الصدقة الجارية', achievement: 'رسالة تشجيعية'
    };
    return titles[kind] || 'شرح بالذكاء الاصطناعي';
  }

  async function openQuickExplain(kind, text, ref) {
    kind = kind || 'ayah';
    text = String(text || '').trim();
    ref = String(ref || '').trim();
    if (!text) return;

    var prev = document.getElementById('aiQuickExplainOverlay');
    if (prev) prev.remove();

    var overlay = document.createElement('div');
    overlay.id = 'aiQuickExplainOverlay';
    overlay.className = 'ushare-overlay';
    overlay.style.zIndex = '370';

    var bodyHtml =
      '<div class="ushare-sheet ai-qexp-sheet" role="dialog" aria-modal="true" aria-label="' + esc(explainTitleFor(kind)) + '">' +
        '<div class="ushare-grab" aria-hidden="true"></div>' +
        '<div class="ushare-head">' +
          '<h3 class="ushare-title">' + esc(explainTitleFor(kind)) + (ref ? ' · ' + esc(ref) : '') + '</h3>' +
          '<button type="button" class="ushare-close" data-qexp-close aria-label="إغلاق">' + svgIcon('close') + '</button>' +
        '</div>' +
        '<div class="ushare-preview"><div class="ushare-preview-text">' + esc(text.slice(0, 240)) + '</div></div>' +
        '<div class="ai-qexp-body" id="aiQexpBody">' +
          '<div class="rk-skel rk-skel-line w-90" style="margin-bottom:8px"></div>' +
          '<div class="rk-skel rk-skel-line w-65" style="margin-bottom:8px"></div>' +
          '<div class="rk-skel rk-skel-line w-40"></div>' +
        '</div>' +
        '<div class="ai-qexp-foot" id="aiQexpFoot" hidden>' +
          '<button type="button" class="ai-qexp-btn" data-qexp-copy>نسخ الشرح</button>' +
          '<button type="button" class="ai-qexp-btn is-sky" data-qexp-more>متابعة في المساعد</button>' +
        '</div>' +
      '</div>';

    overlay.innerHTML = bodyHtml;
    document.body.appendChild(overlay);
    requestAnimationFrame(function () { overlay.classList.add('is-open'); });

    var closed = false;
    function onKey(e) { if (e.key === 'Escape') close(); }
    function close(after) {
      if (closed) return;
      closed = true;
      document.removeEventListener('keydown', onKey);
      overlay.classList.remove('is-open');
      setTimeout(function () { if (overlay.parentNode) overlay.remove(); if (after) after(); }, 180);
    }
    document.addEventListener('keydown', onKey);
    overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });
    overlay.querySelector('[data-qexp-close]').addEventListener('click', function () { close(); });

    var bodyEl = overlay.querySelector('#aiQexpBody');
    var footEl = overlay.querySelector('#aiQexpFoot');
    var finalReply = '';

    function showReply(reply) {
      if (closed) return;
      finalReply = reply;
      bodyEl.innerHTML = '<div class="ai-qexp-text">' + format(reply) + '</div>';
      footEl.hidden = false;
    }

    overlay.querySelector('[data-qexp-copy]').addEventListener('click', function () {
      if (!finalReply) return;
      var full = (ref ? ref + '\n' : '') + finalReply;
      if (navigator.clipboard) navigator.clipboard.writeText(full).then(function () {
        if (window.Swal) Swal.fire({ toast: true, position: 'top-end', icon: 'success', title: 'تم نسخ الشرح', showConfirmButton: false, timer: 1400, background: '#160227', color: '#fff' });
      });
    });
    overlay.querySelector('[data-qexp-more]').addEventListener('click', function () {
      close(function () {
        try {
          sessionStorage.setItem('ramadan_ai_pending_explain', JSON.stringify({
            kind: kind, text: text, ref: ref, reply: finalReply || ''
          }));
        } catch (e) {}
        var aiUrl = new URL('ai.html', location.href).href;
        if (window.spaCore && typeof window.spaCore.navigateTo === 'function') {
          window.spaCore.navigateTo(aiUrl);
        } else {
          location.href = aiUrl;
        }
      });
    });

    // Instant 0ms cache hit
    var cacheKey = kind + '|' + ref + '|' + text.slice(0, 80);
    var cache = readExplainCache();
    if (cache[cacheKey] && cache[cacheKey].reply) {
      showReply(cache[cacheKey].reply);
      return;
    }

    // Fast single-message call (no heavy conversation history payload)
    var workerUrl = (window.RAMADAN_AI_WORKER_URL || DEFAULT_WORKER_URL || '').replace(/\/+$/, '');
    var kindLabel = explainTitleFor(kind);
    var shortPrompt = 'باختصار ووضوح في فقرتين قصيرتين جداً، ' + explainPromptFor(kind) + ':\n' +
      (ref ? '[' + ref + ']\n' : '') + '«' + text.slice(0, 700) + '»';
    try {
      var headers = Object.assign({ 'Content-Type': 'application/json' }, await authHeader());
      var ctrl = new AbortController();
      var timer = setTimeout(function () { ctrl.abort(); }, 25000);
      var res = await fetch(workerUrl + '/chat', {
        method: 'POST', headers: headers, signal: ctrl.signal,
        body: JSON.stringify({ messages: [{ role: 'user', content: shortPrompt }] })
      });
      clearTimeout(timer);
      var data = null;
      try { data = await res.json(); } catch (e) {}
      if (res.ok && data && data.reply) {
        saveExplainCache(cacheKey, data.reply);
        showReply(data.reply);
      } else if (res.status === 429) {
        bodyEl.innerHTML = '<div class="ai-qexp-err">وصلنا لحد الطلبات المؤقت — انتظر لحظة وجرّب تاني.</div>';
      } else {
        console.error('[quick-explain]', res.status, data);
        bodyEl.innerHTML = '<div class="ai-qexp-err">تعذّر جلب ' + esc(kindLabel) + ' حالياً (' + res.status + ').</div>';
      }
    } catch (e) {
      console.error('[quick-explain] failed', e);
      if (!closed) bodyEl.innerHTML = '<div class="ai-qexp-err">تأكد من الاتصال بالإنترنت وجرّب تاني.</div>';
    }
  }

  function explain(kind, text, ref) {
    kind = kind || 'ayah';
    // When reading inside any page (Quran, Hadith, Adhkar, Names, Seerah):
    // open a FAST in-place popup sheet so the reader never loses their place!
    if (!document.getElementById('aiMessages')) {
      openQuickExplain(kind, text, ref);
      return;
    }
    context = { kind: kind, text: String(text || '').trim(), ref: String(ref || '').trim() };
    setMode('chat');
    render();
    send(explainPromptFor(kind));
  }
  function explainButton(kind, text, ref) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ai-explain-btn';
    btn.innerHTML = svgIcon('crescent') + '<span>اشرح بالذكاء الاصطناعي</span>';
    btn.addEventListener('click', function (ev) {
      ev.preventDefault(); ev.stopPropagation();
      explain(kind, text, ref);
    });
    return btn;
  }
  function scanExplainTargets() {
    // آيات المصحف: زر الشرح متاح عبر الضغط المطوّل على الآية وداخل شيت المشاركة الموحّد،
    // فلا نحقن زرار إضافي جوه كروت الآيات للحفاظ على نظافة وترتيب الأزرار.
    document.querySelectorAll('.ayah-card .ai-explain-btn, .hadith-page-sheet > .ai-explain-btn').forEach(function (el) { el.remove(); });
    // أحاديث (البطاقات الجديدة وصفحة الأحاديث تحمل data-ai-explain="1" فلا يتكرر الزر)
    document.querySelectorAll('#hadithContainer > div:not([data-ai-explain]):not(.hadith-page-sheet)').forEach(function (card) {
      card.setAttribute('data-ai-explain', '1');
      var textEl = card.querySelector('.font-amiri');
      if (!textEl) return;
      var src = card.textContent.includes('المصدر: مسلم') ? 'صحيح مسلم' : 'صحيح البخاري';
      var numMatch = card.textContent.match(/رقم الحديث\s*(\d+)/);
      var ref = src + (numMatch ? ' — حديث ' + numMatch[1] : '');
      var footer = card.querySelector('.flex.items-center.justify-between') || card;
      footer.appendChild(explainButton('hadith', textEl.textContent.trim(), ref));
    });
    // آية عشوائية: الزرار بيتحط في مكانه المخصص تحت صف الأزرار جوه الكارت،
    // مش ملزوق في آخر الكارت بره ترتيب المحتوى (كان بيبوّظ توزيع الأزرار)
    var verse = document.getElementById('randomAyah');
    if (verse && !verse.__aiExplain) {
      var slot = document.getElementById('verseExplainSlot');
      if (slot && slot.querySelector('.ai-explain-btn')) {
        verse.__aiExplain = true;
      } else {
        verse.__aiExplain = true;
        var holder = slot || verse.closest('.glass-effect') || verse.parentElement;
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ai-explain-btn';
        btn.innerHTML = svgIcon('crescent') + '<span>اشرح بالذكاء الاصطناعي</span>';
        btn.addEventListener('click', function (ev) {
          ev.preventDefault(); ev.stopPropagation();
          var refEl = document.getElementById('randomReference');
          explain('ayah', verse.dataset.text || verse.textContent.trim(), refEl ? refEl.textContent.trim() : 'آية من القرآن الكريم');
        });
        holder.appendChild(btn);
      }
    }
  }
  var scanTimer = null;
  function scheduleScan() {
    clearTimeout(scanTimer);
    scanTimer = setTimeout(scanExplainTargets, 350);
  }

  function boot() {
    mountFloating();
    initPage();
    scanExplainTargets();
    new MutationObserver(scheduleScan).observe(document.body, { childList: true, subtree: true });
  }

  function ask(prompt) {
    context = null;
    openPanel();
    render();
    if (prompt) send(prompt);
  }

  window.RamadanAIChat = {
    init: initPage,
    newChat: startNewConversation,
    ask: ask,
    send: send,
    explain: explain,
    openPanel: openPanel,
    closePanel: closePanel,
    attachToBar: attachFabToBar,
    mascot: function () { return fab; },
    mascot3d: function () { return mascot3d; }
  };
  window.addEventListener('spaPageLoaded', function () {
    initPage(); scanExplainTargets();
    attachFabToBar(); // الشريط اتحقن من جديد مع التنقل، رجّع الشخصية مكانها
  });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
