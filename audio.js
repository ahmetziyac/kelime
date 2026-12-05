// Sentezlenmiş ses motoru — tüm sesler görünür olaylara bağlıdır.
let ctx = null, master = null, ambient = null, speech = null, enabled = true;
let el = null, elUrl = null;
export const onMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);

// iOS: Web Audio varsayılan olarak "ambient" oturumda çalışır ve telefon sessize
// alınmışsa hiç ses vermez. Medya oturumunu "playback" yapınca ses duyulur.
try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) { /* eski Safari */ }

function ensure() {
  if (ctx) return true;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return false;
  ctx = new AC();
  master = ctx.createGain();
  master.gain.value = enabled ? 0.9 : 0;
  master.connect(ctx.destination);
  // Telaffuz ayrı bir kazançtan geçer: "Ses" anahtarı ortam/efekt sesini kapatır,
  // kelime okumasını kapatmaz (öğrenci kelimeyi duymak için tıklar).
  speech = ctx.createGain();
  speech.gain.value = 1;
  speech.connect(ctx.destination);
  return true;
}

export function unlock() {
  if (!ensure()) return;
  if (ctx.state === 'suspended') ctx.resume();
  startAmbient();
  primeMedia();
}

// Telefonda tek bir <audio> öğesi kullanıcı hareketiyle bir kez "açılır";
// sonra gelen WAV'lar aynı öğede çalınır (iOS otomatik oynatma kilidi bunu gerektirir).
const SILENT_WAV = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAAZGF0YQAAAAA=';
function mediaEl() {
  if (!el) {
    el = new Audio();
    el.preload = 'auto';
    el.setAttribute('playsinline', '');
    el.crossOrigin = 'anonymous';
  }
  return el;
}
function primeMedia() {
  const a = mediaEl();
  if (a.dataset.primed) return;
  a.dataset.primed = '1';
  a.muted = true;
  a.src = SILENT_WAV;
  const p = a.play();
  const done = () => { try { a.pause(); } catch (e) { /* yok */ } a.muted = false; };
  if (p && p.then) p.then(done).catch(done); else done();
}

export function setEnabled(on) {
  enabled = on;
  if (master) master.gain.linearRampToValueAtTime(on ? 0.9 : 0, (ctx ? ctx.currentTime : 0) + 0.15);
}

function startAmbient() {
  if (ambient || !ctx) return;
  const g = ctx.createGain(); g.gain.value = 0.0;
  const filt = ctx.createBiquadFilter(); filt.type = 'lowpass'; filt.frequency.value = 320; filt.Q.value = 0.6;
  const o1 = ctx.createOscillator(); o1.type = 'sine'; o1.frequency.value = 110;
  const o2 = ctx.createOscillator(); o2.type = 'sine'; o2.frequency.value = 164.8;
  const o3 = ctx.createOscillator(); o3.type = 'triangle'; o3.frequency.value = 220.5;
  const g3 = ctx.createGain(); g3.gain.value = 0.25;
  const lfo = ctx.createOscillator(); lfo.frequency.value = 0.07;
  const lfoG = ctx.createGain(); lfoG.gain.value = 90;
  lfo.connect(lfoG); lfoG.connect(filt.frequency);
  o1.connect(filt); o2.connect(filt); o3.connect(g3); g3.connect(filt);
  filt.connect(g); g.connect(master);
  o1.start(); o2.start(); o3.start(); lfo.start();
  g.gain.linearRampToValueAtTime(0.05, ctx.currentTime + 3);
  ambient = { g, o1, o2, o3, lfo };
}

function blip(freq, t0, dur, type = 'sine', vol = 0.2, glide = 0) {
  if (!ctx) return;
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, t0);
  if (glide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq + glide), t0 + dur);
  g.gain.setValueAtTime(0, t0);
  g.gain.linearRampToValueAtTime(vol, t0 + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g); g.connect(master);
  o.start(t0); o.stop(t0 + dur + 0.05);
}

function noise(t0, dur, from, to, vol = 0.25) {
  if (!ctx) return;
  const len = Math.floor(ctx.sampleRate * dur);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = ctx.createBufferSource(); src.buffer = buf;
  const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 1.1;
  f.frequency.setValueAtTime(from, t0);
  f.frequency.exponentialRampToValueAtTime(to, t0 + dur);
  const g = ctx.createGain(); g.gain.value = vol;
  src.connect(f); f.connect(g); g.connect(master);
  src.start(t0);
}

const now = () => ctx ? ctx.currentTime : 0;

