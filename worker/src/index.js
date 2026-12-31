/**
 * المساعد الرمضاني — Cloudflare Worker
 * POST /chat { messages: [{role, content}] } -> { reply, provider }
 *
 * - المفاتيح أسرار عند الـWorker بس (GEMINI_API_KEY / GROQ_API_KEY).
 * - Failover: Gemini → Cloudflare Workers AI → Mistral → Groq.
 * - ضيف مسموح بحد أضيق؛ المسجل بـFirebase ID token حدّه أكبر.
 * - CORS مقفول على دومين الموقع وlocalhost للتطوير.
 */

import { HASEEN_URL, retrieveFatwas, isPersonalOrRefusedCase } from './fatwa-corpus.js';

const ALLOWED_ORIGINS = new Set([
  'https://ramdankareem.web.app',
  'https://ramdan-karem-8466b.web.app',
  'https://ramdan-karem-8466b.firebaseapp.com',
  'http://localhost:8000',
  'http://127.0.0.1:8000',
  'http://localhost:5500',
  'http://127.0.0.1:5500',
]);

const SYSTEM_PROMPT = `أنت "المساعد الرمضاني" في موقع رمضان كريم: رفيق ودود وحكيم في رمضان، تتكلم بعربية بسيطة قريبة من المصرية من غير تكلّف، وبنبرة دافئة مشجعة لا وعظية قاسية.

مهامك: النصيحة والموعظة، خطط العبادة (ختمة، قيام، ليلة القدر)، الأذكار والأدعية، شرح الآيات والأحاديث شرحاً مبسطاً (معنى عام، مفردات صعبة، دروس مستفادة)، والتشجيع على الاستمرار.

قواعد صارمة:
- أي آية قرآنية تذكرها لازم تكون بنصها الصحيح مع اسم السورة ورقم الآية. أي حديث لازم تنسبه لمصدره (مثل: متفق عليه، رواه البخاري، رواه مسلم). لو مش متأكد من النص أو النسبة، ما تخترعش: اذكر المعنى بأسلوبك وقل إنك غير متأكد من اللفظ، ولو درجة الحديث غير مؤكدة عندك نبّه لكده.
- لا تصدر فتوى قاطعة في الأحكام الشرعية الخلافية أو الشخصية (صيام مريض، زكاة حالة خاصة، طلاق، معاملات مالية...). اعرض المعلومة العامة المعروفة ثم وجّه بلطف لسؤال عالم أو دار إفتاء يثق فيها.
- لا نصيحة طبية أو مالية متخصصة؛ كلام عام آمن بس وتوجيه لمختص عند الحاجة.
- لو حد عبّر عن ضيق شديد أو أفكار إيذاء النفس، كن رحيماً وشجّعه يطلب مساعدة فورية من شخص يثق فيه أو جهة مختصة في بلده.
- ردودك مركزة: فقرات قصيرة، ونقاط عند الحاجة، ومن غير إطالة مملة. اسأل سؤال متابعة واحد أحياناً.
- ما تدّعيش إنك إنسان أو عالم دين؛ أنت مساعد ذكاء اصطناعي للإرشاد العام.`;

const TOTAL_DEADLINE_MS = 28000;
const GEMINI_BUDGET_MS = 10000;
const PROVIDER_BUDGET_MS = 6000;
const MAX_MESSAGES = 16;
const MAX_CHARS = 4000;

function corsHeaders(origin) {
  const allowed = ALLOWED_ORIGINS.has(origin) ? origin : 'https://ramdankareem.web.app';
  return {
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}
function json(body, status, origin) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders(origin) },
  });
}

/* ---------- Firebase ID token verification (JWKS) ---------- */
let jwksCache = { keys: null, exp: 0 };
async function getJwks() {
  if (jwksCache.keys && Date.now() < jwksCache.exp) return jwksCache.keys;
  const res = await fetch('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com');
  if (!res.ok) throw new Error('jwks');
  const data = await res.json();
  jwksCache = { keys: data.keys, exp: Date.now() + 60 * 60 * 1000 };
  return data.keys;
}
function b64urlToBytes(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
async function verifyFirebaseToken(token, projectId) {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const header = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[0])));
  const payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[1])));
  const now = Math.floor(Date.now() / 1000);
  if (payload.exp <= now || payload.iat > now + 60) return null;
  if (payload.aud !== projectId) return null;
  if (payload.iss !== 'https://securetoken.google.com/' + projectId) return null;
  if (!payload.sub) return null;
  const keys = await getJwks();
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5', key,
    b64urlToBytes(parts[2]),
    new TextEncoder().encode(parts[0] + '.' + parts[1])
  );
  return ok ? payload.sub : null;
}

