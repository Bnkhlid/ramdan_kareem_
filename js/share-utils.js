/**
 * Share Utils for Ramadan Karim Website
 * Handles Social Sharing (Text & Image) with multiple themes in Story Format (9:16).
 * Dependencies: SweetAlert2 (must be loaded in the page)
 */

var SHARE_CONFIG = {
    siteName: "رمضان كريم",
    siteUrl: window.location ? window.location.host : "ramadan-karim.net",
    font: "Amiri",
    watermarkText: "Developed by bnkhlid"
};

var THEMES = {
    night: {
        id: 'night',
        name: 'ليلي',
        bg: ['#160227', '#220135'], // Gradient Top->Bottom
        text: '#ffffff',
        accent: '#A5DDFB', // Gold
        watermark: 'rgba(255, 255, 255, 0.5)'
    },
    green: {
        id: 'green',
        name: 'مسجدي',
        bg: ['#220135', '#111184'], // Emerald/Green Dark
        text: '#F1F5FF',
        accent: '#A5DDFB',
        watermark: 'rgba(241, 245, 255, 0.5)'
    },
    white: {
        id: 'white',
        name: 'أبيض',
        bg: ['#ffffff', '#f8fafc'],
        text: '#220135',
        accent: '#111184', // Amber
        watermark: 'rgba(34, 1, 53, 0.5)'
    }
};

var currentShareTheme = 'night';
var currentShareText = '';
var currentShareSource = '';

var UNIFIED_KIND_LABELS = {
    ayah: 'آية من القرآن الكريم',
    hadith: 'حديث نبوي',
    dhikr: 'ذكر ودعاء',
    dua: 'دعاء',
    name: 'اسم من أسماء الله الحسنى',
    story: 'السيرة والأنبياء',
    achievement: 'إنجاز في مسار رمضان',
    sadaqah: 'صدقة جارية',
    card: 'مشاركة من رمضان كريم'
};

function detectShareKind(source, text) {
    var s = String(source || '') + ' ' + String(text || '').slice(0, 60);
    if (/البخاري|مسلم|حديث|الترمذي|أبو داود|النسائي|ابن ماجه/.test(s)) return 'hadith';
    if (/سورة|آية|القرآن|مصحف/.test(s)) return 'ayah';
    if (/أذكار|ذكر|الأذكار|تسبيح|سبحة/.test(s)) return 'dhikr';
    if (/أسماء الله/.test(s)) return 'name';
    if (/السيرة|الأنبياء|الصحابة/.test(s)) return 'story';
    if (/صدقة/.test(s)) return 'sadaqah';
    if (/مسار رمضان|ستريك|إنجاز/.test(s)) return 'achievement';
    return 'card';
}

function escapeShareHtml(val) {
    return String(val == null ? '' : val).replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
}

function fallbackExternalShare(text, ref, url) {
    var full = String(text || '').trim() + (ref ? '\n— ' + ref : '');
    if (url) full += '\n' + url;
    else full += '\nرمضان كريم: ' + (window.location ? window.location.origin + '/' : '');
    if (navigator.share) {
        navigator.share({ title: SHARE_CONFIG.siteName, text: full }).catch(function () {});
        return;
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(full).then(function () {
            if (typeof showToast === 'function') showToast('اتنسخ النص — الصقه في أي مكان');
            else if (window.Swal) Swal.fire({ toast: true, position: 'top', icon: 'success', title: 'اتنسخ النص', showConfirmButton: false, timer: 2000, background: '#160227', color: '#fff' });
        }).catch(function () {});
    }
}

function closeOpenContentModals() {
    var nameModal = document.getElementById('nameMeaningModal');
    if (nameModal && !nameModal.hidden) nameModal.hidden = true;
    var detailModal = document.getElementById('detailModal');
    if (detailModal && !detailModal.classList.contains('hidden')) detailModal.classList.add('hidden');
}

/**
 * Unified 3-choice share bottom sheet used across every page.
 * @param {object} opts - { text, source, kind, kindLabel, url, storyShare, onExternal }
 */