export const sfx = {
  tick()  { if (ctx) blip(1500, now(), 0.05, 'sine', 0.08); },
  flip()  { if (ctx) { noise(now(), 0.22, 500, 2400, 0.22); blip(340, now(), 0.12, 'sine', 0.06, 180); } },
  focus() { if (ctx) { noise(now(), 0.3, 300, 1400, 0.14); blip(520, now(), 0.16, 'sine', 0.08, 140); } },
  ok()    { if (ctx) { const t = now(); blip(523.25, t, 0.14, 'triangle', 0.18); blip(659.25, t + 0.09, 0.14, 'triangle', 0.18); blip(783.99, t + 0.18, 0.26, 'triangle', 0.2); } },
  bad()   { if (ctx) { const t = now(); blip(180, t, 0.22, 'square', 0.1, -70); blip(120, t + 0.1, 0.24, 'square', 0.08, -40); } },
  advance(){ if (ctx) noise(now(), 0.28, 1800, 300, 0.16); },
  win()   { if (ctx) { const t = now(); [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => blip(f, t + i * 0.11, 0.3, 'triangle', 0.18)); } },
  lose()  { if (ctx) { const t = now(); [392, 329.63, 261.63].forEach((f, i) => blip(f, t + i * 0.14, 0.3, 'sine', 0.15)); } }
};

// ── konuşma çalma (Gemini telaffuz) ──
let curSrc = null;
export function stopSpeech() {            // çalan konuşmayı kes
  try { curSrc?.stop(); } catch (e) { /* zaten durmuş */ }
  curSrc = null;
  try { if (el && !el.paused) el.pause(); } catch (e) { /* yok */ }
}
function playBuffer(buf, onStart) {
  return new Promise(async (resolve, reject) => {
    try { curSrc?.stop(); } catch (e) { /* zaten durmuş */ }
    curSrc = null;
    // Otomatik oynatma kısıtı yüzünden bağlam askıda kalabilir; ses başlamadan önce aç.
    if (ctx.state !== 'running') {
      try { await ctx.resume(); } catch (e) { /* kullanıcı hareketi yok */ }
    }
    if (ctx.state !== 'running') {           // sessizce hiçbir şey çalmasın diye hata ver
      const err = new Error('Ses bağlamı açılamadı');
      err.code = 'locked';
      reject(err);
      return;
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(speech || master);
    src.onended = () => { if (curSrc === src) curSrc = null; resolve(); };
    src.onerror = reject;
    curSrc = src;
    src.start();
    // ses gerçekten başladı: süresiyle birlikte haber ver (metin takibi buna bağlanır)
    try { onStart?.(buf.duration); } catch (e) { /* yok */ }
  });
}
function b64Bytes(b) {
  const bin = atob(b);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}
export async function playWavElement(base64, onStart) {
  const a = mediaEl();
  try { a.pause(); } catch (e) { /* yok */ }
  if (elUrl) { URL.revokeObjectURL(elUrl); elUrl = null; }
  elUrl = URL.createObjectURL(new Blob([b64Bytes(base64)], { type: 'audio/wav' }));
  a.muted = false;
  a.src = elUrl;
  const done = new Promise((res, rej) => {
    a.onended = () => res();
    a.onerror = () => { const err = new Error('Ses biçimi çalınamadı'); err.code = 'audio'; rej(err); };
  });
  let started = false;
  const fire = () => {
    if (started) return;
    started = true;
    try { onStart?.(Number.isFinite(a.duration) ? a.duration : 0); } catch (e) { /* yok */ }
  };
  a.onplaying = fire;              // özellik: her çağrıda üzerine yazılır, dinleyici birikmez
  try {
    await a.play();
    fire();                        // 'playing' olayı gelmezse oynatma sözü yeter
  } catch (e) {
    a.onplaying = null;
    const err = new Error('Ses için dokunma gerekiyor');
    err.code = 'locked';
    throw err;
  }
  await done;
  a.onplaying = null;
  if (elUrl) { URL.revokeObjectURL(elUrl); elUrl = null; }
}

export async function playWav(base64, onStart) {
  if (!ensure()) throw new Error('Web Audio desteklenmiyor');
  const buf = await ctx.decodeAudioData(b64Bytes(base64).buffer);
  return playBuffer(buf, onStart);
}
export async function playPcm(base64, rate = 24000, onStart) {
  if (!ensure()) throw new Error('Web Audio desteklenmiyor');
  const bin = atob(base64);
  const i16 = new Int16Array(bin.length >> 1);
  for (let i = 0; i < i16.length; i++) i16[i] = (bin.charCodeAt(2 * i) | bin.charCodeAt(2 * i + 1) << 8) << 16 >> 16;
  const buf = ctx.createBuffer(1, i16.length, rate);
  const ch = buf.getChannelData(0);
  for (let i = 0; i < i16.length; i++) ch[i] = i16[i] / 32768;
  return playBuffer(buf, onStart);
}