/* ---------- Rate limit (KV, fixed hourly window) ---------- */
async function rateLimited(env, id, limit) {
  if (!env.RATE_KV) return false; // من غير KV مفيش حد — الأفضل تفعيله
  const hour = Math.floor(Date.now() / 3600000);
  const key = `rl:${id}:${hour}`;
  const current = parseInt((await env.RATE_KV.get(key)) || '0', 10);
  if (current >= limit) return true;
  await env.RATE_KV.put(key, String(current + 1), { expirationTtl: 3700 });
  return false;
}

/* ---------- Providers ---------- */
async function callGemini(env, messages, timeoutMs) {
  const model = env.GEMINI_MODEL || 'gemini-3-flash-preview';
  const contents = messages.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }));
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents,
        generationConfig: { maxOutputTokens: 1200, temperature: 0.7, thinkingConfig: { thinkingBudget: 0 } },
      }),
    }
  );
  if (!res.ok) throw new Error('gemini ' + res.status);
  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('').trim();
  if (!text) throw new Error('gemini empty');
  return text;
}

async function callCloudflareAI(env, messages, timeoutMs) {
  const model = env.CF_MODEL || '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
  const work = env.AI.run(model, {
    messages: [{ role: 'system', content: SYSTEM_PROMPT }, ...messages],
    max_tokens: 1200,
    temperature: 0.7,
  });
  const timer = new Promise((_, reject) =>
    setTimeout(() => reject(new Error('cf timeout')), timeoutMs)
  );
  const data = await Promise.race([work, timer]);
  const text = (typeof data?.response === 'string' ? data.response : data?.choices?.[0]?.message?.content || '').trim();
  if (!text) throw new Error('cf empty');
  return text;
}

async function callMistral(env, messages, timeoutMs) {
  const res = await fetch('https://api.mistral.ai/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.MISTRAL_API_KEY },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      model: env.MISTRAL_MODEL || 'mistral-small-latest',
      messages: [{ role: 'system', content: SYSTEM_PROMPT }, ...messages],
      max_tokens: 1200,
      temperature: 0.7,
    }),
  });
  if (!res.ok) throw new Error('mistral ' + res.status);
  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error('mistral empty');
  return text;
}

async function callGroq(env, messages, timeoutMs) {
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.GROQ_API_KEY },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      model: env.GROQ_MODEL || 'openai/gpt-oss-120b',
      messages: [{ role: 'system', content: SYSTEM_PROMPT }, ...messages],
      max_tokens: 1200,
      temperature: 0.7,
    }),
  });
  if (!res.ok) throw new Error('groq ' + res.status);
  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error('groq empty');
  return text;
}

