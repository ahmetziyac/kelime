import { UNITS, POS_TR } from './data.js';
import { READINGS } from './passages.js';
import { createScene, THEMES, SEM, BOX_COLORS } from './scene.js?v=15';
import { unlock, setEnabled, sfx } from './audio.js?v=12';
import { speakWord, speakPassage, stopPassage, onTts, getVoice, setVoice, getAuto, setAuto, VOICES, prefetchWord, prefetchPassage } from './speech.js?v=17';
import { fetchMeaning, cachedMeaning } from './define.js?v=1';

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const KEY = 'kelime-yorungesi-v1';
const INTERVALS = [1, 2, 4, 8, 16];
const todayStr = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (s, n) => { const d = new Date(s + 'T12:00:00'); d.setDate(d.getDate() + n); return todayStr(d); };
const uid = (u, i) => `${u}:${i}`;
const shuffle = a => { const r = [...a]; for (let i = r.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [r[i], r[j]] = [r[j], r[i]]; } return r; };

const DEFAULT_SETTINGS = { autoRotate: true, speed: 0.8, particles: 900, bloom: 0.55, radius: 6.6, dist: 13.5, fog: 0.016, theme: 'brutal', quality: 'high', grid: true };

let store = load();
if (!(store.unit === -1 || (Number.isInteger(store.unit) && store.unit >= 0 && store.unit < UNITS.length))) store.unit = 0;
function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const p = JSON.parse(raw);
      return { progress: {}, days: {}, unit: 0, scope: [0], sound: true, ...p, read: { unit: 0, font: 18, hl: true, ...(p.read || {}) }, settings: { ...DEFAULT_SETTINGS, ...(p.settings || {}) } };
    }
  } catch (e) { /* bozuk kayıt yok sayılır */ }
  return { progress: {}, days: {}, unit: 0, scope: [0], sound: true, read: { unit: 0, font: 18, hl: true }, settings: { ...DEFAULT_SETTINGS } };
}
let saveT = 0;
function save() {
  clearTimeout(saveT);
  saveT = setTimeout(() => localStorage.setItem(KEY, JSON.stringify(store)), 250);
}

// Neo brutalism'e geçiş: eski tema seçimi bir kez yeni varsayılana taşınır.
// Sonrasında ayarlardan tema değiştirilebilir.
if (!localStorage.getItem('ky.brutal')) {
  store.settings.theme = 'brutal';
  try { localStorage.setItem('ky.brutal', '1'); } catch (e) { /* depolama kapalı */ }
  save();
}

const P = id => store.progress[id];
const boxOf = id => P(id)?.box || 0;
const isDue = id => { const p = P(id); return !p || p.due <= todayStr(); };
const ALL_IDS = UNITS.flatMap((u, ui) => u.map((_, i) => uid(ui, i)));
// destenin kaynağı: store.unit === -1 → tüm dersler, aksi hâlde tek ders
const deckIds = () => store.unit === -1 ? ALL_IDS : UNITS[store.unit].map((_, i) => uid(store.unit, i));
const scopeIds = deckIds;   // çalışma oturumu da aynı desteyi kullanır
const entryOf = id => { const [u, i] = id.split(':').map(Number); return { id, u, i, entry: UNITS[u][i], box: boxOf(id) }; };

function streak() {
  let cur = todayStr(), n = 0;
  if (!store.days[cur]) cur = addDays(cur, -1);
  while (store.days[cur]) { n++; cur = addDays(cur, -1); }
  return n;
}

// ── tema ──
function applyTheme() {
  const T = THEMES[store.settings.theme];
  const r = document.documentElement.style;
  r.setProperty('--bg', T.bg); r.setProperty('--bg2', T.bg2);
  r.setProperty('--accent', T.accent); r.setProperty('--accent2', T.accent2); r.setProperty('--accent3', T.accent3);
  r.setProperty('--cardA', T.cardA); r.setProperty('--cardB', T.cardB);
  document.body.dataset.theme = store.settings.theme;
}

// ── sahne ──
let scene = null;
let mode = 'orbit';
let session = null, quiz = null;

let ringItems = [];
function ringForMode() {
  if (mode === 'study' && session) return session.queue.map(entryOf);
  if (mode === 'quiz' && quiz) return quiz.qs.map(q => entryOf(q.id));
  return deckIds().map(entryOf);
}
// tüm dersler seçiliyken yörünge ekranında kartlar gezegen olarak dizilir
function ringLayout() {
  return (mode === 'orbit' && store.unit === -1) ? 'planet' : 'deck';
}
function rebuildRing() {
  ringItems = ringForMode();
  scene.setCards(ringItems, it => it.box, { layout: ringLayout() });
  if (mode === 'orbit') { scene.focus(null); renderOrbitDock(); }
}

// ── modlar ──
function setMode(m) {
  hideWordTooltip();
  if (m !== 'read') stopListening();
  mode = m;
  $$('#modes button').forEach(b => b.classList.toggle('active', b.dataset.mode === m));
  $('#studyDock').hidden = m !== 'study';
  $('#quizDock').hidden = m !== 'quiz';
  $('#statsView').hidden = m !== 'stats';
  $('#readView').hidden = m !== 'read';
  $('#lessonView').hidden = m !== 'lesson';
  $('#dock').hidden = m === 'stats' || m === 'read' || m === 'lesson';
  document.body.dataset.mode = m;
  if (m === 'study') startSession();
  else if (m === 'quiz') startQuiz();
  else { session = null; quiz = null; rebuildRing(); }
  if (m === 'stats') renderStats();
  if (m === 'read') renderRead();
  if (m === 'lesson') renderLesson();
  else if (lessonJob) { lessonJob.abort.abort(); lessonJob = null; }
  scene?.reframe();          // alt panel değişince kartı yeniden kadraja al
  syncCardTools();
  sfx.tick();
}

// ── yörünge modu ──
function renderOrbitDock() {
  const info = $('#orbitInfo');
  if (!info) return;
  const i = scene?.focusIndex;
  const planet = ringLayout() === 'planet';
  if (i == null) {
    const ids = store.unit === -1 ? ALL_IDS : UNITS[store.unit].map((_, k) => uid(store.unit, k));
    const due = ids.filter(isDue).length;
    const learned = ids.filter(id => boxOf(id) >= 3).length;
    const title = store.unit === -1 ? 'Tüm dersler' : `Ünite ${store.unit + 1}`;
    info.innerHTML = `
      <div class="od-unit">${title} <span>· ${ids.length} kelime</span></div>
      <div class="od-meta"><b style="color:var(--accent2-ink, var(--accent2))">${due}</b> bugün tekrar · <b style="color:var(--ok-ink, var(--ok))">${learned}</b> öğrenildi</div>
      <div class="od-hint">${planet ? 'Gezegen dönüyor · bir karta dokun' : 'Desteden kart çek'} · <kbd>←</kbd><kbd>→</kbd> gezin · <kbd>Esc</kbd> bırak</div>`;
    $('#flipBtn').disabled = true;
  } else {
    const it = ringItems[i];
    if (!it) return;
    const [w, pos, tr, def, ex] = it.entry;
    const b = it.box;
    prefetchWord(w);             // ses hazır olsun: dokununca hemen okunsun
    info.innerHTML = `
      <div class="od-word">${w} <span class="pos">${POS_TR[pos]}</span>
        <span class="boxchip" style="--bc:${BOX_COLORS[Math.max(0, b - 1)]}">Kutu ${b || '–'}</span>
        ${planet ? `<span class="od-uni">Ünite ${it.u + 1}</span>` : ''}</div>
      <div class="od-tr">${tr}</div>
      <div class="od-def">${def}</div>
      <div class="od-ex">“${ex}”</div>`;
    $('#flipBtn').disabled = false;
  }
}

