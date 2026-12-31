// ===== Mandatory auth gate: hide app until auth state is known (no flash) =====
(function authGatePending() {
  document.documentElement.classList.add('auth-pending');
  var st = document.createElement('style');
  st.id = 'auth-pending-style';
  st.textContent = 'html.auth-pending body{visibility:hidden!important}' +
    'html.auth-pending #authGate{visibility:visible!important}';
  (document.head || document.documentElement).appendChild(st);
})();

// ===== Theme (dark default / light) — applied before paint to avoid flash =====
(function applyStoredTheme() {
  try {
    var t = localStorage.getItem('ramadan-theme');
    document.documentElement.dataset.theme = (t === 'light') ? 'light' : 'dark';
  } catch (e) { document.documentElement.dataset.theme = 'dark'; }
})();

function currentTheme() { return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'; }

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem('ramadan-theme', theme); } catch (e) {}
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'light' ? '#F8F6FA' : '#220135');
  document.querySelectorAll('.theme-seg-btn').forEach(function (btn) {
    var active = btn.dataset.themeChoice === theme;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
}

function toggleTheme() { applyTheme(currentTheme() === 'light' ? 'dark' : 'light'); }
function setTheme(theme) { applyTheme(theme === 'light' ? 'light' : 'dark'); }

// Arch / mihrab logo mark (reference identity), drawn as inline SVG.
function logoMarkSVG(cls) {
  return '<svg class="' + (cls || 'logo-mark') + '" viewBox="0 0 48 48" fill="none" aria-hidden="true">' +
    '<path d="M10 42V24C10 13 16 5 24 5C32 5 38 13 38 24V42" stroke="currentColor" stroke-width="3.4" stroke-linecap="round"/>' +
    '<path d="M17 42V26C17 18.5 20 13 24 13C28 13 31 18.5 31 26V42" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" opacity=".75"/>' +
    '<circle cx="24" cy="27" r="3" fill="currentColor"/>' +
    '<path d="M6 42H42" stroke="currentColor" stroke-width="3.4" stroke-linecap="round"/></svg>';
}

// Font-size control (reference "+ / - حجم الخط"), persisted.
function applyFontScale(scale) {
  scale = Math.min(1.3, Math.max(0.85, scale));
  document.documentElement.style.setProperty('--font-scale', scale);
  try { localStorage.setItem('ramadan-font-scale', String(scale)); } catch (e) {}
  return scale;
}
function adjustFontScale(delta) {
  var current = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--font-scale')) || 1;
  applyFontScale(Math.round((current + delta) * 100) / 100);
}
(function restoreFontScale() {
  try {
    var saved = parseFloat(localStorage.getItem('ramadan-font-scale'));
    if (saved) document.documentElement.style.setProperty('--font-scale', Math.min(1.3, Math.max(0.85, saved)));
  } catch (e) {}
})();
function fontControlHTML() {
  return '<div class="font-control-row"><span class="font-control-label">حجم الخط</span>' +
    '<div class="font-control" role="group" aria-label="حجم الخط">' +
    '<button type="button" onclick="adjustFontScale(-0.05)" aria-label="تصغير الخط">−</button>' +
    '<span class="font-control-divider"></span>' +
    '<button type="button" onclick="adjustFontScale(0.05)" aria-label="تكبير الخط">+</button>' +
    '</div></div>';
}


// Shared fetch with timeout so a dead network never hangs a page forever.
window.fetchWithTimeout = async function (url, options = {}, timeoutMs = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally { clearTimeout(timer); }
};


// Convert a wall-clock time in an IANA timezone to a real instant (ms).
window.wallTimeToInstant = function (y, mo, d, h, mi, timeZone) {
  const guess = Date.UTC(y, mo - 1, d, h, mi, 0);
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(guess));
    const p = {};
    parts.forEach(x => { p[x.type] = parseInt(x.value, 10); });
    const asUTC = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    return guess - (asUTC - guess);
  } catch (e) {
    return new Date(y, mo - 1, d, h, mi, 0).getTime();
  }
};
// Defer non-critical injection (AI assistant / auth / Firebase) until the
// page has loaded and the browser is idle, so first paint + prayer times
// are never blocked by them.
window.__deferIdle = window.__deferIdle || function (cb) {
  function run() {
    if ('requestIdleCallback' in window) requestIdleCallback(function () { cb(); }, { timeout: 2000 });
    else setTimeout(cb, 200);
  }
  if (document.readyState === 'complete') run();
  else window.addEventListener('load', run, { once: true });
};

window.parsePrayerTime = function (timeStr) {
  const [h, mi] = String(timeStr || '').split(' ')[0].split(':').map(Number);
  return { h: h || 0, m: mi || 0 };
};

// PWA Install Logic
let deferredPrompt;

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredPrompt = e;
  // Update UI to show install button if needed
  const installBtn = document.getElementById('installAppBtn');
  if (installBtn) installBtn.classList.remove('hidden');
});

async function installPWA() {
  if (!deferredPrompt) return;
  deferredPrompt.prompt();
  const { outcome } = await deferredPrompt.userChoice;
  deferredPrompt = null;
  if (outcome === 'accepted') {
    const installBtn = document.getElementById('installAppBtn');
    if (installBtn) installBtn.classList.add('hidden');
  }
}

