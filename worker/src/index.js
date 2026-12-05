// Kelime Yörüngesi — Gemini TTS aracısı (Cloudflare Worker)
//
// Amaç: seslendirme tarayıcıdan doğrudan Google'a değil, buradan geçsin.
// API anahtarı yalnızca Worker secret'ında (GEMINI_KEY) durur ve istemciye hiçbir
// biçimde sızmaz; sayfa kaynağında, ağ trafiğinde veya istemci kodunda görünmez.
//
// Uçlar
//   GET  /health → { ok, limit, day }
//   POST /tts    { text: string, passage?: boolean, voice?: string }
//        200 → { kind: 'wav' | 'l16', data: <base64>, rate?: number }
//        4xx/5xx → { error: string, code: 'input' | 'limit' | 'origin' | 'nokey' | 'upstream' }
//
// Koruma katmanları: kaynak (Origin) denetimi, metin uzunluğu sınırı, ses adı listesi,
// IP başına günlük kota (RATE KV) ve tüm site için günlük üst sınır (maliyet freni).

const MODEL = 'gemini-3.8-flash-lite-tts';
const MODEL_FALLBACK = 'gemini-2.5-flash-preview-tts';
const URL_INTERACTIONS = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const URL_GEN = m => `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`;

const STYLE_WORD = 'clear and natural, moderate pace';
const STYLE_TEXT = 'read aloud clearly and naturally, moderate pace, like an audiobook narrator';

const MAX_TEXT = 900;        // tek istekte okunacak en uzun metin (karakter)
const IP_DAILY = 80;         // aynı IP'den günde en fazla ses üretimi
const GLOBAL_DAILY = 1500;   // sitenin tamamı için günlük üst sınır (maliyet freni)
const MAX_BODY = 4096;       // istek gövdesi üst sınırı (bayt)

const IP_DEFINE = 600;       // aynı IP'den günde en fazla sözlük sorgusu
const GLOBAL_DEFINE = 6000;  // sözlük için günlük üst sınır

const VOICES = new Set(['Kore', 'Puck', 'Zephyr', 'Charon', 'Fenrir', 'Leda', 'Aoede', 'Sulafat']);

const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
const PROD_ORIGINS = new Set(['https://kelime.diltura.com', 'https://kelime.diltura.com/']);

const dayKey = () => new Date().toISOString().slice(0, 10);   // UTC gün

function corsHeaders(origin) {
  const h = {
    'Vary': 'Origin',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    'Access-Control-Expose-Headers': 'X-TTS-Left, X-TTS-Limit',
    'Cache-Control': 'no-store'
  };
  if (origin && isAllowedOrigin(origin)) h['Access-Control-Allow-Origin'] = origin;
  return h;
}

function isAllowedOrigin(origin) {
  if (!origin) return false;
  return PROD_ORIGINS.has(origin) || LOCAL_ORIGIN.test(origin);
}

function json(body, status, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers }
  });
}

class TtsError extends Error {
  constructor(message, code = 'upstream', status = 502, fallback = false) {
    super(message);
    this.code = code;
    this.status = status;
    this.fallback = fallback;
  }
}

// ── sayaçlar (KV yoksa sessizce devre dışı) ──
async function bump(env, key) {
  if (!env.RATE) return 0;                     // KV bağlı değil → kota uygulanmaz
  const n = Number(await env.RATE.get(key)) || 0;
  const next = n + 1;
  await env.RATE.put(key, String(next), { expirationTtl: 172800 });
  return next;
}

async function readCount(env, key) {
  if (!env.RATE) return 0;
  return Number(await env.RATE.get(key)) || 0;
}

// ── Google tarafı ──
async function errText(res) {
  let msg = 'HTTP ' + res.status;
  try {
    let j = await res.json();
    if (Array.isArray(j)) j = j[0];
    msg = j?.error?.message || msg;
  } catch (e) { /* gövde JSON değil */ }
  return msg;
}