function openUnifiedShareSheet(opts) {
    opts = opts || {};
    var text = String(opts.text || '').trim();
    var source = String(opts.source || '').trim();
    if (!text && !source) return;
    var kind = opts.kind || detectShareKind(source, text);
    var kindLabel = opts.kindLabel || UNIFIED_KIND_LABELS[kind] || UNIFIED_KIND_LABELS.card;
    var useStoryShare = !!opts.storyShare;

    // Close any previous unified share sheet
    var prev = document.getElementById('unifiedShareOverlay');
    if (prev) prev.remove();

    var overlay = document.createElement('div');
    overlay.id = 'unifiedShareOverlay';
    overlay.className = 'ushare-overlay';

    var iconClose = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';
    var iconExternal = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/></svg>';
    var iconFriend = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 2 11 13"/><path d="M22 2 15 22l-4-9-9-4 20-7z"/></svg>';
    var iconAI = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z"/><path d="M19 3v4M21 5h-4"/></svg>';
    var iconChev = '<svg class="ushare-opt-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>';

    var externalSub = useStoryShare
        ? 'بطاقة ستوري بالألوان أو مشاركة وحفظ النص'
        : 'مشاركة عبر تطبيقات الجهاز أو نسخ النص';

    overlay.innerHTML =
        '<div class="ushare-sheet" role="dialog" aria-modal="true" aria-label="خيارات المشاركة">' +
            '<div class="ushare-grab" aria-hidden="true"></div>' +
            '<div class="ushare-head">' +
                '<h3 class="ushare-title">مشاركة المحتوى</h3>' +
                '<button type="button" class="ushare-close" data-ushare-close aria-label="إغلاق">' + iconClose + '</button>' +
            '</div>' +
            '<div class="ushare-preview">' +
                '<div class="ushare-preview-kind">' + escapeShareHtml(kindLabel) + '</div>' +
                '<div class="ushare-preview-text">' + escapeShareHtml(text.slice(0, 260)) + '</div>' +
                (source ? '<div class="ushare-preview-ref">' + escapeShareHtml(source) + '</div>' : '') +
            '</div>' +
            '<div class="ushare-options">' +
                '<button type="button" class="ushare-opt" data-ushare-action="external">' +
                    '<span class="ushare-opt-icon">' + iconExternal + '</span>' +
                    '<span class="ushare-opt-body">' +
                        '<span class="ushare-opt-title">مشاركة خارجية</span>' +
                        '<span class="ushare-opt-sub">' + externalSub + '</span>' +
                    '</span>' +
                    iconChev +
                '</button>' +
                '<button type="button" class="ushare-opt" data-ushare-action="friend">' +
                    '<span class="ushare-opt-icon">' + iconFriend + '</span>' +
                    '<span class="ushare-opt-body">' +
                        '<span class="ushare-opt-title">ابعتها لحد من صحابك</span>' +
                        '<span class="ushare-opt-sub">إرسال كبطاقة داخل المحادثة</span>' +
                    '</span>' +
                    iconChev +
                '</button>' +
                '<button type="button" class="ushare-opt" data-ushare-action="ai">' +
                    '<span class="ushare-opt-icon">' + iconAI + '</span>' +
                    '<span class="ushare-opt-body">' +
                        '<span class="ushare-opt-title">اسأل الذكاء الاصطناعي يشرحها</span>' +
                        '<span class="ushare-opt-sub">يفتح المساعد بالسياق ويبعت طلب الشرح فوراً</span>' +
                    '</span>' +
                    iconChev +
                '</button>' +
            '</div>' +
        '</div>';

    document.body.appendChild(overlay);
    requestAnimationFrame(function () { overlay.classList.add('is-open'); });

    function onKey(e) {
        if (e.key === 'Escape') close();
    }
    function close(after) {
        document.removeEventListener('keydown', onKey);
        overlay.classList.remove('is-open');
        setTimeout(function () {
            if (overlay.parentNode) overlay.remove();
            if (typeof after === 'function') after();
        }, 180);
    }

    document.addEventListener('keydown', onKey);
    overlay.addEventListener('click', function (e) {
        if (e.target === overlay) close();
    });
    overlay.querySelector('[data-ushare-close]').addEventListener('click', function () { close(); });

    overlay.querySelector('[data-ushare-action="external"]').addEventListener('click', function () {
        close(function () {
            if (typeof opts.onExternal === 'function') {
                opts.onExternal();
            } else if (useStoryShare) {
                showStoryShareModal(text, source);
            } else {
                fallbackExternalShare(text, source, opts.url);
            }
        });
    });

    overlay.querySelector('[data-ushare-action="friend"]').addEventListener('click', function () {
        close(function () {
            if (window.RamadanSocial && typeof window.RamadanSocial.shareCard === 'function') {
                window.RamadanSocial.shareCard(kind, text, source);
            } else {
                fallbackExternalShare(text, source, opts.url);
            }
        });
    });

    overlay.querySelector('[data-ushare-action="ai"]').addEventListener('click', function () {
        close(function () {
            closeOpenContentModals();
            if (window.RamadanAIChat && typeof window.RamadanAIChat.explain === 'function') {
                window.RamadanAIChat.explain(kind, text, source);
            } else {
                var aiUrl = new URL('ai.html', location.href).href;
                if (window.spaCore && typeof window.spaCore.navigateTo === 'function') {
                    window.spaCore.navigateTo(aiUrl);
                } else {
                    window.location.href = aiUrl;
                }
            }
        });
    });
}