// ── çalışma (Leitner) ──
function startSession() {
  const ids = scopeIds();
  const due = ids.filter(id => P(id) && P(id).due <= todayStr());
  const fresh = ids.filter(id => !P(id));
  let queue, practice = false;
  if (due.length + fresh.length > 0) queue = shuffle([...due, ...fresh]).slice(0, 20);
  else { queue = shuffle(ids).slice(0, 10); practice = true; }
  if (!queue.length) queue = ids.slice(0, 10);
  session = { queue, idx: 0, ok: 0, practice, active: true };
  rebuildRing();
  scene.focus(0);
  renderStudyDock();
}
function renderStudyDock() {
  if (!session) return;
  const n = session.queue.length;
  $('#studyCount').textContent = `${Math.min(session.idx + 1, n)} / ${n}`;
  $('#studyBar').style.width = `${(session.idx / n) * 100}%`;
  const id = session.queue[session.idx];
  const b = boxOf(id);
  $('#studyBox').innerHTML = id ? `Kutu: <b style="color:${BOX_COLORS[Math.max(0, b - 1)]}">${b || 'yeni'}</b>` : '';
  $('#gradeRow').hidden = !scene.flipped;
  $('#studyFlipBtn').hidden = scene.flipped;
  $('#studyHint').textContent = 'Kartı çevir, anlamı hatırlamaya çalış';
  $('#studyHint').hidden = scene.flipped;
}
function grade(ok) {
  if (!session || !scene.flipped || !session.active) return;
  const id = session.queue[session.idx];
  const p = P(id) || { box: 0, due: todayStr(), reps: 0, ok: 0, last: null };
  p.box = ok ? Math.min(5, (p.box || 0) + 1) : 1;
  p.due = addDays(todayStr(), INTERVALS[p.box - 1]);
  p.reps++; if (ok) p.ok++;
  p.last = todayStr();
  store.progress[id] = p;
  store.days[todayStr()] = (store.days[todayStr()] || 0) + 1;
  save();
  if (ok) { session.ok++; sfx.ok(); scene.burst(session.idx, SEM.ok); }
  else { sfx.bad(); scene.shake(session.idx); }
  scene.flyOut(session.idx);
  session.idx++;
  updateStreakChip();
  if (session.idx >= session.queue.length) {
    session.active = false;
    setTimeout(showSummary, 650);
  } else {
    setTimeout(() => { scene.focus(session.idx); renderStudyDock(); }, 380);
  }
  renderStudyDock();
}
function showSummary() {
  const n = session.queue.length, ok = session.ok;
  const pct = Math.round((ok / n) * 100);
  $('#sumTitle').textContent = pct >= 80 ? 'Harika oturum!' : pct >= 50 ? 'İyi gidiyor!' : 'Tekrar zamanı!';
  $('#sumBody').innerHTML = `
    <div class="sum-ring" style="--p:${pct};--rc:${pct >= 50 ? 'var(--ok)' : 'var(--accent2)'}"><span>${pct}%</span></div>
    <div class="sum-grid">
      <div><b style="color:var(--ok-ink, var(--ok))">${ok}</b><span>biliyorum</span></div>
      <div><b style="color:var(--bad-ink, var(--bad))">${n - ok}</b><span>tekrar</span></div>
      <div><b style="color:var(--accent-ink, var(--accent))">${n}</b><span>kart</span></div>
    </div>
    <p class="sum-note">Bildiğin kartlar bir üst kutuya taşındı; tekrar kartları yarın yeniden karşına çıkacak.</p>`;
  $('#summaryOverlay').hidden = false;
  if (pct >= 50) sfx.win(); else sfx.lose();
}

// ── test ──
function startQuiz() {
  const ids = scopeIds();
  if (ids.length < 4) { toast('Test için en az 4 kelimelik kapsam seç'); setMode('orbit'); return; }
  const weak = ids.filter(id => boxOf(id) <= 2);
  const pool = weak.length >= 10 ? weak : ids;
  const picked = shuffle(pool).slice(0, 10);
  const all = scopeIds();
  const qs = picked.map(id => {
    const others = shuffle(all.filter(x => x !== id)).slice(0, 3);
    const opts = shuffle([id, ...others]);
    return { id, opts, answer: opts.indexOf(id), done: false };
  });
  quiz = { qs, idx: 0, score: 0, active: true };
  rebuildRing();
  scene.focus(0);
  renderQuiz();
}
function renderQuiz() {
  if (!quiz) return;
  const q = quiz.qs[quiz.idx];
  $('#quizCount').textContent = `${quiz.idx + 1} / ${quiz.qs.length}`;
  $('#quizBar').style.width = `${(quiz.idx / quiz.qs.length) * 100}%`;
  $('#quizScore').textContent = `${quiz.score} doğru`;
  const box = $('#quizOptions');
  box.innerHTML = '';
  q.opts.forEach((oid, k) => {
    const b = document.createElement('button');
    b.className = 'quiz-opt';
    b.innerHTML = `<span class="qk">${k + 1}</span>${UNITS[+oid.split(':')[0]][+oid.split(':')[1]][2]}`;
    b.onclick = () => answer(k);
    box.appendChild(b);
  });
  $('#quizHint').textContent = 'Karttaki kelimenin Türkçesini seç';
}
function answer(k) {
  if (!quiz || !quiz.active) return;
  const q = quiz.qs[quiz.idx];
  if (q.done) return;
  q.done = true;
  const btns = $$('#quizOptions .quiz-opt');
  btns.forEach(b => b.disabled = true);
  btns[q.answer].classList.add('right');
  const ok = k === q.answer;
  if (!ok) btns[k].classList.add('wrong');
  if (ok) { quiz.score++; sfx.ok(); scene.burst(quiz.idx, SEM.ok); }
  else { sfx.bad(); scene.shake(quiz.idx); }
  const id = q.id;
  const p = P(id) || { box: 0, due: todayStr(), reps: 0, ok: 0, last: null };
  p.reps++; if (ok) p.ok++;
  store.progress[id] = p;
  store.days[todayStr()] = (store.days[todayStr()] || 0) + 1;
  save(); updateStreakChip();
  $('#quizHint').textContent = ok ? 'Doğru!' : `Doğru cevap: ${UNITS[+id.split(':')[0]][+id.split(':')[1]][2]}`;
  $('#quizHint').className = ok ? 'hint ok' : 'hint bad';
  setTimeout(() => {
    $('#quizHint').className = 'hint';
    quiz.idx++;
    if (quiz.idx >= quiz.qs.length) { quiz.active = false; showQuizResult(); }
    else { scene.focus(quiz.idx); renderQuiz(); }
  }, 1100);
}
function showQuizResult() {
  const n = quiz.qs.length, s = quiz.score, pct = Math.round((s / n) * 100);
  $('#quizResultBody').innerHTML = `
    <div class="sum-ring" style="--p:${pct};--rc:${pct >= 60 ? 'var(--ok)' : 'var(--accent2)'}"><span>${s}/${n}</span></div>
    <h3>${pct >= 80 ? 'Kelime avcısı!' : pct >= 50 ? 'Sağlam temel!' : 'Biraz daha pratik!'}</h3>
    <p class="sum-note">Yanlış cevaplar çalışma oturumlarında yeniden karşına çıkacak.</p>`;
  $('#quizOverlay').hidden = false;
  if (pct >= 60) sfx.win(); else sfx.lose();
}

// ── istatistik ──
function renderStats() {
  const all = UNITS.flatMap((u, ui) => u.map((_, i) => uid(ui, i)));
  const learned = all.filter(id => boxOf(id) >= 3).length;
  const due = all.filter(id => P(id) && P(id).due <= todayStr()).length;
  const reps = all.reduce((a, id) => a + (P(id)?.reps || 0), 0);
  const oks = all.reduce((a, id) => a + (P(id)?.ok || 0), 0);
  const acc = reps ? Math.round((oks / reps) * 100) : 0;
  $('#stLearned').textContent = learned;
  $('#stDue').textContent = due;
  $('#stStreak').textContent = streak();
  $('#stAcc').textContent = acc + '%';
  $('#stTotal').textContent = `${reps} tekrar · ${all.length} kelime`;

  const boxes = [1, 2, 3, 4, 5].map(b => all.filter(id => boxOf(id) === b).length);
  drawBars($('#boxChart'), boxes.map((v, i) => ({ v, label: `K${i + 1}`, color: BOX_COLORS[i] })), 5);
  const days = [...Array(7)].map((_, i) => {
    const d = addDays(todayStr(), i - 6);
    return { v: store.days[d] || 0, label: ['Pz', 'Pt', 'Sa', 'Ça', 'Pe', 'Cu', 'Ct'][new Date(d + 'T12:00:00').getDay()], color: i === 6 ? 'var(--accent2)' : 'var(--accent)' };
  });
  drawBars($('#weekChart'), days, 7);

  const grid = $('#unitGrid');
  grid.innerHTML = '';
  UNITS.forEach((u, ui) => {
    const ids = u.map((_, i) => uid(ui, i));
    const l = ids.filter(id => boxOf(id) >= 3).length;
    const pct = Math.round((l / u.length) * 100);
    const cell = document.createElement('button');
    cell.className = 'unit-cell' + (ui === store.unit ? ' current' : '');
    cell.innerHTML = `<span class="uc-n">${ui + 1}</span><span class="uc-bar"><i style="width:${pct}%"></i></span><span class="uc-p">${pct}%</span>`;
    cell.title = `Ünite ${ui + 1} · ${l}/20 öğrenildi`;
    cell.onclick = () => { store.unit = ui; save(); setMode('orbit'); toast(`Ünite ${ui + 1} yüklendi`); };
    grid.appendChild(cell);
  });
}
function drawBars(canvas, data, maxSlots) {
  const dpr = Math.min(devicePixelRatio, 2);
  const W = canvas.clientWidth, H = canvas.clientHeight;
  canvas.width = W * dpr; canvas.height = H * dpr;
  const x = canvas.getContext('2d');
  x.scale(dpr, dpr);
  x.clearRect(0, 0, W, H);
  const max = Math.max(1, ...data.map(d => d.v));
  const bw = Math.min(56, (W - 20) / data.length - 14);
  const css = getComputedStyle(document.documentElement);
  data.forEach((d, i) => {
    const cx = 14 + i * ((W - 28) / data.length) + ((W - 28) / data.length) / 2;
    const h = Math.max(3, (d.v / max) * (H - 52));
    const col = d.color.startsWith('var') ? css.getPropertyValue(d.color.slice(4, -1)).trim() : d.color;
    const g = x.createLinearGradient(0, H - 30 - h, 0, H - 30);
    g.addColorStop(0, col); g.addColorStop(1, col + '44');
    x.fillStyle = g;
    x.beginPath();
    x.roundRect(cx - bw / 2, H - 30 - h, bw, h, 6);
    x.fill();
    x.fillStyle = css.getPropertyValue('--ink').trim() || '#eef2ff';
    x.font = '700 13px Manrope'; x.textAlign = 'center';
    x.fillText(d.v, cx, H - 36 - h);
    x.fillStyle = css.getPropertyValue('--muted').trim() || '#9aa7c7';
    x.font = '600 12px Manrope';
    x.fillText(d.label, cx, H - 10);
  });
}