async function viaInteractions(key, text, passage, voice) {
  const res = await fetch(URL_INTERACTIONS, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      model: MODEL,
      input: [{
        type: 'user_input',
        content: [{
          type: 'text',
          text,
          annotations: [{ type: 'speech_metadata', style: passage ? STYLE_TEXT : STYLE_WORD }]
        }]
      }],
      response_format: { type: 'audio', mime_type: 'audio/wav' },
      generation_config: { speech_config: [{ voice }] }
    })
  });
  if (!res.ok) {
    const msg = await errText(res);
    const e = new TtsError(msg, 'upstream', 502);
    // model bu hesapta yoksa eski yola düş
    if (res.status === 404 || /model/i.test(msg)) e.fallback = true;
    throw e;
  }
  const j = await res.json();
  let data = null;
  for (const st of j.steps || []) for (const c of st.content || []) if (c.type === 'audio' && c.data) data = c.data;
  if (!data && j.output_audio?.data) data = j.output_audio.data;
  if (!data) throw new TtsError('Ses verisi gelmedi', 'upstream', 502);
  return { kind: 'wav', data };
}

async function viaGenerateContent(key, text, passage, voice) {
  const res = await fetch(URL_GEN(MODEL_FALLBACK), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      contents: [{
        parts: [{
          text: passage
            ? `Read the following English text aloud clearly and naturally, at a moderate pace:\n\n${text}`
            : `Say the English word clearly and naturally: ${text}`
        }]
      }],
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } }
      }
    })
  });
  if (!res.ok) throw new TtsError(await errText(res), 'upstream', 502);
  const j = await res.json();
  const part = (j.candidates?.[0]?.content?.parts || []).find(p => p.inlineData?.data);
  if (!part) throw new TtsError('Ses verisi gelmedi', 'upstream', 502);
  const rate = Number((part.inlineData.mimeType || '').match(/rate=(\d+)/)?.[1] || 24000);
  return { kind: 'l16', data: part.inlineData.data, rate };
}

async function synth(env, text, passage, voice) {
  try {
    return await viaInteractions(env.GEMINI_KEY, text, passage, voice);
  } catch (e) {
    if (!e.fallback) throw e;
    return await viaGenerateContent(env.GEMINI_KEY, text, passage, voice);
  }
}

// ── sözlük: listede olmayan kelimeler için kısa Türkçe karşılık ──
const DEFINE_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-flash-lite-latest'];