function injectNav(activePage = 'home') {
  // Inject notifications script if not present
  if (!document.querySelector('script[src*="notifications.js"]')) {
    const script = document.createElement('script');
    script.src = 'js/notifications.js?v=nafha57';
    document.head.appendChild(script);

    // Auto init after load
    script.onload = () => {
      if (typeof initNotifications === 'function') initNotifications();
    };
  }

  const navHTML = `
    <nav class="site-nav fixed w-full z-40 backdrop-blur-xl" style="padding-top: env(safe-area-inset-top);">
      <div class="container mx-auto px-4 py-3">
        <div class="flex justify-between items-center">
          <div class="brand-wrap">
            <a href="index.html" class="brand-block" aria-label="رمضان كريم — الرئيسية">
              ${logoMarkSVG('logo-mark')}
              <span class="brand-text">
                <span class="brand-name">رمضان كريم</span>
                <span class="brand-date" id="navDate"></span>
              </span>
            </a>
          </div>
          
          <div class="hidden xl:flex items-center gap-2">
            ${generateDesktopLinks(activePage)}
          </div>
          
          <div class="flex items-center gap-2">
            <a href="social.html" class="nav-msg-pill nav-msg-btn" aria-label="الرسائل والأصدقاء">
              <i class="fas fa-paper-plane"></i><span class="nav-msg-label">الرسائل</span>
              <span class="nav-msg-badge" style="display:none"></span>
            </a>
            <div id="auth-slot"></div>
            <div class="theme-segmented" role="group" aria-label="الوضع الليلي أو الفاتح">
              <button type="button" class="theme-seg-btn" data-theme-choice="dark" onclick="setTheme('dark')" aria-label="الوضع الليلي"><i class="fas fa-moon"></i></button>
              <button type="button" class="theme-seg-btn" data-theme-choice="light" onclick="setTheme('light')" aria-label="الوضع الفاتح"><i class="fas fa-sun"></i></button>
            </div>
            <button type="button" class="nav-icon-btn" onclick="toggleMobileMenu()" aria-label="كل الأقسام والإعدادات">
              <i class="fas fa-gear"></i>
            </button>
          </div>
        </div>
      </div>
    </nav>
      <div id="mobileMenu" class="hidden mobile-menu overflow-y-auto custom-scrollbar">
        <div class="flex flex-col p-4 gap-2">
            ${generateMobileLinks(activePage)}
        </div>
      </div>`;

  document.getElementById('nav-placeholder').innerHTML = navHTML;
  var navDateEl = document.getElementById('navDate');
  if (navDateEl) {
    try { navDateEl.textContent = new Intl.DateTimeFormat('ar-EG', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date()); }
    catch (e) { navDateEl.textContent = ''; }
  }
  injectBottomNav(activePage);
  if (window.RamadanAIChat && RamadanAIChat.attachToBar) RamadanAIChat.attachToBar();
  document.querySelectorAll('.font-control-slot').forEach(function (slot) {
    if (!slot.innerHTML.trim()) slot.innerHTML = fontControlHTML();
  });
  applyTheme(currentTheme());
  if (deferredPrompt) document.getElementById('installAppBtn')?.classList.remove('hidden');
  if (typeof initNotifications === 'function' && !window.__notificationsInitStarted) {
    window.__notificationsInitStarted = true;
    initNotifications().catch(() => {});
  }
  // Auth module — registration is MANDATORY, so it loads immediately
  // (the gate overlay covers the app until the auth state resolves).
  if (!window.RamadanAuth && !window.__authLoading) {
    window.__authLoading = true;
    (function () {
      var cfg = document.createElement('script');
      cfg.src = 'js/firebase-config.js?v=nafha57';
      cfg.onload = function () {
        var a = document.createElement('script');
        a.src = 'js/auth.js?v=nafha57';
        a.onload = function () {
          if (window.RamadanAuth) window.RamadanAuth.init();
          var sv = document.createElement('script');
          sv.src = 'js/firebase-services.js?v=nafha57';
          document.head.appendChild(sv);
          var soc = document.createElement('script');
          soc.src = 'js/social.js?v=nafha57';
          document.head.appendChild(soc);
        };
        document.head.appendChild(a);
      };
      document.head.appendChild(cfg);
    })();
  } else if (window.RamadanAuth) {
    window.RamadanAuth.renderSlot();
  }
}


function injectBottomNav(activePage = 'home') {
  const items = [
    { id: 'home', href: 'index.html', text: 'الرئيسية', icon: 'fas fa-home' },
    { id: 'adhkar', href: 'adhkar.html', text: 'الأذكار', icon: 'far fa-bookmark' },
    { id: 'ai', href: 'ai.html', text: 'المساعد', icon: 'fas fa-moon' },
    { id: 'tasbih', href: 'tasbih.html', text: 'المسبحة', icon: 'tasbih-beads' },
    { id: 'sadaqah', href: 'sadaqah.html', text: 'صدقة', icon: 'far fa-heart' },
  ];
  let bar = document.getElementById('bottom-nav');
  if (!bar) {
    bar = document.createElement('nav');
    bar.id = 'bottom-nav';
    bar.setAttribute('aria-label', 'التنقل الرئيسي');
    document.body.appendChild(bar);
  }
  bar.innerHTML = items.map(item => `
    <a href="${item.href}" class="bottom-nav-item ${activePage === item.id ? 'active' : ''}" ${activePage === item.id ? 'aria-current="page"' : ''}>
      <span class="bottom-nav-icon">${item.icon === 'tasbih-beads'
        ? '<svg class="beads-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="8.2" stroke="currentColor" stroke-width="2.6" stroke-dasharray="0.1 4.35" stroke-linecap="round"/><path d="M12 2.6v3" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>'
        : '<i class="' + item.icon + '"></i>'}</span>
      <span class="bottom-nav-label">${item.text}</span>
    </a>`).join('');
}