// ── ünite çekmecesi ──
function renderUnits() {
  const grid = $('#unitsGrid');
  grid.innerHTML = '';

  // tüm dersler: 600 kelimenin tamamı tek destede
  const allLearned = ALL_IDS.filter(id => boxOf(id) >= 3).length;
  const allTile = document.createElement('div');
  allTile.className = 'unit-tile all' + (store.unit === -1 ? ' current' : '');
  allTile.innerHTML = `
    <button class="ut-main">
      <span class="ut-n">★</span>
      <span class="ut-info"><b>${allLearned}/600</b> öğrenildi · tüm dersler</span>
      <span class="ut-bar"><i style="width:${(allLearned / 600) * 100}%"></i></span>
    </button>
    <button class="ut-check ${store.unit === -1 ? 'on' : ''}" title="Tüm derslerin kelimelerini desteye koy">✓</button>`;
  allTile.querySelector('.ut-main').onclick = () => pickDeck(-1);
  allTile.querySelector('.ut-check').onclick = () => pickDeck(-1);
  grid.appendChild(allTile);

  UNITS.forEach((u, ui) => {
    const ids = u.map((_, i) => uid(ui, i));
    const due = ids.filter(isDue).length;
    const l = ids.filter(id => boxOf(id) >= 3).length;
    const tile = document.createElement('div');
    tile.className = 'unit-tile' + (ui === store.unit ? ' current' : '');
    tile.innerHTML = `
      <button class="ut-main">
        <span class="ut-n">${String(ui + 1).padStart(2, '0')}</span>
        <span class="ut-info"><b>${l}/20</b> öğrenildi · <i style="color:var(--accent2-ink, var(--accent2))">${due} tekrar</i></span>
        <span class="ut-bar"><i style="width:${(l / 20) * 100}%"></i></span>
      </button>
      <button class="ut-check ${store.unit === ui ? 'on' : ''}" title="Sadece bu dersin kelimelerini desteye koy">✓</button>`;
    tile.querySelector('.ut-main').onclick = () => pickDeck(ui);
    tile.querySelector('.ut-check').onclick = () => pickDeck(ui);
    grid.appendChild(tile);
  });
  renderScopeLabel();
}

// desteyi tek bir derse ya da tüm derslere çevirir
function pickDeck(ui) {
  store.unit = ui; save();
  renderUnits();
  closeDrawers();
  setMode('orbit');
  toast(ui === -1 ? 'Tüm dersler destede' : `Ünite ${ui + 1} destede`);
  sfx.focus();
}

function renderScopeLabel() {
  const el = $('#scopeLabel');
  if (!el) return;
  el.textContent = store.unit === -1 ? 'Tüm dersler' : `Ünite ${store.unit + 1}`;
}