/**
 * Main entry point to show share options (unified 3-choice sheet wrapping story share)
 * @param {string} text - The content to share (Verse, Hadith, etc.)
 * @param {string} source - The source/reference (e.g., "Surah Al-Baqarah: 255")
 */
function showShareOptions(text, source, opts) {
    openUnifiedShareSheet(Object.assign({
        text: text,
        source: source,
        storyShare: true
    }, opts || {}));
}

/**
 * Original Story Share Modal (kept strictly unchanged: same card shapes, themes, layout & buttons)
 * @param {string} text
 * @param {string} source
 */
async function showStoryShareModal(text, source) {
    currentShareText = text;
    currentShareSource = source;
    currentShareTheme = 'night'; // Reset to default

    // Initial Image Generation for Preview
    const imgBlob = await generateShareImageBlob(text, source, THEMES[currentShareTheme]);
    const imgUrl = URL.createObjectURL(imgBlob);

    const htmlContent = `
        <div class="share-story-body flex flex-col gap-3">
            <!-- Preview Container -->
            <div class="share-story-preview relative group rounded-xl overflow-hidden border border-gray-600/30 shadow-xl bg-gray-900/50 flex justify-center items-center">
                <img id="sharePreviewImg" src="${imgUrl}" alt="معاينة صورة المشاركة" class="share-story-preview-img max-w-full h-auto rounded-lg object-contain" />
                <div id="previewLoader" class="absolute inset-0 flex items-center justify-center bg-black/50 hidden">
                    <div class="loader"></div>
                </div>
            </div>

            <!-- Theme Selector -->
            <div class="flex justify-center gap-3">
                ${Object.values(THEMES).map(theme => `
                    <button onclick="changeShareTheme('${theme.id}')" 
                            class="w-10 h-10 rounded-full border-2 transition-all transform hover:scale-110 flex items-center justify-center focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-offset-gray-900 focus:ring-ramadan-gold ${currentShareTheme === theme.id ? 'ring-2 ring-ramadan-gold scale-110 border-transparent' : 'border-gray-500 opacity-70 hover:opacity-100'}"
                            style="background: linear-gradient(135deg, ${theme.bg[0]}, ${theme.bg[1]});"
                            title="${theme.name}">
                        ${currentShareTheme === theme.id ? '<i class="fas fa-check text-white text-xs drop-shadow-md"></i>' : ''}
                    </button>
                `).join('')}
            </div>

            <!-- Actions -->
            <div class="share-story-actions grid grid-cols-1 gap-3 mt-1">
                <div class="flex gap-2">
                    <button onclick="confirmShareImage()" class="flex-1 btn-share-action bg-ramadan-gold text-ramadan-dark font-bold py-3 px-4 rounded-xl hover:bg-white transition-all flex items-center justify-center gap-2">
                        <i class="fas fa-share-alt"></i> مشاركة
                    </button>
                    <button onclick="downloadImage()" class="flex-1 btn-share-action bg-ramadan-dark border border-ramadan-gold/40 text-ramadan-gold font-bold py-3 px-4 rounded-xl hover:bg-ramadan-gold/10 transition-all flex items-center justify-center gap-2">
                        <i class="fas fa-download"></i> حفظ
                    </button>
                </div>
                
                <div class="grid grid-cols-2 gap-3">
                     <button onclick="shareNativeText()" class="btn-share-action bg-white/10 text-white py-2 px-4 rounded-xl hover:bg-white/20 transition-all flex items-center justify-center gap-2 text-sm">
                        <i class="fas fa-quote-right"></i> مشاركة النص
                    </button>
                    <button onclick="copyToClipboard()" class="btn-share-action bg-white/10 text-white py-2 px-4 rounded-xl hover:bg-white/20 transition-all flex items-center justify-center gap-2 text-sm">
                        <i class="fas fa-copy"></i> نسخ النص
                    </button>
                </div>
            </div>
        </div>
    `;

    Swal.fire({
        title: '<span class="text-ramadan-gold font-amiri">مشاركة ستوري</span>',
        html: htmlContent,
        showConfirmButton: false,
        showCloseButton: true,
        allowOutsideClick: true,
        allowEscapeKey: true,
        closeButtonHtml: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true" style="width:19px;height:19px;display:block"><path d="M18 6 6 18M6 6l12 12"/></svg>',
        closeButtonAriaLabel: 'إغلاق نافذة المشاركة',
        background: '#160227',
        color: '#fff',
        position: 'center',
        width: 'min(450px, 94vw)',
        padding: '1rem',
        heightAuto: false,
        customClass: {
            container: 'share-story-container',
            popup: 'share-story-popup rounded-2xl border border-ramadan-gold/20',
            title: 'share-story-title text-2xl',
            htmlContainer: 'share-story-html',
            closeButton: 'share-story-close'
        },
        didOpen: (popup) => {
            if (popup && typeof popup.scrollTo === 'function') popup.scrollTo(0, 0);
            // Re-bind theme buttons click events manually if needed or rely on onclick global
            window.changeShareTheme = updateTheme;
            window.confirmShareImage = processImageShare;
            window.downloadImage = processImageDownload;
            window.shareNativeText = processTextShare;
            window.copyToClipboard = copyToClipboard;
        }
    });
}

