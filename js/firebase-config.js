// ============================================================
// إعدادات Firebase — مشروع ramdan-karem-8466b (Web app)
// دي إعدادات ويب عامة (مش أسرار)؛ الحماية الحقيقية من Firestore Rules
// ومن تفعيل مزوّدي الدخول في الكونسول.
//
// اللي لسه مطلوب من الكونسول:
// 1) Authentication ← Get started ← فعّل Email/Password و Google.
// 2) Firestore Database ← Create database ← Production mode.
// 3) Firestore ← Rules ← الصق محتوى firestore.rules وانشره.
// 4) Authentication ← Settings ← Authorized domains: ramdankareem.web.app
//    موجود افتراضياً بعد النشر على Firebase Hosting.
// التسجيل إجباري: من غير حساب شاشة الدخول بتقفل الموقع.
// ============================================================

window.RAMADAN_FIREBASE_CONFIG = {
  apiKey: "AIzaSyBQA83JKiU_KuEN5huWrBQYFEI9Wnda45E",
  authDomain: "ramdan-karem-8466b.firebaseapp.com",
  projectId: "ramdan-karem-8466b",
  storageBucket: "ramdan-karem-8466b.firebasestorage.app",
  messagingSenderId: "599228405777",
  appId: "1:599228405777:web:3dc9ae3a791aac2ab239b0",
  measurementId: "G-64LV15P9K9"
};

// مفتاح Web Push (VAPID) — مطلوب لتفعيل إشعارات FCM والتطبيق مقفول.
// من الكونسول: Project Settings ← Cloud Messaging ← Web configuration
// ← Web Push certificates ← Generate key pair، والصق المفتاح العام هنا.
// لحد ما يتحط، الإشعارات المحلية شغالة وFCM واقف بهدوء من غير أخطاء.
window.RAMADAN_VAPID_KEY = "BKJHkgSi8XBigHGNg57eoBIzpFySkqSsb0dH4tV4_nr4B6DiFP7qyddSKUqrgOlJ1VDFeDt4Emf-qyERaSdvGlU";
