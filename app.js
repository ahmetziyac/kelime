import { UNITS, POS_TR } from './data.js';
import { READINGS } from './passages.js';
import { createScene, THEMES, SEM, BOX_COLORS } from './scene.js?v=11';
import { unlock, setEnabled, sfx } from './audio.js?v=9';
import { speakWord, speakPassage, stopPassage, onTts, getVoice, setVoice, getAuto, setAuto, VOICES } from './speech.js?v=10';
import { fetchMeaning, cachedMeaning } from './define.js?v=1';

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const KEY = 'kelime-yorungesi-v1';
const INTERVALS = [1, 2, 4, 8, 16];
const todayStr = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (s, n) => { const d = new Date(s + 'T12:00:00'); d.setDate(d.getDate() + n); return todayStr(d); };
const uid = (u, i) => `${u}:${i}`;
const shuffle = a => { const r = [...a]; for (let i = r.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [r[i], r[j]] = [r[j], r[i]]; } return r; };

const DEFAULT_SETTINGS = { autoRotate: true, speed: 0.8, particles: 900, bloom: 0.55, radius: 6.6, dist: 13.5, fog: 0.016, theme: 'gece', quality: 'high', grid: true };

let store = load();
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

const P = id => store.progress[id];
const boxOf = id => P(id)?.box || 0;
const isDue = id => { const p = P(id); return !p || p.due <= todayStr(); };
const scopeIds = () => store.scope.flatMap(u => UNITS[u].map((_, i) => uid(u, i)));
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

function ringForMode() {
  if (mode === 'study' && session) return session.queue.map(entryOf);
  if (mode === 'quiz' && quiz) return quiz.qs.map(q => entryOf(q.id));
  return UNITS[store.unit].map((_, i) => entryOf(uid(store.unit, i)));
}
function rebuildRing() {
  scene.setCards(ringForMode(), it => it.box);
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
  $('#dock').hidden = m === 'stats' || m === 'read';
  document.body.dataset.mode = m;
  if (m === 'study') startSession();
  else if (m === 'quiz') startQuiz();
  else { session = null; quiz = null; rebuildRing(); }
  if (m === 'stats') renderStats();
  if (m === 'read') renderRead();
  scene?.reframe();          // alt panel değişince kartı yeniden kadraja al
  sfx.tick();
}