/**
 * Updates the theme and regenerates the preview
 */
async function updateTheme(themeId) {
    currentShareTheme = themeId;
    const loader = document.getElementById('previewLoader');
    const img = document.getElementById('sharePreviewImg');

    // Update theme button states
    const buttons = document.querySelectorAll('button[onclick^="changeShareTheme"]');
    buttons.forEach(btn => {
        const isTarget = btn.getAttribute('onclick').includes(`'${themeId}'`);
        if (isTarget) {
            btn.classList.add('ring-2', 'ring-ramadan-gold', 'scale-110', 'border-transparent');
            btn.classList.remove('border-gray-500', 'opacity-70');
            btn.innerHTML = '<i class="fas fa-check text-white text-xs drop-shadow-md"></i>';
        } else {
            btn.classList.remove('ring-2', 'ring-ramadan-gold', 'scale-110', 'border-transparent');
            btn.classList.add('border-gray-500', 'opacity-70');
            btn.innerHTML = '';
        }
    });

    if (loader && img) {
        loader.classList.remove('hidden');
        const theme = THEMES[themeId];
        const blob = await generateShareImageBlob(currentShareText, currentShareSource, theme);
        img.src = URL.createObjectURL(blob);
        img.onload = () => loader.classList.add('hidden');
    }
}

/**
 * Generates the image blob (Story Format 1080x1920)
 */
