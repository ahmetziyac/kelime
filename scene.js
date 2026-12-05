import * as THREE from 'three';
import { EffectComposer } from './vendor/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from './vendor/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from './vendor/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from './vendor/jsm/postprocessing/OutputPass.js';

export const THEMES = {
  gece:    { name: 'Gece Yörüngesi', bg: '#060a18', bg2: '#14204a', accent: '#45d8ff', accent2: '#ffb648', accent3: '#ff5c9e', cardA: '#101a38', cardB: '#0a0f24' },
  safak:   { name: 'Şafak',          bg: '#120616', bg2: '#34123c', accent: '#ff5c9e', accent2: '#ffc46b', accent3: '#8f7bff', cardA: '#2a1030', cardB: '#170a1e' },
  orman:   { name: 'Orman',          bg: '#04120c', bg2: '#0e3524', accent: '#5ce08a', accent2: '#ffd166', accent3: '#45d8ff', cardA: '#0c2b1c', cardB: '#071a11' },
  gunbatimi:{ name: 'Gün Batımı',    bg: '#160806', bg2: '#3d180e', accent: '#ff8a4d', accent2: '#ffd166', accent3: '#ff5c9e', cardA: '#33140c', cardB: '#1d0c07' }
};
export const SEM = { ok: '#46e0a3', bad: '#ff6257', info: '#6ea8ff', ink: '#eef2ff', muted: '#9aa7c7' };
export const BOX_COLORS = ['#ff6257', '#ff8a4d', '#ffd166', '#5ce08a', '#45d8ff'];

const CARD_W = 2.3, CARD_H = 3.16;
const TEX_W = 512, TEX_H = 704;

// deste: kartlar tek bir paket hâlinde üst üste durur
const DECK_Z = -1.55;    // paketin ön yüzü (kamera +z'den bakar)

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

