import * as THREE from 'three';
import { EffectComposer } from './vendor/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from './vendor/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from './vendor/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from './vendor/jsm/postprocessing/OutputPass.js';

export const THEMES = {
  brutal:  { name: 'Brutal',          bg: '#0b0b0b', bg2: '#1c1c1c', accent: '#ffd400', accent2: '#ff90e8', accent3: '#4da3ff', cardA: '#161616', cardB: '#0b0b0b' },
  gece:    { name: 'Gece Yörüngesi', bg: '#060a18', bg2: '#14204a', accent: '#45d8ff', accent2: '#ffb648', accent3: '#ff5c9e', cardA: '#101a38', cardB: '#0a0f24' },
  safak:   { name: 'Şafak',          bg: '#120616', bg2: '#34123c', accent: '#ff5c9e', accent2: '#ffc46b', accent3: '#8f7bff', cardA: '#2a1030', cardB: '#170a1e' },
  orman:   { name: 'Orman',          bg: '#04120c', bg2: '#0e3524', accent: '#5ce08a', accent2: '#ffd166', accent3: '#45d8ff', cardA: '#0c2b1c', cardB: '#071a11' },
  gunbatimi:{ name: 'Gün Batımı',    bg: '#160806', bg2: '#3d180e', accent: '#ff8a4d', accent2: '#ffd166', accent3: '#ff5c9e', cardA: '#33140c', cardB: '#1d0c07' }
};
export const SEM = { ok: '#00e28a', bad: '#ff3b30', info: '#4da3ff', ink: '#0b0b0b', muted: '#6b6b6b' };
export const BOX_COLORS = ['#ff3b30', '#ff8a00', '#ffd400', '#00e28a', '#4da3ff'];

const CARD_W = 2.3, CARD_H = 3.16;
const TEX_W = 512, TEX_H = 704;

// deste: kartlar tek bir paket hâlinde üst üste durur
const DECK_Z = -0.75;    // paketin ön yüzü (kamera +z'den bakar)
const FOCUS_Z = 0.25;    // çekilen kart kamera tarafına biraz yaklaşır
const VISIBLE_SLOTS = 4; // destede görünen üst kart sayısı
const TEX_LIMIT = 28;    // bellekte tutulan kart yüzü sayısı (LRU)

// gezegen: tüm derslerin kartları bir kürenin yüzeyine dizilir ve yavaşça döner
const PLANET_R = 9.6;        // kartların oturduğu küre yarıçapı
const PLANET_SPIN = 0.075;   // rad/sn — sakin bir dönüş
const PLANET_CAP = 0.55;     // ön kapak eşiği (yerel z / R); arkadakiler çizilmez
const PLANET_S = 0.72;       // gezegendeki kart ölçeği
const PLANET_TEX = 128;      // gezegende küçük doku (bellek/hız)
const PLANET_TEX_LIMIT = 140;

