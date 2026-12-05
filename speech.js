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
const CACHE_MAX = 40;
const passageCache = new Map();  // metin için ayrı, küçük önbellek (WAV'lar büyük)
const PASSAGE_CACHE_MAX = 6;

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

async function playItem(item) {
  if (item.kind === 'wav') {
    if (onMobile) {
      // telefonda sessize alma anahtarı Web Audio'yu keser; medya öğesinde ses duyulur
      try { await playWavElement(item.data); return; } catch (e) { /* Web Audio'ya düş */ }
    }
    try { await playWav(item.data); }
    catch (e) {
      await playWavElement(item.data);            // Web Audio kilitliyse medya öğesine düş
    }
  } else {
    try { await playPcm(item.data, item.rate || 24000); }
    catch (e) {
      if (item.rate && item.rate !== 24000) await playPcm(item.data, 24000);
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
  if (left <= 6) return;
  const ck = 'w|' + `${voice}|${word}`;
  if (cache.has(ck) || inflight.has(ck)) return;
  getAudio(word, false).catch(() => { /* ön yükleme başarısız: sesli okumada yeniden denenir */ });
}

// ── kitap metni okuma: paragraflar sırayla okunur ──
let passageToken = 0;
let passageActive = false;

export function isPassagePlaying() { return passageActive; }
export function stopPassage() { passageToken++; passageActive = false; stopSpeech(); listener?.('idle'); }

export async function speakPassage(paras, { onParagraph } = {}) {
  const parts = (Array.isArray(paras) ? paras : [paras]).map(s => (s || '').trim()).filter(Boolean);
  stopPassage();                       // aynı anda tek metin okuması
  const tok = ++passageToken;
  passageActive = true;
  let threw = null;
  listener?.('busy');
  try {
    // uzun paragrafı sunucunun metin sınırına göre böl (900 karakter)
    const chunks = [];
    for (const p of parts) {
      if (p.length <= 850) { chunks.push(p); continue; }
      const sentences = p.match(/[^.!?]+[.!?]*\s*/g) || [p];
      let buf = '';
      for (const s of sentences) {
        if ((buf + s).length > 850 && buf) { chunks.push(buf.trim()); buf = s; }
        else buf += s;
      }
      if (buf.trim()) chunks.push(buf.trim());
    }

    await ensureReady();
    for (let i = 0; i < chunks.length; i++) {
      if (tok !== passageToken) return;
      onParagraph?.(Math.min(i, parts.length - 1));
      const item = await getAudio(chunks[i], true);
      if (tok !== passageToken) return;
      await playItem(item);
      if (tok !== passageToken) return;   // konuşma kestiyse sıradakine geçme
    }
  } catch (e) { threw = e; }
  finally {
    onParagraph?.(null);
    if (tok === passageToken) { passageActive = false; listener?.('idle'); }
  }
  if (threw) throw threw;
}
