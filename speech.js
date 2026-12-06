// Gemini TTS — seslendirme bir sunucu aracısından (Cloudflare Worker) geçer.
//
// API anahtarı tarayıcıya hiçbir zaman inmez: istemci yalnızca metin ve ses adı gönderir,
// gerçek Google çağrısını Worker kendi secret'ıyla yapar. Sayfa kaynağında, localStorage'da
// veya ağ trafiğinde anahtar bulunmaz.
//
// Sunucu tarafı: worker/ (bkz. worker/README.md)
// Günlük üretim sınırı sunucuda uygulanır (IP başına); burada yalnızca bilgi amaçlı tutulur.
import { playWav, playPcm, playWavElement, onMobile, stopSpeech } from './audio.js?v=10';

const K_VOICE = 'ky-gemini-voice';
const K_AUTO = 'ky-gemini-auto';

const PROXY_PROD = 'https://tts.diltura.com/tts';
const PROXY_DEV = 'http://127.0.0.1:8787/tts';

// yerelde açıkken (python -m http.server / Vite) aracının dev kopyasına git
const isLocal = /^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)$/.test(location.hostname);
const TTS_URL = isLocal ? PROXY_DEV : PROXY_PROD;
const HEALTH_URL = TTS_URL.replace(/\/tts$/, '/health');

export let DAILY_LIMIT = 80;     // sunucudaki IP kotasıyla aynı; /health ve yanıt başlıkları günceller

// aistudio dokümanındaki hazır stüdyo sesleri (2026-10 itibarıyla aynı adlar geçerli)
export const VOICES = [
  ['Kore', 'Firm'], ['Puck', 'Upbeat'], ['Zephyr', 'Bright'], ['Charon', 'Informative'],
  ['Fenrir', 'Excitable'], ['Leda', 'Youthful'], ['Aoede', 'Breezy'], ['Sulafat', 'Warm']
];

let voice = localStorage.getItem(K_VOICE) || 'Kore';
let auto = localStorage.getItem(K_AUTO) === '1';
let left = DAILY_LIMIT;          // kalan üretim (sunucudan gelen son değer)

let listener = null;             // durum bildirimi: 'busy' | 'idle'
export const onTts = fn => { listener = fn; };

const cache = new Map();         // 'w|voice|word' → {kind, data, rate}
const inflight = new Map();      // aynı metin için eşzamanlı istekleri birleştir
const CACHE_MAX = 150;           // kelime sesleri küçük: geniş tut
const passageCache = new Map();  // metin için ayrı önbellek (WAV'lar büyük)
const PASSAGE_CACHE_MAX = 12;    // ~3 paragraf × 4 ünite: mobilde belleği şişirmeden tekrar dinlemeyi önler

// aracı ayakta mı — uygulama açılışında bir kez sorulur
export const ttsReady = (async () => {
  try {
    const res = await fetch(HEALTH_URL, { cache: 'no-store' });
    if (!res.ok) return false;
    const j = await res.json();
    if (Number.isFinite(j.limit)) { DAILY_LIMIT = j.limit; left = j.limit; }
    return !!j.ok;
  } catch (e) {
    return false;               // aracıya ulaşılamıyor
  }
})();

export const ttsLeft = () => left;
export const getVoice = () => voice;
export const getAuto = () => auto;
export function setVoice(v) { voice = v; localStorage.setItem(K_VOICE, v); }
export function setAuto(v) { auto = !!v; localStorage.setItem(K_AUTO, v ? '1' : '0'); }

// ── aracı çağrısı ──
async function requestAudio(text, passage) {
  const res = await fetch(TTS_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, passage: !!passage, voice })
  });

  const limitHdr = Number(res.headers.get('X-TTS-Limit'));
  if (Number.isFinite(limitHdr) && limitHdr > 0) DAILY_LIMIT = limitHdr;
  const leftHdr = res.headers.get('X-TTS-Left');
  if (leftHdr != null && Number.isFinite(Number(leftHdr))) left = Number(leftHdr);

  if (!res.ok) {
    let msg = 'HTTP ' + res.status, code = 'upstream';
    try {
      const j = await res.json();
      msg = j.error || msg;
      code = j.code || code;
    } catch (e) { /* gövde JSON değil */ }
    const err = new Error(msg);
    err.code = res.status === 429 ? 'limit' : code;
    throw err;
  }

  const j = await res.json();
  if (!j?.data) {
    const err = new Error('Ses verisi gelmedi');
    err.code = 'upstream';
    throw err;
  }
  return j;
}