// sunucudan gelen ham cevabı { pos, tr } hâline getirir
// model bazen "isim|anlam" bazen "isim: anlam" yazıyor; ikisini de kabul et
const POS_KEYS = new Map([
  ['isim', 'isim'], ['ad', 'isim'], ['fiil', 'fiil'], ['eylem', 'fiil'],
  ['sifat', 'sıfat'], ['zarf', 'zarf'], ['edat', 'edat'], ['deyim', 'deyim']
]);
function parseTranslation(raw) {
  let s = String(raw || '').trim();
  if (!s) return null;
  s = s.replace(/```[a-z]*/gi, ' ').replace(/\s+/g, ' ').trim();
  s = s.replace(/^[-*•\d.\s]+/, '').replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim();
  let pos = '', tr = s;
  const m = s.match(/^([^|:]{2,24}?)\s*[|:]\s*(.+)$/);
  if (m) { pos = m[1].trim().toLowerCase(); tr = m[2]; }
  tr = tr.replace(/^["'“”‘’]|["'“”‘’]$/g, '').replace(/[.;]+$/, '').trim();
  if (!tr) return null;
  // Türkçe büyük harf ve aksan farklarını eşitle (İSİM → isim)
  const key = pos.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ı/g, 'i').replace(/[^a-z]/g, '');
  pos = POS_KEYS.get(key) || '';
  if (tr.length > 48) tr = tr.slice(0, 48).replace(/[,;]\s*[^,;]*$/, '').trim();
  return { pos, tr };
}

async function translateWord(env, word, sentence) {
  const prompt = [
    'Sen İngilizce öğrenen Türkler için kısa bir sözlüksün.',
    `Kelime: "${word}"`,
    sentence ? `Geçtiği cümle (sadece bağlam, çevirme): "${sentence}"` : '',
    'Cümleyi çevirme. Sadece bu kelimenin sözlük karşılığını yaz.',
    'Fiilse mastar hâliyle anlam ver: store → depolamak, saklamak.',
    'Yanıt SADECE şu biçimde tek satır olsun: tur|anlam',
    'tur: isim, fiil, sıfat, zarf, edat veya deyim.',
    'tur ile anlam birbirine uysun: isim dediysen sadece isim karşılığını yaz.',
    'anlam en fazla 4 kelimelik Türkçe karşılık olsun, açıklama ekleme.'
  ].filter(Boolean).join('\n');

  let lastErr = null;
  for (const model of DEFINE_MODELS) {
    try {
      const res = await fetch(URL_GEN(model), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_KEY },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0, maxOutputTokens: 60 }
        })
      });
      if (!res.ok) { lastErr = new TtsError(await errText(res), 'upstream', 502); continue; }
      const j = await res.json();
      const raw = (j.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join(' ').trim();
      const out = parseTranslation(raw);
      if (!out) { lastErr = new TtsError('Anlam alınamadı', 'upstream', 502); continue; }
      return out;
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new TtsError('Anlam alınamadı', 'upstream', 502);
}

function parseDefine(raw) {
  let j;
  try { j = JSON.parse(raw); } catch (e) { throw new TtsError('Gövde JSON değil', 'input', 400); }
  const word = typeof j?.word === 'string' ? j.word.trim().replace(/[^A-Za-z'’-]/g, '') : '';
  if (!word || word.length > 40) throw new TtsError('Kelime geçersiz', 'input', 400);
  const sentence = typeof j?.sentence === 'string' ? j.sentence.slice(0, 300) : '';
  return { word, sentence };
}

function parseBody(raw) {
  let j;
  try { j = JSON.parse(raw); } catch (e) { throw new TtsError('Gövde JSON değil', 'input', 400); }
  const text = typeof j?.text === 'string' ? j.text.trim() : '';
  if (!text) throw new TtsError('Metin boş', 'input', 400);
  if (text.length > MAX_TEXT) throw new TtsError(`Metin çok uzun (en fazla ${MAX_TEXT} karakter)`, 'input', 413);
  const voice = VOICES.has(j?.voice) ? j.voice : 'Kore';
  return { text, passage: !!j?.passage, voice };
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const cors = corsHeaders(origin);
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

    if (url.pathname === '/health' || url.pathname === '/') {
      const day = dayKey();
      const used = await readCount(env, `all:${day}`);
      return json({
        ok: !!env.GEMINI_KEY,
        limit: IP_DAILY,
        globalLeft: Math.max(0, GLOBAL_DAILY - used),
        day
      }, 200, cors);
    }

    // ── sözlük ucu ──
    if (url.pathname === '/define') {
      if (request.method !== 'POST') return json({ error: 'Yalnızca POST', code: 'method' }, 405, cors);
      if (!isAllowedOrigin(origin)) return json({ error: 'Bu kaynaktan izin yok', code: 'origin' }, 403, cors);
      if (!env.GEMINI_KEY) return json({ error: 'Sunucuda anahtar tanımlı değil', code: 'nokey' }, 503, cors);

      let input;
      try {
        const raw = await request.text();
        if (raw.length > MAX_BODY) throw new TtsError('İstek gövdesi çok büyük', 'input', 413);
        input = parseDefine(raw);
      } catch (e) {
        return json({ error: e.message, code: e.code || 'input' }, e.status || 400, cors);
      }

      const cacheKey = `def:${input.word.toLowerCase()}`;
      try {
        let cached = null;
        try { cached = env.RATE ? await env.RATE.get(cacheKey, 'json') : null; } catch (e) { /* KV okunamadı: devam */ }
        if (cached?.tr) return json(cached, 200, cors);

        const day = dayKey();
        const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
        let globalUsed = 0, ipUsed = 0;
        try {
          globalUsed = await readCount(env, `allD:${day}`);
          ipUsed = await readCount(env, `ipD:${ip}:${day}`);
        } catch (e) { /* kotasız devam */ }
        if (globalUsed >= GLOBAL_DEFINE) {
          return json({ error: 'Bugünlük sözlük kotası doldu — yarın yenilenir', code: 'limit' }, 429, cors);
        }
        if (ipUsed >= IP_DEFINE) {
          return json({ error: 'Günlük sözlük sınırına ulaştın — yarın yenilenir', code: 'limit' }, 429, cors);
        }

        const out = await translateWord(env, input.word, input.sentence);
        // kota sayımı ve önbellek yazımı başarısız olsa da cevabı döndür
        bump(env, `ipD:${ip}:${day}`).catch(() => {});
        bump(env, `allD:${day}`).catch(() => {});
        if (env.RATE) env.RATE.put(cacheKey, JSON.stringify(out), { expirationTtl: 15552000 }).catch(() => {});
        return json(out, 200, cors);
      } catch (e) {
        return json({ error: e.message || 'Anlam alınamadı', code: e.code || 'upstream' }, e.status || 502, cors);
      }
    }

    if (url.pathname !== '/tts') {
      return json({ error: 'Böyle bir uç yok', code: 'path' }, 404, cors);
    }
    if (request.method !== 'POST') {
      return json({ error: 'Yalnızca POST', code: 'method' }, 405, cors);
    }
    // Tarayıcı dışı çağrılar (Origin yok) da reddedilir: kaynak listesi dışından kullanım kapalı.
    if (!isAllowedOrigin(origin)) {
      return json({ error: 'Bu kaynaktan izin yok', code: 'origin' }, 403, cors);
    }
    if (!env.GEMINI_KEY) {
      return json({ error: 'Sunucuda ses anahtarı tanımlı değil', code: 'nokey' }, 503, cors);
    }

    let input;
    try {
      const raw = await request.text();
      if (raw.length > MAX_BODY) throw new TtsError('İstek gövdesi çok büyük', 'input', 413);
      input = parseBody(raw);
    } catch (e) {
      return json({ error: e.message, code: e.code || 'input' }, e.status || 400, cors);
    }

    const day = dayKey();
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';

    // kelime sesleri KV'de tutulur: aynı kelime üretilmez (hız + maliyet).
    // Önbellek isabeti kotadan düşmez; bu yüzden kotadan önce bakılır.
    const cacheKey = input.passage ? null : `tts:${input.voice}:${input.text.toLowerCase()}`;
    try {
      if (cacheKey && env.RATE) {
        const hit = await env.RATE.get(cacheKey, 'json');
        if (hit?.data) return json(hit, 200, { ...cors, 'X-TTS-Cache': '1', 'X-TTS-Limit': String(IP_DAILY) });
      }
    } catch (e) { /* KV okunamadı: üretime devam */ }

    // günlük üst sınır (tüm site)
    const usedAll = await readCount(env, `all:${day}`);
    if (usedAll >= GLOBAL_DAILY) {
      return json({ error: 'Bugünlük ses kotası doldu — yarın yenilenir', code: 'limit' }, 429, cors);
    }
    // IP kotası
    const usedIp = await readCount(env, `ip:${ip}:${day}`);
    if (usedIp >= IP_DAILY) {
      return json({ error: 'Günlük ses sınırına ulaştın — yarın yenilenir', code: 'limit' }, 429, cors);
    }

    try {
      const out = await synth(env, input.text, input.passage, input.voice);
      const ipUsed = await bump(env, `ip:${ip}:${day}`);
      await bump(env, `all:${day}`);
      if (cacheKey && out?.data) {
        try { await env.RATE.put(cacheKey, JSON.stringify(out), { expirationTtl: 15552000 }); }
        catch (e) { /* önbellek yazılamadı: ses yine de döner */ }
      }
      const hid = { ...cors, 'X-TTS-Left': String(Math.max(0, IP_DAILY - ipUsed)), 'X-TTS-Limit': String(IP_DAILY) };
      return json(out, 200, hid);
    } catch (e) {
      const status = e.status || 502;
      const out = { error: e.message || 'Ses üretilemedi', code: e.code || 'upstream' };
      return json(out, status, cors);
    }
  }
};