// ── okuma ──
const escHtml = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function stem(s) {
  s = s.toLowerCase().replace(/'s$/, '');
  let stripped = true;
  if (s.endsWith('ies') && s.length > 4) s = s.slice(0, -3) + 'y';
  else if (s.endsWith('es') && s.length > 4) s = s.slice(0, -2);
  else if (s.endsWith('s') && !s.endsWith('ss') && s.length > 3) s = s.slice(0, -1);
  else if (s.endsWith('ing') && s.length > 5) s = s.slice(0, -3);
  else if (s.endsWith('ed') && s.length > 4) s = s.slice(0, -2);
  else stripped = false;
  if (!stripped && s.endsWith('e') && s.length > 4) s = s.slice(0, -1);
  if (s.length > 3 && /([^aeiou])\1$/.test(s)) s = s.slice(0, -1);
  if (s.endsWith('i') && s.length > 4) s = s.slice(0, -1) + 'y';
  if (s.endsWith('f')) s = s.slice(0, -1) + 'v';
  return s;
}
function renderRead() {
  hideWordTooltip();
  stopListening();
  const u = store.read.unit;
  const R = READINGS[u];
  $('#readUnitNo').textContent = `Ünite ${u + 1} / 30`;
  $('#readTitle').textContent = R.title;
  $('#readRunTitle').textContent = R.title;
  const map = new Map(), phrases = [];
  UNITS[u].forEach(([w, pos, tr], i) => { if (w.includes(' ')) phrases.push({ w, tr, pos, i }); else map.set(stem(w), { w, tr, pos, i }); });
  let hl = 0;
  // bir metin parçasını tıklanabilir kelimelere çevirir
  const decorate = text => {
    let t = escHtml(text);
    const saved = [];
    phrases.forEach((ph, pi) => {
      t = t.replace(new RegExp(ph.w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), m => {
        saved.push(m); return PH(pi, saved.length - 1);
      });
    });
    t = t.replace(TOKRE, tok => {
      const hit = map.get(stem(tok));
      if (hit) {
        hl++;
        return rwBtn(hit.w, tok, hit.tr, hit.pos);
      }
      return wdSpan(tok);            // hedef olmayan kelime de tıklanabilir
    });
    t = t.replace(PHRE, (_, pi, si) => {
      hl++;
      return rwBtn(phrases[+pi].w, escHtml(saved[+si]), phrases[+pi].tr, phrases[+pi].pos);
    });
    return t;
  };
  // cümle aralıkları: dinlerken vurgu paragraf değil cümle cümle yürüsün
  readSents = R.paras.map(p => sentenceRanges(p));
  const html = R.paras.map((p, pi) => {
    const rs = readSents[pi];
    if (!rs.length) return '<p>' + decorate(p) + '</p>';
    let out = '', at = 0;
    rs.forEach(([a, b], si) => {
      if (a > at) out += escHtml(p.slice(at, a));          // cümleler arası boşluk
      out += '<span class="sent" data-p="' + pi + '" data-s="' + si + '">' + decorate(p.slice(a, b)) + '</span>';
      at = b;
    });
    if (at < p.length) out += escHtml(p.slice(at));
    return '<p>' + out + '</p>';
  }).join('');
  const body = $('#readBody');
  body.innerHTML = html;
  body.style.fontSize = store.read.font + 'px';
  $('#fontVal').textContent = store.read.font;
  $('#readHl').checked = store.read.hl;
  $('#readView').classList.toggle('hl-off', !store.read.hl);
  const wc = R.paras.join(' ').split(/\s+/).length;
  $('#readStats').textContent = R.paras.length + ' paragraf · ~' + wc + ' kelime · ' + hl + ' vurgulu hedef kelime';
  body.querySelectorAll('.rw').forEach(b => {
    b.addEventListener('pointerenter', e => { if (e.pointerType !== 'touch' && store.read.hl) showWordTooltip(b); });
    b.addEventListener('pointerleave', () => scheduleWordTooltipHide());
    b.addEventListener('focus', () => showWordTooltip(b));
    b.addEventListener('blur', () => scheduleWordTooltipHide(0));
  });
  // tek dinleyici: hedef kelime de olsa sıradan kelime de olsa aynı davranış
  // tıkla → anlamı göster + telaffuzu oku
  body.onclick = e => {
    const el = e.target.closest('.rw, .wd');
    if (!el || !el.dataset.w) return;
    if (wordTipPinned === el) { hideWordTooltip(); return; }
    showWordTooltip(el, true);
    sfx.tick();
  };
  $('#readView').scrollTop = 0;
}

// ── ders: okuma metninden üretilen tam çalışma kâğıdı ──
// Ders altı parça hâlinde istenir; her parça hazır oldukça sayfa dolar.
// Üretilen metin sunucuda önbelleklenir, aynı ünite ikinci kez anında açılır.
const LESSON_PROD = 'https://tts.diltura.com/lesson';
const LESSON_DEV = 'http://127.0.0.1:8787/lesson';
const lessonApi = () => /^(127\.0\.0\.1|localhost)$/.test(location.hostname) ? LESSON_DEV : LESSON_PROD;
const LESSON_PARTS = 6;
const lessonCache = new Map();     // ünite → tam markdown
let lessonJob = null;              // süren üretim (iptal için)
let lessonAnimated = '';           // en son animasyonla giren bölüm

// dersi çizer; yeni gelen bölüm aşağıdan yukarı süzülür
function lessonPaint(mdText, animate) {
  const body = $('#lessonBody');
  body.innerHTML = mdToHtml(mdText);
  const last = body.lastElementChild;
  if (animate && last && last.classList.contains('ls-sec') && last.dataset.n !== lessonAnimated) {
    lessonAnimated = last.dataset.n || '';
    last.classList.add('new');
    setTimeout(() => last.classList.remove('new'), 700);
  }
  lessonNav();
}

// kayan bölüm şeridi: hazır bölümlere atlar
function lessonNav() {
  const nav = $('#lessonNav');
  const secs = [...$('#lessonBody').querySelectorAll('.ls-sec')];
  const nums = secs.map(s => s.dataset.n).filter(Boolean);
  if (nums.length < 2) { nav.hidden = true; return; }
  if (nav.dataset.count === String(nums.length)) return;
  nav.dataset.count = String(nums.length);
  nav.innerHTML = nums.map(n => `<a href="#" data-n="${n}" aria-label="${n}. bölüm">${n}</a>`).join('');
  nav.hidden = false;
  nav.querySelectorAll('a').forEach(a => {
    a.onclick = e => {
      e.preventDefault();
      const t = document.querySelector(`.ls-sec[data-n="${a.dataset.n}"]`);
      if (t) t.scrollIntoView({ block: 'start', behavior: 'smooth' });
      sfx.tick();
    };
  });
}

function lessonProgress(pct) {
  const box = $('#lessonProg');
  if (!box) return;
  box.hidden = false;
  box.firstElementChild.style.width = pct + '%';
}

function mdInline(s) {
  let t = escHtml(s);
  t = t.replace(/`([^`]+)`/g, '<code>$1</code>');
  t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  t = t.replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  t = t.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  return t;
}

// küçük markdown → HTML: her bölüm renkli bir karta dönüşür (başlık, tablo, liste, alıntı)
// aynı numaralı bölüm başlığı ikinci kez gelirse atlanır (parçalar birleşirken)
// son kart kapatılmaz: sonraki parçanın devamı aynı kartın içine düşer
function mdToHtml(md) {
  const lines = String(md || '').replace(/\r/g, '').split('\n');
  const out = [], seen = new Set();
  let openSec = false, openSub = false;
  const closeSub = () => { if (openSub) { out.push('</div>'); openSub = false; } };
  const isRow = l => l.includes('|');
  const isSep = l => /^\|?[\s:|-]+\|?$/.test(l) && l.includes('-');
  const cells = r => r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
  let i = 0;
  while (i < lines.length) {
    const t = lines[i].trim();
    if (!t) { i++; continue; }
    let m = /^(#{2,4})\s+(.*)$/.exec(t);
    if (m) {
      const level = m[1].length;
      let text = m[2];
      if (level === 2) {
        const num = /^(\d+)\.\s*/.exec(text);
        if (num) {
          if (seen.has(num[1])) { i++; continue; }
          seen.add(num[1]);
          text = text.slice(num[0].length);
        }
        closeSub();
        if (openSec) out.push('</section>');
        out.push(`<section class="ls-sec"${num ? ` data-n="${num[1]}"` : ''}>`);
        openSec = true;
        out.push(`<h2>${num ? `<span class="sec-n">${num[1]}</span>` : ''}${mdInline(text)}</h2>`);
      } else {
        closeSub();
        const key = level === 3 && /^cevap anahtar/i.test(text);
        if (level === 3 && /^paragraf\s+\d+/i.test(text)) { out.push('<div class="ls-sub">'); openSub = true; }
        out.push(`<h${level}${key ? ' class="key"' : ''}>${mdInline(text)}</h${level}>`);
      }
      i++; continue;
    }
    if (/^---+$/.test(t)) { out.push('<hr>'); i++; continue; }
    if (/^>/.test(t)) {
      const buf = [];
      while (i < lines.length && /^>/.test(lines[i].trim())) { buf.push(lines[i].trim().replace(/^>\s?/, '')); i++; }
      out.push(`<blockquote>${mdInline(buf.join(' '))}</blockquote>`);
      continue;
    }
    if (isRow(t) && i + 1 < lines.length && isSep(lines[i + 1].trim())) {
      const head = cells(t);
      i += 2;
      const rows = [];
      while (i < lines.length && isRow(lines[i].trim()) && lines[i].trim()) { rows.push(cells(lines[i].trim())); i++; }
      out.push('<div class="lesson-table"><table><thead><tr>' + head.map(h => `<th>${mdInline(h)}</th>`).join('') +
        '</tr></thead><tbody>' + rows.map(r => '<tr>' + r.map(c => `<td>${mdInline(c)}</td>`).join('') + '</tr>').join('') +
        '</tbody></table></div>');
      continue;
    }
    if (/^[-*]\s+/.test(t)) {
      const items = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) { items.push(lines[i].trim().replace(/^[-*]\s+/, '')); i++; }
      out.push('<ul>' + items.map(x => `<li>${mdInline(x)}</li>`).join('') + '</ul>');
      continue;
    }
    if (/^\d+[.)]\s+/.test(t)) {
      const startNo = parseInt(t, 10) || 1;          // liste bölünse de numara kaldığı yerden sürsün
      const items = [];
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) { items.push(lines[i].trim().replace(/^\d+[.)]\s+/, '')); i++; }
      out.push(`<ol${startNo > 1 ? ` start="${startNo}"` : ''}>` + items.map(x => `<li>${mdInline(x)}</li>`).join('') + '</ol>');
      continue;
    }
    const buf = [lines[i].trim()];
    i++;
    while (i < lines.length) {
      const s = lines[i].trim();
      if (!s || /^(#{2,4}\s|[-*]\s|\d+[.)]\s|>)/.test(s)) break;
      if (s.includes('|') && i + 1 < lines.length && isSep(lines[i + 1].trim())) break;
      buf.push(s); i++;
    }
    out.push(`<p>${mdInline(buf.join(' '))}</p>`);
  }
  return out.join('\n');
}

async function lessonPart(unit, part, force, job, onProgress) {
  const R = READINGS[unit];
  const res = await fetch(lessonApi(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ unit, title: R.title, paras: R.paras, part, force: !!force }),
    signal: job.abort.signal
  });
  if (!res.ok) {
    let msg = 'Ders üretilemedi';
    try { const j = await res.json(); if (j && j.error) msg = j.error; } catch (e) { /* gövde JSON değil */ }
    throw new Error(msg);
  }
  if (!res.body) return res.text();
  const reader = res.body.getReader(), dec = new TextDecoder();
  let out = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    out += dec.decode(value, { stream: true });
    if (lessonJob !== job) { try { reader.cancel(); } catch (e) { /* zaten kapandı */ } break; }
    if (onProgress) onProgress(out);
  }
  return out + dec.decode();
}

async function renderLesson({ force = false } = {}) {
  const u = store.read.unit;
  const R = READINGS[u];
  const body = $('#lessonBody'), status = $('#lessonStatus'), meta = $('#lessonMeta');
  $('#lessonUnitNo').textContent = `Ünite ${u + 1} / 30`;
  $('#lessonTitle').textContent = R.title;
  $('#lessonRunTitle').textContent = R.title;

  if (lessonJob) { lessonJob.abort.abort(); lessonJob = null; }
  const job = { abort: new AbortController() };
  lessonJob = job;
  lessonAnimated = '';
  $('#lessonView').scrollTop = 0;
  $('#lessonView').classList.remove('busy');

  if (!force && lessonCache.has(u)) {
    const md = lessonCache.get(u);
    lessonPaint(md, false);
    meta.textContent = `12 bölümlük ders · ${md.length.toLocaleString('tr-TR')} karakter`;
    status.textContent = 'Hazır';
    $('#lessonProg').hidden = true;
    lessonJob = null;
    return;
  }

  body.innerHTML = '<p class="lesson-wait"><span class="lw-dot"></span><span class="lw-dot"></span><span class="lw-dot"></span> Ders hazırlanıyor… İlk bölüm birkaç saniye içinde görünür.</p>';
  meta.textContent = 'Okuma metninden üretiliyor';
  status.textContent = `0/${LESSON_PARTS}`;
  $('#lessonView').classList.add('busy');
  lessonProgress(2);

  let md = '', lastPaint = 0;
  try {
    for (let part = 1; part <= LESSON_PARTS; part++) {
      status.textContent = `${part}/${LESSON_PARTS} · yazılıyor…`;
      lessonProgress(Math.round(((part - 1) / LESSON_PARTS) * 100) + 2);
      let partial = '';
      const chunk = await lessonPart(u, part, force, job, t => {
        partial = t;
        const now = Date.now();
        if (now - lastPaint < 700) return;
        lastPaint = now;
        lessonPaint(md + (partial ? '\n\n' + partial : ''), false);
      });
      if (lessonJob !== job) return;
      md = md ? md + '\n\n' + chunk.trim() : chunk.trim();
      lessonPaint(md, true);
      lessonProgress(Math.round((part / LESSON_PARTS) * 100));
    }
    lessonCache.set(u, md);
    meta.textContent = `12 bölümlük ders · ${md.length.toLocaleString('tr-TR')} karakter`;
    status.textContent = 'Hazır';
    $('#lessonView').classList.remove('busy');
    setTimeout(() => { if (lessonJob === null) $('#lessonProg').hidden = true; }, 600);
    lessonJob = null;
  } catch (e) {
    if (e.name === 'AbortError' || lessonJob !== job) return;
    status.textContent = 'Hata';
    $('#lessonView').classList.remove('busy');
    $('#lessonProg').hidden = true;
    const done = md ? '<p class="lesson-err-hint">Hazır olan bölümler yukarıda; kalan bölümler için yeniden dene.</p>' : '';
    body.innerHTML = `<div class="lesson-err"><p><b>Ders üretilemedi:</b> ${escHtml(e.message || 'bilinmeyen hata')}</p>${done}<button id="lessonRetry" class="book-btn">Yeniden dene</button></div>`;
    const btn = $('#lessonRetry');
    if (btn) btn.onclick = () => renderLesson({ force });
    lessonJob = null;
  }
}

const PH = (pi, si) => String.fromCharCode(1) + pi + ':' + si + String.fromCharCode(1);
// metni cümlelere böler: [baş, bitiş) karakter aralıkları (sondaki boşluk hariç)
// TTS'e giden metin değişmez; aralıklar sesin zamanlamasını cümleye eşlemek için kullanılır.
function sentenceRanges(text) {
  const out = [];
  const re = /[.!?]+["'”’)\]]*\s+/g;
  let start = 0, m;
  while ((m = re.exec(text))) {
    const stop = m.index + m[0].length;
    let end = stop;
    while (end > start && /\s/.test(text[end - 1])) end--;
    if (end > start) out.push([start, end]);
    start = stop;
  }
  let end = text.length;
  while (end > start && /\s/.test(text[end - 1])) end--;
  if (end > start) out.push([start, end]);
  return out;
}
const PHRE = new RegExp(String.fromCharCode(1) + '(\\d+):(\\d+)' + String.fromCharCode(1), 'g');
const TOKRE = /[A-Za-z][A-Za-z']*/g;
const rwBtn = (w, txt, tr, pos) => '<button type="button" class="rw" data-w="' + escHtml(w) + '" data-meaning="' + escHtml(tr) + '"' + (pos ? ' data-pos="' + escHtml(pos) + '"' : '') + ' aria-describedby="wordTooltip">' + txt + '</button>';
const wdSpan = (txt) => '<span class="wd" data-w="' + escHtml(txt) + '">' + txt + '</span>';

// metindeki herhangi bir kelimenin anlamını bulmak için 600 hedef kelimelik sözlük
const DICT = new Map();
UNITS.forEach((u, ui) => u.forEach(w => {
  const rec = { w: w[0], pos: w[1], tr: w[2], unit: ui };
  const exact = w[0].toLowerCase();
  if (!DICT.has(exact)) DICT.set(exact, rec);
  const s = '=' + stem(w[0]);
  if (!DICT.has(s)) DICT.set(s, rec);
}));
function lookup(word) {
  const k = String(word || '').toLowerCase().replace(/['\u2019]s$/, '');
  if (!k) return null;
  return DICT.get(k) || DICT.get('=' + stem(k)) || null;
}

let wordTipTimer = 0, wordTipTrigger = null, wordTipPinned = null;
function hideWordTooltip() {
  clearTimeout(wordTipTimer);
  wordTipTrigger = null;
  wordTipPinned = null;
  $('#wordTooltip').hidden = true;
}
function scheduleWordTooltipHide(delay = 220) {
  clearTimeout(wordTipTimer);
  if (wordTipPinned || wordTipTrigger === document.activeElement) return;
  wordTipTimer = setTimeout(hideWordTooltip, delay);
}
function placeWordTooltip(b) {
  const tip = $('#wordTooltip');
  const r = b.getBoundingClientRect(), t = tip.getBoundingClientRect();
  const edge = 8, gap = 8, vw = innerWidth, vh = innerHeight;
  const safeTop = $('.book-bar').getBoundingClientRect().bottom + edge;
  const left = Math.max(edge, Math.min(r.left + r.width / 2 - t.width / 2, vw - t.width - edge));
  const above = r.top - gap - t.height, below = r.bottom + gap;
  let top, side;
  if (above >= safeTop) { top = above; side = 'top'; }
  else if (below + t.height <= vh - edge) { top = below; side = 'bottom'; }
  else {
    side = r.top - safeTop >= vh - edge - r.bottom ? 'top' : 'bottom';
    top = side === 'top' ? above : below;
    top = Math.max(safeTop, Math.min(top, vh - t.height - edge));
  }
  tip.style.left = Math.round(left) + 'px';
  tip.style.top = Math.round(top) + 'px';
  tip.style.setProperty('--arrow-x', Math.round(Math.max(12, Math.min(r.left + r.width / 2 - left, t.width - 12))) + 'px');
  tip.dataset.side = side;
}
function showWordTooltip(el, pin = false) {
  if (mode !== 'read' || !el?.dataset?.w) return;
  clearTimeout(wordTipTimer);
  wordTipTrigger = el;
  wordTipPinned = pin ? el : null;
  const word = el.dataset.w;
  const rec = el.dataset.meaning
    ? { tr: el.dataset.meaning, pos: el.dataset.pos || '' }
    : (lookup(word) || cachedMeaning(word));
  paintWordTooltip(el, word, rec);
  if (!rec) autoDefine(el, word);
}

// tooltip gövdesini çizer; rec yoksa sırasıyla "aranıyor" / "bulunamadı" yazar
function paintWordTooltip(el, word, rec, done = !!rec) {
  const tip = $('#wordTooltip');
  const posTxt = rec?.pos ? POS_TR[rec.pos] || rec.pos : '';
  const text = rec?.tr || (done ? 'anlam bulunamadı' : 'anlam aranıyor…');
  tip.innerHTML =
    `<span class="tip-w">${escHtml(word)}</span>` +
    (posTxt ? `<span class="tip-pos">${escHtml(posTxt)}</span>` : '') +
    `<button type="button" class="tip-speak" aria-label="${escHtml(word)} kelimesini oku">${SPEAK_ICON}</button>` +
    `<span class="tip-t${rec?.tr ? '' : ' tip-none'}${done ? '' : ' tip-load'}">${escHtml(text)}</span>`;
  tip.querySelector('.tip-speak').onclick = e => { e.stopPropagation(); unlock(); trySpeak(word); };
  tip.style.left = '0px'; tip.style.top = '0px';
  tip.hidden = false;
  tip.style.visibility = 'hidden';
  placeWordTooltip(el);
  tip.style.visibility = 'visible';
}

// sözlükte olmayan kelime için sunucudan anlam ister
async function autoDefine(el, word) {
  const trigger = el;
  const rec = await fetchMeaning(word, sentenceAround(el));
  // kullanıcı başka kelimeye geçtiyse eski isteğin sonucunu yazma
  if (wordTipTrigger !== trigger || $('#wordTooltip').hidden) return;
  paintWordTooltip(trigger, word, rec, true);
}

// kelimenin içinde geçtiği cümleyi bulur (anlam bağlamı için)
function sentenceAround(el) {
  const p = el.closest('p');
  if (!p) return '';
  const full = p.textContent || '';
  let idx = 0;
  try {
    const r = document.createRange();
    r.selectNodeContents(p);
    r.setEndBefore(el);
    idx = r.toString().length;
  } catch (e) { idx = full.indexOf(el.dataset.w || ''); }
  if (idx < 0) return '';
  let start = 0, end = full.length;
  for (let i = Math.min(idx, full.length - 1); i >= 0; i--) if (/[.!?]/.test(full[i])) { start = i + 1; break; }
  for (let i = idx; i < full.length; i++) if (/[.!?]/.test(full[i])) { end = i + 1; break; }
  const s = full.slice(start, end).replace(/\s+/g, ' ').trim();
  return s.length > 300 ? s.slice(0, 300) : s;
}

// ── kelime çekmecesi ──
function renderWords(filter = '', onlyUnit = null) {
  const list = $('#wordList');
  list.innerHTML = '';
  const f = filter.trim().toLowerCase();
  const rows = [];
  UNITS.forEach((u, ui) => u.forEach((w, i) => {
    if (f && !w[0].toLowerCase().includes(f) && !w[2].toLowerCase().includes(f)) return;
    if (!f && onlyUnit != null && ui !== onlyUnit) return;
    if (!f && onlyUnit == null && store.unit !== -1 && ui !== store.unit) return;
    rows.push({ ui, i, w });
  }));
  rows.slice(0, 200).forEach(({ ui, i, w }) => {
    const b = boxOf(uid(ui, i));
    const el = document.createElement('div');
    el.className = 'word-row';
    el.tabIndex = 0;
    el.setAttribute('role', 'button');
    el.innerHTML = `<span class="wr-w">${w[0]}</span><span class="wr-tr">${w[2]}</span>
      <span class="wr-u">Ü${ui + 1}</span><span class="wr-b" style="--bc:${BOX_COLORS[Math.max(0, b - 1)]}">${b || '·'}</span>
      <button class="wr-speak" aria-label="${w[0]} kelimesini oku">${SPEAK_ICON}</button>`;
    const openRow = () => {
      closeDrawers();
      if (store.unit !== -1 && store.unit !== ui) { store.unit = ui; save(); renderUnits(); }
      setMode('orbit');
      setTimeout(() => {
        const k = deckIds().indexOf(uid(ui, i));
        if (k >= 0) scene.focus(k);
        renderOrbitDock(); syncCardTools(); sfx.focus();
      }, 60);
    };
    el.onclick = openRow;
    el.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); openRow(); } };
    el.querySelector('.wr-speak').onclick = e => { e.stopPropagation(); unlock(); trySpeak(w[0]); };
    list.appendChild(el);
  });
  if (!rows.length) list.innerHTML = '<div class="wl-empty">Eşleşen kelime yok</div>';
}

// ── kontroller ──
function bindControls() {
  const s = store.settings;
  const map = [];
  // yörünge sahnesi sadeleşti: kamera/parçacık/sis ayarları kaldırıldı
  for (const [id, key, parse, fmt] of map) {
    const el = $('#' + id), lab = $('#' + id + 'Val');
    if (!el) continue;
    el.value = s[key]; if (lab) lab.textContent = fmt(s[key]);
    el.oninput = () => {
      const v = parse(el.value);
      store.settings[key] = v; if (lab) lab.textContent = fmt(v);
      scene.setSettings({ [key]: v }); save();
    };
  }
  $('#ctlTheme').value = s.theme;
  $('#ctlTheme').onchange = e => { store.settings.theme = e.target.value; applyTheme(); scene.setSettings({ theme: e.target.value }); save(); sfx.tick(); };
  $('#ctlQuality').value = s.quality;
  $('#ctlQuality').onchange = e => { store.settings.quality = e.target.value; scene.setSettings({ quality: e.target.value }); save(); };
  // telaffuz (Gemini)
  const ttsVoiceEl = $('#ctlTtsVoice'), ttsAutoEl = $('#ctlTtsAuto');
  ttsVoiceEl.innerHTML = VOICES.map(([n, d]) => `<option value="${n}">${n} · ${d}</option>`).join('');
  ttsVoiceEl.value = getVoice(); ttsAutoEl.checked = getAuto();
  ttsVoiceEl.onchange = () => { setVoice(ttsVoiceEl.value); sfx.tick(); };
  ttsAutoEl.onchange = () => { setAuto(ttsAutoEl.checked); sfx.tick(); };
  $('#ctlTtsTest').onclick = () => {
    unlock();
    const word = scene?.focusIndex != null ? ringForMode()[scene.focusIndex]?.entry[0] : 'orbit';
    trySpeak(word);
  };
  $('#ctlExport').onclick = () => {
    const blob = new Blob([JSON.stringify({ progress: store.progress, days: store.days, exported: todayStr() }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `kelime-yorungesi-ilerleme-${todayStr()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast('İlerleme JSON olarak indirildi');
  };
  $('#ctlWipe').onclick = () => {
    if (!confirm('Tüm kelime ilerlemesi silinsin mi? Bu geri alınamaz.')) return;
    store.progress = {}; store.days = {}; save();
    rebuildRing(); updateStreakChip(); toast('İlerleme sıfırlandı');
  };
}