function generateDesktopLinks(active) {
  const allLinks = [
    { id: 'home', href: 'index.html', text: 'الرئيسية', icon: 'fas fa-home' },
    { id: 'quran', href: 'quran.html', text: 'المصحف', icon: 'fas fa-quran' },
    { id: 'adhkar', href: 'adhkar.html', text: 'الأذكار', icon: 'fas fa-praying-hands' },
    { id: 'prayer', href: 'prayer.html', text: 'مواقيت الصلاة', icon: 'fas fa-clock' },
    { id: 'tracker', href: 'tracker.html', text: 'تتبع رمضان', icon: 'fas fa-calendar-check' },
    { id: 'ai', href: 'ai.html', text: 'المساعد الرمضاني', icon: 'fas fa-moon' },
    { id: 'social', href: 'social.html', text: 'الرسائل والأصدقاء', icon: 'fas fa-paper-plane' },
    { id: 'radio', href: 'radio.html', text: 'الإذاعة', icon: 'fas fa-radio' },
    { id: 'sadaqah', href: 'sadaqah.html', text: 'صدقة جارية', icon: 'fas fa-hand-holding-heart' },
    { id: 'quiz', href: 'quiz.html', text: 'مساعد الحفظ', icon: 'fas fa-brain' },
    { id: 'reciters', href: 'reciters.html', text: 'القراء', icon: 'fas fa-microphone' },
    { id: 'bookmarks', href: 'bookmarks.html', text: 'المفضلة', icon: 'fas fa-heart' },
    { id: 'tafsir', href: 'tafsir.html', text: 'التفسير', icon: 'fas fa-book-open-reader' },
    { id: 'hadith', href: 'hadith.html', text: 'الأحاديث', icon: 'fas fa-book' },
    { id: 'seerah', href: 'seerah.html', text: 'السيرة والأنبياء', icon: 'fas fa-book-open' },
    { id: 'names', href: 'names.html', text: 'أسماء الله', icon: 'fas fa-star' },
    { id: 'tasbih', href: 'tasbih.html', text: 'السبحة', icon: 'fas fa-fingerprint' },
    { id: 'verse', href: 'verse.html', text: 'آية عشوائية', icon: 'fas fa-bolt' },
    { id: 'cards', href: 'cards.html', text: 'بطاقات', icon: 'fas fa-id-card' },
    { id: 'zakat', href: 'zakat.html', text: 'الزكاة', icon: 'fas fa-coins' },
    { id: 'khatma', href: 'khatma.html', text: 'الختمة', icon: 'fas fa-check-double' },
    { id: 'moshaf', href: 'moshaf.html', text: 'تحميل المصحف', icon: 'fas fa-download' },
    { id: 'share', href: 'share.html', text: 'نشر التطبيق', icon: 'fas fa-share-nodes' },
    { id: 'account', href: 'account.html', text: 'حسابي والمزامنة', icon: 'fas fa-user' },
  ];

  const mainLinks = allLinks.slice(0, 7);
  const otherLinks = allLinks.slice(7);

  let html = mainLinks.map(link => {
    const isActive = active === link.id;
    const classes = isActive
      ? 'text-ramadan-dark bg-ramadan-gold px-4 py-1.5 rounded-full font-bold shadow-[0_0_10px_rgba(165,221,251,0.4)]'
      : 'text-gray-300 hover:text-white hover:bg-white/5 px-3 py-1.5 rounded-full transition-all';

    return `<a href="${link.href}" class="${classes} text-[0.85rem] whitespace-nowrap flex items-center gap-1">
      <i class="${link.icon}"></i> ${link.text}
    </a>`;
  }).join('');

  // Add "More" Dropdown
  const isOtherActive = otherLinks.some(l => l.id === active);
  const moreBtnClasses = isOtherActive
    ? 'text-ramadan-dark bg-ramadan-gold px-4 py-1.5 rounded-full font-bold'
    : 'text-gray-300 hover:text-white hover:bg-white/5 px-4 py-1.5 rounded-full transition-all';

  html += `
    <div class="relative group">
      <button class="${moreBtnClasses} text-[0.85rem] flex items-center gap-2">
        <i class="fas fa-ellipsis-h"></i>
        <span>المزيد</span>
      </button>
      <div class="absolute top-full left-0 mt-2 w-56 bg-ramadan-dark/95 backdrop-blur-xl border border-ramadan-gold/20 rounded-2xl py-2 opacity-0 invisible group-hover:opacity-100 group-hover:visible transition-all z-50 shadow-2xl overflow-hidden scale-95 group-hover:scale-100 origin-top-left">
        <div class="max-h-[70vh] overflow-y-auto custom-scrollbar">
          ${otherLinks.map(link => `
            <a href="${link.href}" class="flex items-center gap-3 px-4 py-2.5 text-sm ${active === link.id ? 'text-ramadan-gold bg-white/5' : 'text-gray-300'} hover:bg-white/10 hover:text-white transition-colors">
              <i class="${link.icon} w-5 text-center opacity-70"></i>
              <span>${link.text}</span>
            </a>
          `).join('')}
        </div>
      </div>
    </div>
  `;

  return html;
}

function menuSvg(name) {
  var p = {
    home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V20h14V9.5"/>',
    worship: '<circle cx="12" cy="12" r="8"/><path d="M12 7.5V12l3 2"/>',
    quran: '<path d="M2 5.5A2.5 2.5 0 0 1 4.5 3H12v17H4.5A2.5 2.5 0 0 0 2 22z"/><path d="M22 5.5A2.5 2.5 0 0 0 19.5 3H12v17h7.5A2.5 2.5 0 0 1 22 22z"/>',
    social: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
    tools: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
    chev: '<polyline points="6 9 12 15 18 9"/>'
  };
  return '<svg class="menu-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (p[name] || '') + '</svg>';
}

