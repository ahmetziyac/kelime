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

function radialSprite(color) {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const x = c.getContext('2d');
  const g = x.createRadialGradient(128, 128, 4, 128, 128, 128);
  g.addColorStop(0, color + 'ff');
  g.addColorStop(0.4, color + '55');
  g.addColorStop(1, color + '00');
  x.fillStyle = g; x.fillRect(0, 0, 256, 256);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export async function createScene(canvas, initialSettings) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  const scene = new THREE.Scene();
  let S = { ...initialSettings };
  let T = THEMES[S.theme];

  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 200);
  let distCur = S.dist, distTarget = S.dist;
  let elevCur = 2.4, elevTarget = 2.4;
  let lookCur = 0.5, lookTarget = 0.5;
  let radiusCur = S.radius, radiusTarget = S.radius;
  let ringVel = 0;
  // düz kart sırası: kartlar yan yana dizilir, odaklanan kart ortaya kayar
  const ROW_GAP = 2.62;
  let rowShift = 0, rowShiftTarget = 0;
  let focusIndex = null, flipped = false, flipCur = 0;
  let dragging = false, moved = 0, lastX = 0, lastY = 0;
  let hoverIndex = null;
  const clock = new THREE.Clock();
  let elapsed = 0;

  scene.fog = new THREE.FogExp2(new THREE.Color(T.bg), S.fog);

  // backdrop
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

  // lights
  scene.add(new THREE.AmbientLight(0x8899bb, 0.7));
  const key = new THREE.DirectionalLight(0xbfd8ff, 1.4); key.position.set(6, 10, 8); scene.add(key);
  const rim = new THREE.PointLight(new THREE.Color(T.accent3), 40, 60); rim.position.set(-10, 4, -8); scene.add(rim);
  const coreLight = new THREE.PointLight(new THREE.Color(T.accent), 50, 40); coreLight.position.set(0, 1, 0); scene.add(coreLight);

  // core
  const coreGroup = new THREE.Group(); coreGroup.position.y = 0.4; coreGroup.visible = false; scene.add(coreGroup);
  const coreMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(T.accent), emissive: new THREE.Color(T.accent), emissiveIntensity: 1.5, roughness: 0.3, metalness: 0.5 });
  const core = new THREE.Mesh(new THREE.IcosahedronGeometry(1.02, 1), coreMat);
  coreGroup.add(core);
  const wireMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(T.accent2), wireframe: true, transparent: true, opacity: 0.22 });
  const wire = new THREE.Mesh(new THREE.IcosahedronGeometry(1.62, 1), wireMat);
  coreGroup.add(wire);

  // aurora sprites
  const auroras = [];
  for (const [col, px, py, pz, sc] of [[T.accent, -16, 7, -26, 42], [T.accent3, 17, 4, -30, 48]]) {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ map: radialSprite(col), transparent: true, opacity: 0.16, blending: THREE.AdditiveBlending, depthWrite: false, fog: false })
    );
    m.position.set(px, py, pz); m.scale.setScalar(sc);
    m.userData.base = [px, py];
    scene.add(m); auroras.push(m);
  }

  // particles
  let particles = null, particles2 = null;
  const particleGroup = new THREE.Group(); scene.add(particleGroup);
  function buildParticles() {
    for (const p of [particles, particles2]) if (p) { particleGroup.remove(p); p.geometry.dispose(); p.material.dispose(); }
    const n = S.particles;
    const mk = (count, size, color, op) => {
      const geo = new THREE.BufferGeometry();
      const pos = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) {
        const r = 13 + Math.random() * 26;
        const th = Math.random() * Math.PI * 2;
        const ph = Math.acos(2 * Math.random() - 1);
        pos[i * 3] = r * Math.sin(ph) * Math.cos(th);
        pos[i * 3 + 1] = (Math.random() - 0.35) * 24;
        pos[i * 3 + 2] = r * Math.sin(ph) * Math.sin(th);
      }
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      const mat = new THREE.PointsMaterial({ size, color: new THREE.Color(color), transparent: true, opacity: op, blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true });
      const pts = new THREE.Points(geo, mat);
      particleGroup.add(pts);
      return pts;
    };
    particles = mk(n, 0.09, T.accent, 0.65);
    particles2 = mk(Math.floor(n * 0.4), 0.14, T.accent2, 0.4);
  }
  buildParticles();

  // grid
  let grid = null;
  function buildGrid() {
    if (grid) { scene.remove(grid); grid.geometry.dispose(); grid.material.dispose(); }
    grid = new THREE.GridHelper(64, 32, new THREE.Color(T.accent), new THREE.Color(T.bg2));
    grid.position.y = -1.95;
    grid.material.transparent = true; grid.material.opacity = 0.35;
    grid.visible = S.grid;
    scene.add(grid);
  }
  buildGrid();

  // card ring
  const ring = new THREE.Group(); scene.add(ring);
  const cardGeo = new THREE.PlaneGeometry(CARD_W, CARD_H);
  let cards = [];
  const texCache = new Map();
  let entries = [];
  let onPick = () => {}, onFlip = () => {}, onWheel = () => {};

  function getTex(entry, u, face, box) {
    const key = `${u}:${entry[0]}:${face}:${S.theme}:${box}`;
    if (!texCache.has(key)) texCache.set(key, makeCardTexture(entry, u, face, S.theme, box));
    return texCache.get(key);
  }

  function setCards(list, boxFn) {
    for (const c of cards) {
      ring.remove(c.holder);
      c.front.material.dispose(); c.back.material.dispose();
    }
    cards = []; entries = list;
    focusIndex = null; flipped = false; flipCur = 0;
    const n = list.length;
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
      holder.rotation.y = 0;
      holder.userData = { slot: i, born: elapsed + i * 0.045, lift: 0, shake: 0, out: 0, scale: 1, pop: 0 };
      ring.add(holder);
      cards.push({ holder, pivot, front, back, item });
    });
    rowShift = rowShiftTarget = 0;
  }

  function refreshBoxes(boxFn) {
    cards.forEach((c, i) => {
      const box = boxFn(c.item);
      c.front.material.map = getTex(c.item.entry, c.item.u, 0, box);
      c.back.material.map = getTex(c.item.entry, c.item.u, 1, box);
      c.front.material.needsUpdate = true;
      c.back.material.needsUpdate = true;
    });
  }

  function applyFraming() {
    const portrait = canvas.clientWidth / canvas.clientHeight < 0.8;
    if (focusIndex != null) {
      distTarget = portrait ? 10.6 : 8.6;
      elevTarget = 0.9;
      lookTarget = 0.35;
    } else {
      distTarget = portrait ? Math.max(S.dist, 16) : S.dist;
      elevTarget = 2.4;
      lookTarget = 0.5;
    }
    // odak uzaklığı kullanıcı ayarına yazılmasın; sadece genel görünümü bildir
    if (focusIndex == null) onWheel(distTarget);
  }

  function focus(i) {
    focusIndex = i;
    flipped = false;
    if (i != null) rowShiftTarget = (i - (cards.length - 1) / 2) * ROW_GAP;
    applyFraming();
    onFlip(false);
  }

  function flip() {
    if (focusIndex == null) return;
    flipped = !flipped;
    onFlip(flipped);
  }

  function flyOut(i) { if (cards[i]) cards[i].holder.userData.out = 0.0001; }
  function shake(i) { if (cards[i]) cards[i].holder.userData.shake = 1; }

  // bursts
  const bursts = [];
  function burst(i, color) {
    const card = cards[i]; if (!card) return;
    const wp = new THREE.Vector3(); card.holder.getWorldPosition(wp);
    const N = 70;
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(N * 3), vel = [];
    for (let k = 0; k < N; k++) {
      pos[k * 3] = wp.x; pos[k * 3 + 1] = wp.y + 0.4; pos[k * 3 + 2] = wp.z;
      const a = Math.random() * Math.PI * 2, b = Math.acos(2 * Math.random() - 1), sp = 2 + Math.random() * 4;
      vel.push(new THREE.Vector3(sp * Math.sin(b) * Math.cos(a), sp * Math.cos(b) + 1.5, sp * Math.sin(b) * Math.sin(a)));
    }
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const mat = new THREE.PointsMaterial({ size: 0.16, color: new THREE.Color(color), transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthWrite: false });
    const pts = new THREE.Points(geo, mat);
    scene.add(pts);
    bursts.push({ pts, vel, life: 0 });
  }

  // postprocessing
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), S.bloom, 0.6, 0.72);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  function applyQuality() {
    const pr = S.quality === 'low' ? 1 : S.quality === 'med' ? Math.min(devicePixelRatio, 1.5) : Math.min(devicePixelRatio, 2);
    renderer.setPixelRatio(pr);
    composer.setPixelRatio(pr);
    resize();
  }

  let lastPortrait = null;
  function resize() {
    const w = canvas.clientWidth || innerWidth, h = canvas.clientHeight || innerHeight;
    renderer.setSize(w, h, false);
    composer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    const portrait = w / h < 0.8;
    if (portrait !== lastPortrait) { lastPortrait = portrait; applyFraming(); }
  }

  function setTheme(id) {
    S.theme = id; T = THEMES[id];
    scene.fog.color.set(T.bg);
    backUniforms.cTop.value.set(T.bg2);
    backUniforms.cBot.value.set(T.bg);
    backUniforms.cGlow.value.set(T.accent);
    coreMat.color.set(T.accent); coreMat.emissive.set(T.accent);
    wireMat.color.set(T.accent2);
    coreLight.color.set(T.accent); rim.color.set(T.accent3);
    auroras[0].material.map.dispose(); auroras[0].material.map = radialSprite(T.accent);
    auroras[1].material.map.dispose(); auroras[1].material.map = radialSprite(T.accent3);
    buildParticles(); buildGrid();
    texCache.forEach(t => t.dispose()); texCache.clear();
    cards.forEach(c => {
      c.front.material.map = getTex(c.item.entry, c.item.u, 0, c.item.box || 0);
      c.back.material.map = getTex(c.item.entry, c.item.u, 1, c.item.box || 0);
    });
  }

  function setSettings(patch) {
    const prev = { ...S };
    S = { ...S, ...patch };
    if (patch.theme && patch.theme !== prev.theme) setTheme(patch.theme);
    if (patch.particles !== undefined && patch.particles !== prev.particles) buildParticles();
    if (patch.grid !== undefined) grid.visible = patch.grid;
    if (patch.fog !== undefined) scene.fog.density = patch.fog;
    if (patch.bloom !== undefined) bloom.strength = patch.bloom;
    if (patch.radius !== undefined) { radiusTarget = patch.radius; buildGrid(); applyFraming(); }
    if (patch.dist !== undefined && focusIndex == null) {
      distTarget = canvas.clientWidth / canvas.clientHeight < 0.8 ? Math.max(patch.dist, 16) : patch.dist;
      onWheel(distTarget);
    }
    if (patch.quality !== undefined) applyQuality();
  }

  // pointer interaction
  const ray = new THREE.Raycaster();
  const ptr = new THREE.Vector2();
  function pick(ev) {
    const r = canvas.getBoundingClientRect();
    ptr.x = ((ev.clientX - r.left) / r.width) * 2 - 1;
    ptr.y = -((ev.clientY - r.top) / r.height) * 2 + 1;
    ray.setFromCamera(ptr, camera);
    const meshes = [];
    for (const c of cards) if (c.userDataOutVisible !== false) meshes.push(c.front, c.back);
    const hit = ray.intersectObjects(meshes, false)[0];
    return hit ? hit.object.userData.index : null;
  }

  canvas.addEventListener('pointerdown', ev => {
    dragging = true; moved = 0; lastX = ev.clientX; lastY = ev.clientY;
    canvas.setPointerCapture(ev.pointerId);
  });
  canvas.addEventListener('pointermove', ev => {
    if (dragging) {
      const dx = ev.clientX - lastX, dy = ev.clientY - lastY;
      moved += Math.abs(dx) + Math.abs(dy);
      lastX = ev.clientX; lastY = ev.clientY;
      if (moved > 4) {
        rowShiftTarget -= dx * 0.022;
        ringVel = -dx * 0.022;
        elevTarget = THREE.MathUtils.clamp(elevTarget + dy * 0.012, 0.4, 7);
        if (focusIndex != null && moved > 30) { focusIndex = null; applyFraming(); }
      }
    } else {
      hoverIndex = pick(ev);
      canvas.style.cursor = hoverIndex != null ? 'pointer' : 'grab';
    }
  });
  canvas.addEventListener('pointerup', ev => {
    dragging = false;
    if (moved < 6) {
      const i = pick(ev);
      if (i != null) onPick(i);
    }
  });
  canvas.addEventListener('pointerleave', () => { hoverIndex = null; });
  canvas.addEventListener('wheel', ev => {
    ev.preventDefault();
    distTarget = THREE.MathUtils.clamp(distTarget + ev.deltaY * 0.012, radiusTarget + 2.4, 20);
    onWheel(distTarget);
  }, { passive: false });

  // main loop
  let raf = 0;
  function tick() {
    raf = requestAnimationFrame(tick);
    const dt = Math.min(clock.getDelta(), 0.05);
    elapsed += dt;

    // kart sırası: yatay kaydırma (odak veya sürükleme)
    if (!dragging && Math.abs(ringVel) > 0.0001) { rowShiftTarget += ringVel; ringVel *= 0.92; }
    const rowMax = Math.max(0, (cards.length - 1) / 2) * ROW_GAP;
    rowShiftTarget = THREE.MathUtils.clamp(rowShiftTarget, -rowMax, rowMax);
    rowShift += (rowShiftTarget - rowShift) * Math.min(1, dt * 7);
    ring.rotation.y = 0;

    radiusCur += (radiusTarget - radiusCur) * Math.min(1, dt * 5);
    distCur += (distTarget - distCur) * Math.min(1, dt * 4.5);
    elevCur += (elevTarget - elevCur) * Math.min(1, dt * 4.5);
    lookCur += (lookTarget - lookCur) * Math.min(1, dt * 4.5);
    camera.position.set(0, elevCur, distCur);
    camera.lookAt(0, lookCur, 0);

    flipCur += ((flipped ? Math.PI : 0) - flipCur) * Math.min(1, dt * 8);

    cards.forEach((c, i) => {
      const ud = c.holder.userData;
      const bornT = THREE.MathUtils.clamp((elapsed - ud.born) / 0.55, 0, 1);
      const ease = 1 - Math.pow(1 - bornT, 3);
      const isFocus = i === focusIndex;
      const isHover = i === hoverIndex && !isFocus;
      const liftT = isFocus ? 0.42 : isHover ? 0.16 : 0;
      ud.lift += (liftT - ud.lift) * Math.min(1, dt * 8);
      ud.pop += ((isFocus ? 1.35 : 0) - ud.pop) * Math.min(1, dt * 6);
      let sc = ease * (isFocus ? 1.14 : isHover ? 1.05 : 1);
      let y = ud.lift + Math.sin(elapsed * 0.8 + i * 1.7) * 0.06;
      let opacity = 1;
      if (ud.out > 0) {
        ud.out += dt;
        const t = Math.min(1, ud.out / 0.55);
        y += t * t * 5;
        sc *= 1 - t * 0.5;
        opacity = 1 - t;
        if (t >= 1) { c.holder.visible = false; ud.out = -1; }
      }
      if (ud.out === -1) opacity = 0;
      ud.shake = Math.max(0, ud.shake - dt * 2.2);
      const sx = Math.sin(elapsed * 46) * 0.09 * ud.shake;
      const x = (i - (cards.length - 1) / 2) * ROW_GAP - rowShift;
      c.holder.position.set(x + sx, y, ud.pop * 0.35);
      c.holder.scale.setScalar(Math.max(0.0001, sc));
      c.pivot.rotation.y = isFocus ? flipCur : 0;
      c.front.material.opacity = opacity;
      c.back.material.opacity = opacity;
    });

    core.rotation.y += dt * 0.3;
    core.rotation.x += dt * 0.12;
    wire.rotation.y -= dt * 0.18;
    wire.rotation.z += dt * 0.07;
    const pulse = 1 + Math.sin(elapsed * 1.5) * 0.05;
    core.scale.setScalar(pulse);
    coreMat.emissiveIntensity = 1.4 + Math.sin(elapsed * 1.5) * 0.45;
    coreLight.intensity = 42 + Math.sin(elapsed * 1.5) * 14;

    particleGroup.rotation.y += dt * 0.012;
    auroras.forEach((a, i) => {
      a.position.x = a.userData.base[0] + Math.sin(elapsed * 0.05 + i * 2) * 4;
      a.position.y = a.userData.base[1] + Math.cos(elapsed * 0.04 + i) * 2;
      a.material.opacity = 0.13 + Math.sin(elapsed * 0.3 + i * 1.4) * 0.04;
    });

    for (let i = bursts.length - 1; i >= 0; i--) {
      const b = bursts[i];
      b.life += dt;
      const pos = b.pts.geometry.attributes.position;
      for (let k = 0; k < b.vel.length; k++) {
        b.vel[k].y -= dt * 3.4;
        pos.array[k * 3] += b.vel[k].x * dt;
        pos.array[k * 3 + 1] += b.vel[k].y * dt;
        pos.array[k * 3 + 2] += b.vel[k].z * dt;
      }
      pos.needsUpdate = true;
      b.pts.material.opacity = Math.max(0, 1 - b.life / 1.1);
      if (b.life > 1.1) {
        scene.remove(b.pts); b.pts.geometry.dispose(); b.pts.material.dispose();
        bursts.splice(i, 1);
      }
    }

    composer.render();
  }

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
    reframe: applyFraming,
    onPick: fn => { onPick = fn; },
    onFlip: fn => { onFlip = fn; },
    onWheel: fn => { onWheel = fn; },
    next() { if (!cards.length) return; focus(((focusIndex ?? -1) + 1) % cards.length); },
    prev() { if (!cards.length) return; focus(((focusIndex ?? 1) - 1 + cards.length) % cards.length); },
    random() { if (cards.length) focus(Math.floor(Math.random() * cards.length)); },
    dispose() {
      cancelAnimationFrame(raf);
      renderer.dispose();
      texCache.forEach(t => t.dispose());
    }
  };
}