async function getAudio(text, passage) {
  await ttsReady;
  const store = passage ? passageCache : cache;
  const ck = (passage ? 't|' : 'w|') + `${voice}|${text}`;
  let item = store.get(ck);
  if (item) return item;
  if (inflight.has(ck)) return inflight.get(ck);
  const p = requestAudio(text, passage).then(r => {
    store.set(ck, r);
    while (store.size > (passage ? PASSAGE_CACHE_MAX : CACHE_MAX)) store.delete(store.keys().next().value);
    return r;
  });
  inflight.set(ck, p);
  try { item = await p; } finally { inflight.delete(ck); }
  return item;
}

// ── sistem sesi ──
// Ağ yavaşsa, sunucu düşükse ya da otomatik oynatma kilitliyse kelimeyi
// tarayıcının kendi sesiyle hemen okur (iOS/Android'de her zaman çalışır).
const synth = window.speechSynthesis || null;
export function speakSystem(text) {
  if (!synth || !text) return false;
  try {
    synth.cancel();
    const u = new SpeechSynthesisUtterance(String(text).slice(0, 400));
    u.lang = 'en-US';
    u.rate = 0.92;
    let vs = [];
    try { vs = synth.getVoices() || []; } catch (e) { vs = []; }
    const pick = vs.find(v => /en[-_]US/i.test(v.lang) && /samantha|aria|jenny|google|natural|premium|enhanced/i.test(v.name))
      || vs.find(v => /^en[-_]US/i.test(v.lang)) || vs.find(v => /^en[-_]/i.test(v.lang));
    if (pick) u.voice = pick;
    synth.speak(u);
    return true;
  } catch (e) { return false; }
}

async function playItem(item, onStart) {
  if (item.kind === 'wav') {
    if (onMobile) {
      // telefonda sessize alma anahtarı Web Audio'yu keser; medya öğesinde ses duyulur
      try { await playWavElement(item.data, onStart); return; } catch (e) { /* Web Audio'ya düş */ }
    }
    try { await playWav(item.data, onStart); }
    catch (e) {
      await playWavElement(item.data, onStart);   // Web Audio kilitliyse medya öğesine düş
    }
  } else {
    try { await playPcm(item.data, item.rate || 24000, onStart); }
    catch (e) {
      if (item.rate && item.rate !== 24000) await playPcm(item.data, 24000, onStart);
      else throw e;
    }
  }
}

async function ensureReady() {
  if (await ttsReady) return;
  const err = new Error('Seslendirme sunucusuna ulaşılamadı');
  err.code = 'nokey';
  throw err;
}

export async function speakWord(word, { silent = false } = {}) {
  if (!(await ttsReady)) {
    if (speakSystem(word)) return;
    if (silent) return;
    const err = new Error('Seslendirme sunucusuna ulaşılamadı');
    err.code = 'nokey';
    throw err;
  }
  stopPassage();                  // kelime okuması süren metin okumasını kes
  listener?.('busy');
  let sysSpoke = false, started = false;
  // sunucu sesi 1.5 sn'de gelmezse kelimeyi hemen sistem sesiyle duyur
  const timer = setTimeout(() => { if (!started && speakSystem(word)) sysSpoke = true; }, 2000);
  try {
    const item = await getAudio(word, false);
    clearTimeout(timer);
    if (sysSpoke) return;          // kelime zaten okundu; sesi üst üste bindirme
    started = true;
    await playItem(item);
  } catch (e) {
    clearTimeout(timer);
    if (!started && speakSystem(word)) return;   // sessiz kalma: sistem sesiyle oku
    throw e;
  } finally {
    clearTimeout(timer);
    listener?.('idle');
  }
}

// Odaklanan kelimenin sesini önceden indir: dokununca anında çalsın.
export function prefetchWord(word) {
  if (!word) return;
  if (!auto) return;                       // otomatik okuma kapalıysa üretme: dinleyince üretilir
  if (left <= 6) return;
  const ck = 'w|' + `${voice}|${word}`;
  if (cache.has(ck) || inflight.has(ck)) return;
  getAudio(word, false).catch(() => { /* ön yükleme başarısız: sesli okumada yeniden denenir */ });
}

// Sıradaki paragrafın sesini şimdiden al: dinlerken paragraflar arası sessizlik olmasın.
export function prefetchPassage(text) {
  const t = (text || '').trim();
  if (!t || t.length > 850) return;          // uzun paragraf parçalanır; ön yükleme yapılmaz
  if (left <= 8) return;                     // kotayı koru
  const ck = 't|' + `${voice}|${t}`;
  if (passageCache.has(ck) || inflight.has(ck)) return;
  getAudio(t, true).catch(() => { /* sesli okumada yeniden denenir */ });
}