function generateMobileLinks(active) {
  const sections = [
    {
      id: 'worship', title: 'العبادة اليومية', icon: 'worship',
      items: [
        { id: 'adhkar', href: 'adhkar.html', text: 'الأذكار اليومية', icon: 'fas fa-praying-hands' },
        { id: 'prayer', href: 'prayer.html', text: 'مواقيت الصلاة', icon: 'fas fa-clock' },
        { id: 'tracker', href: 'tracker.html', text: 'تتبع عبادتك', icon: 'fas fa-calendar-check' },
        { id: 'tasbih', href: 'tasbih.html', text: 'السبحة الإلكترونية', icon: 'fas fa-fingerprint' },
        { id: 'khatma', href: 'khatma.html', text: 'الختمة الجماعية', icon: 'fas fa-check-double' },
      ]
    },
    {
      id: 'quran', title: 'القرآن الكريم', icon: 'quran',
      items: [
        { id: 'quran', href: 'quran.html', text: 'المصحف الكريم', icon: 'fas fa-quran' },
        { id: 'reciters', href: 'reciters.html', text: 'قراء القرآن', icon: 'fas fa-microphone' },
        { id: 'radio', href: 'radio.html', text: 'إذاعة القرآن', icon: 'fas fa-radio' },
        { id: 'quiz', href: 'quiz.html', text: 'مساعد الحفظ', icon: 'fas fa-brain' },
        { id: 'tafsir', href: 'tafsir.html', text: 'تفسير القرآن', icon: 'fas fa-book-open-reader' },
        { id: 'verse', href: 'verse.html', text: 'آية عشوائية', icon: 'fas fa-bolt' },
        { id: 'moshaf', href: 'moshaf.html', text: 'تحميل المصحف', icon: 'fas fa-download' },
      ]
    },
    {
      id: 'social', title: 'اجتماعي', icon: 'social', hasBadge: true,
      items: [
        { id: 'social', href: 'social.html', text: 'الرسائل والأصدقاء', icon: 'fas fa-paper-plane', hasBadge: true },
      ]
    },
    {
      id: 'tools', title: 'أدوات ومساعدات', icon: 'tools',
      items: [
        { id: 'ai', href: 'ai.html', text: 'المساعد الرمضاني', icon: 'fas fa-moon' },
        { id: 'fatwa', href: 'ai.html?mode=fatwa', text: 'مساعد الفتاوى', icon: 'fas fa-scale-balanced' },
        { id: 'sadaqah', href: 'sadaqah.html', text: 'صدقة جارية', icon: 'fas fa-hand-holding-heart' },
        { id: 'names', href: 'names.html', text: 'أسماء الله الحسنى', icon: 'fas fa-star' },
        { id: 'hadith', href: 'hadith.html', text: 'الأحاديث النبوية', icon: 'fas fa-book' },
        { id: 'seerah', href: 'seerah.html', text: 'السيرة والأنبياء والصحابة', icon: 'fas fa-book-open' },
        { id: 'bookmarks', href: 'bookmarks.html', text: 'المفضلة', icon: 'fas fa-heart' },
        { id: 'cards', href: 'cards.html', text: 'بطاقات التهنئة', icon: 'fas fa-id-card' },
        { id: 'zakat', href: 'zakat.html', text: 'حاسبة الزكاة', icon: 'fas fa-coins' },
        { id: 'share', href: 'share.html', text: 'نشر التطبيق', icon: 'fas fa-share-nodes' },
        { id: 'account', href: 'account.html', text: 'حسابي والمزامنة', icon: 'fas fa-user' },
      ]
    }
  ];

  // Auto-open section containing the active page, otherwise remember last open section for this session
  var activeSec = '';
  sections.forEach(function (sec) {
    if (sec.items.some(function (i) { return i.id === active; })) activeSec = sec.id;
  });
  var savedSec = '';
  try { savedSec = sessionStorage.getItem('ramadan_menu_open_sec') || ''; } catch (e) {}
  var openSec = activeSec || savedSec;

  var homeHTML = '<a href="index.html" class="menu-pinned-home' + (active === 'home' ? ' is-active' : '') + '">' +
    menuSvg('home') + '<span>الرئيسية</span></a>';

  var accHTML = sections.map(function (sec) {
    var isOpen = openSec === sec.id;
    var itemsHTML = sec.items.map(function (link) {
      var isActive = active === link.id;
      return '<a href="' + link.href + '" class="menu-sub-item' + (isActive ? ' is-active' : '') + '">' +
        '<i class="' + link.icon + ' menu-sub-ic" aria-hidden="true"></i>' +
        '<span class="menu-sub-label">' + link.text + '</span>' +
        (link.hasBadge ? '<span class="nav-msg-badge menu-inline-badge" style="display:none"></span>' : '') +
      '</a>';
    }).join('');
    return '<div class="menu-acc-sec' + (isOpen ? ' is-open' : '') + '" data-menu-sec="' + sec.id + '">' +
      '<button type="button" class="menu-acc-head" onclick="toggleMenuSection(\'' + sec.id + '\')" aria-expanded="' + (isOpen ? 'true' : 'false') + '">' +
        menuSvg(sec.icon) +
        '<span class="menu-acc-title">' + sec.title + '</span>' +
        (sec.hasBadge ? '<span class="nav-msg-badge menu-sec-badge" style="display:none"></span>' : '') +
        '<span class="menu-acc-chev">' + menuSvg('chev') + '</span>' +
      '</button>' +
      '<div class="menu-acc-body"><div class="menu-acc-inner">' + itemsHTML + '</div></div>' +
    '</div>';
  }).join('');

  return '<div class="menu-acc-wrap">' + homeHTML + accHTML +
    '<button id="installAppBtn" onclick="installPWA()" class="hidden menu-install-btn">' +
      '<i class="fas fa-download" aria-hidden="true"></i><span>تثبيت التطبيق</span>' +
    '</button></div>';
}

function toggleMenuSection(secId) {
  var menu = document.getElementById('mobileMenu');
  if (!menu) return;
  var opened = '';
  menu.querySelectorAll('.menu-acc-sec').forEach(function (el) {
    var head = el.querySelector('.menu-acc-head');
    if (el.dataset.menuSec === secId) {
      var willOpen = !el.classList.contains('is-open');
      el.classList.toggle('is-open', willOpen);
      if (head) head.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
      if (willOpen) opened = secId;
    } else {
      el.classList.remove('is-open');
      if (head) head.setAttribute('aria-expanded', 'false');
    }
  });
  try { sessionStorage.setItem('ramadan_menu_open_sec', opened); } catch (e) {}
}



