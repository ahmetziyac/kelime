// Gemini TTS ile kelime telaffuzu — anahtar cihazda (localStorage) saklanır.
// Birincil yol: Interactions API + gemini-3.8-flash-lite-tts (unary → WAV, 24 kHz mono).
// Yedek yol: eski generateContent + gemini-2.5-flash-preview-tts (ham PCM L16).
// Üretim başına ücretlendirilebilir; otomatik okuma varsayılan olarak kapalıdır.
import { playWav, playPcm } from './audio.js?v=6';

const K_KEY = 'ky-gemini-key';
const K_VOICE = 'ky-gemini-voice';
const K_AUTO = 'ky-gemini-auto';

const URL_INTERACTIONS = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const URL_GEN = m => `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`;
const MODEL = 'gemini-3.8-flash-lite-tts';
const MODEL_FALLBACK = 'gemini-2.5-flash-preview-tts';

// aistudio dokümanındaki hazır stüdyo sesleri (2026-10 itibarıyla aynı adlar geçerli)
export const VOICES = [
  ['Kore', 'Firm'], ['Puck', 'Upbeat'], ['Zephyr', 'Bright'], ['Charon', 'Informative'],
  ['Fenrir', 'Excitable'], ['Leda', 'Youthful'], ['Aoede', 'Breezy'], ['Sulafat', 'Warm']
];

let key = localStorage.getItem(K_KEY) || '';
let voice = localStorage.getItem(K_VOICE) || 'Kore';
let auto = localStorage.getItem(K_AUTO) === '1';

let listener = null;          // durum bildirimi: 'busy' | 'idle'
export const onTts = fn => { listener = fn; };

const cache = new Map();      // 'word|voice' → {kind, data, rate}
const inflight = new Map();   // aynı kelime için eşzamanlı istekleri birleştir
const CACHE_MAX = 40;

export const getKey = () => key;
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

// yeni Interactions API — unary istek, WAV döner
async function fetchWav(word) {
  const res = await fetch(URL_INTERACTIONS, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      model: MODEL,
      input: [{
        type: 'user_input',
        content: [{
          type: 'text',
          text: word,
          annotations: [{ type: 'speech_metadata', style: 'clear and natural, moderate pace' }]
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
async function fetchPcm(word) {
  const res = await fetch(URL_GEN(MODEL_FALLBACK), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      contents: [{ parts: [{ text: `Say the English word clearly and naturally: ${word}` }] }],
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

async function fetchAudio(word) {
  try {
    return await fetchWav(word);
  } catch (e) {
    if (e.fallback) return await fetchPcm(word);
    throw e;
  }
}

export async function speakWord(word, { silent = false } = {}) {
  if (!key) {
    if (silent) return;
    const e = new Error('anahtar yok');
    e.code = 'nokey';
    throw e;
  }
  const ck = `${word}|${voice}`;
  listener?.('busy');
  try {
    let item = cache.get(ck);
    if (!item) {
      if (inflight.has(ck)) item = await inflight.get(ck);
      else {
        const p = fetchAudio(word).then(r => {
          cache.set(ck, r);
          while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
          return r;
        });
        inflight.set(ck, p);
        try { item = await p; } finally { inflight.delete(ck); }
      }
    }
    if (item.kind === 'wav') {
      try { await playWav(item.data); }
      catch (e) { await playPcm(item.data, 24000); } // başlık biçimi ters giderse ham PCM dene
    } else {
      await playPcm(item.data, item.rate);
    }
  } finally {
    listener?.('idle');
  }
}