// ── kitap metni okuma: paragraflar sırayla okunur ──
let passageToken = 0;
let passageActive = false;

export function isPassagePlaying() { return passageActive; }
export function stopPassage() { passageToken++; passageActive = false; stopSpeech(); listener?.('idle'); }

// Cümle takibi: Gemini zaman damgası vermiyor. Sesin gerçek süresini cümle
// uzunluklarına oranlar, cümle sonundaki kısa duraklamayı da hesaba katar.
const SENT_PAUSE = 0.22;                 // cümleler arası duraklama (saniye, tahmin)
function sentenceTracker(tok, rs, p, base, len, onSentence) {
  const end = base + len;
  const items = [];
  for (let i = 0; i < rs.length; i++) {
    const a = Math.max(rs[i][0], base), b = Math.min(rs[i][1], end);
    if (b > a) items.push({ i, chars: b - a });
  }
  let timer = 0, t0 = 0, cum = [], cur = -1, dead = false;
  const plan = d => {
    const total = Math.max(0.8, (Number.isFinite(d) && d > 0.3 ? d : Math.max(1.5, len / 13.5)));
    const chars = items.reduce((s, it) => s + it.chars, 0) || 1;
    const speak = Math.max(0.3, total - SENT_PAUSE * Math.max(0, items.length - 1));
    let t = 0; cum = [];
    for (const it of items) { t += (it.chars / chars) * speak; cum.push(t); t += SENT_PAUSE; }
  };
  const step = () => {
    if (!t0 || tok !== passageToken || !cum.length) return;
    const el = (performance.now() - t0) / 1000;
    let k = 0;
    while (k < cum.length - 1 && el >= cum[k]) k++;
    if (k !== cur) { cur = k; onSentence(p, items[k].i); }
  };
  return {
    start(d) {
      if (t0 || dead) return;
      plan(d);
      if (!cum.length) return;
      t0 = performance.now();
      step();
      timer = setInterval(step, 90);
    },
    stop() { dead = true; if (timer) clearInterval(timer); timer = 0; t0 = 0; }
  };
}

export async function speakPassage(paras, { onParagraph, onSentence, ranges } = {}) {
  const parts = (Array.isArray(paras) ? paras : [paras]).map(s => (s || '').trim()).filter(Boolean);
  stopPassage();                       // aynı anda tek metin okuması
  const tok = ++passageToken;
  passageActive = true;
  let threw = null;
  listener?.('busy');
  try {
    // uzun paragrafı sunucunun metin sınırına göre böl (900 karakter).
    // Her parça kendi paragrafını ve o paragraf içindeki karakter konumunu taşır:
    // cümle vurgusu bu konumdan hesaplanır.
    const chunks = [];
    for (let pi = 0; pi < parts.length; pi++) {
      const p = parts[pi];
      if (p.length <= 850) { chunks.push({ text: p, p: pi, base: 0 }); continue; }
      const sentences = p.match(/[^.!?]+[.!?]*\s*/g) || [p];
      let buf = '', base = 0, at = 0;
      for (const s of sentences) {
        if (buf && (buf + s).length > 850) { chunks.push({ text: buf.trim(), p: pi, base }); base = at; buf = s; }
        else buf += s;
        at += s.length;
      }
      if (buf.trim()) chunks.push({ text: buf.trim(), p: pi, base });
    }

    await ensureReady();
    for (const c of chunks) {
      if (tok !== passageToken) return;
      onParagraph?.(c.p);
      const item = await getAudio(c.text, true);
      if (tok !== passageToken) return;
      const tr = (onSentence && ranges && ranges[c.p]?.length)
        ? sentenceTracker(tok, ranges[c.p], c.p, c.base, c.text.length, onSentence)
        : null;
      const guard = tr ? setTimeout(() => tr.start(0), 2000) : 0;   // olay gelmezse tahminle başla
      try {
        await playItem(item, d => tr?.start(d));
      } finally {
        clearTimeout(guard);
        tr?.stop();
      }
      if (tok !== passageToken) return;   // konuşma kestiyse sıradakine geçme
    }
  } catch (e) { threw = e; }
  finally {
    onSentence?.(null, null);
    onParagraph?.(null);
    if (tok === passageToken) { passageActive = false; listener?.('idle'); }
  }
  if (threw) throw threw;
}