function injectFooter() {
  const footerHTML = `
    <footer class="site-footer py-12 relative overflow-hidden mt-20">
      <div class="absolute inset-0 stars opacity-30"></div>
      <div class="container mx-auto px-4 relative z-10">
        <div class="text-center">
          <div class="flex justify-center items-center gap-3 mb-6">
            ${logoMarkSVG('logo-mark logo-mark-lg')}
            <span class="text-2xl md:text-3xl font-bold font-amiri footer-brand-name">رمضان كريم</span>
          </div>
          <p class="text-gray-400 mb-6 text-sm md:text-base">تقبل الله صيامكم وقيامكم</p>
          <div class="mb-6 py-4 border-t border-b border-white/10 inline-block px-4 md:px-8">
            <p class="text-ramadan-gold font-bold text-base md:text-lg">
              <i class="fas fa-code ml-2"></i> Developed by <span class="text-xl md:text-2xl mx-2">bnkhlid</span>
            </p>
          </div>

          <div class="border-t border-white/10 pt-8 text-xs md:text-sm text-gray-500">

            <div class="flex justify-center gap-6 mb-8">
              <a href="https://www.facebook.com/mhmd.khald.555303" target="_blank" class="text-gray-400 hover:text-[#1877F2] transition-colors text-2xl transform hover:scale-110">
                  <i class="fab fa-facebook"></i>
              </a>
              <a href="https://www.tiktok.com/@zerocodex_?_r=1&_t=ZS-93d1dh1dsIc" target="_blank" class="text-gray-400 hover:text-[#ff0050] transition-colors text-2xl transform hover:scale-110">
                  <i class="fab fa-tiktok"></i>
              </a>
              <a href="https://instagram.com/bnkhlid_" target="_blank" class="text-gray-400 hover:text-[#E4405F] transition-colors text-2xl transform hover:scale-110">
                  <i class="fab fa-instagram"></i>
              </a>
            </div>
            <p>© 2026 رمضان كريم - جميع الحقوق محفوظة</p>
          </div>
        </div>
      </div>
    </footer>`;

  document.getElementById('footer-placeholder').innerHTML = footerHTML;
}

function toggleMobileMenu() {
  var menu = document.getElementById("mobileMenu");
  if (!menu) return;
  var willOpen = menu.classList.contains("hidden");
  if (willOpen) {
    var nav = document.querySelector(".site-nav");
    var bnav = document.getElementById("bottom-nav");
    var topPx = nav ? Math.round(nav.getBoundingClientRect().bottom) : 64;
    var bottomPx = 0;
    if (bnav && window.getComputedStyle(bnav).display !== "none") {
      bottomPx = Math.round(bnav.getBoundingClientRect().height);
    }
    menu.style.top = topPx + "px";
    menu.style.bottom = bottomPx + "px";
    menu.classList.remove("hidden");
  } else {
    menu.classList.add("hidden");
  }
}

// Common Tailwind Config
if (window.tailwind) tailwind.config = {
  theme: {
    extend: {
      colors: {
        "ramadan-dark": "#160227",
        "ramadan-blue": "#111184",
        "ramadan-gold": "#A5DDFB",
        "ramadan-gold-light": "#CDEFFF",
        "ramadan-purple": "#6D28D9",
        "ramadan-emerald": "#111184",
        "ramadan-teal": "#7CC7F2",
        "ramadan-green": "#220135",
        "ramadan-accent": "#A5DDFB",
        "ramadan-sky": "#A5DDFB",
        "ramadan-violet": "#220135",
        "ramadan-deep": "#160227",
        "ramadan-blue-deep": "#111184",
      },
      fontFamily: {
        amiri: ["Amiri", "serif"],
        tajawal: ["Tajawal", "sans-serif"],
        quran: ["Scheherazade New", "serif"],
      },
    },
  },
};

window.safeParse = function (raw, fallback) {
  try { const v = JSON.parse(raw); return v ?? fallback; } catch (e) { return fallback; }
};