async function generateShareImageBlob(text, source, theme) {
    if (document.fonts?.ready) await document.fonts.ready;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');

    // Story Dimensions
    const width = 1080;
    const minHeight = 1920;

    const padding = 120;
    const lineHeight = 2.2; // Increased for Arabic diacritics
    const fontSize = 52; // Slightly smaller to accommodate larger line height
    const footerHeight = 250;
    const headerHeight = 300; // Slightly smaller header to give more room to text

    // Font setup
    ctx.font = `bold ${fontSize}px "${SHARE_CONFIG.font}", serif`;

    // Measure Text & Calculate Height
    const words = text.split(' ');
    let line = '';
    let lines = [];

    for (let n = 0; n < words.length; n++) {
        const testLine = line + words[n] + ' ';
        const metrics = ctx.measureText(testLine);
        const testWidth = metrics.width;
        if (testWidth > width - (padding * 2) && n > 0) {
            lines.push(line);
            line = words[n] + ' ';
        } else {
            line = testLine;
        }
    }
    lines.push(line);

    // Dynamic Height calculation
    const textBlockHeight = lines.length * (fontSize * lineHeight);
    const contentTotalHeight = headerHeight + textBlockHeight + footerHeight + 100; // 100 spacer

    // If text is super long, extend canvas. Otherwise keep 1920 (Story standard).
    const height = Math.max(minHeight, contentTotalHeight);

    canvas.width = width;
    canvas.height = height;

    // Draw Background
    const gradient = ctx.createLinearGradient(0, 0, 0, height);
    gradient.addColorStop(0, theme.bg[0]);
    gradient.addColorStop(1, theme.bg[1]);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, width, height);

    // Draw Decorative Pattern (Optional - Simple Circles/Stars)
    ctx.save();
    ctx.globalAlpha = 0.05;
    ctx.fillStyle = '#ffffff';
    for (let i = 0; i < 30; i++) {
        const x = Math.random() * width;
        const y = Math.random() * height;
        const r = Math.random() * 80 + 20;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
    }
    ctx.restore();

    // -- Drawing Content --
    // We center everything vertically if it fits within minHeight
    // If it's taller, we start with padding
    let startY = (height - contentTotalHeight) / 2;
    if (startY < 50) startY = 50; // top padding minimum

    // 1. Header (Ramadan Karim)
    const logoY = startY + 150;
    ctx.textAlign = 'center';
    ctx.fillStyle = theme.accent;
    ctx.font = `bold 80px "${SHARE_CONFIG.font}", serif`;
    ctx.shadowColor = 'rgba(0,0,0,0.3)';
    ctx.shadowBlur = 15;
    ctx.fillText("رمضان كريم", width / 2, logoY);

    // 2. Quote Icon
    const quoteY = logoY + 120;
    ctx.font = '80px sans-serif'; // For standard quote
    ctx.fillStyle = theme.accent;
    ctx.shadowBlur = 0;
    ctx.globalAlpha = 0.4;
    ctx.fillText("❝", width / 2, quoteY);
    ctx.globalAlpha = 1.0;

    // 3. Text Body
    const textStartY = quoteY + 60;
    ctx.fillStyle = theme.text;
    ctx.font = `bold ${fontSize}px "${SHARE_CONFIG.font}", serif`;
    // ctx.shadowColor = 'rgba(0,0,0,0.5)';
    // ctx.shadowBlur = 4;

    lines.forEach((l, i) => {
        ctx.fillText(l.trim(), width / 2, textStartY + (i * fontSize * lineHeight));
    });

    // 4. Reference/Source
    const sourceY = textStartY + (lines.length * fontSize * lineHeight) + 40;
    ctx.fillStyle = theme.accent;
    ctx.font = `bold ${fontSize * 0.7}px "${SHARE_CONFIG.font}", serif`;
    ctx.fillText(source, width / 2, sourceY);

    // 5. Footer / Watermark
    const footerY = height - 80;
    ctx.fillStyle = theme.watermark;
    ctx.font = `500 30px sans-serif`;
    // Combine Developer Credit + Dynamic Domain
    const domain = window.location ? window.location.host : "ramadan-karim.net";
    const footerText = `${SHARE_CONFIG.watermarkText} | ${domain}`;
    ctx.fillText(footerText, width / 2, footerY);

    // Return Blob
    return new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
}

/**
 * Generates a Quiz Result Card
 * @param {string} surahName - Name of the Surah
 * @param {number} score - Percentage score
 * @param {string} difficulty - Difficulty level text
 * @returns {Promise<Blob>}
 */
