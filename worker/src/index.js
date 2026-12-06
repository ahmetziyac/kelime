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

// ── ders üretimi: her ünite metni için tam çalışma kâğıdı ──
const MODEL_LESSON = 'gemini-3.8-flash';
const MODEL_LESSON_FALLBACK = 'gemini-3.5-flash';
const LESSON_VER = 'v4';      // istem (prompt) değişince artır: eski önbellek devre dışı kalır
const LESSON_TOKENS = 16000;  // tek parça için en fazla çıktı tokenı (bir parça ~4 bin token)
const MAX_PASSAGE = 6000;     // metin toplamı (karakter)
const IP_LESSON = 60;         // aynı IP'den günde en fazla ders parçası (bir ders 6 parça)
const GLOBAL_LESSON = 400;    // sitenin tamamı için günlük üst sınır (önbellek isabeti sayılmaz)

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

// ── ders: okuma metnini eksiksiz bir ders ünitesine çevirir ──
// Çıktı Markdown'dır ve istemciye akış (stream) hâlinde gider; üretim bitince KV'ye yazılır.
const LESSON_RULES = [
  'Sen deneyimli bir İngilizce öğretmenisin. Aşağıdaki İngilizce okuma metnini, Türk öğrencinin tek başına çalışabileceği eksiksiz bir ders ünitesine dönüştür.',
  '',
  'KURALLAR',
  '- Yalnızca Markdown yaz. Kod bloğu kullanma, HTML etiketi yazma.',
  '- Açıklamalar Türkçe olsun; verdiğin her İngilizce örneğin Türkçe çevirisini de yaz.',
  '- Metinde geçmeyen gramer yapısını metinde kullanılmış gibi gösterme.',
  '- Paragrafları ve cümleleri atlama, orijinal sırayı koru.',
  '- Kelime kelime çeviri ile doğal çeviriyi ayrı göster.',
  '- Kısa ve öz yaz; süslü giriş cümlesi, gereksiz tekrar yok. Ama her bölümü eksiksiz doldur.',
  '- Bölüm başlıklarını tam olarak aşağıdaki gibi yaz.',
  '',
  '## 1. METNİN TANITIMI',
  '- İngilizce başlık ve Türkçe karşılığı.',
  '- Konu (2-3 cümle).',
  '- Seviye (A1-C2) ve kısa gerekçesi.',
  '- Geliştirdiği dil becerileri.',
  '- Öğrenme hedefleri (3-5 madde).',
  '',
  '## 2. PARAGRAF PARAGRAF ÇEVİRİ',
  'Her paragraf için sırasıyla:',
  '### Paragraf 1',
  '**Orijinal metin:** (paragrafın tamamı)',
  '**Cümle cümle analiz:**',
  'Her cümle için tam olarak şu dört satırı yaz:',
  '- **Cümle:** (İngilizce cümle)',
  '- **Anahtar kelimeler:** kelime (Türkçe), ... — en fazla 6 kelime',
  '- **Yapı:** Özne + yüklem + ... ve varsa gramer adı',
  '- **Çeviri:** doğal Türkçe çeviri',
  'Paragrafın sonunda: **Paragraf çevirisi:** (doğal Türkçe)',
  '',
  '## 3. VOCABULARY – KELİME ANALİZİ',
  'Metindeki önemli kelimeleri türlerine göre ayır: A. Nouns, B. Verbs, C. Adjectives, D. Adverbs, E. Phrasal Verbs, F. Expressions.',
  'Her grup için tablo: | Kelime | Türkçe | IPA |',
  'Her tablodan sonra o gruptaki 5 kelime için örnek cümle yaz: İngilizce — Türkçe.',
  'Sonra **Kelime kökü ve ek analizi** alt başlığında 5 kelimeyi çöz: ön ek, kök, son ek, türev ailesi (isim/fiil/sıfat/zarf biçimleri).',
  'Örnek biçim: **reusable** — re- (yeniden) + use (kullanmak) + -able (yapılabilir) → yeniden kullanılabilir. Aile: reuse, usability.',
  '',
  '## 4. GRAMMAR – GRAMER ANALİZİ',
  'Yalnızca metinde gerçekten geçen yapıları incele; en önemli 4-6 yapı yeter.',
  'Her yapı için:',
  '### (yapının İngilizce adı)',
  '- **Türkçe adı:** ...',
  '- **Kullanım:** ...',
  '- **Formül:** (+) ... | (-) ... | (?) ...',
  '- **Metinden örnek:** "..." — (Türkçe çeviri)',
  '- **Kelime kelime:** ...',
  '- **Sık hata:** ...',
  '- **Benzer yapıdan farkı:** ...',
  '- **3 yeni örnek:** İngilizce — Türkçe (üç kez)',
  '',
  '## 5. SENTENCE STRUCTURE – CÜMLE YAPISI',
  'Metinden 5 cümle seç. Her biri için:',
  '- **Cümle:** ...',
  '- **Özne / Fiil / Nesne / Tamamlayıcı / Zarf tümleci:** ayrı ayrı göster (boş olanı yazma)',
  '- **Temel cümle / Yan cümle:** ...',
  '- **Sadeleştirilmiş hâli:** ...',
  '- **Çeviri:** ...',
  '',
  '## 6. GRAMMAR COMPARISON – GRAMER KARŞILAŞTIRMALARI',
  'Metinle ilgili 3-4 karşılaştırma yaz. Biçim: **X vs Y** — fark: ... | Örnek: İngilizce — Türkçe.',
  '',
  '## 7. READING COMPREHENSION – OKUDUĞUNU ANLAMA',
  'En az 8 soru; türleri karışık olsun (çoktan seçmeli, doğru/yanlış, boşluk doldurma, kısa cevap, ana fikir, çıkarım).',
  'Numaralı yaz, seçenekleri A) B) C) D) biçiminde ver.',
  'Sonra ### Cevap anahtarı başlığı altında her cevabı ve nedenini yaz.',
  '',
  '## 8. GRAMMAR PRACTICE – GRAMER ALIŞTIRMALARI',
  '10 soru, kolaydan zora. Türler: boşluk doldurma, doğru seçenek, hata düzeltme, aktiften pasife çevirme, cümle birleştirme, Türkçeden İngilizceye çeviri.',
  'Sonra ### Cevap anahtarı ve kısa açıklamalar.',
  '',
  '## 9. WRITING – YAZMA ÇALIŞMASI',
  '3 görev (basit cümle, kısa paragraf, görüş bildirme); her biri için 1-2 cümle yönerge.',
  'Sonra ### Örnek paragraf (İngilizce) ve ### Çevirisi.',
  '',
  '## 10. SPEAKING – KONUŞMA ÇALIŞMASI',
  '5 soru. Her biri için: İngilizce soru, Türkçesi, örnek İngilizce cevap, cevabın Türkçesi.',
  '',
  '## 11. ÖĞRENME VE TEKRAR SİSTEMİ',
  '- Günlük tekrar listesi (10 kelime).',
  '- 10 flashcard: "Soru → Cevap" biçiminde.',
  '- Leitner önerisi (hangi kelime hangi kutuya).',
  '- Ebbinghaus tablosu: | Gün | 1 | 3 | 7 | 14 | 30 | ve her gün için yapılacak iş.',
  '- Her tekrar için 1 kısa test sorusu.',
  '',
  '## 12. GENEL DEĞERLENDİRME',
  '- İngilizce özet (5-6 cümle).',
  '- Türkçe özet.',
  '- En önemli 20 kelime: | Kelime | Türkçe | tablosu.',
  '- En önemli gramer konuları (madde listesi).',
  '- Bilinmesi gereken kalıplar (madde listesi).',
  '- 5 soruluk değerlendirme testi ve cevap anahtarı.'
].join('\n');