function syncControls() {
  const s = store.settings;
  $('#ctlTheme').value = s.theme;
  $('#ctlQuality').value = s.quality;
}

// ── yardımcı UI ──
let toastT = 0;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove('show'), 2400);
}

// ── telaffuz (Gemini TTS) ──
const SPEAK_ICON = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M3 9v6h4l5 5V4L7 9H3zm13.5 3a4.5 4.5 0 0 0-2.5-4v8a4.5 4.5 0 0 0 2.5-4z"/></svg>';
function ttsError(e) {
  if (e.code === 'limit') toast(e.message);
  else if (e.code === 'nokey') toast('Seslendirme sunucusuna ulaşılamadı — bağlantını kontrol edip yeniden dene');
  else toast('Telaffuz hatası: ' + e.message);
}
async function trySpeak(word, silent = false) {
  if (!word) return;
  try { await speakWord(word, { silent }); }
  catch (e) { ttsError(e); }
}

// ── kitap metni okuma (Okuma modu · Dinle) ──
let listening = false;
let heard = false;                         // ilk ses gerçekten başladı mı
let readSents = [];                        // paragraf → cümle karakter aralıkları (renderRead doldurur)
let curSent = { p: null, s: null };
function updateListenBtn() {
  const b = $('#readListen'); if (!b) return;
  b.setAttribute('aria-pressed', listening ? 'true' : 'false');
  b.title = listening ? 'Durdur (S)' : 'Metni dinle (S)';
  const label = b.querySelector('.book-listen-txt');
  if (label) label.textContent = listening ? (heard ? 'Durdur' : 'Hazırlanıyor…') : 'Dinle';
  document.body.classList.toggle('read-listening', listening && mode === 'read');
}
// okuma sayfası kendi kaydırma kabıdır: hedefi yumuşakça kadraja getirir
function scrollReadTo(el, pad = 150) {
  const view = $('#readView');
  if (!view || !el) return;
  const y = el.getBoundingClientRect().top - view.getBoundingClientRect().top;
  const max = Math.max(0, view.scrollHeight - view.clientHeight);
  const target = Math.max(0, Math.min(max, view.scrollTop + y - pad));
  if (Math.abs(target - view.scrollTop) < 20) return;
  view.scrollTo({ top: target, behavior: 'smooth' });
}
// dinlerken okunan cümleyi işaretler ve gerektiğinde sayfayı kaydırır
function highlightSentence(p, s) {
  const body = $('#readBody');
  if (!body) return;
  if (curSent.p === p && curSent.s === s) return;
  body.querySelectorAll('.sent.cur').forEach(el => el.classList.remove('cur'));
  curSent = { p, s };
  if (p == null) return;
  const el = body.querySelector('.sent[data-p="' + p + '"][data-s="' + s + '"]');
  if (!el) return;
  el.classList.add('cur');
  if (!listening) return;
  const view = $('#readView'), bar = $('.book-bar');
  if (!view) return;
  const top = bar ? bar.getBoundingClientRect().bottom : 0;
  const r = el.getBoundingClientRect(), v = view.getBoundingClientRect();
  if (r.top < top + 40 || r.bottom > v.bottom - 90) scrollReadTo(el);
}
function highlightParagraph(i) {
  const ps = $$('#readBody p');
  ps.forEach((p, k) => p.classList.toggle('speaking', k === i));
  document.body.classList.toggle('read-listening', listening && mode === 'read' && i != null);
  if (i == null) { highlightSentence(null, null); return; }
  // ses gelene kadar paragrafın ilk cümlesi işaretli kalsın
  highlightSentence(i, 0);
  const first = $('#readBody .sent[data-p="' + i + '"][data-s="0"]');
  if (first) scrollReadTo(first);
  else if (ps[i]) ps[i].scrollIntoView({ block: 'center', behavior: 'smooth' });
}
function stopListening() { listening = false; heard = false; updateListenBtn(); stopPassage(); highlightParagraph(null); }
async function toggleListen() {
  if (mode !== 'read') return;
  if (listening) { stopListening(); return; }
  const paras = READINGS[store.read.unit]?.paras || [];
  if (!paras.length) return;
  listening = true; heard = false; updateListenBtn();
  try {
    await speakPassage(paras, {
      ranges: readSents,
      onParagraph: i => {
        highlightParagraph(i);
        if (i != null) prefetchPassage(paras[i + 1]);   // sıradaki paragraf hazır olsun
      },
      onSentence: (p, s) => {
        if (p != null && !heard) { heard = true; updateListenBtn(); }
        highlightSentence(p, s);
      }
    });
  }
  catch (e) { ttsError(e); }
  finally { listening = false; heard = false; updateListenBtn(); highlightParagraph(null); }
}
function speakFocused(silent = false) {
  const i = scene?.focusIndex;
  if (i == null) return;
  const it = ringItems[i];
  if (it) trySpeak(it.entry[0], silent);
}
function updateStreakChip() {
  const n = streak();
  $('#streakChip').innerHTML = `<svg viewBox="0 0 24 24" width="14" height="14"><path fill="currentColor" d="M12 2c1 4-3 5-3 9a3 3 0 0 0 6 0c0-1-.5-2-.5-2s2.5 1.5 2.5 5a5 5 0 0 1-10 0C7 8 11 7 12 2z"/></svg>${n} gün`;
  $('#streakChip').classList.toggle('hot', n >= 3);
}
function closeDrawers() {
  hideWordTooltip();
  $('#unitsDrawer').classList.remove('open');
  $('#wordDrawer').classList.remove('open');
  $('#settingsDrawer').classList.remove('open');
  $('#scrim').classList.remove('show');
}