export function makeCardTexture(entry, unitIdx, face, theme, box) {
  const [word, pos, tr, def, ex] = entry;
  const c = document.createElement('canvas');
  c.width = TEX_W; c.height = TEX_H;
  const x = c.getContext('2d');
  const T = THEMES[theme];
  x.clearRect(0, 0, TEX_W, TEX_H);

  const g = x.createLinearGradient(0, 0, TEX_W * 0.4, TEX_H);
  g.addColorStop(0, T.cardA); g.addColorStop(1, T.cardB);
  rr(x, 10, 10, TEX_W - 20, TEX_H - 20, 40);
  x.fillStyle = g; x.fill();

  x.save();
  rr(x, 10, 10, TEX_W - 20, TEX_H - 20, 40);
  x.clip();
  const glow = x.createRadialGradient(TEX_W * 0.85, 0, 10, TEX_W * 0.85, 0, TEX_W * 0.9);
  glow.addColorStop(0, T.accent + '30'); glow.addColorStop(1, 'transparent');
  x.fillStyle = glow; x.fillRect(0, 0, TEX_W, TEX_H);
  const glow2 = x.createRadialGradient(0, TEX_H, 10, 0, TEX_H, TEX_W * 0.8);
  glow2.addColorStop(0, T.accent3 + '22'); glow2.addColorStop(1, 'transparent');
  x.fillStyle = glow2; x.fillRect(0, 0, TEX_W, TEX_H);
  x.restore();

  x.lineWidth = 3;
  x.strokeStyle = T.accent + 'aa';
  x.shadowColor = T.accent; x.shadowBlur = 18;
  rr(x, 10, 10, TEX_W - 20, TEX_H - 20, 40); x.stroke();
  x.shadowBlur = 0;

  x.fillStyle = T.accent;
  rr(x, 40, 44, 74, 8, 4); x.fill();

  x.font = '700 24px Manrope';
  x.fillStyle = SEM.muted;
  x.textBaseline = 'middle';
  x.fillText(`ÜNİTE ${String(unitIdx + 1).padStart(2, '0')}`, 40, 92);

  for (let i = 0; i < 5; i++) {
    x.beginPath();
    x.arc(TEX_W - 52 - i * 26, 90, 8, 0, Math.PI * 2);
    x.fillStyle = i < box ? BOX_COLORS[box - 1] : '#ffffff22';
    x.fill();
  }

  if (face === 0) {
    const s = fitFont(x, word, 'Sora', 700, 68, 30, TEX_W - 96);
    x.font = `700 ${s}px Sora`;
    x.fillStyle = SEM.ink;
    x.textAlign = 'center';
    x.shadowColor = T.accent; x.shadowBlur = 26;
    x.fillText(word, TEX_W / 2, TEX_H * 0.44);
    x.shadowBlur = 0;

    const posTr = { n: 'isim', v: 'fiil', adj: 'sıfat', adv: 'zarf', prep: 'edat' }[pos] || pos;
    x.font = '600 26px Manrope';
    const pw = x.measureText(posTr).width + 44;
    x.fillStyle = T.accent + '26';
    rr(x, TEX_W / 2 - pw / 2, TEX_H * 0.53, pw, 46, 23); x.fill();
    x.strokeStyle = T.accent + '66'; x.lineWidth = 2;
    rr(x, TEX_W / 2 - pw / 2, TEX_H * 0.53, pw, 46, 23); x.stroke();
    x.fillStyle = T.accent;
    x.fillText(posTr, TEX_W / 2, TEX_H * 0.53 + 24);

    x.font = '500 24px Manrope';
    x.fillStyle = SEM.muted;
    x.fillText('çevirmek için tıkla', TEX_W / 2, TEX_H - 74);
    x.fillStyle = T.accent2;
    rr(x, TEX_W / 2 - 40, TEX_H - 52, 80, 6, 3); x.fill();
    x.textAlign = 'left';
  } else {
    x.textAlign = 'left';
    x.font = '700 22px Manrope';
    x.fillStyle = T.accent2;
    x.fillText('TÜRKÇE', 44, 150);
    const ts = fitFont(x, tr, 'Sora', 700, 44, 26, TEX_W - 88);
    x.font = `700 ${ts}px Sora`;
    x.fillStyle = SEM.ink;
    let tl = wrap(x, tr, TEX_W - 88);
    let y = 196;
    for (const l of tl.slice(0, 3)) { x.fillText(l, 44, y); y += ts + 10; }

    y = Math.max(y + 18, 330);
    x.strokeStyle = '#ffffff1e'; x.lineWidth = 2;
    x.beginPath(); x.moveTo(44, y - 24); x.lineTo(TEX_W - 44, y - 24); x.stroke();
    x.font = '700 22px Manrope'; x.fillStyle = T.accent;
    x.fillText('TANIM', 44, y);
    x.font = '500 27px Manrope'; x.fillStyle = '#cdd6ee';
    y += 42;
    for (const l of wrap(x, def, TEX_W - 88).slice(0, 3)) { x.fillText(l, 44, y); y += 36; }

    y += 22;
    x.font = '700 22px Manrope'; x.fillStyle = T.accent3;
    x.fillText('ÖRNEK', 44, y);
    x.font = 'italic 500 26px Manrope'; x.fillStyle = '#b9c3dd';
    y += 40;
    for (const l of wrap(x, '“' + ex + '”', TEX_W - 88).slice(0, 3)) { x.fillText(l, 44, y); y += 35; }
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
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  const scene = new THREE.Scene();
  let S = { ...initialSettings };
  let T = THEMES[S.theme] || THEMES.gece;

  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 200);
  camera.position.set(0, 0, 5);

  let focusIndex = null, flipped = false, flipCur = 0;
  let hoverIndex = null;
  const clock = new THREE.Clock();
  let elapsed = 0;

  scene.fog = new THREE.FogExp2(new THREE.Color(T.bg), S.fog ?? 0.016);

  // arka plan: sadece yumuşak bir renk geçişi
  const backUniforms = {
    cTop: { value: new THREE.Color(T.bg2) },
    cBot: { value: new THREE.Color(T.bg) },
    cGlow: { value: new THREE.Color(T.accent) }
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
  const cardGeo = new THREE.PlaneGeometry(CARD_W, CARD_H);
  let cards = [], order = [];
  const texCache = new Map();
  let onPick = () => {}, onFlip = () => {}, onEmpty = () => {};

  function getTex(entry, u, face, box) {
    const key = `${u}:${entry[0]}:${face}:${S.theme}:${box}`;
    if (!texCache.has(key)) texCache.set(key, makeCardTexture(entry, u, face, S.theme, box));
    return texCache.get(key);
  }

  // destedeki kartın hedef konumu (slot 0 en üstte)
  // ilk birkaç kartın kenarı görünür; gerisi paketin içinde kalır
  function stackTarget(c) {
    const s = c.slot;
    const e = Math.min(s, 4);
    return {
      x: c.j.x + e * 0.034,
      y: c.j.y - e * 0.030,
      z: DECK_Z - s * 0.02,
      r: c.j.r + e * 0.005,
      s: 1
    };
  }
  // çekilen kartın hedefi: paketin önünde, hafif yukarıda
  const FOCUS_POS = { x: 0, y: 0.38, z: 0.25, r: 0, s: 1.04 };

  function setCards(list, boxFn) {
    for (const c of cards) {
      deck.remove(c.holder);
      c.front.material.dispose(); c.back.material.dispose();
    }
    cards = [];
    focusIndex = null; flipped = false; flipCur = 0; hoverIndex = null;
    order = list.map((_, i) => i);

    list.forEach((item, i) => {
      const holder = new THREE.Group();
      const pivot = new THREE.Group();
      holder.add(pivot);
      const box = boxFn ? boxFn(item) : 0;
      const fm = new THREE.MeshBasicMaterial({ map: getTex(item.entry, item.u, 0, box), transparent: true });
      const bm = new THREE.MeshBasicMaterial({ map: getTex(item.entry, item.u, 1, box), transparent: true });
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
        shake: 0
      };
      Object.assign(c.cur, stackTarget(c));
      holder.position.set(c.cur.x, c.cur.y, c.cur.z);
      holder.rotation.z = c.cur.r;
      deck.add(holder);
      cards.push(c);
    });
  }

  function refreshBoxes(boxFn) {
    cards.forEach(c => {
      const box = boxFn(c.item);
      c.front.material.map = getTex(c.item.entry, c.item.u, 0, box);
      c.back.material.map = getTex(c.item.entry, c.item.u, 1, box);
      c.front.material.needsUpdate = true;
      c.back.material.needsUpdate = true;
    });
  }

  function syncSlots() { order.forEach((idx, s) => { if (cards[idx]) cards[idx].slot = s; }); }

  // kartı destenin altına koy (okunan kart desteye geri döner)
  function bury(i) {
    if (i == null || !cards[i]) return;
    order = order.filter(x => x !== i);
    order.push(i);
    syncSlots();
  }

  function focus(i) {
    if (i == null && focusIndex != null) bury(focusIndex);
    focusIndex = i;
    flipped = false;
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

  // ── kamera: kartı ekrana sığdır ──
  function fitCamera() {
    const w = canvas.clientWidth || innerWidth, h = canvas.clientHeight || innerHeight;
    const aspect = Math.max(0.2, w / Math.max(1, h));
    const halfFov = (camera.fov * Math.PI / 180) / 2;
    const margin = 1.52;
    const distH = (CARD_H * margin / 2) / Math.tan(halfFov);
    const distW = (CARD_W * margin / 2) / (Math.tan(halfFov) * aspect);
    camera.position.set(0, 0, Math.max(distH, distW) + 0.25);
    camera.lookAt(0, 0, 0);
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
    scene.fog.color.set(T.bg);
    backUniforms.cTop.value.set(T.bg2);
    backUniforms.cBot.value.set(T.bg);
    backUniforms.cGlow.value.set(T.accent);
    texCache.forEach(t => t.dispose()); texCache.clear();
    cards.forEach(c => {
      const box = c.item.box || 0;
      c.front.material.map = getTex(c.item.entry, c.item.u, 0, box);
      c.back.material.map = getTex(c.item.entry, c.item.u, 1, box);
      c.front.material.needsUpdate = true;
      c.back.material.needsUpdate = true;
    });
  }

  function setSettings(patch) {
    const prev = { ...S };
    S = { ...S, ...patch };
    if (patch.theme && patch.theme !== prev.theme) setTheme(patch.theme);
    if (patch.fog !== undefined) scene.fog.density = patch.fog;
    if (patch.bloom !== undefined) bloom.strength = patch.bloom;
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
    for (const c of cards) meshes.push(c.front, c.back);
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
  let raf = 0;
  function tick() {
    raf = requestAnimationFrame(tick);
    const dt = Math.min(clock.getDelta(), 0.05);
    elapsed += dt;

    flipCur += ((flipped ? Math.PI : 0) - flipCur) * Math.min(1, dt * 9);

    cards.forEach((c, i) => {
      const isFocus = i === focusIndex;
      const tgt = isFocus ? FOCUS_POS : stackTarget(c);

      // paketin en üst kartı fare altında hafifçe kalkar
      if (!isFocus && focusIndex == null && c.slot === 0 && hoverIndex === i) {
        tgt.y += 0.10; tgt.z += 0.16; tgt.s = 1.015;
      }

      c.shake = Math.max(0, c.shake - dt * 2.2);
      const sx = c.shake > 0 ? Math.sin(elapsed * 46) * 0.09 * c.shake : 0;

      const k = Math.min(1, dt * 10);
      c.cur.x += (tgt.x - c.cur.x) * k;
      c.cur.y += (tgt.y - c.cur.y) * k;
      c.cur.z += (tgt.z - c.cur.z) * k;
      c.cur.r += (tgt.r - c.cur.r) * k;
      c.cur.s += (tgt.s - c.cur.s) * k;

      c.holder.position.set(c.cur.x + sx, c.cur.y, c.cur.z);
      c.holder.rotation.z = c.cur.r;
      c.holder.scale.setScalar(c.cur.s);
      c.pivot.rotation.y = isFocus ? flipCur : 0;
    });

    composer.render();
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
    setSettings,
    resize,
    reframe: fitCamera,
    onPick: fn => { onPick = fn; },
    onFlip: fn => { onFlip = fn; },
    onEmpty: fn => { onEmpty = fn; },
    onWheel: () => {},
    next() {
      if (!cards.length) return;
      if (focusIndex == null) return focus(order[0]);
      const k = order.indexOf(focusIndex);
      focus(order[(k + 1) % order.length]);
    },
    prev() {
      if (!cards.length) return;
      if (focusIndex == null) return focus(order[0]);
      const k = order.indexOf(focusIndex);
      focus(order[(k - 1 + order.length) % order.length]);
    },
    random() { if (cards.length) focus(Math.floor(Math.random() * cards.length)); },
    dispose() {
      cancelAnimationFrame(raf);
      renderer.dispose();
      texCache.forEach(t => t.dispose());
    }
  };
}