// ── yörünge modu ──
function renderOrbitDock() {
  const info = $('#orbitInfo');
  if (!info) return;
  const i = scene?.focusIndex;
  if (i == null) {
    const ids = UNITS[store.unit].map((_, k) => uid(store.unit, k));
    const due = ids.filter(isDue).length;
    const learned = ids.filter(id => boxOf(id) >= 3).length;
    info.innerHTML = `
      <div class="od-unit">Ünite ${store.unit + 1} <span>· ${UNITS[store.unit].length} kelime</span></div>
      <div class="od-meta"><b style="color:var(--accent2)">${due}</b> bugün tekrar · <b style="color:var(--ok)">${learned}</b> öğrenildi</div>
      <div class="od-hint">Desteden kart çek · <kbd>←</kbd><kbd>→</kbd> gezin · <kbd>Esc</kbd> bırak</div>`;
    $('#flipBtn').disabled = true;
  } else {
    const [w, pos, tr, def, ex] = UNITS[store.unit][i];
    const b = boxOf(uid(store.unit, i));
    info.innerHTML = `
      <div class="od-word">${w} <span class="pos">${POS_TR[pos]}</span>
        <span class="boxchip" style="--bc:${BOX_COLORS[Math.max(0, b - 1)]}">Kutu ${b || '–'}</span></div>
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
      <div><b style="color:var(--ok)">${ok}</b><span>biliyorum</span></div>
      <div><b style="color:var(--bad)">${n - ok}</b><span>tekrar</span></div>
      <div><b style="color:var(--accent)">${n}</b><span>kart</span></div>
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
  UNITS.forEach((u, ui) => {
    const ids = u.map((_, i) => uid(ui, i));
    const due = ids.filter(isDue).length;
    const l = ids.filter(id => boxOf(id) >= 3).length;
    const tile = document.createElement('div');
    tile.className = 'unit-tile' + (ui === store.unit ? ' current' : '');
    tile.innerHTML = `
      <button class="ut-main">
        <span class="ut-n">${String(ui + 1).padStart(2, '0')}</span>
        <span class="ut-info"><b>${l}/20</b> öğrenildi · <i style="color:var(--accent2)">${due} tekrar</i></span>
        <span class="ut-bar"><i style="width:${(l / 20) * 100}%"></i></span>
      </button>
      <button class="ut-check ${store.scope.includes(ui) ? 'on' : ''}" title="Çalışma kapsamına ekle/çıkar">✓</button>`;
    tile.querySelector('.ut-main').onclick = () => {
      store.unit = ui; save(); closeDrawers(); setMode('orbit'); sfx.focus();
    };
    tile.querySelector('.ut-check').onclick = () => {
      const s = new Set(store.scope);
      s.has(ui) ? s.delete(ui) : s.add(ui);
      if (!s.size) s.add(ui);
      store.scope = [...s].sort((a, b) => a - b);
      save(); renderUnits(); renderScopeLabel(); sfx.tick();
    };
    grid.appendChild(tile);
  });
  renderScopeLabel();
}
function renderScopeLabel() {
  $('#scopeLabel').textContent = store.scope.length === 30 ? 'Tüm üniteler' : store.scope.length === 1 ? `Ünite ${store.scope[0] + 1}` : `${store.scope.length} ünite`;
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
  const html = R.paras.map(p => {
    let t = escHtml(p);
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
    return '<p>' + t + '</p>';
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
const PH = (pi, si) => String.fromCharCode(1) + pi + ':' + si + String.fromCharCode(1);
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
    if (!f && ui !== (onlyUnit ?? store.unit)) return;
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
      store.unit = ui; save(); closeDrawers(); setMode('orbit');
      setTimeout(() => { scene.focus(i); renderOrbitDock(); sfx.focus(); }, 60);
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
  const map = [
    ['ctlSpeed', 'speed', v => +v, v => v.toFixed(1)],
    ['ctlParticles', 'particles', v => +v, v => v],
    ['ctlBloom', 'bloom', v => +v, v => v.toFixed(2)],
    ['ctlRadius', 'radius', v => +v, v => v.toFixed(1)],
    ['ctlDist', 'dist', v => +v, v => v.toFixed(1)],
    ['ctlFog', 'fog', v => +v, v => v.toFixed(3)]
  ];
  for (const [id, key, parse, fmt] of map) {
    const el = $('#' + id), lab = $('#' + id + 'Val');
    el.value = s[key]; lab.textContent = fmt(s[key]);
    el.oninput = () => {
      const v = parse(el.value);
      store.settings[key] = v; lab.textContent = fmt(v);
      scene.setSettings({ [key]: v }); save();
    };
  }
  $('#ctlTheme').value = s.theme;
  $('#ctlTheme').onchange = e => { store.settings.theme = e.target.value; applyTheme(); scene.setSettings({ theme: e.target.value }); save(); sfx.tick(); };
  $('#ctlQuality').value = s.quality;
  $('#ctlQuality').onchange = e => { store.settings.quality = e.target.value; scene.setSettings({ quality: e.target.value }); save(); };
  const toggles = [['ctlAuto', 'autoRotate'], ['ctlGrid', 'grid']];
  for (const [id, key] of toggles) {
    const el = $('#' + id);
    el.checked = s[key];
    el.onchange = () => { store.settings[key] = el.checked; scene.setSettings({ [key]: el.checked }); save(); sfx.tick(); };
  }
  // telaffuz (Gemini)
  const ttsVoiceEl = $('#ctlTtsVoice'), ttsAutoEl = $('#ctlTtsAuto');
  ttsVoiceEl.innerHTML = VOICES.map(([n, d]) => `<option value="${n}">${n} · ${d}</option>`).join('');
  ttsVoiceEl.value = getVoice(); ttsAutoEl.checked = getAuto();
  ttsVoiceEl.onchange = () => { setVoice(ttsVoiceEl.value); sfx.tick(); };
  ttsAutoEl.onchange = () => { setAuto(ttsAutoEl.checked); sfx.tick(); };
  $('#ctlTtsTest').onclick = () => {
    unlock();
    const word = scene?.focusIndex != null ? ringForMode()[scene.focusIndex].entry[0] : 'orbit';
    trySpeak(word);
  };
  $('#ctlReset').onclick = () => {
    store.settings = { ...DEFAULT_SETTINGS }; save(); applyTheme();
    scene.setSettings({ ...DEFAULT_SETTINGS }); syncControls(); sfx.focus(); toast('Ayarlar sıfırlandı');
  };
  $('#ctlRandom').onclick = () => {
    const themes = Object.keys(THEMES);
    const r = {
      speed: +(0.3 + Math.random() * 1.5).toFixed(1),
      particles: Math.round((300 + Math.random() * 1500) / 100) * 100,
      bloom: +(0.2 + Math.random() * 1).toFixed(2),
      radius: +(5.4 + Math.random() * 3).toFixed(1),
      fog: +(0.004 + Math.random() * 0.03).toFixed(3),
      theme: themes[Math.floor(Math.random() * themes.length)],
      autoRotate: Math.random() > 0.3,
      grid: Math.random() > 0.4
    };
    store.settings = { ...store.settings, ...r }; save(); applyTheme();
    scene.setSettings(r); syncControls(); sfx.focus(); toast('Rastgele görünüm uygulandı');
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
  $('#ctlSpeed').value = s.speed; $('#ctlSpeedVal').textContent = s.speed.toFixed(1);
  $('#ctlParticles').value = s.particles; $('#ctlParticlesVal').textContent = s.particles;
  $('#ctlBloom').value = s.bloom; $('#ctlBloomVal').textContent = s.bloom.toFixed(2);
  $('#ctlRadius').value = s.radius; $('#ctlRadiusVal').textContent = s.radius.toFixed(1);
  $('#ctlDist').value = s.dist; $('#ctlDistVal').textContent = s.dist.toFixed(1);
  $('#ctlFog').value = s.fog; $('#ctlFogVal').textContent = s.fog.toFixed(3);
  $('#ctlTheme').value = s.theme; $('#ctlQuality').value = s.quality;
  $('#ctlAuto').checked = s.autoRotate; $('#ctlGrid').checked = s.grid;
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
function updateListenBtn() {
  const b = $('#readListen'); if (!b) return;
  b.setAttribute('aria-pressed', listening ? 'true' : 'false');
  b.title = listening ? 'Durdur (S)' : 'Metni dinle (S)';
  const label = b.querySelector('.book-listen-txt'); if (label) label.textContent = listening ? 'Durdur' : 'Dinle';
  document.body.classList.toggle('read-listening', listening && mode === 'read');
}
function highlightParagraph(i) {
  const ps = $$('#readBody p');
  ps.forEach((p, k) => p.classList.toggle('speaking', k === i));
  document.body.classList.toggle('read-listening', listening && mode === 'read' && i != null);
  if (i != null && ps[i]) ps[i].scrollIntoView({ block: 'center', behavior: 'smooth' });
}
function stopListening() { listening = false; updateListenBtn(); stopPassage(); highlightParagraph(null); }
async function toggleListen() {
  if (mode !== 'read') return;
  if (listening) { stopListening(); return; }
  const paras = READINGS[store.read.unit]?.paras || [];
  if (!paras.length) return;
  listening = true; updateListenBtn();
  try { await speakPassage(paras, { onParagraph: i => highlightParagraph(i) }); }
  catch (e) { ttsError(e); }
  finally { listening = false; updateListenBtn(); highlightParagraph(null); }
}
function speakFocused(silent = false) {
  const i = scene?.focusIndex;
  if (i == null) return;
  const it = ringForMode()[i];
  if (it) trySpeak(it.entry[0], silent);
}
function updateSpeakFab() {
  const ok = scene && scene.focusIndex != null && (mode === 'orbit' || mode === 'study' || mode === 'quiz');
  $('#speakFab').hidden = !ok;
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
  $('#scrim').classList.remove('show');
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
async function boot() {
  applyTheme();
  setSound(store.sound);
  updateStreakChip();
  renderScopeLabel();
  try { await document.fonts.ready; } catch (e) { /* fontlar gelmese de devam */ }

  scene = await createScene($('#scene'), store.settings);
  scene.onPick(i => {
    unlock();
    if (mode === 'orbit') {
      if (scene.focusIndex === i) { scene.flip(); sfx.flip(); }
      else { scene.focus(i); sfx.focus(); }
      renderOrbitDock();
    } else if (mode === 'study') {
      if (scene.focusIndex === i && session?.active) { scene.flip(); sfx.flip(); renderStudyDock(); }
    }
  });
  scene.onFlip(f => {
    if (mode === 'study') renderStudyDock();
    if (mode === 'orbit') { const fb = $('#flipBtn'); if (fb) fb.textContent = f ? 'Ön yüzü göster' : 'Kartı çevir'; }
    updateSpeakFab();
    if (!f && getAuto() && mode !== 'quiz') speakFocused(true);
  });
  scene.onWheel(d => {
    store.settings.dist = +d.toFixed(1);
    $('#ctlDist').value = d; $('#ctlDistVal').textContent = d.toFixed(1);
    save();
  });
  // boşluğa tıklayınca çekilen kart desteye geri döner
  scene.onEmpty(() => {
    if (mode === 'orbit' && scene.focusIndex != null) {
      scene.focus(null);
      renderOrbitDock();
      sfx.tick();
    }
  });
  scene.reframe();

  rebuildRing();
  bindControls();
  renderUnits();
  renderWords();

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
  $('#scrim').onclick = closeDrawers;
  $$('.drawer-close').forEach(b => b.onclick = closeDrawers);
  $('#scopeAll').onclick = () => { store.scope = UNITS.map((_, i) => i); save(); renderUnits(); };
  $('#scopeClear').onclick = () => { store.scope = [store.unit]; save(); renderUnits(); };
  $('#wordSearch').oninput = e => renderWords(e.target.value);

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

  // ses
  $('#soundBtn').onclick = () => { unlock(); setSound(!store.sound); if (store.sound) sfx.tick(); };
  document.addEventListener('pointerdown', () => unlock(), { once: true });

  // telaffuz
  $('#speakFab').onclick = () => { unlock(); speakFocused(); };
  onTts(s => document.body.classList.toggle('tts-busy', s === 'busy'));

  // klavye
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !$('#wordTooltip').hidden) { hideWordTooltip(); e.preventDefault(); return; }
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
    if (e.code === 'Space') {
      e.preventDefault();
      if (mode === 'orbit' && scene.focusIndex != null) { scene.flip(); sfx.flip(); }
      else if (mode === 'study' && session?.active) { scene.flip(); sfx.flip(); renderStudyDock(); }
    }
    if (mode === 'orbit') {
      if (e.key === 'ArrowRight') { scene.next(); sfx.focus(); renderOrbitDock(); }
      if (e.key === 'ArrowLeft') { scene.prev(); sfx.focus(); renderOrbitDock(); }
    }
    if (mode === 'quiz' && ['1', '2', '3', '4'].includes(e.key)) answer(+e.key - 1);
    if (mode === 'read') {
      if (e.key === 'ArrowRight') { store.read.unit = (store.read.unit + 1) % 30; save(); renderRead(); sfx.focus(); }
      if (e.key === 'ArrowLeft') { store.read.unit = (store.read.unit + 29) % 30; save(); renderRead(); sfx.focus(); }
    }
    if (e.key === 'Escape') { closeDrawers(); if (mode === 'orbit') { scene.focus(null); renderOrbitDock(); } else if (mode === 'read') setMode('orbit'); }
    if (e.key.toLowerCase() === 'm') { setSound(!store.sound); }
    if (e.key.toLowerCase() === 's') { unlock(); if (mode === 'read') toggleListen(); else speakFocused(); }
  });

  addEventListener('resize', () => { hideWordTooltip(); scene.resize(); });

  document.body.classList.add('ready');
  setTimeout(() => $('#loading').classList.add('done'), 350);
  setTimeout(() => { $('#loading').hidden = true; }, 1200);
}

boot();