// kartın altındaki üç düğme: kart değiştir · oku · çevir
function syncCardTools() {
  const bar = $('#cardTools');
  if (!bar) return;
  const on = mode === 'orbit' && !!scene && scene.focusIndex != null;
  bar.classList.toggle('on', on);
  $('#cardNextBtn').disabled = !on;
  $('#cardSpeakBtn').disabled = !on;
  $('#cardFlipBtn').disabled = !on;
  if (on) $('#cardFlipBtn').querySelector('span').textContent = scene.flipped ? 'Ön yüz' : 'Çevir';
  if (on) prefetchFocused();     // ses hazır olsun: dokununca anında okunsun
}
function prefetchFocused() {
  const i = scene?.focusIndex;
  if (i == null) return;
  const it = ringItems[i];
  if (it) prefetchWord(it.entry[0]);
}
function setSound(on) {
  store.sound = on; save();
  setEnabled(on);
  $('#soundBtn').classList.toggle('off', !on);
  $('#soundBtn').setAttribute('aria-label', on ? 'Sesi kapat' : 'Sesi aç');
  $('#soundBtn').innerHTML = on
    ? '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M3 9v6h4l5 5V4L7 9H3zm13.5 3a4.5 4.5 0 0 0-2.5-4v8a4.5 4.5 0 0 0 2.5-4zM14 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6z"/></svg>'
    : '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M3 9v6h4l5 5V4L7 9H3zm18.6 3l2.1-2.1-1.4-1.4-2.1 2.1-2.1-2.1-1.4 1.4 2.1 2.1-2.1 2.1 1.4 1.4 2.1-2.1 2.1 2.1 1.4-1.4-2.1-2.1z"/></svg>';
}