function escapeHtml(text) {
  return String(text ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function normalizeArabic(text) {
  if (!text) return "";
  return text
    .replace(/[\u064B-\u065F\u0670]/g, "") // Remove tashkeel
    .replace(/[أإآٱ]/g, "ا") // Normalize Alif (incl. Uthmani ٱ)
    .replace(/ة/g, "ه") // Normalize Teh Marbuta
    .replace(/ى/g, "ي") // Normalize Alif Maksura
    .replace(/[ؤئ]/g, "ء")
    .replace(/[ۖ-ۭ]/g, "") // Quranic annotation marks
    .trim();
}

/**
 * Log a user activity locally
 * @param {string} icon - FontAwesome icon class
 * @param {string} text - Description of activity
 * @param {string} category - Activity category (e.g., 'الأذكار')
 */
function addActivity(icon, text, category) {
  try {
    const activities = JSON.parse(localStorage.getItem('ramadan_activities') || '[]');
    const newActivity = {
      id: Date.now(),
      icon,
      text,
      category,
      timestamp: new Date().toISOString()
    };

    // Add to start of list
    activities.unshift(newActivity);

    // Keep only last 50
    if (activities.length > 50) {
      activities.pop();
    }

    localStorage.setItem('ramadan_activities', JSON.stringify(activities));

    // Dispatch custom event so other pages can react if needed
    window.dispatchEvent(new CustomEvent('activityAdded', { detail: newActivity }));
  } catch (error) {
    console.warn("Could not log activity:", error);
  }
}

/**
 * LEGENDARY UPDATE: PERSISTENT AUDIO & SPA CORE
 */

// 1. Persistent Player Manager
window.persistentPlayer = {
  audio: new Audio(),
  currentTrack: null, // { title, subtitle, icon, category, src }
  isPlaying: false,

  init() {
    this.audio.preload = "auto";
    this.audio.addEventListener('play', () => {
      this.isPlaying = true;
      this.updateUI();
    });
    this.audio.addEventListener('pause', () => {
      this.isPlaying = false;
      this.updateUI();
    });
    this.audio.addEventListener('timeupdate', () => this.updateProgress());
    this.audio.addEventListener('ended', () => {
      this.isPlaying = false;
      this.updateUI();
    });
    this.audio.addEventListener('error', () => {
      this.isPlaying = false;
      this.updateUI();
      window.dispatchEvent(new CustomEvent('persistentAudioError', { detail: { track: this.currentTrack } }));
    });

    this.injectUI();
  },

  play(track) {
    if (this.currentTrack?.src === track.src) {
      if (this.audio.paused) this.audio.play().catch(() => {});
      this.showUI();
      this.updateUI();
      return;
    }

    this.currentTrack = track;
    this.audio.src = track.src;
    this.audio.load();
    this.audio.play().catch(e => { console.log("Playback error:", e); window.dispatchEvent(new CustomEvent('persistentAudioError', { detail: { track: this.currentTrack } })); });
    this.showUI();
    this.updateUI();
  },

  pause() {
    this.audio.pause();
  },

  toggle() {
    if (this.audio.paused) this.audio.play();
    else this.audio.pause();
  },

  seek(pct) {
    if (this.audio.duration) {
      this.audio.currentTime = this.audio.duration * pct;
    }
  },

  injectUI() {
    if (document.getElementById('global-mini-player')) return;

    const playerHTML = `
      <div id="global-mini-player" class="fixed bottom-0 left-0 right-0 z-50 transform translate-y-full transition-transform duration-500 ease-out">
        <div class="mini-player-bar backdrop-blur-xl px-4 py-3 md:py-4">
          <div class="container mx-auto flex items-center gap-4">
            <!-- Info -->
            <div class="flex items-center gap-3 flex-1 min-w-0">
              <div class="w-10 h-10 md:w-12 md:h-12 rounded-full bg-ramadan-gold/20 flex items-center justify-center flex-shrink-0 border border-ramadan-gold/30">
                <i id="mini-player-icon" class="fas fa-microphone text-ramadan-gold text-sm md:text-base"></i>
              </div>
              <div class="min-w-0">
                <h5 id="mini-player-title" class="text-white text-sm md:text-base font-bold truncate">جاري التشغيل...</h5>
                <p id="mini-player-subtitle" class="text-gray-400 text-xs truncate">تلاوات قرآنية</p>
              </div>
            </div>

            <!-- Controls -->
            <div class="flex items-center gap-3 md:gap-5">
              <button onclick="window.persistentPlayer.toggle()" class="w-10 h-10 md:w-12 md:h-12 rounded-full bg-ramadan-gold text-ramadan-dark flex items-center justify-center hover:scale-105 transition-transform">
                <i id="mini-player-play-icon" class="fas fa-play"></i>
              </button>
              <button onclick="window.persistentPlayer.hideUI()" class="text-gray-500 hover:text-white transition-colors">
                <i class="fas fa-times"></i>
              </button>
            </div>
          </div>
          
          <!-- Progress -->
          <div class="absolute top-0 left-0 right-0 h-1 bg-white/5 cursor-pointer" onclick="window.persistentPlayer.handleSeek(event)">
            <div id="mini-player-progress" class="h-full bg-ramadan-gold transition-all duration-300" style="width: 0%"></div>
          </div>
        </div>
      </div>
    `;
    document.body.insertAdjacentHTML('beforeend', playerHTML);
  },

  showUI() {
    const el = document.getElementById('global-mini-player');
    if (el) el.classList.remove('translate-y-full');
  },

  hideUI() {
    const el = document.getElementById('global-mini-player');
    if (el) el.classList.add('translate-y-full');
    this.pause();
  },

  updateUI() {
    if (!this.currentTrack) return;
    const title = document.getElementById('mini-player-title');
    if (!title) return;
    title.textContent = this.currentTrack.title;
    document.getElementById('mini-player-subtitle').textContent = this.currentTrack.subtitle;
    document.getElementById('mini-player-icon').className = this.currentTrack.icon;
    document.getElementById('mini-player-play-icon').className = this.isPlaying ? 'fas fa-pause' : 'fas fa-play';

    // Sync with page-specific UI if exists (e.g., Radio or Reciters buttons)
    window.dispatchEvent(new CustomEvent('persistentAudioStateChange', {
      detail: { isPlaying: this.isPlaying, track: this.currentTrack }
    }));
  },

  updateProgress() {
    if (!this.audio.duration) return;
    const pct = (this.audio.currentTime / this.audio.duration) * 100;
    const progress = document.getElementById('mini-player-progress');
    if (progress) progress.style.width = pct + '%';
  },

  handleSeek(e) {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const pct = x / rect.width;
    this.seek(pct);
  }
};

// 2. SPA Core Manager
window.spaCore = {
  contentId: 'page-content-wrapper',
  isLoading: false,

  init() {
    // 1. Better link hijacking with delegation
    document.addEventListener('click', (e) => {
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button === 1) return;
      const link = e.target.closest('a');
      if (!link || !link.href) return;

      const url = new URL(link.href, window.location.origin);

      // Only hijack internal HTML links
      const isInternal = url.origin === window.location.origin;
      const isHTML = url.pathname.endsWith('.html') || url.pathname.endsWith('/') || !url.pathname.includes('.');
      const isSpecial = link.hash || link.target === '_blank' || link.hasAttribute('download');

      if (isInternal && isHTML && !isSpecial) {
        // Always close the mobile menu on any internal link tap (even same page)
        const mm = document.getElementById('mobileMenu');
        if (mm) mm.classList.add('hidden');
        e.preventDefault();
        this.navigateTo(link.href);
      }
    });

    window.addEventListener('popstate', () => {
      if (window.RamadanSocial && typeof window.RamadanSocial.handlePopState === 'function' && window.RamadanSocial.handlePopState()) {
        return;
      }
      this.loadPage(window.location.href, false);
    });

    this.ensureWrapper();
  },

  ensureWrapper() {
    const placeholder = document.getElementById('nav-placeholder');
    const footer = document.getElementById('footer-placeholder');
    if (placeholder && footer && !document.getElementById(this.contentId)) {
      console.log("SPA: Creating dynamic wrapper");
      const wrapper = document.createElement('div');
      wrapper.id = this.contentId;
      let node = placeholder.nextSibling;
      while (node && node !== footer) {
        let next = node.nextSibling;
        wrapper.appendChild(node);
        node = next;
      }
      placeholder.parentNode.insertBefore(wrapper, footer);
    }
  },

  async navigateTo(url) {
    if (url === window.location.href) return;
    if (this.isLoading) { this.pendingUrl = url; return; }
    const result = await this.loadPage(url, true);
    if (this.pendingUrl && this.pendingUrl !== window.location.href) {
      const next = this.pendingUrl;
      this.pendingUrl = null;
      return this.navigateTo(next);
    }
    this.pendingUrl = null;
    return result;
  },

  async loadPage(url, push = true) {
    console.log("SPA: Starting load...", url);
    this.isLoading = true;
    if (typeof NProgress !== 'undefined') NProgress.start();

    // Create a timeout to avoid getting stuck
    const timeout = setTimeout(() => {
      console.warn("SPA: Load timed out, forcing hard reload");
      window.location.href = url;
    }, 5000);

    try {
      const response = await fetch(url);
      clearTimeout(timeout);

      if (!response.ok) throw new Error(`HTTP ${response.status}`);

      const html = await response.text();
      const parser = new DOMParser();
      const newDoc = parser.parseFromString(html, 'text/html');

      // 1. Update Title & Meta
      document.title = newDoc.title;

      // 2. Swapping Content
      let currentWrapper = document.getElementById(this.contentId);
      if (!currentWrapper) {
        this.ensureWrapper();
        currentWrapper = document.getElementById(this.contentId);
      }

      if (!currentWrapper) {
        window.location.href = url;
        return;
      }

      const newWrapper = newDoc.getElementById(this.contentId);

      // RC#7: Strip body inline style before swap to prevent CSS bleed (e.g. tracker dark override)
      document.body.removeAttribute('style');

      // RC#1: Remove previous page's injected styles, then inject new page's styles
      if (!window.__spaStylesTagged) {
        window.__spaStylesTagged = true;
        document.querySelectorAll('head style').forEach(s => s.setAttribute('data-page-style', 'true'));
      }
      document.querySelectorAll('style[data-page-style]').forEach(s => s.remove());
      document.body.className = newDoc.body.className;
      newDoc.querySelectorAll('head style').forEach(oldStyle => {
        const newStyle = document.createElement('style');
        newStyle.setAttribute('data-page-style', 'true');
        newStyle.textContent = oldStyle.textContent;
        document.head.appendChild(newStyle);
      });

      if (newWrapper) {
        // Fire unload event BEFORE replacing content so pages can cleanup (e.g. stop mic)
        window.dispatchEvent(new Event('spaPageUnload'));
        currentWrapper.innerHTML = newWrapper.innerHTML;
      } else {
        // Fallback content extraction
        window.dispatchEvent(new Event('spaPageUnload'));
        newDoc.body.querySelectorAll('nav, footer, #nav-placeholder, #footer-placeholder').forEach(el => el.remove());
        currentWrapper.innerHTML = newDoc.body.innerHTML;
      }

      // 3. Re-execute Scripts
      await this.executeScripts(newDoc);

      // 4. Update Nav
      const activeId = this.detectActivePage(url);
      injectNav(activeId);
      injectFooter();

      // Always close mobile menu and clear full-chat lock when switching pages
      const mm = document.getElementById('mobileMenu');
      if (mm) mm.classList.add('hidden');
      const isAiOrChat = /(?:^|\/)ai\.html(?:$|\?)/.test(url) || /(?:^|\/)social\.html\?.*chat=/.test(url);
      if (!isAiOrChat) document.body.classList.remove('full-chat-active');

      // 5. Cleanup & State (instant scroll to top, bypassing smooth scroll-behavior)
      const snapTop = () => {
        try { window.scrollTo({ top: 0, left: 0, behavior: 'instant' }); } catch (_) { window.scrollTo(0, 0); }
        document.documentElement.scrollTop = 0;
        document.body.scrollTop = 0;
      };
      snapTop();
      if (push) history.pushState(null, '', url);
      if (typeof NProgress !== 'undefined') NProgress.done();

      this.isLoading = false;
      window.dispatchEvent(new Event('spaPageLoaded'));
      requestAnimationFrame(snapTop);
      console.log("SPA: Load complete");

    } catch (e) {
      console.error("SPA Critical Error:", e);
      clearTimeout(timeout);
      // DEFINTIVE FALLBACK: If anything goes wrong, just do a normal link click
      window.location.href = url;
    }
  },

  detectActivePage(url) {
    const path = url.split('/').pop().split('?')[0];
    if (!path || path === 'index.html') return 'home';
    return path.replace('.html', '');
  },

  async executeScripts(newDoc) {
    document.querySelectorAll('script[data-page-script]').forEach(s => s.remove());

    const originalAddEventListener = document.addEventListener;
    document.addEventListener = function (type, listener, options) {
      if (type === 'DOMContentLoaded') {
        // RC#3: Use 50ms delay (was 1ms) so all function declarations in the script block are parsed first
        setTimeout(() => {
          try { listener(); } catch (e) { console.error("SPA: DOMContentLoaded error", e); }
        }, 50);
      } else {
        originalAddEventListener.call(document, type, listener, options);
      }
    };

    const scripts = Array.from(newDoc.querySelectorAll('script'));
    for (const oldScript of scripts) {
      const src = oldScript.getAttribute('src');
      if (src && (
        src.includes('main.js') ||
        src.includes('tailwindcss') ||
        src.includes('font-awesome') ||
        src.includes('nprogress') ||
        src.includes('sweetalert') ||
        src.includes('share-utils.js') ||
        src.includes('notifications.js') ||
        src.includes('auth.js') ||
        src.includes('firebase-config.js') ||
        src.includes('firebase-services.js')
      )) continue;

      try {
        await new Promise((resolve) => {
          const newScript = document.createElement('script');
          Array.from(oldScript.attributes).forEach(attr => newScript.setAttribute(attr.name, attr.value));
          newScript.innerHTML = oldScript.innerHTML;
          newScript.setAttribute('data-page-script', 'true');

          if (newScript.src) {
            const done = () => resolve();
            newScript.onload = done;
            newScript.onerror = done; // Continue on error
            setTimeout(done, 4000); // never hang SPA on a stuck script
            document.body.appendChild(newScript);
          } else {
            document.body.appendChild(newScript);
            resolve();
          }
        });
      } catch (err) {
        console.warn("SPA: Script failed", err);
      }
    }
    document.addEventListener = originalAddEventListener;
  }
};

// GPU-native scroll-driven card motion (uses CSS animation-timeline: view() at 60/120fps; IO fallback for older engines)
(function setupCardMotionEngine() {
  var CARD_SEL = [
    '.hadith-card', '.rec-card', '.dhikr-card', '.name-card',
    '.prophet-card', '.social-card', '.ref-card', '.card-hover',
    '#sahabaGrid > div', '#prophetsGrid > div',
    '.streak-card', '.tracker-days-card', '#tracker .glass-effect.rounded-2xl',
    '.quick-tile', '.prayer-rows', '.next-prayer-card',
    '#cards .glass-effect', '#sadaqah .glass-effect'
  ].join(', ');
  var EXCLUDE_SEL = '.modal-overlay, .name-modal-backdrop, .social-overlay, .ushare-overlay, #aiPanel, #global-mini-player, .ai-chat-card, .chat-view, #aiAssistant, #aiHistoryPanel, #quran, .social-page.chat-open, .hadith-page-sheet, .sadaqah-form';
  var supportsViewTimeline = !!(window.CSS && CSS.supports && CSS.supports('animation-timeline: view()'));
  var scanTimer = 0;
  var fallbackIO = null;

  function reducedMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }
  function isQuranPage() {
    return !!(document.getElementById('quran') || document.getElementById('quranContainer') || document.getElementById('versesContent'));
  }

  function ensureFallbackIO() {
    if (fallbackIO || supportsViewTimeline || !('IntersectionObserver' in window)) return fallbackIO;
    fallbackIO = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        var el = entry.target;
        if (entry.isIntersecting) {
          el.classList.remove('rk-out');
          el.classList.add('rk-in');
        } else {
          el.classList.remove('rk-in');
          el.classList.add('rk-out');
        }
      });
    }, { threshold: 0.04, rootMargin: '0px 0px -10px 0px' });
    return fallbackIO;
  }

  function scanCards() {
    if (reducedMotion() || isQuranPage()) return;
    var nodes = document.querySelectorAll(CARD_SEL);
    if (!nodes.length) return;
    var io = ensureFallbackIO();
    var vh = window.innerHeight || 800;

    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (el.dataset.rkMotionBound) continue;
      if (el.closest(EXCLUDE_SEL)) continue;
      if (el.parentElement && el.parentElement.closest(CARD_SEL)) continue;
      var pos = window.getComputedStyle(el).position;
      if (pos === 'fixed' || pos === 'sticky') continue;
      el.dataset.rkMotionBound = '1';
      el.classList.add('rk-scroll-motion');
      if (!supportsViewTimeline && io) {
        var r = el.getBoundingClientRect();
        el.classList.add(r.top < vh * 0.9 ? 'rk-in' : 'rk-out');
        io.observe(el);
      }
    }
  }

  function scheduleScan() {
    clearTimeout(scanTimer);
    scanTimer = setTimeout(scanCards, 60);
  }

  window.RamadanCardMotion = {
    scan: scanCards,
    refresh: scanCards,
    mode: supportsViewTimeline ? 'css-view-timeline' : 'io-transition'
  };
  window.initScrollReveals = scanCards;

  window.addEventListener('spaPageUnload', function () {
    if (fallbackIO) { fallbackIO.disconnect(); fallbackIO = null; }
  });
  window.addEventListener('spaPageLoaded', function () {
    if (!document.getElementById('aiAssistant') && !document.querySelector('.social-page.chat-open')) {
      document.body.classList.remove('full-chat-active');
    }
    setTimeout(scanCards, 60);
    // Fail-visible guarantee: within 300ms ensure every visible card is fully revealed in place
    setTimeout(function () {
      var vh = window.innerHeight || 800;
      document.querySelectorAll('.rk-scroll-motion').forEach(function (el) {
        var r = el.getBoundingClientRect();
        if (r.top < vh * 0.92 && r.bottom > 0) {
          el.classList.remove('rk-out');
          el.classList.add('rk-in');
        }
      });
    }, 300);
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', scanCards);
  else scanCards();

  if ('MutationObserver' in window) {
    var startObs = function () {
      if (!document.body || window.__ramadanRevealMO) return;
      window.__ramadanRevealMO = new MutationObserver(scheduleScan);
      window.__ramadanRevealMO.observe(document.body, { childList: true, subtree: true });
    };
    if (document.body) startObs();
    else document.addEventListener('DOMContentLoaded', startObs);
  }
})();

// Initialize both
document.addEventListener('DOMContentLoaded', () => {
  window.persistentPlayer.init();
  window.spaCore.init();
});

// المساعد الرمضاني العائم — بيتحمّل في كل الشاشات
(function loadAiAssistant() {
  if (window.__aiAssistantLoading) return;
  window.__aiAssistantLoading = true;
  function add(src, done) {
    var sc = document.createElement('script');
    sc.src = src; sc.onload = done; sc.onerror = done;
    document.head.appendChild(sc);
  }
  // Deferred to idle/after load: mascot/AI must not block first paint.
  window.__deferIdle(function () {
    add('js/ai-config.js?v=nafha57', function () { add('js/ai-chat.js?v=nafha57', function () {}); });
  });
})();
