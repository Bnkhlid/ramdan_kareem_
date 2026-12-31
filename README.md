# رمضان كريم 🌙

موقع/تطبيق ويب تقدمي (PWA) إسلامي شامل بالعربية (RTL)، يعمل في رمضان وطوال العام: المصحف الكريم، التفسير، الأذكار اليومية، مواقيت الصلاة مع العدّاد، السبحة الإلكترونية، الأحاديث النبوية، السيرة والأنبياء والصحابة، أسماء الله الحسنى، القرّاء وإذاعة القرآن، تتبع العبادات والختمة، حاسبة الزكاة، صدقة جارية وبطاقات تهنئة، ومساعد الحفظ.

## الهوية البصرية

- بنفسجي ليلي `#220135` وغامق أعمق `#160227` للخلفيات
- أزرق عميق `#111184` للتوهج والتدرجات
- أزرق سماوي `#A5DDFB` للأزرار والأرقام واللمسة الأساسية
- أبيض نص `#F1F5FF`، وخلفية الوضع الفاتح أبيض دافئ `#F8F6FA`
- وضع ليلي (افتراضي) ووضع فاتح بنفس التخطيط، يُحفظ اختيار المستخدم في `localStorage`
- كروت زجاجية بحواف كبيرة، وشريط تنقل سفلي على الموبايل (الرئيسية، الأذكار، المسبحة، صدقة)

## التقنية

- HTML/CSS/JavaScript ثابت بدون خطوة بناء (Tailwind عبر CDN + Font Awesome)
- تنقل SPA خفيف في `js/main.js` مع مشغّل صوت ثابت بين الصفحات
- بيانات محلية في `data/` (أذكار، أحاديث، تفسير، سيرة...) وAPIs خارجية: Aladhan لمواقيت الصلاة وAlQuran Cloud للمصحف
- PWA: `manifest.json` + `service-worker.js` للتثبيت والعمل دون اتصال للصفحات الأساسية

## التشغيل محلياً

```bash
python3 -m http.server 8000
# افتح http://localhost:8000
```

## البنية

- `*.html` — صفحات الموقع (كل صفحة مستقلة وتعمل أيضاً عبر التنقل الداخلي)
- `css/style.css` — نظام التصميم المشترك (الوضعان الليلي والفاتح)
- `js/main.js` — التنقل، الثيم، المشغّل الثابت، وأدوات مشتركة
- `js/` — منطق الصفحات (ختمة، زكاة، صدقة، بطاقات، إشعارات، مشاركة)
- `data/` — ملفات JSON للمحتوى
- `images/` — صور القرّاء وأيقونات التطبيق

تقبل الله صيامكم وقيامكم 🤲

## مسار رمضان والستريك

- اليوم يتحسب في الستريك لما تكمّل **٦ مهام على الأقل من ١١**، واليوم اللي لسه شغال ما بيكسرش الستريك لحد ما يخلص (حدود اليوم بتوقيت القاهرة).
- البيانات في مستند حالة واحد لكل سنة `ramadan_<year>_state_v2` مع ترحيل تلقائي من المفاتيح القديمة، وحفظ مجمّع (debounced) وتحديثات موجهة للواجهة.
- اختبارات: `node --test tests/tracker.test.js`

## Firebase — الحساب والمزامنة والإشعارات

المشروع: `ramdan-karem-8466b` — الاستضافة: `ramdankareem.web.app`
الإعدادات العامة في `js/firebase-config.js` (ومكررة في `firebase-messaging-sw.js` لأنه Service Worker).
وضع الضيف شغال بالكامل من غير حساب؛ عند تسجيل الدخول البيانات المحلية بتتدمج مع السحابة (آخر تعديل يكسب لكل يوم) ومش بتضيع.

### قائمة الإعداد في الكونسول (مرة واحدة)

1. **Authentication** ← Get started ← فعّل **Email/Password** و **Google**.
2. **Firestore Database** ← Create database ← Production mode ← المنطقة `eur3`.
3. **Firestore ← Rules** ← الصق محتوى `firestore.rules` وانشره (أو `firebase deploy --only firestore:rules`).
4. **Authentication ← Settings ← Authorized domains** ← تأكد من وجود `ramdankareem.web.app` و `localhost`.
5. **FCM / Web Push**: Project Settings ← Cloud Messaging ← Web configuration ←
   Web Push certificates ← **Generate key pair** ← الصق المفتاح العام في
   `window.RAMADAN_VAPID_KEY` داخل `js/firebase-config.js`.