// Kural metnini bölümlere ayır: her "## n." başlığı yeni bir parçadır.
// 0 = ortak kurallar, 1..12 = bölümler. Ders üç istekte üretilir;
// böylece ilk içerik saniyeler içinde görünür ve tek istek süresi kısalır.
const LESSON_RULE_BLOCKS = LESSON_RULES.split(/\n(?=## \d+\. )/);

// Ders altı parçada üretilir: içerik ~20 s'de bir görünür, tek istek kısa kalır.
// sec: kural bloğu aralığı (bölüm numaraları), paras: yalnız o paragraflar, head: bölüm başlığı yazılsın mı
const LESSON_PLAN = [
  { sec: [1, 2], paras: [1, 2], head: true },
  { sec: [2, 2], paras: [3, 4], head: false },
  { sec: [3, 3], paras: null, head: true },
  { sec: [4, 6], paras: null, head: true },
  { sec: [7, 9], paras: null, head: true },
  { sec: [10, 12], paras: null, head: true }
];
const LESSON_PART_COUNT = LESSON_PLAN.length;

function lessonRulesFor(part) {
  const i = part - 1;
  const plan = LESSON_PLAN[i];
  const [a, b] = plan.sec;
  const note = [`Bu, aynı dersin ${part}/${LESSON_PART_COUNT}. parçasıdır.`];
  if (a === b) note.push(`Yalnızca ${a}. bölümü yaz.`);
  else note.push(`Yalnızca ${a}-${b} numaralı bölümleri yaz.`);
  note.push('Diğer bölümlere başlama, önceki bölümleri özetleme, "devamı gelecek" yazma. Bölüm numaralarını aynen koru.');
  if (plan.paras) {
    note.push(`Bölüm 2'de yalnızca ${plan.paras[0]}. ve ${plan.paras[1]}. paragrafları analiz et; diğer paragraflara değinme.`);
  }
  if (!plan.head) {
    note.push(`"## ${a}." başlığını tekrar yazma; doğrudan "### Paragraf ${plan.paras[0]}" satırıyla başla.`);
  }
  return [LESSON_RULE_BLOCKS[0], '', note.join(' '), ...LESSON_RULE_BLOCKS.slice(a, b + 1)].join('\n');
}

function buildLessonPrompt(title, paras, part) {
  const body = paras.map((p, i) => `[Paragraf ${i + 1}] ${p}`).join('\n\n');
  return [
    lessonRulesFor(part),
    '',
    'METİN',
    `Başlık: ${title || '(başlıksız)'}`,
    '',
    body
  ].join('\n');
}

function shortHash(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

// Ses önbelleği anahtarı: kelimede metnin kendisi, uzun metinde özet + uzunluk.
// Uzun metinlerde anahtar kısa tutulur, böylece KV anahtar sınırı aşılmaz.
function ttsCacheKey(input) {
  if (!input.passage) return `tts:w:${input.voice}:${input.text.toLowerCase()}`;
  return `tts:p:${input.voice}:${shortHash(input.text)}-${input.text.length}`;
}

// Toplu ısıtma izni: GEMINI_KEY'den türetilen özet. Anahtar hiçbir yere yazılmaz,
// yalnızca "bu isteği ben başlattım" demek için kullanılır.
async function warmToken(env) {
  if (!env.GEMINI_KEY) return '';
  const data = new TextEncoder().encode('lesson-warm:' + env.GEMINI_KEY);
  const buf = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function parseLesson(raw) {
  let j;
  try { j = JSON.parse(raw); } catch (e) { throw new TtsError('Gövde JSON değil', 'input', 400); }
  const unit = Number(j?.unit);
  if (!Number.isInteger(unit) || unit < 0 || unit > 29) throw new TtsError('Ünite geçersiz', 'input', 400);
  const title = typeof j?.title === 'string' ? j.title.trim().slice(0, 120) : '';
  const paras = Array.isArray(j?.paras)
    ? j.paras.filter(p => typeof p === 'string' && p.trim()).map(p => p.trim().slice(0, 4000)).slice(0, 6)
    : [];
  const total = paras.reduce((s, p) => s + p.length, 0);
  if (!paras.length) throw new TtsError('Metin boş', 'input', 400);
  if (total > MAX_PASSAGE) throw new TtsError(`Metin çok uzun (en fazla ${MAX_PASSAGE} karakter)`, 'input', 413);
  const part = Number(j?.part || 1);
  if (!Number.isInteger(part) || part < 1 || part > LESSON_PART_COUNT) {
    throw new TtsError('Ders parçası geçersiz', 'input', 400);
  }
  return { unit, title, paras, part, force: j?.force === true };
}

// Google'ın SSE akışını düz metne çevirir; tam metni KV'ye yazar.
async function lessonStream(upstream, cacheKey, env, cors) {
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  let full = '';
  const stream = new ReadableStream({
    async start(controller) {
      const reader = upstream.body.getReader();
      let buf = '';
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let nl;
          while ((nl = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (!line.startsWith('data:')) continue;
            const payload = line.slice(5).trim();
            if (!payload || payload === '[DONE]') continue;
            let j;
            try { j = JSON.parse(payload); } catch (e) { continue; }
            let t = '';
            for (const p of j?.candidates?.[0]?.content?.parts || []) if (typeof p.text === 'string') t += p.text;
            if (t) { full += t; controller.enqueue(enc.encode(t)); }
          }
        }
        if (!full.trim()) {
          controller.enqueue(enc.encode('Ders üretilemedi. Sayfayı yenileyip yeniden dene.'));
        } else if (env.RATE) {
          await env.RATE.put(cacheKey, JSON.stringify({ markdown: full }), { expirationTtl: 15552000 }).catch(() => {});
        }
        controller.close();
      } catch (e) {
        try { controller.error(e); } catch (err) { /* akış zaten kapanmış */ }
      }
    },
    cancel() { try { upstream.body.cancel(); } catch (e) { /* yok */ } }
  });
  return new Response(stream, {
    status: 200,
    headers: { ...cors, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Lesson': '1' }
  });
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

    // ── ders ucu: okuma metninden tam ders üretir (akışlı) ──
    if (url.pathname === '/lesson' && request.method === 'GET') {
      return json({ ok: true, parts: LESSON_PART_COUNT, ver: LESSON_VER }, 200, cors);
    }

    if (url.pathname === '/lesson') {
      if (request.method !== 'POST') return json({ error: 'Yalnızca POST', code: 'method' }, 405, cors);
      // sunucu tarafı toplu ısıtma: kaynak kontrolü ve kota uygulanmaz
      const warm = !!env.GEMINI_KEY && request.headers.get('x-warm') === await warmToken(env);
      if (!warm && !isAllowedOrigin(origin)) return json({ error: 'Bu kaynaktan izin yok', code: 'origin' }, 403, cors);
      if (!env.GEMINI_KEY) return json({ error: 'Sunucuda anahtar tanımlı değil', code: 'nokey' }, 503, cors);

      let input;
      try {
        const raw = await request.text();
        if (raw.length > MAX_PASSAGE + 4096) throw new TtsError('İstek gövdesi çok büyük', 'input', 413);
        input = parseLesson(raw);
      } catch (e) {
        return json({ error: e.message, code: e.code || 'input' }, e.status || 400, cors);
      }

      const cacheKey = `lesson:${LESSON_VER}:${input.unit}:${shortHash(input.paras.join('\n'))}:p${input.part}`;
      try {
        const hit = input.force ? null : (env.RATE ? await env.RATE.get(cacheKey, 'json') : null);
        if (hit?.markdown) {
          return new Response(hit.markdown, {
            status: 200,
            headers: { ...cors, 'Content-Type': 'text/plain; charset=utf-8', 'X-Lesson': '1', 'X-Lesson-Cache': '1' }
          });
        }
      } catch (e) { /* önbellek okunamadı: üretime devam */ }

      const day = dayKey();
      const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
      if (!warm) {
        let usedAll = 0, usedIp = 0;
        try {
          usedAll = await readCount(env, `allL:${day}`);
          usedIp = await readCount(env, `ipL:${ip}:${day}`);
        } catch (e) { /* kotasız devam */ }
        if (usedAll >= GLOBAL_LESSON) {
          return json({ error: 'Bugünkü ders kotası doldu — yarın yenilenir', code: 'limit' }, 429, cors);
        }
        if (usedIp >= IP_LESSON) {
          return json({ error: 'Günlük ders sınırına ulaştın — yarın yenilenir', code: 'limit' }, 429, cors);
        }
      }

      const prompt = buildLessonPrompt(input.title, input.paras, input.part);
      // Düşünmeyi kapat: ders yazımı yapılandırılmış bir iş, düşünme sadece gecikme ekliyor.
      // Model düşünme ayarını reddederse aynı model bir de ayarsız denenir.
      const attempts = [];
      for (const model of [MODEL_LESSON, MODEL_LESSON_FALLBACK]) {
        attempts.push({ model, think: true }, { model, think: false });
      }
      let upstream = null, lastErr = null;
      for (const at of attempts) {
        try {
          const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${at.model}:streamGenerateContent?alt=sse`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_KEY },
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig: {
                temperature: 0.35,
                maxOutputTokens: LESSON_TOKENS,
                ...(at.think ? { thinkingConfig: { thinkingBudget: 0 } } : {})
              }
            })
          });
          if (res.ok) { upstream = res; break; }
          const msg = await errText(res);
          lastErr = new TtsError(msg, 'upstream', 502);
          if (res.status === 403 || res.status === 429) break;   // anahtar/kota: model değiştirmek çözmez
        } catch (e) { lastErr = e; }
      }
      if (!upstream) {
        return json({ error: lastErr?.message || 'Ders üretilemedi', code: lastErr?.code || 'upstream' }, lastErr?.status || 502, cors);
      }

      if (!warm) {
        bump(env, `ipL:${ip}:${day}`).catch(() => {});
        bump(env, `allL:${day}`).catch(() => {});
      }
      return lessonStream(upstream, cacheKey, env, cors);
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

    // Cümle/paragraf sesleri de saklanır: aynı metin bir kez üretilir.
    // Önbellek isabeti kotadan düşmez; bu yüzden kotadan önce bakılır.
    const cacheKey = ttsCacheKey(input);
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