async function generateQuizCard(surahName, score, difficultyText) {
    const canvas = document.createElement('canvas');
    const width = 1080;
    const height = 1920; // Changed to Story format to match other cards
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');

    // Load fonts
    await document.fonts.ready;

    // Theme Colors (Night Theme Standard)
    const bgGradient = ctx.createLinearGradient(0, 0, 0, height);
    bgGradient.addColorStop(0, '#160227');
    bgGradient.addColorStop(1, '#220135');
    ctx.fillStyle = bgGradient;
    ctx.fillRect(0, 0, width, height);

    // Pattern Overlay
    ctx.strokeStyle = "rgba(255, 255, 255, 0.03)";
    ctx.lineWidth = 1;
    for (let i = 0; i < width; i += 60) {
        ctx.beginPath();
        ctx.arc(i, 0, i, 0, Math.PI * 2);
        ctx.stroke();
    }

    // Border Frame
    const margin = 50;
    ctx.strokeStyle = "#A5DDFB";
    ctx.lineWidth = 4;
    ctx.strokeRect(margin, margin, width - margin * 2, height - margin * 2);

    // Inner Frame
    const innerMargin = margin + 20;
    ctx.strokeStyle = "rgba(165, 221, 251, 0.3)";
    ctx.lineWidth = 2;
    ctx.strokeRect(innerMargin, innerMargin, width - innerMargin * 2, height - innerMargin * 2);

    // Header Icon
    ctx.fillStyle = "#A5DDFB";
    ctx.textAlign = "center";
    ctx.font = '80px "Font Awesome 6 Free"';
    ctx.fillText('\uf5a2', width / 2, 350); // Award Icon

    // Title
    ctx.font = 'bold 70px "Amiri", sans-serif';
    ctx.fillStyle = "#A5DDFB";
    ctx.fillText("نتيجة اختبار الحفظ", width / 2, 500);

    // Surah Name
    ctx.font = '500 60px "Amiri", sans-serif';
    ctx.fillStyle = "#ffffff";
    ctx.fillText(`سورة ${surahName}`, width / 2, 620);

    // Score Circle
    const centerX = width / 2;
    const centerY = height / 2;
    const radius = 250;

    // Glow
    ctx.shadowColor = "#A5DDFB";
    ctx.shadowBlur = 50;

    // Circle Background
    ctx.beginPath();
    ctx.arc(centerX, centerY, radius, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(165, 221, 251, 0.05)";
    ctx.fill();

    // Circle Border
    ctx.beginPath();
    ctx.arc(centerX, centerY, radius, 0, Math.PI * 2);
    ctx.strokeStyle = "#A5DDFB";
    ctx.lineWidth = 8;
    ctx.stroke();
    ctx.shadowBlur = 0;

    // Score
    ctx.font = 'bold 200px sans-serif';
    ctx.fillStyle = "#ffffff";
    ctx.textBaseline = "middle";
    ctx.fillText(`${score}%`, centerX, centerY + 20);

    // Reset Baseline
    ctx.textBaseline = "alphabetic";

    // Difficulty
    ctx.font = '40px "Amiri", sans-serif';
    ctx.fillStyle = "rgba(255,255,255,0.7)";
    ctx.fillText(`المستوى: ${difficultyText}`, centerX, centerY + 350);

    // Footer Layout
    const footerY = height - 150;

    // Decoration Line
    ctx.font = '40px sans-serif';
    ctx.fillStyle = "#A5DDFB";
    ctx.globalAlpha = 0.6;
    ctx.fillText('ــــــــــــــــــــــــــــ   ✧   ــــــــــــــــــــــــــــ', width / 2, footerY - 60);

    // Footer Text
    ctx.font = '30px sans-serif';
    ctx.fillStyle = "#A5DDFB";
    ctx.globalAlpha = 0.8;

    // Dynamic Watermark
    const domain = window.location ? window.location.host : "ramadan-karim.net";
    const footerText = `Developed by bnkhlid | ${domain}`;
    ctx.fillText(footerText, width / 2, footerY + 20);

    return new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
}

/**
 * Logic to share the image
 */
async function processImageShare() {
    try {
        const theme = THEMES[currentShareTheme];
        const blob = await generateShareImageBlob(currentShareText, currentShareSource, theme);
        const file = new File([blob], 'ramadan-story.png', { type: 'image/png' });

        if (navigator.canShare && navigator.canShare({ files: [file] })) {
            await navigator.share({
                files: [file],
                title: 'رمضان كريم',
                text: `${currentShareText}\n\n${currentShareSource}\n${SHARE_CONFIG.siteUrl}`
            });
        } else {
            // Fallback: Download
            await processImageDownload();
        }
    } catch (error) {
        if (error && error.name === 'AbortError') return; // user cancelled: do nothing
        console.error("Error sharing image:", error);
        await processImageDownload();
    }
}

/**
 * Logic to download the image
 */
async function processImageDownload() {
    try {
        const theme = THEMES[currentShareTheme];
        const blob = await generateShareImageBlob(currentShareText, currentShareSource, theme);
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `ramadan-karim-${Date.now()}.png`; // Unique name
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);

        Swal.fire({
            icon: 'success',
            title: 'تم الحفظ',
            text: 'تم حفظ الصورة في جهازك',
            timer: 2000,
            showConfirmButton: false,
            toast: true,
            position: 'top-end',
            background: '#160227',
            color: '#fff'
        });
    } catch (e) {
        console.error(e);
        Swal.fire({ icon: 'error', title: 'عذراً', text: 'حدث خطأ أثناء تحميل الصورة' });
    }
}

