// Gemini TTS ile kelime telaffuzu ve kitap metni okuma.
// Birincil yol: Interactions API + gemini-3.8-flash-lite-tts (unary → WAV, 24 kHz mono).
// Yedek yol: eski generateContent + gemini-2.5-flash-preview-tts (ham PCM L16).
// Üretim başına ücretlendirilebilir; otomatik okuma varsayılan olarak kapalıdır.
//
// Anahtar sırası: kişisel anahtar (localStorage, kontrol paneli) → uygulama anahtarı.
// Uygulama anahtarı `api-key.txt` dosyasından okunur; bu dosya .gitignore'dadır, depoya gönderilmez.
// Uygulama anahtarıyla her cihazda günlük üretim sınırı uygulanır: DAILY_LIMIT.
import { playWav, playPcm, stopSpeech } from './audio.js?v=7';

const K_KEY = 'ky-gemini-key';
const K_VOICE = 'ky-gemini-voice';
const K_AUTO = 'ky-gemini-auto';
const K_LIMIT = 'ky-gemini-limit';

const URL_INTERACTIONS = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const URL_GEN = m => `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`;
const MODEL = 'gemini-3.8-flash-lite-tts';
const MODEL_FALLBACK = 'gemini-2.5-flash-preview-tts';

const STYLE_WORD = 'clear and natural, moderate pace';
const STYLE_TEXT = 'read aloud clearly and naturally, moderate pace, like an audiobook narrator';

const DEFAULT_KEY_URL = new URL('api-key.txt', import.meta.url);
export const DAILY_LIMIT = 120;   // uygulama anahtarıyla günde en fazla ses üretimi (cihaz başına)

// aistudio dokümanındaki hazır stüdyo sesleri (2026-10 itibarıyla aynı adlar geçerli)
export const VOICES = [
  ['Kore', 'Firm'], ['Puck', 'Upbeat'], ['Zephyr', 'Bright'], ['Charon', 'Informative'],
  ['Fenrir', 'Excitable'], ['Leda', 'Youthful'], ['Aoede', 'Breezy'], ['Sulafat', 'Warm']
];

let key = localStorage.getItem(K_KEY) || '';
let voice = localStorage.getItem(K_VOICE) || 'Kore';
let auto = localStorage.getItem(K_AUTO) === '1';
let defaultKey = '';               // api-key.txt içeriği

let listener = null;          // durum bildirimi: 'busy' | 'idle'
export const onTts = fn => { listener = fn; };

const cache = new Map();      // 'w|voice|word' → {kind, data, rate}
const inflight = new Map();   // aynı metin için eşzamanlı istekleri birleştir
const CACHE_MAX = 40;
const passageCache = new Map();   // metin için ayrı, küçük önbellek (WAV'lar büyük)
const PASSAGE_CACHE_MAX = 6;

// uygulama anahtarı: proje kökündeki api-key.txt (yoksa yok sayılır; kişisel anahtar bundan önce gelir)
export const ttsReady = (async () => {
  try {
    const res = await fetch(DEFAULT_KEY_URL, { cache: 'no-store' });
    if (res.ok) {
      const t = await res.text();
      defaultKey = t.split('\n').map(s => s.trim()).find(s => s && !s.startsWith('#')) || '';
    }
  } catch (e) { /* api-key.txt okunamadı */ }
})();

export const getKey = () => key || defaultKey;   // etkin anahtar
export const getOwnKey = () => key;              // yalnızca kullanıcının kendi anahtarı
export const hasOwnKey = () => !!key;
export const hasDefaultKey = () => !!defaultKey;
export const getVoice = () => voice;
export const getAuto = () => auto;
export function setKey(v) {
  key = (v || '').trim();
  if (key) localStorage.setItem(K_KEY, key); else localStorage.removeItem(K_KEY);
}
export function setVoice(v) { voice = v; localStorage.setItem(K_VOICE, v); }
export function setAuto(v) { auto = !!v; localStorage.setItem(K_AUTO, v ? '1' : '0'); }

async function errFrom(res) {
  let msg = 'HTTP ' + res.status;
  try {
    let j = await res.json();
    if (Array.isArray(j)) j = j[0]; // googleapis bazı hataları dizi içinde döndürüyor
    msg = j?.error?.message || msg;
  } catch (e) { /* gövde JSON değil */ }
  return msg;
}