6. **Analytics** مفعّلة بـ `measurementId` الموجود في الإعدادات، وبتتوقف من صفحة الحساب.
7. **App Check** (اختياري لاحقاً): محتاج مفتاح reCAPTCHA v3 من المالك قبل التفعيل.

### النشر على Firebase Hosting

```bash
npm install -g firebase-tools
firebase login
firebase deploy --only hosting,firestore:rules
```

الموقع متعدد الصفحات، فمفيش SPA rewrites — كل صفحة بتتقدم بملفها الحقيقي،
والتنقل الداخلي بيشتغل فوقها.

### بنية البيانات في Firestore

- `users/{uid}` — البروفايل
- `users/{uid}/data/tracker_{year}` — حالة مسار رمضان لكل سنة
- `users/{uid}/data/bookmarks` — المفضلة
- `users/{uid}/fcmTokens/{id}` — توكنات أجهزة الإشعارات

القواعد في `firestore.rules` بتسمح لكل مستخدم ببياناته بس.

## المساعد الرمضاني (AI)

مساعد عام بروح رمضانية: نصيحة وموعظة وخطط عبادة وشرح آية/حديث، من زرار
عائم بيتحرك في كل الشاشات أو من صفحة `ai.html`، وزر «اشرح بالذكاء
الاصطناعي» على كل آية وحديث. الطلبات بتروح لـCloudflare Worker في
`worker/` وهو اللي معاه المفاتيح كأسرار وبيعمل failover:
**Gemini الأول، وGroq آخر بديل** لو وقع أو اتأخر. مفيش أي مفتاح في المتصفح.
الضيف حدّه 10 رسايل/ساعة، والمسجل بحسابه 60/ساعة.

### نشر الـWorker (مرة واحدة)

```bash
cd worker
npx wrangler login
npx wrangler kv namespace create RATE_KV   # الصق الـid في wrangler.toml
npx wrangler secret put GEMINI_API_KEY     # الصق المفتاح لما يطلب — ما تبعتهوش في شات
npx wrangler secret put GROQ_API_KEY
npx wrangler deploy
```

بعد النشر الصق رابط الـWorker في `window.RAMADAN_AI_WORKER_URL`
داخل `js/ai-config.js`. لحد ما يتنشر، المساعد بيرد برسالة واضحة إنه لسه
بيتجهّز. الحدود المجانية: Workers ‏100 ألف طلب/يوم، وKV للكتابة ألف/يوم،
وGemini/Groq حسب حدود خططهم المجانية — عشان كده حدود المعدل موجودة.

## الطبقة الاجتماعية (الرسائل والأصدقاء)

- كل مستخدم بيختار ID فريد عند أول دخول (`profiles/{uid}` + حجز الاسم في
  `usernames/{username}`)، والبحث والإضافة بالـID زي تيك توك، مع مشاركة
  رابط `social.html?add=<username>`.
- طلبات إضافة/قبول/رفض/إلغاء صداقة/حظر في `friendRequests/{from_to}`.
- مراسلة لحظية 1:1 في `chats/{uidA_uidB}/messages` مع علامات وصول وقراءة،
  مؤشر كتابة، حضور أونلاين (`lastSeen` heartbeat)، وبادجات غير مقروء.
- إرسال آيات وأحاديث كبطاقات من الشات أو من أزرار "ابعت لصديق" في صفحات
  الآية/الأحاديث/المصحف، واستريك شاتات محسوب بأيام القاهرة (لازم الطرفين
  يبعتوا في نفس اليوم).
- إشعارات داخل الموقع (بادج + تنبيه)؛ إرسال Push فعلي محتاج سيرفر —
  توكنات FCM متخزنة وجاهزة لما يتوفر مرسل.
- **لازم إعادة نشر قواعد Firestore** مع أي نشر: `firebase deploy --only hosting,firestore:rules`
