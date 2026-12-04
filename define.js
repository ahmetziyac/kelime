// ── sözlük servisi ──
// 600 hedef kelime dışındaki kelimelerin anlamını Worker üzerinden alır.
// Sonuçlar hem bellekte hem tarayıcı önbelleğinde tutulur; sunucu da KV'de saklar.
const URL_PROD = 'https://tts.diltura.com/define';
const URL_DEV = 'http://127.0.0.1:8787/define';

const isLocal = /^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)$/.test(location.hostname);
const ENDPOINT = isLocal ? URL_DEV : URL_PROD;

const LS_KEY = 'ky.def.v1';
const mem = new Map();          // kelime -> { tr, pos }
const inflight = new Map();     // aynı kelime için tekrar istek atmayı önler

// disk önbelleği: sayfa yenilenince tekrar sormayalım
try {
  const saved = JSON.parse(localStorage.getItem(LS_KEY) || '{}');
  for (const k of Object.keys(saved)) if (saved[k]?.tr) mem.set(k, saved[k]);
} catch (e) { /* bozuk kayıt: yok say */ }

let saveTimer = 0;
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      const out = {};
      let n = 0;
      for (const [k, v] of mem) { if (n++ > 1200) break; out[k] = v; }
      localStorage.setItem(LS_KEY, JSON.stringify(out));
    } catch (e) { /* kota dolu: sessiz geç */ }
  }, 800);
}

export function cachedMeaning(word) {
  return mem.get(String(word).toLowerCase()) || null;
}

// sözlükte olmayan kelime için anlam ister; hata durumunda null döner
export async function fetchMeaning(word, sentence = '') {
  const key = String(word).toLowerCase();
  if (mem.has(key)) return mem.get(key);
  if (inflight.has(key)) return inflight.get(key);

  const job = (async () => {
    try {
      const res = await fetch(ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ word: key, sentence })
      });
      if (!res.ok) return null;
      const j = await res.json();
      if (!j?.tr) return null;
      const rec = { tr: j.tr, pos: j.pos || '' };
      mem.set(key, rec);
      persist();
      return rec;
    } catch (e) {
      return null;
    } finally {
      inflight.delete(key);
    }
  })();

  inflight.set(key, job);
  return job;
}