function rr(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function wrap(ctx, text, maxW) {
  const words = text.split(' ');
  const lines = [];
  let line = '';
  for (const w of words) {
    const t = line ? line + ' ' + w : w;
    if (ctx.measureText(t).width > maxW && line) { lines.push(line); line = w; }
    else line = t;
  }
  if (line) lines.push(line);
  return lines;
}

function fitFont(ctx, text, family, weight, max, min, maxW) {
  let s = max;
  while (s > min) {
    ctx.font = `${weight} ${s}px ${family}`;
    if (ctx.measureText(text).width <= maxW) break;
    s -= 2;
  }
  return s;
}

export function makeCardTexture(entry, unitIdx, face, theme, box, w = TEX_W, h = TEX_H) {
  const [word, pos, tr, def, ex] = entry;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const x = c.getContext('2d');
  const T = THEMES[theme];
  // tasarım 512×704 koordinatlarında çizilir; küçük dokularda ölçeklenir
  const k = w / TEX_W;
  // brutal: krem kart, sert çerçeve, sıfır yarıçap
  const B = theme === 'brutal';
  const R = B ? 0 : 40;
  const PAPER = '#fffdf5';
  const INK = B ? '#0b0b0b' : SEM.ink;
  const BODY = B ? '#2b2b2b' : '#cdd6ee';
  const BODY2 = B ? '#4a4740' : '#b9c3dd';
  if (k !== 1) x.scale(k, k);
  x.clearRect(0, 0, TEX_W, TEX_H);

  if (B) {
    x.fillStyle = T.accent;                       // sert sarı gölge
    rr(x, 26, 26, TEX_W - 20, TEX_H - 20, 0); x.fill();
    x.fillStyle = PAPER;
    rr(x, 10, 10, TEX_W - 20, TEX_H - 20, 0); x.fill();
  } else {
    const g = x.createLinearGradient(0, 0, TEX_W * 0.4, TEX_H);
    g.addColorStop(0, T.cardA); g.addColorStop(1, T.cardB);
    rr(x, 10, 10, TEX_W - 20, TEX_H - 20, R);
    x.fillStyle = g; x.fill();
  }

  if (!B) {
  x.save();
  rr(x, 10, 10, TEX_W - 20, TEX_H - 20, R);
  x.clip();
  const glow = x.createRadialGradient(TEX_W * 0.85, 0, 10, TEX_W * 0.85, 0, TEX_W * 0.9);
  glow.addColorStop(0, T.accent + '30'); glow.addColorStop(1, 'transparent');
  x.fillStyle = glow; x.fillRect(0, 0, TEX_W, TEX_H);
  const glow2 = x.createRadialGradient(0, TEX_H, 10, 0, TEX_H, TEX_W * 0.8);
  glow2.addColorStop(0, T.accent3 + '22'); glow2.addColorStop(1, 'transparent');
  x.fillStyle = glow2; x.fillRect(0, 0, TEX_W, TEX_H);
  x.restore();
  }

  x.lineWidth = B ? 10 : 3;
  x.strokeStyle = B ? INK : T.accent + 'aa';
  if (!B) { x.shadowColor = T.accent; x.shadowBlur = 18; }
  rr(x, 10, 10, TEX_W - 20, TEX_H - 20, R); x.stroke();
  x.shadowBlur = 0;

  x.fillStyle = T.accent;
  rr(x, 40, 44, 74, 8, B ? 0 : 4); x.fill();

  x.font = '700 24px Manrope';
  x.fillStyle = B ? INK : SEM.muted;             // brutal: üst etiketi siyah
  x.textBaseline = 'middle';
  x.fillText(`ÜNİTE ${String(unitIdx + 1).padStart(2, '0')}`, 40, 92);

  for (let i = 0; i < 5; i++) {
    x.beginPath();
    x.arc(TEX_W - 52 - i * 26, 90, 8, 0, Math.PI * 2);
    x.fillStyle = i < box ? BOX_COLORS[box - 1] : (B ? '#0b0b0b33' : '#ffffff22');
    x.fill();
  }

  if (face === 0) {
    const s = fitFont(x, word, 'Sora', 700, 68, 30, TEX_W - 96);
    x.font = `700 ${s}px Sora`;
    x.fillStyle = INK;
    x.textAlign = 'center';
    if (!B) { x.shadowColor = T.accent; x.shadowBlur = 26; }
    x.fillText(word, TEX_W / 2, TEX_H * 0.44);
    x.shadowBlur = 0;

    const posTr = { n: 'isim', v: 'fiil', adj: 'sıfat', adv: 'zarf', prep: 'edat' }[pos] || pos;
    x.font = '600 26px Manrope';
    const pw = x.measureText(posTr).width + 44;
    if (B) {
      x.fillStyle = INK;
      rr(x, TEX_W / 2 - pw / 2, TEX_H * 0.53, pw, 46, 0); x.fill();
      x.fillStyle = PAPER;
    } else {
      x.fillStyle = T.accent + '26';
      rr(x, TEX_W / 2 - pw / 2, TEX_H * 0.53, pw, 46, 23); x.fill();
      x.strokeStyle = T.accent + '66'; x.lineWidth = 2;
      rr(x, TEX_W / 2 - pw / 2, TEX_H * 0.53, pw, 46, 23); x.stroke();
      x.fillStyle = T.accent;
    }
    x.fillText(posTr, TEX_W / 2, TEX_H * 0.53 + 24);

    x.font = '500 24px Manrope';
    x.fillStyle = B ? '#2b2b2b' : SEM.muted;
    x.fillText('çevirmek için tıkla', TEX_W / 2, TEX_H - 74);
    x.fillStyle = T.accent2;
    rr(x, TEX_W / 2 - 40, TEX_H - 52, 80, 6, B ? 0 : 3); x.fill();
    x.textAlign = 'left';
  } else {
    x.textAlign = 'left';
    x.font = '700 22px Manrope';
    x.fillStyle = B ? INK : T.accent2;
    x.fillText('TÜRKÇE', 44, 150);
    const ts = fitFont(x, tr, 'Sora', 700, 44, 26, TEX_W - 88);
    x.font = `700 ${ts}px Sora`;
    x.fillStyle = INK;
    let tl = wrap(x, tr, TEX_W - 88);
    let y = 196;
    for (const l of tl.slice(0, 3)) { x.fillText(l, 44, y); y += ts + 10; }

    y = Math.max(y + 18, 330);
    x.strokeStyle = B ? '#0b0b0b' : '#ffffff1e'; x.lineWidth = 2;
    x.beginPath(); x.moveTo(44, y - 24); x.lineTo(TEX_W - 44, y - 24); x.stroke();
    x.font = '700 22px Manrope';
    if (B) {                                      // brutal: siyah yazı + sarı şerit
      const lw = x.measureText('TANIM').width;
      x.fillStyle = T.accent; rr(x, 36, y - 19, lw + 16, 34, 0); x.fill();
      x.fillStyle = INK;
    } else x.fillStyle = T.accent;
    x.fillText('TANIM', 44, y);
    x.font = '500 27px Manrope'; x.fillStyle = BODY;
    y += 42;
    for (const l of wrap(x, def, TEX_W - 88).slice(0, 3)) { x.fillText(l, 44, y); y += 36; }

    y += 22;
    x.font = '700 22px Manrope';
    if (B) {                                      // brutal: siyah yazı + pembe şerit
      const lw = x.measureText('ÖRNEK').width;
      x.fillStyle = T.accent2; rr(x, 36, y - 19, lw + 16, 34, 0); x.fill();
      x.fillStyle = INK;
    } else x.fillStyle = T.accent3;
    x.fillText('ÖRNEK', 44, y);
    x.font = 'italic 500 26px Manrope'; x.fillStyle = BODY2;
    y += 40;
    for (const l of wrap(x, '“' + ex + '”', TEX_W - 88).slice(0, 3)) { x.fillText(l, 44, y); y += 35; }
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

// metinsiz, sade kart yüzü: henüz dokusu üretilmemiş kartlar için
export function makeBlankTexture(theme) {
  const T = THEMES[theme] || THEMES.gece;
  const c = document.createElement('canvas');
  c.width = 256; c.height = 352;
  const x = c.getContext('2d');
  if (theme === 'brutal') {
    x.fillStyle = T.accent;
    rr(x, 13, 13, 246, 342, 0); x.fill();
    x.fillStyle = '#fffdf5';
    rr(x, 5, 5, 246, 342, 0); x.fill();
    x.lineWidth = 6;
    x.strokeStyle = '#0b0b0b';
    x.stroke();
  } else {
    const g = x.createLinearGradient(0, 0, 100, 352);
    g.addColorStop(0, T.cardA); g.addColorStop(1, T.cardB);
    rr(x, 5, 5, 246, 342, 20);
    x.fillStyle = g; x.fill();
    x.lineWidth = 2;
    x.strokeStyle = T.accent + '66';
    x.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

// ── sahne: tek bir deste, basınca kart desteden çıkar ──
export async function createScene(canvas, initialSettings) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  // brutal: düz renk — ACES filmik eğrisi krem kâğıdı beyaza yıkıyor
  const startBrutal = (initialSettings && initialSettings.theme) === 'brutal';
  renderer.toneMapping = startBrutal ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  const scene = new THREE.Scene();
  let S = { ...initialSettings };
  let T = THEMES[S.theme] || THEMES.gece;

  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 200);
  camera.position.set(0, 0, 5);

  let focusIndex = null, flipped = false, flipCur = 0;
  let layout = 'deck';          // 'deck' | 'planet'
  let texBudget = 0;            // bir karede üretilecek yeni doku sayısı
  let hoverIndex = null;
  const clock = new THREE.Clock();
  let elapsed = 0;

  scene.fog = new THREE.FogExp2(new THREE.Color(T.bg), S.fog ?? 0.016);

  // arka plan: sadece yumuşak bir renk geçişi
  const backUniforms = {
    cTop: { value: new THREE.Color(T.bg2) },
    cBot: { value: new THREE.Color(T.bg) },
    cGlow: { value: new THREE.Color(S.theme === 'brutal' ? '#000000' : T.accent) }
  };
  const backdrop = new THREE.Mesh(
    new THREE.SphereGeometry(80, 32, 24),
    new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: backUniforms,
      vertexShader: `varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: `varying vec3 vP; uniform vec3 cTop; uniform vec3 cBot; uniform vec3 cGlow;
        void main(){
          float h = clamp(vP.y / 80.0 * 0.5 + 0.5, 0.0, 1.0);
          vec3 col = mix(cBot, cTop, pow(h, 1.6));
          float band = exp(-pow((vP.y + 6.0) / 26.0, 2.0));
          col += cGlow * band * 0.10;
          gl_FragColor = vec4(col, 1.0);
        }`
    })
  );
  scene.add(backdrop);

  // deste
  const deck = new THREE.Group();
  scene.add(deck);
  // gezegen (tüm dersler): kartlar bu grubun içinde döner
  const planetGroup = new THREE.Group();
  scene.add(planetGroup);
  const cardGeo = new THREE.PlaneGeometry(CARD_W, CARD_H);
  let cards = [], order = [];
  // kart yüzleri tembel üretilir: yalnızca görünen kartların dokusu bellekte durur
  const texCache = new Map();     // anahtar -> { tex, used }
  const pinned = new Set();       // bu karede ekranda olan anahtarlar
  let texClock = 0;
  let blankTex = makeBlankTexture(S.theme);
  let onPick = () => {}, onFlip = () => {}, onEmpty = () => {};

  function disposeFaces() {
    texCache.forEach(e => e.tex.dispose());
    texCache.clear();
    pinned.clear();
    cards.forEach(c => { c.faceKey = [null, null]; });
  }

  function faceKeyOf(c, face) {
    return `${c.item.u}:${c.item.entry[0]}:${face}:${S.theme}:${c.item.box || 0}`;
  }

  function evictOne() {
    const inUse = new Set();
    for (const c of cards) {
      if (!c.holder.visible) continue;
      if (c.faceKey[0]) inUse.add(c.faceKey[0]);
      if (c.faceKey[1]) inUse.add(c.faceKey[1]);
    }
    let victimKey = null, victim = null;
    for (const [k, e] of texCache) {
      if (pinned.has(k) || inUse.has(k)) continue;
      if (!victim || e.used < victim.used) { victim = e; victimKey = k; }
    }
    if (!victimKey) return false;
    for (const c of cards) {
      if (c.faceKey[0] === victimKey) { c.front.material.map = blankTex; c.front.material.needsUpdate = true; c.faceKey[0] = null; }
      if (c.faceKey[1] === victimKey) { c.back.material.map = blankTex; c.back.material.needsUpdate = true; c.faceKey[1] = null; }
    }
    victim.tex.dispose();
    texCache.delete(victimKey);
    return true;
  }

  function ensureFace(c, face) {
    // gezegendeki kartlar küçük doku kullanır; odaktaki kart her zaman tam boy
    const size = (layout === 'planet' && cards[focusIndex] !== c) ? PLANET_TEX : TEX_W;
    const key = `${faceKeyOf(c, face)}:${size}`;
    if (c.faceKey[face] === key) return;
    let e = texCache.get(key);
    if (!e) {
      if (texBudget <= 0) return;          // bu karede yeni doku üretme (kare hızı için)
      texBudget--;
      const limit = layout === 'planet' ? PLANET_TEX_LIMIT : TEX_LIMIT;
      while (texCache.size >= limit && evictOne()) { /* yer aç */ }
      e = { tex: makeCardTexture(c.item.entry, c.item.u, face, S.theme, c.item.box || 0, size, Math.round(size * 1.375)), used: 0 };
      texCache.set(key, e);
    }
    e.used = ++texClock;
    const mat = face === 0 ? c.front.material : c.back.material;
    mat.map = e.tex;
    mat.needsUpdate = true;
    c.faceKey[face] = key;
  }

  // destedeki kartın hedefi (slot 0 en üstte)
  // ilk birkaç kartın kenarı ince bir yığın gibi görünür; gerisi paketin içinde kalır
  function stackTarget(c) {
    const s = Math.min(c.slot, 20);   // deste çok kalın görünmesin
    const e = Math.min(c.slot, 3);
    return {
      x: c.j.x + e * 0.022,
      y: c.j.y - e * 0.018,
      z: DECK_Z - s * 0.022,
      r: c.j.r + e * 0.004,
      s: 1
    };
  }
  // çekilen kartın hedefi: paketin önünde, tam ortada
  const FOCUS_POS = { x: 0, y: 0, z: FOCUS_Z, r: 0, s: 1 };

  function setCards(list, boxFn, opts = {}) {
    layout = opts.layout === 'planet' ? 'planet' : 'deck';
    for (const c of cards) {
      c.holder.parent?.remove(c.holder);
      c.front.material.dispose(); c.back.material.dispose();
    }
    cards = [];
    focusIndex = null; flipped = false; flipCur = 0; hoverIndex = null;
    order = list.map((_, i) => i);
    planetGroup.rotation.y = 0;

    const N = Math.max(1, list.length);
    list.forEach((item, i) => {
      const holder = new THREE.Group();
      const pivot = new THREE.Group();
      holder.add(pivot);
      const box = boxFn ? boxFn(item) : 0;
      // gezegende kartlar saydam değil: üst üste binen yüzler karışmaz, çizim hızlı kalır
      // brutal: kartlar opak (saydam yığılma beyazı patlatıyor)
      const opaque = layout === 'planet' || S.theme === 'brutal';
      const matOpts = opaque
        ? { map: blankTex, transparent: false, alphaTest: 0.45, depthWrite: true }
        : { map: blankTex, transparent: true };
      const fm = new THREE.MeshBasicMaterial({ ...matOpts });
      const bm = new THREE.MeshBasicMaterial({ ...matOpts });
      const front = new THREE.Mesh(cardGeo, fm); front.position.z = 0.012;
      const back = new THREE.Mesh(cardGeo, bm); back.rotation.y = Math.PI; back.position.z = -0.012;
      front.userData.index = i; back.userData.index = i;
      pivot.add(front, back);

      // her kartın pakette milimetrik bir sapması olsun; kenarlar görünsün
      const j = {
        x: Math.sin(i * 12.9898) * 0.03,
        y: Math.cos(i * 7.233) * 0.026,
        r: Math.sin(i * 5.71) * 0.007
      };
      const c = {
        holder, pivot, front, back, item, slot: i, j,
        cur: { x: 0, y: 0, z: DECK_Z, s: 1, r: 0 },
        faceKey: [null, null],
        shake: 0,
        anchor: null, baseQ: null
      };

      if (layout === 'planet') {
        // Fibonacci küresi: kartlar yüzeyde eşit dağılır, dışa bakar
        const y = 1 - (i + 0.5) / N * 2;
        const rr2 = Math.sqrt(Math.max(0, 1 - y * y));
        const th = i * 2.399963229728653;
        const shell = 1 + (Math.sin(i * 9.7) * 0.5 + 0.5) * 0.05;
        const px = Math.cos(th) * rr2 * PLANET_R * shell;
        const py = y * PLANET_R * shell;
        const pz = Math.sin(th) * rr2 * PLANET_R * shell;
        c.anchor = { x: px, y: py, z: pz };
        c.baseQ = new THREE.Quaternion().setFromUnitVectors(
          new THREE.Vector3(0, 0, 1), new THREE.Vector3(px, py, pz).normalize()
        );
        Object.assign(c.cur, { x: px, y: py, z: pz, s: PLANET_S, r: 0 });
        holder.position.set(px, py, pz);
        holder.quaternion.copy(c.baseQ);
        holder.visible = false;             // görünürlük ilk karede hesaplanır
        planetGroup.add(holder);
      } else {
        Object.assign(c.cur, stackTarget(c));
        holder.position.set(c.cur.x, c.cur.y, c.cur.z);
        holder.rotation.z = c.cur.r;
        holder.visible = i < VISIBLE_SLOTS;
        if (holder.visible) deck.add(holder);
      }
      cards.push(c);
    });

    camTarget = layout === 'planet' ? planetD : focusD;
    camDist = camTarget;
    fitCamera(true);
  }

  function refreshBoxes() {
    disposeFaces();
  }

  function syncSlots() { order.forEach((idx, s) => { if (cards[idx]) cards[idx].slot = s; }); }

  // kartı destenin altına koy (okunan kart desteye geri döner)
  function bury(i) {
    if (i == null || !cards[i]) return;
    order = order.filter(x => x !== i);
    order.push(i);
    syncSlots();
  }

  // kartı odaktan çıkarırken gezegendeki yerine ya da destenin altına koyar
  function reparent(c, parent) {
    const p = new THREE.Vector3(), q = new THREE.Quaternion();
    c.holder.getWorldPosition(p);
    c.holder.getWorldQuaternion(q);
    parent.add(c.holder);
    parent.updateMatrixWorld();
    const lp = parent.worldToLocal(p);
    const lq = parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(q);
    c.holder.position.copy(lp);
    c.holder.quaternion.copy(lq);
    c.cur.x = lp.x; c.cur.y = lp.y; c.cur.z = lp.z;
  }

  function release(i) {
    const c = cards[i];
    if (!c) return;
    if (layout === 'planet') {
      if (c.holder.parent !== planetGroup) reparent(c, planetGroup);
    } else bury(i);
  }

  // gezegende kameraya en çok bakan kart (kart değiştir ilk dokunuşta onu açar)
  function frontCard() {
    if (layout !== 'planet') return order[0];
    const sa = Math.sin(planetGroup.rotation.y), ca = Math.cos(planetGroup.rotation.y);
    let best = order[0], bz = -Infinity;
    for (const c of cards) {
      const wz = -c.anchor.x * sa + c.anchor.z * ca;
      if (wz > bz) { bz = wz; best = c.slot; }
    }
    return best;
  }

  function focus(i) {
    const prev = focusIndex;
    if (prev != null && prev !== i) release(prev);
    focusIndex = i;
    flipped = false;
    flipCur = 0;
    if (i != null && cards[i] && cards[i].holder.parent !== deck) reparent(cards[i], deck);
    camTarget = (i != null || layout !== 'planet') ? focusD : planetD;
    onFlip(false);
  }

  function flip() {
    if (focusIndex == null) return;
    flipped = !flipped;
    onFlip(flipped);
  }

  function flyOut(i) { if (focusIndex === i) focus(null); }
  function shake(i) { if (cards[i]) cards[i].shake = 1; }
  function burst() { /* sade kart görünümü: parçacık yok */ }

  // ── kamera: kartı üst çubuk ile alt paneller arasına sığdır ──
  // kart her zaman aynı yerde ve aynı boyutta durur; destedekiler arkada kalır
  function measureFrame() {
    const w = canvas.clientWidth || innerWidth, h = canvas.clientHeight || innerHeight;
    let topPx = 12;
    for (const sel of ['#topbar', '#modes']) {
      const el = document.querySelector(sel);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (r.height < 4) continue;
      topPx = Math.max(topPx, r.bottom + 12);
    }
    let bottomPx = h - 20, rightPx = w - 12;
    for (const sel of ['#dock', '#cardTools', '#controlPanel']) {
      const el = document.querySelector(sel);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (r.height < 4) continue;
      if (r.top >= h * 0.3) bottomPx = Math.min(bottomPx, r.top - 12);   // altta duran panel
      else if (r.left > w * 0.5 && r.height > h * 0.35) rightPx = Math.min(rightPx, r.left - 12); // yandaki panel
    }
    return { w, h, topPx, bottomPx, rightPx, leftPx: 12 };
  }

  let frameSig = '';
  let focusD = 8, planetD = 24, camDist = null;
  let camTarget = 8;
  function fitCamera(snap = false) {
    const { w, h, topPx, bottomPx, leftPx, rightPx } = measureFrame();
    if (!w || !h) return;
    frameSig = `${w}x${h}:${Math.round(topPx)}:${Math.round(bottomPx)}:${Math.round(rightPx)}`;

    const availH = Math.max(140, bottomPx - topPx);
    const availW = Math.max(140, rightPx - leftPx);

    // hedef kart yüksekliği (piksel): alana sığ, masaüstünde gereksiz büyümesin
    let targetH = Math.min(availH * 0.98, 620);
    const targetW = targetH * (CARD_W / CARD_H);
    if (targetW > availW * 0.98) targetH *= (availW * 0.98) / targetW;

    const halfFov = (camera.fov * Math.PI / 180) / 2;
    const tan = Math.tan(halfFov);
    // kamera, çekilen kart (z = FOCUS_Z) hedef yüksekliğe sığacak uzaklıkta durur
    focusD = FOCUS_Z + (CARD_H * h) / (2 * tan * Math.max(80, targetH));
    // gezegen: kart küresinin tamamı serbest alana sığsın.
    // Küre perspektifte daha büyük görünür; kesin uzaklık teğet bağıntısıyla bulunur.
    const fpx = (h / 2) / tan;                        // odak uzaklığı (piksel)
    const rv = PLANET_R + 1.0;                        // kart köşeleri payı
    const targetPx = Math.min(availH * 0.96, availW * 0.96);
    planetD = Math.sqrt(rv * rv + Math.pow((2 * fpx * rv) / Math.max(80, targetPx), 2));
    camTarget = (layout === 'planet' && focusIndex == null) ? planetD : focusD;
    if (camDist == null || snap) camDist = camTarget;

    camera.position.set(0, 0, camDist);
    camera.lookAt(0, 0, 0);
    // kartı serbest alanın ortasına oturt (lens kaydırma)
    const sx = (leftPx + rightPx) / 2 - w / 2;
    const sy = (topPx + bottomPx) / 2 - h / 2;
    camera.setViewOffset(w, h, -Math.round(sx), -Math.round(sy), w, h);
    camera.updateProjectionMatrix();
  }

  function applyQuality() {
    const pr = S.quality === 'low' ? 1 : S.quality === 'med' ? Math.min(devicePixelRatio, 1.5) : Math.min(devicePixelRatio, 2);
    renderer.setPixelRatio(pr);
    composer.setPixelRatio(pr);
    resize();
  }

  function resize() {
    const w = canvas.clientWidth || innerWidth, h = canvas.clientHeight || innerHeight;
    renderer.setSize(w, h, false);
    composer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    fitCamera();
  }

  function setTheme(id) {
    S.theme = id; T = THEMES[id] || THEMES.gece;
    // brutal düz renk ister: ton eşlemesini kapat (three r160 programı kendi yeniler)
    const brutalTheme = id === 'brutal';
    renderer.toneMapping = brutalTheme ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping;
    scene.fog.color.set(T.bg);
    backUniforms.cTop.value.set(T.bg2);
    backUniforms.cBot.value.set(T.bg);
    backUniforms.cGlow.value.set(brutalTheme ? '#000000' : T.accent);
    // yeni temada kart yüzleri yeniden üretilir; eski dokular bırakılır
    disposeFaces();
    if (blankTex) blankTex.dispose();
    blankTex = makeBlankTexture(id);
    const opaqueNow = layout === 'planet' || brutalTheme;   // tema değişince malzeme saydamlığı da uyar
    cards.forEach(c => {
      for (const m of [c.front.material, c.back.material]) {
        m.map = blankTex;
        m.transparent = !opaqueNow;
        m.alphaTest = opaqueNow ? 0.45 : 0;
        m.needsUpdate = true;
      }
      c.faceKey = [null, null];
    });
  }

  function setSettings(patch) {
    const prev = { ...S };
    S = { ...S, ...patch };
    if (patch.theme && patch.theme !== prev.theme) setTheme(patch.theme);
    if (patch.fog !== undefined) scene.fog.density = patch.fog;
    if (patch.bloom !== undefined) { bloom.strength = patch.bloom; bloom.enabled = patch.bloom > 0.02; }
    if (patch.quality !== undefined) applyQuality();
  }

  // ── işaretçi: tıkla → kart çek / kartı çevir ──
  const ray = new THREE.Raycaster();
  const ptr = new THREE.Vector2();
  function pick(ev) {
    const r = canvas.getBoundingClientRect();
    ptr.x = ((ev.clientX - r.left) / r.width) * 2 - 1;
    ptr.y = -((ev.clientY - r.top) / r.height) * 2 + 1;
    ray.setFromCamera(ptr, camera);
    const meshes = [];
    for (const c of cards) {
      if (!c.holder.visible) continue;
      meshes.push(c.front);
      if (c.back.visible) meshes.push(c.back);   // gezegende arka yüzler zaten gizli
    }
    const hit = ray.intersectObjects(meshes, false)[0];
    return hit ? hit.object.userData.index : null;
  }

  let downX = 0, downY = 0, pointerDown = false;
  canvas.addEventListener('pointerdown', ev => { pointerDown = true; downX = ev.clientX; downY = ev.clientY; });
  canvas.addEventListener('pointerup', ev => {
    if (!pointerDown) return;               // tuval dışında başlayan tıklamayı sayma
    pointerDown = false;
    if (Math.hypot(ev.clientX - downX, ev.clientY - downY) > 8) return;
    const i = pick(ev);
    if (i != null) onPick(i);
    else if (focusIndex != null) onEmpty();
  });
  canvas.addEventListener('pointermove', ev => {
    hoverIndex = pick(ev);
    canvas.style.cursor = hoverIndex != null ? 'pointer' : 'default';
  });
  canvas.addEventListener('pointerleave', () => { hoverIndex = null; });

  // ── ana döngü ──
  let raf = 0, fitTick = 0;
  const Q_ID = new THREE.Quaternion();
  function tick() {
    raf = requestAnimationFrame(tick);
    const dt = Math.min(clock.getDelta(), 0.05);
    elapsed += dt;

    flipCur += ((flipped ? Math.PI : 0) - flipCur) * Math.min(1, dt * 9);

    if (layout === 'planet') planetGroup.rotation.y += dt * PLANET_SPIN;
    const sa = Math.sin(planetGroup.rotation.y), ca = Math.cos(planetGroup.rotation.y);
    texBudget = layout === 'planet' ? 6 : 8;

    pinned.clear();
    for (const c of cards) {
      if (!c.holder.visible) continue;
      if (c.faceKey[0]) pinned.add(c.faceKey[0]);
      if (c.faceKey[1]) pinned.add(c.faceKey[1]);
    }
    for (let i = 0; i < cards.length; i++) {
      const c = cards[i];
      const isFocus = i === focusIndex;
      let tx, ty, tz, tr, visible, inPlanet = false;
      if (isFocus) {
        tx = FOCUS_POS.x; ty = FOCUS_POS.y; tz = FOCUS_POS.z; tr = FOCUS_POS.r;
        visible = true;
      } else if (layout === 'planet') {
        tx = c.anchor.x; ty = c.anchor.y; tz = c.anchor.z; tr = 0;
        // küre dönerken yalnızca kameraya bakan kapak çizilir
        const wz = -c.anchor.x * sa + c.anchor.z * ca;
        visible = wz > PLANET_R * PLANET_CAP;
        inPlanet = true;
      } else {
        const s = Math.min(c.slot, 20), e = Math.min(c.slot, 3);
        tx = c.j.x + e * 0.022; ty = c.j.y - e * 0.018; tz = DECK_Z - s * 0.022; tr = c.j.r + e * 0.004;
        const settled = Math.abs(c.cur.z - tz) < 0.015 && Math.abs(c.cur.x - tx) < 0.015;
        visible = c.slot < VISIBLE_SLOTS || !settled;
      }

      if (c.holder.visible !== visible) {
        c.holder.visible = visible;
        // görünmeyen kartı sahneden tamamen çıkar: 600 kartlık sahnede kare hızı düşmesin
        if (visible) (inPlanet ? planetGroup : deck).add(c.holder);
        else c.holder.parent?.remove(c.holder);
      }
      if (!visible) continue;

      c.shake = Math.max(0, c.shake - dt * 2.2);
      const sx = c.shake > 0 ? Math.sin(elapsed * 46) * 0.09 * c.shake : 0;

      const k = Math.min(1, dt * 10);
      const ts = isFocus ? 1 : (layout === 'planet' ? PLANET_S : 1);
      c.cur.x += (tx - c.cur.x) * k;
      c.cur.y += (ty - c.cur.y) * k;
      c.cur.z += (tz - c.cur.z) * k;
      c.cur.r += (tr - c.cur.r) * k;
      c.cur.s += (ts - c.cur.s) * k;

      c.holder.position.set(c.cur.x + sx, c.cur.y, c.cur.z);
      if (layout !== 'planet' || isFocus) c.holder.rotation.z = c.cur.r;   // gezegende dönüş kuaterniyonla
      c.holder.scale.setScalar(c.cur.s);
      c.pivot.rotation.y = isFocus ? flipCur : 0;

      if (layout === 'planet' || isFocus) {
        // odaktaki kart kameraya döner, gezegendekiler dışa bakar
        const tq = isFocus ? Q_ID : c.baseQ;
        if (tq) c.holder.quaternion.slerp(tq, Math.min(1, dt * 9));
      }
      // gezegende arkayüz gerekmiyor: tek yüz çiz, kart sayısını yarıya indir
      const wantBack = layout !== 'planet' || isFocus;
      if (c.back.visible !== wantBack) c.back.visible = wantBack;

      // dokuyu yalnızca ekranda olan yüzler için üret
      ensureFace(c, 0);
      pinned.add(c.faceKey[0]);
      if (c.pivot.rotation.y > 0.05 || (isFocus && flipped)) {
        ensureFace(c, 1);
        pinned.add(c.faceKey[1]);
      }
    }

    // kamera: gezegen ↔ kart odak geçişi yumuşak olsun
    if (camDist != null && Math.abs(camTarget - camDist) > 0.002) {
      camDist += (camTarget - camDist) * Math.min(1, dt * 4);
      camera.position.z = camDist;
    }

    // gezegen genel bakışta parlaklık geçişi kapalı: 600 kartta kare hızı için
    const wantBloom = S.theme !== 'brutal' && (S.bloom ?? 0.55) > 0.02 && !(layout === 'planet' && focusIndex == null);
    if (bloom.enabled !== wantBloom) bloom.enabled = wantBloom;

    composer.render();

    // panel/çubuk animasyonları bitince kadrajı tazele
    if (++fitTick % 20 === 0) {
      const m = measureFrame();
      const sig = `${m.w}x${m.h}:${Math.round(m.topPx)}:${Math.round(m.bottomPx)}:${Math.round(m.rightPx)}`;
      if (sig !== frameSig) fitCamera();
    }
  }

  // ── postprocessing (kart kenarındaki hafif parlaklık) ──
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), S.bloom ?? 0.55, 0.6, 0.72);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  applyQuality();
  resize();
  tick();

  return {
    setCards, refreshBoxes, focus, flip, flyOut, shake, burst,
    get focusIndex() { return focusIndex; },
    get flipped() { return flipped; },
    get count() { return cards.length; },
    get slots() { return cards.map(c => c.slot); },
    boxAt(slot) { return cards[slot] ? cards[slot].item.box || 0 : 0; },
    setSettings,
    resize,
    reframe: fitCamera,
    onPick: fn => { onPick = fn; },
    onFlip: fn => { onFlip = fn; },
    onEmpty: fn => { onEmpty = fn; },
    onWheel: () => {},
    next() {
      if (!cards.length) return;
      if (focusIndex == null) return focus(frontCard());
      const k = order.indexOf(focusIndex);
      focus(order[(k + 1) % order.length]);
    },
    prev() {
      if (!cards.length) return;
      if (focusIndex == null) return focus(frontCard());
      const k = order.indexOf(focusIndex);
      focus(order[(k - 1 + order.length) % order.length]);
    },
    random() { if (cards.length) focus(Math.floor(Math.random() * cards.length)); },
    dispose() {
      cancelAnimationFrame(raf);
      renderer.dispose();
      disposeFaces();
      if (blankTex) blankTex.dispose();
      cardGeo.dispose();
    }
  };
}