// ── günlük kullanım sınırı (uygulama anahtarı; cihaz başına) ──
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
function loadUsed() {
  try { const s = JSON.parse(localStorage.getItem(K_LIMIT)); if (s?.day === today() && Number.isFinite(s.n)) return s.n; } catch (e) { /* bozuk kayıt */ }
  return 0;
}
export function ttsLeft() { return key ? Infinity : Math.max(0, DAILY_LIMIT - loadUsed()); }
function checkCredit() {
  if (key) return;              // kendi anahtarın → kendi Google kotası
  if (!defaultKey) return;      // anahtar yok → zaten 'nokey'
  if (loadUsed() >= DAILY_LIMIT) { const e = new Error(`Günlük ses üretim limiti doldu (${DAILY_LIMIT}) — yarın yenilenir`); e.code = 'limit'; throw e; }
}
function addCredit() { if (!key && defaultKey) localStorage.setItem(K_LIMIT, JSON.stringify({ day: today(), n: loadUsed() + 1 })); }

// yeni Interactions API — unary istek, WAV döner
async function fetchWav(text, passage) {
  const res = await fetch(URL_INTERACTIONS, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': getKey() },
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
    const msg = await errFrom(res);
    const e = new Error(msg);
    // model bu anahtarda yoksa eski yolu dene
    if (res.status === 404 || /model/i.test(msg)) e.fallback = true;
    throw e;
  }
  const j = await res.json();
  let data = null;
  for (const st of j.steps || []) for (const c of st.content || []) if (c.type === 'audio' && c.data) data = c.data;
  if (!data && j.output_audio?.data) data = j.output_audio.data;
  if (!data) throw new Error('Ses verisi gelmedi');
  return { kind: 'wav', data };
}

// eski generateContent yolu — ham L16 PCM döner
async function fetchPcm(text, passage) {
  const res = await fetch(URL_GEN(MODEL_FALLBACK), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': getKey() },
    body: JSON.stringify({
      contents: [{ parts: [{ text: passage ? `Read the following English text aloud clearly and naturally, at a moderate pace:\n\n${text}` : `Say the English word clearly and naturally: ${text}` }] }],
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } }
      }
    })
  });
  if (!res.ok) throw new Error(await errFrom(res));
  const j = await res.json();
  const part = (j.candidates?.[0]?.content?.parts || []).find(p => p.inlineData?.data);
  if (!part) throw new Error('Ses verisi gelmedi');
  const rate = Number((part.inlineData.mimeType || '').match(/rate=(\d+)/)?.[1] || 24000);
  return { kind: 'l16', data: part.inlineData.data, rate };
}

async function fetchAudio(text, passage) {
  if (!getKey()) { const e = new Error('anahtar yok'); e.code = 'nokey'; throw e; }
  checkCredit();
  try {
    const r = await fetchWav(text, passage);
    addCredit();
    return r;
  } catch (e) {
    if (e.fallback) { const r = await fetchPcm(text, passage); addCredit(); return r; }
    throw e;
  }
}

async function getAudio(text, passage) {
  await ttsReady;
  const store = passage ? passageCache : cache;
  const ck = (passage ? 't|' : 'w|') + `${voice}|${text}`;
  let item = store.get(ck);
  if (item) return item;
  if (inflight.has(ck)) return inflight.get(ck);
  const p = fetchAudio(text, passage).then(r => {
    store.set(ck, r);
    while (store.size > (passage ? PASSAGE_CACHE_MAX : CACHE_MAX)) store.delete(store.keys().next().value);
    return r;
  });
  inflight.set(ck, p);
  try { item = await p; } finally { inflight.delete(ck); }
  return item;
}

async function playItem(item) {
  if (item.kind === 'wav') {
    try { await playWav(item.data); }
    catch (e) { await playPcm(item.data, 24000); } // başlık biçimi ters giderse ham PCM dene
  } else {
    await playPcm(item.data, item.rate);
  }
}

export async function speakWord(word, { silent = false } = {}) {
  await ttsReady;
  if (!getKey()) {
    if (silent) return;
    const e = new Error('anahtar yok');
    e.code = 'nokey';
    throw e;
  }
  stopPassage();                       // kelime okuması süren metin okumasını kes
  listener?.('busy');
  try {
    const item = await getAudio(word, false);
    await playItem(item);
  } finally {
    listener?.('idle');
  }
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
    await ttsReady;
    if (tok !== passageToken) return;
    if (!getKey()) { const e = new Error('anahtar yok'); e.code = 'nokey'; throw e; }
    for (let i = 0; i < parts.length; i++) {
      if (tok !== passageToken) return;
      onParagraph?.(i);
      const item = await getAudio(parts[i], true);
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