// ── başlat ──
// WebGL yoksa sahnenin yerine geçen sessiz nesne: çağrılar çökmez, site çalışır.
function sceneStub() {
  const noop = () => {};
  return new Proxy({}, {
    get(t, k) {
      if (k === 'focusIndex') return null;
      if (k === 'flipped') return false;
      return noop;
    }
  });
}

// 3B sahne yoksa: boş siyah alan yerine yönlendiren brutalist panel
function showNoScenePanel() {
  const panel = document.createElement('div');
  panel.className = 'no-scene-panel';
  panel.innerHTML = `
    <p class="nsp-k">3B görünüm kapalı</p>
    <h2>Bu cihazda yörünge çizilemiyor</h2>
    <p>WebGL başlatılamadı. Kartlar yerine okuma ve ders görünümlerini kullanabilirsin; ilerlemen yine kaydedilir.</p>
    <div class="nsp-actions">
      <button type="button" data-go="read">Okumaya geç</button>
      <button type="button" data-go="lesson">Derslere geç</button>
    </div>`;
  panel.querySelectorAll('[data-go]').forEach(b => {
    b.onclick = () => {
      const t = document.querySelector(`#modes button[data-mode="${b.dataset.go}"]`);
      if (t) t.click();
    };
  });
  document.body.appendChild(panel);
}

// ── giriş animasyonu ──
// Sahne ayrı bir belgede (intro.html) çalışır; buradaki katman yalnızca çerçeveyi ve
// "GİR / Atla" düğmelerini taşır. Aynı oturumda yenilemede tekrar gösterilmez.
function initIntro() {
  const box = $('#intro');
  if (!box) return;
  const frame = $('#introFrame');
  const note = $('#introNote');
  let closed = false;
  let done = () => {};
  const finished = new Promise(r => { done = r; });

  let seen = false;
  try { seen = sessionStorage.getItem('ky.intro') === '1'; } catch (e) { /* depolama kapalı */ }
  if (seen) { box.hidden = true; frame.src = 'about:blank'; done(); return finished; }

  box.hidden = false;
  document.body.classList.add('intro-on');
  frame.src = frame.dataset.src || 'intro.html?intro=1';   // sahne yalnızca gösterilecekse yüklenir
  const t0 = Date.now();
  let ready = false;

  const close = (remember = true) => {
    if (closed) return;
    closed = true;
    box.hidden = true;
    document.body.classList.remove('intro-on');
    if (remember) { try { sessionStorage.setItem('ky.intro', '1'); } catch (e) { /* yok sayılır */ } }
    frame.src = 'about:blank';   // sahneyi durdur: GPU ve bellek boşalsın
    done();
  };

  $('#introEnter').onclick = () => { sfx.focus(); close(); };
  $('#introSkip').onclick = () => { sfx.tick(); close(); };
  addEventListener('message', e => {
    if (e.data && e.data.type === 'ky-intro-ready') {
      ready = true;
      note.textContent = 'hazır · yolculuk başlıyor';
      note.classList.add('ready');
      const fb = $('#introFallback');
      if (fb) fb.classList.add('done');   // kendi kendine dönen perde söner, sahne görünür
    }
  });

  // Sahne bu cihazda kurulamazsa (WebGL yok, sürücü reddetti, aşırı yavaş):
  // kullanıcıyı kara ekranda bırakmadan girişi kapat.
  frame.addEventListener('load', () => {
    try {
      frame.contentWindow.addEventListener('error', () => {
        if (closed || ready) return;
        note.textContent = 'sahne bu cihazda açılamadı · yörüngeye geçiliyor';
        setTimeout(() => close(true), 1800);
      });
    } catch (e) { /* çapraz kaynak */ }
  });

  // 18 s'de sahne hazır değilse kendiliğinden geç (aynı oturumda bir daha denenmez,
  // yeni oturumda tekrar dener)
  setTimeout(() => {
    if (closed || ready) return;
    note.textContent = 'sahne ağır açılıyor · yörüngeye geçiliyor';
    close(true);
  }, 18000);

  addEventListener('keydown', e => { if (!closed && (e.key === 'Escape' || e.key === 'Enter')) close(); });
  window.__introMs = () => Date.now() - t0;
  return finished;
}