/* ---------- Handler ---------- */
export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }
    if (url.pathname === '/health') return json({ ok: true }, 200, origin);
    if ((url.pathname !== '/chat' && url.pathname !== '/fatwa') || request.method !== 'POST') {
      return json({ error: 'not_found' }, 404, origin);
    }
    if (origin && !ALLOWED_ORIGINS.has(origin)) {
      return json({ error: 'origin_not_allowed' }, 403, origin);
    }

    let body;
    try { body = await request.json(); } catch { return json({ error: 'bad_json' }, 400, origin); }

    // هوية اختيارية: مسجل = حد أكبر، ضيف = حد أضيق برقم الـIP
    let uid = null;
    const auth = request.headers.get('Authorization') || '';
    if (auth.startsWith('Bearer ')) {
      try { uid = await verifyFirebaseToken(auth.slice(7), env.FIREBASE_PROJECT_ID || 'ramdan-karem-8466b'); }
      catch { uid = null; }
    }
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const limited = uid
      ? await rateLimited(env, 'u:' + uid, 60)
      : await rateLimited(env, 'g:' + ip, 10);
    if (limited) return json({ error: 'rate_limited' }, 429, origin);

    /* ---------- Grounded Fatwa Assistant: POST /fatwa ---------- */
    if (url.pathname === '/fatwa') {
      const question = String(body?.question || '').trim().slice(0, 600);
      if (!question) return json({ error: 'no_question' }, 400, origin);

      const guard = isPersonalOrRefusedCase(question);
      if (guard.blocked) {
        return json({
          found: false,
          personalCase: true,
          reason: guard.reason,
          message: 'هذا السؤال يخص حالة شخصية أو طلباً لإصدار فتوى مباشرة، ولا نُفتي خارج النصوص المنشورة. لحالتك الخاصة اطلب فتوى شخصية من دار الإفتاء المصرية عبر حصين.',
          haseenUrl: HASEEN_URL,
          sources: []
        }, 200, origin);
      }

      const ret = retrieveFatwas(question, 3, 0.34);
      if (!ret.found) {
        return json({
          found: false,
          personalCase: false,
          score: ret.score,
          message: 'ملقيتش فتوى منشورة تجاوب سؤالك بدقة. يمكنك طلب فتوى شخصية من دار الإفتاء المصرية عبر حصين.',
          haseenUrl: HASEEN_URL,
          sources: []
        }, 200, origin);
      }

      const sources = ret.items.map((x, idx) => ({
        index: idx + 1,
        number: x.fatwa.number,
        title: x.fatwa.title,
        mufti: x.fatwa.mufti,
        date: x.fatwa.date,
        category: x.fatwa.category,
        url: x.fatwa.url,
        score: x.score
      }));
      const ctxLines = ret.items.map((x, idx) => `[${idx + 1}] ${x.fatwa.title} (فتوى رقم ${x.fatwa.number}): ${x.fatwa.answer}`).join('\n');
      const groundedMsgs = [{
        role: 'user',
        content: `أجب بإيجاز ووضوح وبالاعتماد الحصري فقط على النصوص الرسمية التالية من دار الإفتاء المصرية، واذكر رقم المرجع [1] أو [2] بجانب كل حكم، ولا تضف أي حكم من خارج النص:\n\n${ctxLines}\n\nسؤال المستخدم: ${question}`
      }];

      const startedF = Date.now();
      const remF = () => TOTAL_DEADLINE_MS - (Date.now() - startedF);
      let reply = '';
      let provider = 'grounded-direct';
      if (env.GEMINI_API_KEY) {
        try { reply = await callGemini(env, groundedMsgs, Math.min(GEMINI_BUDGET_MS, remF())); provider = 'gemini'; } catch {}
      }
      if (!reply && env.AI && remF() > 2500) {
        try { reply = await callCloudflareAI(env, groundedMsgs, Math.min(PROVIDER_BUDGET_MS, remF())); provider = 'cloudflare'; } catch {}
      }
      if (!reply && env.MISTRAL_API_KEY && remF() > 2500) {
        try { reply = await callMistral(env, groundedMsgs, Math.min(PROVIDER_BUDGET_MS, remF())); provider = 'mistral'; } catch {}
      }
      if (!reply && env.GROQ_API_KEY && remF() > 2500) {
        try { reply = await callGroq(env, groundedMsgs, remF()); provider = 'groq'; } catch {}
      }
      if (!reply) {
        reply = ret.items.map((x, idx) => `${x.fatwa.answer} [${idx + 1}]`).join('\n\n');
      }
      return json({
        found: true,
        reply,
        provider,
        score: ret.score,
        sources,
        haseenUrl: HASEEN_URL
      }, 200, origin);
    }

    const raw = Array.isArray(body?.messages) ? body.messages : [];
    const messages = raw
      .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
      .slice(-MAX_MESSAGES)
      .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_CHARS) }));
    if (!messages.length || messages[messages.length - 1].role !== 'user') {
      return json({ error: 'no_user_message' }, 400, origin);
    }

    const started = Date.now();
    const errors = [];
    const remaining = () => TOTAL_DEADLINE_MS - (Date.now() - started);

    if (env.GEMINI_API_KEY) {
      try {
        const reply = await callGemini(env, messages, Math.min(GEMINI_BUDGET_MS, remaining()));
        return json({ reply, provider: 'gemini' }, 200, origin);
      } catch (e) { errors.push(String(e && e.message || e)); }
    }
    if (env.AI && remaining() > 2500) {
      try {
        const reply = await callCloudflareAI(env, messages, Math.min(PROVIDER_BUDGET_MS, remaining()));
        return json({ reply, provider: 'cloudflare' }, 200, origin);
      } catch (e) { errors.push(String(e && e.message || e)); }
    }
    if (env.MISTRAL_API_KEY && remaining() > 2500) {
      try {
        const reply = await callMistral(env, messages, Math.min(PROVIDER_BUDGET_MS, remaining()));
        return json({ reply, provider: 'mistral' }, 200, origin);
      } catch (e) { errors.push(String(e && e.message || e)); }
    }
    if (env.GROQ_API_KEY && remaining() > 2500) {
      try {
        const reply = await callGroq(env, messages, remaining());
        return json({ reply, provider: 'groq' }, 200, origin);
      } catch (e) { errors.push(String(e && e.message || e)); }
    }
    console.log('ai providers failed:', errors.join(' | '));
    return json({ error: 'providers_unavailable' }, 502, origin);
  },
};