function processTextShare() {
    const fullText = `${currentShareText}\n\n${currentShareSource}\n\n${SHARE_CONFIG.siteUrl}`;
    if (navigator.share) {
        navigator.share({
            title: 'رمضان كريم',
            text: fullText
        }).catch(err => console.log('Share canceled'));
    } else {
        copyToClipboard();
    }
}

function copyToClipboard() {
    const fullText = `${currentShareText}\n\n${currentShareSource}\n\n${SHARE_CONFIG.siteUrl}`;
    if (!navigator.clipboard) { Swal.fire({ icon: 'error', title: 'النسخ غير متاح في هذا المتصفح', timer: 1800, showConfirmButton: false, toast: true, position: 'top-end', background: '#160227', color: '#fff' }); return; }
    navigator.clipboard.writeText(fullText).then(() => {
        Swal.fire({
            icon: 'success',
            title: 'تم النسخ',
            showConfirmButton: false,
            timer: 1000,
            toast: true,
            position: 'top-end',
            background: '#160227',
            color: '#fff'
        });
    }).catch(() => Swal.fire({ icon: 'error', title: 'فشل النسخ', timer: 1800, showConfirmButton: false, toast: true, position: 'top-end', background: '#160227', color: '#fff' }));
}

/**
 * Setup Long Press detection for an element
 * @param {HTMLElement} element - The element to attach the listener to
 * @param {Function} callback - Function to call on long press
 */
function setupLongPress(element, callback) {
    if (!element || element.dataset.lpBound) return;
    element.dataset.lpBound = '1';
    let timer = null;
    let startX = 0, startY = 0;
    let triggered = false;
    const duration = 500; // crisp mobile long-press

    const clear = () => {
        if (timer) { clearTimeout(timer); timer = null; }
    };
    const start = (e) => {
        if (e.type === 'mousedown' && e.button !== 0) return;
        triggered = false;
        const pt = e.touches ? e.touches[0] : e;
        startX = pt ? pt.clientX : 0;
        startY = pt ? pt.clientY : 0;
        clear();
        timer = setTimeout(() => {
            triggered = true;
            timer = null;
            if (navigator.vibrate) { try { navigator.vibrate(35); } catch (_) {} }
            callback(e);
        }, duration);
    };
    const move = (e) => {
        if (!timer) return;
        const pt = e.touches ? e.touches[0] : e;
        if (!pt) return;
        if (Math.hypot(pt.clientX - startX, pt.clientY - startY) > 10) clear();
    };

    element.addEventListener('mousedown', start);
    element.addEventListener('mousemove', move);
    element.addEventListener('mouseup', clear);
    element.addEventListener('mouseleave', clear);
    element.addEventListener('touchstart', start, { passive: true });
    element.addEventListener('touchmove', move, { passive: true });
    element.addEventListener('touchend', clear);
    element.addEventListener('touchcancel', clear);
    element.addEventListener('contextmenu', (e) => {
        if (triggered || timer) e.preventDefault();
    });
}