async function boot() {
  applyTheme();
  setSound(store.sound);
  updateStreakChip();
  renderScopeLabel();
  try { await document.fonts.ready; } catch (e) { /* fontlar gelmese de devam */ }

  const introDone = initIntro();

  // Giriş sahnesi kapanmadan 3B kart sahnesini kurma: iki ağır sahne GPU'yu paylaşmasın.
  await introDone;

  // Sahne kurulamazsa (WebGL yok ya da sürücü reddetti) site yine açılsın:
  // okuma, ders, listeler ve istatistikler 3B sahne olmadan da kullanılabilir.
  try {
    scene = await createScene($('#scene'), store.settings);
  } catch (e) {
    scene = sceneStub();
    document.body.classList.add('no-scene');
    console.warn('3B sahne kurulamadı:', e && e.message);
    showNoScenePanel();
  }
  if (scene) scene.onPick(i => {
    unlock();
    if (mode === 'orbit') {
      if (scene.focusIndex === i) { scene.flip(); sfx.flip(); }
      else { scene.focus(i); sfx.focus(); }
      renderOrbitDock(); syncCardTools();
    } else if (mode === 'study') {
      if (scene.focusIndex === i && session?.active) { scene.flip(); sfx.flip(); renderStudyDock(); }
    }
  });
  scene.onFlip(f => {
    if (mode === 'study') renderStudyDock();
    syncCardTools();
    if (!f && getAuto() && mode !== 'quiz') speakFocused(true);
  });
  // boşluğa tıklayınca çekilen kart desteye geri döner
  scene.onEmpty(() => {
    if (mode === 'orbit' && scene.focusIndex != null) {
      scene.focus(null);
      renderOrbitDock(); syncCardTools();
      sfx.tick();
    }
  });
  scene.reframe();

  rebuildRing();
  bindControls();
  renderUnits();
  renderWords();
  syncCardTools();

  // modlar
  $$('#modes button').forEach(b => b.onclick = () => { unlock(); setMode(b.dataset.mode); });

  // çalışma
  $('#studyFlipBtn').onclick = () => { scene.flip(); sfx.flip(); renderStudyDock(); };
  $('#knowBtn').onclick = () => grade(true);
  $('#againBtn').onclick = () => grade(false);
  $('#endSessionBtn').onclick = () => { session = null; setMode('orbit'); };
  $('#sumAgain').onclick = () => { $('#summaryOverlay').hidden = true; startSession(); };
  $('#sumClose').onclick = () => { $('#summaryOverlay').hidden = true; setMode('orbit'); };

  // test
  $('#quizRetry').onclick = () => { $('#quizOverlay').hidden = true; startQuiz(); };
  $('#quizClose').onclick = () => { $('#quizOverlay').hidden = true; setMode('orbit'); };

  // çekmeceler
  $('#unitsBtn').onclick = () => { renderUnits(); $('#unitsDrawer').classList.add('open'); $('#scrim').classList.add('show'); sfx.tick(); };
  $('#wordsBtn').onclick = () => { renderWords($('#wordSearch').value); $('#wordDrawer').classList.add('open'); $('#scrim').classList.add('show'); sfx.tick(); };
  $('#gearBtn').onclick = () => { syncControls(); $('#settingsDrawer').classList.add('open'); $('#scrim').classList.add('show'); sfx.tick(); };
  $('#scrim').onclick = closeDrawers;
  $$('.drawer-close').forEach(b => b.onclick = closeDrawers);
  $('#scopeAll').onclick = () => pickDeck(-1);
  $('#wordSearch').oninput = e => renderWords(e.target.value);

  // kart düğmeleri
  $('#cardNextBtn').onclick = () => {
    unlock();
    if (mode !== 'orbit') return;
    scene.next(); sfx.focus(); renderOrbitDock(); syncCardTools();
  };
  $('#cardFlipBtn').onclick = () => {
    unlock();
    if (mode !== 'orbit' || scene.focusIndex == null) return;
    scene.flip(); sfx.flip(); syncCardTools();
  };

  // okuma
  $('#readExit').onclick = () => setMode('orbit');
  $('#readListen').onclick = () => { unlock(); toggleListen(); };
  const readStep = d => { store.read.unit = (store.read.unit + d + 30) % 30; save(); renderRead(); sfx.focus(); };
  $('#readPrev').onclick = () => readStep(-1);
  $('#readNext').onclick = () => readStep(1);
  const fontStep = d => {
    hideWordTooltip();
    store.read.font = Math.min(22, Math.max(14, store.read.font + d)); save();
    $('#readBody').style.fontSize = store.read.font + 'px';
    $('#fontVal').textContent = store.read.font; sfx.tick();
  };
  $('#fontMinus').onclick = () => fontStep(-1);
  $('#fontPlus').onclick = () => fontStep(1);
  $('#readHl').onchange = e => { hideWordTooltip(); store.read.hl = e.target.checked; save(); $('#readView').classList.toggle('hl-off', !store.read.hl); sfx.tick(); };
  $('#readWordsBtn').onclick = () => { hideWordTooltip(); renderWords('', store.read.unit); $('#wordDrawer').classList.add('open'); $('#scrim').classList.add('show'); sfx.tick(); };
  const wordTip = $('#wordTooltip');
  wordTip.addEventListener('pointerenter', () => clearTimeout(wordTipTimer));
  wordTip.addEventListener('pointerleave', () => scheduleWordTooltipHide());
  $('#readView').addEventListener('scroll', () => {
    if (wordTipPinned && wordTipPinned.isConnected) placeWordTooltip(wordTipPinned);
    else hideWordTooltip();
  }, { passive: true });
  document.addEventListener('pointerdown', e => {
    if (!e.target.closest('.rw, #wordTooltip')) hideWordTooltip();
  }, true);

  // ders
  $('#lessonExit').onclick = () => setMode('orbit');
  const lessonStep = d => { store.read.unit = (store.read.unit + d + 30) % 30; save(); renderLesson(); sfx.focus(); };
  $('#lessonPrev').onclick = () => lessonStep(-1);
  $('#lessonNext').onclick = () => lessonStep(1);

  // ses
  $('#soundBtn').onclick = () => { unlock(); setSound(!store.sound); if (store.sound) sfx.tick(); };
  document.addEventListener('pointerdown', () => unlock(), { once: true });

  // telaffuz
  $('#cardSpeakBtn').onclick = () => { unlock(); speakFocused(); };
  onTts(s => document.body.classList.toggle('tts-busy', s === 'busy'));

  // klavye
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !$('#wordTooltip').hidden) { hideWordTooltip(); e.preventDefault(); return; }
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
    if (e.code === 'Space') {
      e.preventDefault();
      if (mode === 'orbit' && scene.focusIndex != null) { scene.flip(); sfx.flip(); syncCardTools(); }
      else if (mode === 'study' && session?.active) { scene.flip(); sfx.flip(); renderStudyDock(); }
    }
    if (mode === 'orbit') {
      if (e.key === 'ArrowRight') { scene.next(); sfx.focus(); renderOrbitDock(); syncCardTools(); }
      if (e.key === 'ArrowLeft') { scene.prev(); sfx.focus(); renderOrbitDock(); syncCardTools(); }
    }
    if (mode === 'quiz' && ['1', '2', '3', '4'].includes(e.key)) answer(+e.key - 1);
    if (mode === 'read') {
      if (e.key === 'ArrowRight') { store.read.unit = (store.read.unit + 1) % 30; save(); renderRead(); sfx.focus(); }
      if (e.key === 'ArrowLeft') { store.read.unit = (store.read.unit + 29) % 30; save(); renderRead(); sfx.focus(); }
    }
    if (mode === 'lesson') {
      if (e.key === 'ArrowRight') { store.read.unit = (store.read.unit + 1) % 30; save(); renderLesson(); sfx.focus(); }
      if (e.key === 'ArrowLeft') { store.read.unit = (store.read.unit + 29) % 30; save(); renderLesson(); sfx.focus(); }
    }
    if (e.key === 'Escape') { closeDrawers(); if (mode === 'orbit') { scene.focus(null); renderOrbitDock(); syncCardTools(); } else if (mode === 'read' || mode === 'lesson') setMode('orbit'); }
    if (e.key.toLowerCase() === 'm') { setSound(!store.sound); }
    if (e.key.toLowerCase() === 's') { unlock(); if (mode === 'read') toggleListen(); else speakFocused(); }
  });

  addEventListener('resize', () => { hideWordTooltip(); scene.resize(); });

  document.body.classList.add('ready');
  setTimeout(() => $('#loading').classList.add('done'), 350);
  setTimeout(() => { $('#loading').hidden = true; }, 1200);
}

boot();
