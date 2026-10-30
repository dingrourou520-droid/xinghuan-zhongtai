/* 星环中台 · 3D 神经星环（three.js r147 + UnrealBloom）
 * 复刻 NEURAL 神经星环：三维神经团 + 突触束 + 72×6 能量格 HUD + 文字带 + 扇区环 + 速度线 + 辉光。
 * 映射：中心核 = 我；四个神经团 = 工程 / 业务 / 物业 / 杂项；团里的亮星 = 任务；
 *       能量格 = 未来 24 小时（正上方写入头 = 现在，顺时针往后）；文字带 = 即将到来的步骤；扇区环 = 每条线的件数和进度。
 * 对外：Ring3D.init(host, opts) → bool；Ring3D.update(data)；Ring3D.burst(id)；Ring3D.pulse(id)；Ring3D.cycleMode() → 视角名 */
(function(){
'use strict';
const TAU = Math.PI * 2;
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const wrapPI = a => ((a + Math.PI) % TAU + TAU) % TAU - Math.PI;
const hex3 = h => { const n = parseInt(h.slice(1), 16); return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]; };
const rgba = (h, a) => { const n = parseInt(h.slice(1), 16); return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})`; };
const pad = n => String(n).padStart(2, '0');
function mulberry32(a){ return function(){ a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const R = mulberry32(20261030);                          // 固定种子：每次打开星环长得一样
const rg = () => { let u = 0, v = 0; while (!u) u = R(); while (!v) v = R(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * v); };
const hash = s => { let h = 2166136261; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
const MONO = '"JetBrains Mono","Noto Sans SC","PingFang SC",ui-monospace,monospace';
const CJK = '"Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif';
const BAD = '#ff4d5e';

const NSEG = 72, SA = TAU / NSEG;                        // 72 格 × 20 分钟 = 24 小时
const ND = 4, NCL = 5;                                    // 0 = 核心「我」，1..4 = 四条线
const BG = 5;                                             // 背景灰质的分组
const AF = new Float32Array(32);                          // 每组 (活跃度, 聚焦系数)：0..4 团，5 背景，6..15 突触束
for (let i = 0; i < 16; i++) { AF[i * 2] = .1; AF[i * 2 + 1] = 1; }
const domAng = i => Math.PI / 4 + i * Math.PI / 2 + Math.PI / 2;   // 业务↖ 工程↗ 杂项↘ 物业↙ 由 DOM 顺序决定
const segAng = s => Math.PI / 2 - (s + .5) * SA;          // 第 s 格（0 = 现在）的中心角，顺时针

let THREE, DOM, opts, host, cv, renderer, scene, camera, composer = null, bloomOn = true, world, spin, hud;
let brainLines, brainPts, barcode, tapeRing, ringRing, dashRing, sweep, tickA, tickB, arcsA, arcsB, coreSpr, streaks, dust, hourRing;
let ringCtx, tapeCtx, hourCtx, ringTex, tapeTex, hourTex, SPRITE, sigGeo, trGeo, selMesh;
const CL = [], MEM = [], BUN = [], COL = [];
const RW = 4096, RH = 112, TW = 4096, TH = 32, HW = 2048, HH = 40;
const uOf = th => { let u = 1 - th / TAU; return ((u % 1) + 1) % 1; };
let W = 1, H = 1, pr = 1, fitD = 10, animT = 0, last = 0, ok = false, needsT = 1, boost = 0, sizeGain = 1;
let D = {tasks: [], buckets: [], links: [], filter: null, selId: null, upcoming: [], counts: [0, 0, 0, 0], done: [0, 0, 0, 0], today: 0};
const taskSpr = new Map();                                // id → {s: Sprite, p: Vector3（spin 内坐标）, col}
const domFlash = new Float32Array(NCL), segFlash = new Float32Array(NSEG);
const signals = [], scans = [];

/* ---------- 着色器（与参考一致） ---------- */
const VS_L = `
attribute vec3 col; attribute float grp; attribute float shade;
uniform vec2 af[16]; uniform float uFade; uniform float uGain;
varying vec3 vCol; varying float vA;
void main(){
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vec2 q = af[int(grp + 0.5)];
  float a = clamp(q.x, 0.0, 1.5);
  vec3 lit = mix(col * 1.3 + 0.06, vec3(1.0), 0.2);
  vCol = mix(col, lit, clamp(a, 0.0, 1.0) * 0.35);
  float depth = clamp((-mv.z - uFade) / 5.0, 0.0, 1.0);
  vA = shade * (0.55 + a * 1.3) * (1.0 - depth * 0.5) * q.y * uGain;
  gl_Position = projectionMatrix * mv;
}`;
const FS_L = `varying vec3 vCol; varying float vA; void main(){ gl_FragColor = vec4(vCol, vA); }`;
const VS_P = `
attribute vec3 col; attribute float grp; attribute float sz; attribute float ph;
uniform vec2 af[16]; uniform float uTime; uniform float uPx; uniform float uFade; uniform float uGain;
varying vec3 vCol; varying float vA;
void main(){
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vec2 q = af[int(grp + 0.5)];
  float a = clamp(q.x, 0.0, 1.5);
  float tw = 0.62 + 0.38 * sin(uTime * (0.9 + ph * 2.2) + ph * 40.0);
  vCol = mix(col, col * 1.25 + 0.22, clamp(a, 0.0, 1.0) * 0.3);
  float depth = clamp((-mv.z - uFade) / 5.0, 0.0, 1.0);
  vA = (0.42 + a * 1.1) * tw * (1.0 - depth * 0.55) * q.y * (0.4 + 0.6 * uGain);
  gl_PointSize = max(1.0, sz * uPx * (1.0 + a * 0.55) / -mv.z);
  gl_Position = projectionMatrix * mv;
}`;
const FS_P = `uniform sampler2D map; varying vec3 vCol; varying float vA;
void main(){ vec4 t = texture2D(map, gl_PointCoord); gl_FragColor = vec4(vCol, t.a * vA); }`;
const VS_SIG = `
attribute vec3 col; attribute float sz; attribute float al; uniform float uPx;
varying vec3 vCol; varying float vA;
void main(){
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vCol = col; vA = al;
  gl_PointSize = sz <= 0.0 ? 0.0 : max(1.5, sz * uPx / -mv.z);
  gl_Position = projectionMatrix * mv;
}`;
const VS_ST = `
attribute vec3 dir; attribute float r0; attribute float len; attribute float spd; attribute float endp;
uniform float uTime; uniform float uBoost; varying float vA;
void main(){
  float r = 3.1 + mod(r0 + uTime * spd * (1.0 + uBoost * 2.5), 15.0);
  float rr = r + endp * len * (1.0 + uBoost * 1.6);
  vA = smoothstep(3.1, 4.6, r) * (1.0 - smoothstep(11.0, 18.1, r)) * (0.25 + 0.75 * endp);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(dir * rr, 1.0);
}`;
const FS_ST = `varying float vA; void main(){ gl_FragColor = vec4(0.72, 0.84, 1.0, vA * 0.42); }`;

function spriteTexture(){
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const x = c.getContext('2d'), g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(.18, 'rgba(255,255,255,.85)'); g.addColorStop(.42, 'rgba(255,255,255,.22)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = g; x.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}
function randUnit(){ let x, y, z, d; do { x = R() * 2 - 1; y = R() * 2 - 1; z = R() * 2 - 1; d = x * x + y * y + z * z; } while (d > 1 || d < .01); d = Math.sqrt(d); return new THREE.Vector3(x / d, y / d, z / d); }

/* ---------- 神经团 ---------- */
function buildBrain(){
  const V = THREE.Vector3;
  CL.push(new V(0, 0, 0));
  for (let i = 0; i < ND; i++) { const a = domAng(i), r = 1.08; CL.push(new V(Math.cos(a) * r, Math.sin(a) * r, (i % 2 ? 1 : -1) * .26)); }
  const px = [], py = [], pz = [], ng = [], nc = [], ns = [];
  for (let c = 0; c < NCL; c++) MEM.push([]);
  function addN(x, y, z, g, c, s){
    const r = Math.hypot(x, y, z), lim = 1.8;
    if (r > lim) { const k = (lim - R() * .12) / r; x *= k; y *= k; z *= k; }
    const i = px.length; px.push(x); py.push(y); pz.push(z); ng.push(g); nc.push(c); ns.push(s);
    if (g < NCL) MEM[g].push(i);
    return i;
  }
  for (let c = 0; c < NCL; c++) {
    const C = CL[c], core = c === 0;
    const n = core ? 640 : 820, sig = core ? .2 : .17;
    for (let k = 0; k < (core ? 5 : 3); k++) addN(C.x + rg() * .025, C.y + rg() * .025, C.z + rg() * .025, c, c, core ? .09 : .07);
    const kern = Math.round(n * .4);
    for (let k = 0; k < kern; k++) addN(C.x + rg() * sig, C.y + rg() * sig, C.z + rg() * sig * .9, c, c, .016 + R() * .016);
    const nd = core ? 18 : 15, per = Math.round((n - kern) / nd);
    for (let d = 0; d < nd; d++) {
      const dir = randUnit(), len = core ? .62 + R() * .5 : .4 + R() * .48;
      const perp = randUnit().cross(dir).normalize(), bend = (R() - .5) * .3;
      for (let k = 0; k < per; k++) {
        const u = Math.pow(R(), .8), off = Math.sin(u * Math.PI) * bend, j = .018 + .035 * u;
        addN(C.x + dir.x * len * u + perp.x * off + rg() * j, C.y + dir.y * len * u + perp.y * off + rg() * j, C.z + dir.z * len * u + perp.z * off + rg() * j, c, c, .012 + R() * .012);
      }
    }
  }
  for (let k = 0; k < 3800; k++) {                       // 背景灰质：铺满整个球，让星云连成一片
    let x, y, z; do { x = R() * 2 - 1; y = R() * 2 - 1; z = R() * 2 - 1; } while (x * x + y * y + z * z > 1);
    const dd = Math.hypot(x, y, z) || 1, rr = Math.pow(dd, 1.35) / dd;
    x *= 1.78 * rr; y *= 1.78 * rr; z *= 1.45 * rr;
    let best = 0, bd = 1e9;
    for (let c = 0; c < NCL; c++) { const d = (x - CL[c].x) ** 2 + (y - CL[c].y) ** 2 + (z - CL[c].z) ** 2; if (d < bd) { bd = d; best = c; } }
    addN(x, y, z, BG, best, .009 + R() * .011);
  }
  const N = px.length;
  const ncol = i => { const c = COL[nc[i]], k = ng[i] === BG ? .72 : 1; return [c[0] * k, c[1] * k, c[2] * k]; };

  const CELL = .16, grid = new Map(), key = (a, b, c) => a + ',' + b + ',' + c;
  for (let i = 0; i < N; i++) { const k = key(Math.floor(px[i] / CELL), Math.floor(py[i] / CELL), Math.floor(pz[i] / CELL)); let arr = grid.get(k); if (!arr) grid.set(k, arr = []); arr.push(i); }
  const seen = new Set(), LP = [], LC = [], LG = [], LS = [];
  const seg = (x1, y1, z1, x2, y2, z2, c1, c2, g, s) => { LP.push(x1, y1, z1, x2, y2, z2); LC.push(c1[0], c1[1], c1[2], c2[0], c2[1], c2[2]); LG.push(g, g); LS.push(s, s); };
  for (let i = 0; i < N; i++) {
    const gx = Math.floor(px[i] / CELL), gy = Math.floor(py[i] / CELL), gz = Math.floor(pz[i] / CELL);
    const maxD = ng[i] === BG ? .28 : .22, cand = [];
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
      const arr = grid.get(key(gx + a, gy + b, gz + c)); if (!arr) continue;
      for (const j of arr) { if (j === i) continue; const d = (px[i] - px[j]) ** 2 + (py[i] - py[j]) ** 2 + (pz[i] - pz[j]) ** 2; if (d < maxD * maxD) cand.push([d, j]); }
    }
    cand.sort((p, q) => p[0] - q[0]);
    for (let n = 0; n < Math.min(3, cand.length); n++) {
      const j = cand[n][1], id = Math.min(i, j) * N + Math.max(i, j);
      if (seen.has(id)) continue; seen.add(id);
      const same = ng[i] === ng[j] && ng[i] < NCL;
      seg(px[i], py[i], pz[i], px[j], py[j], pz[j], ncol(i), ncol(j), same ? ng[i] : BG, same ? .55 : .32);
    }
  }
  for (let k = 0; k < 10000; k++) {                      // 远程细丝
    const i = (R() * N) | 0, j = (R() * N) | 0, d = Math.hypot(px[i] - px[j], py[i] - py[j], pz[i] - pz[j]);
    if (d < .22 || d > .6) continue;
    seg(px[i], py[i], pz[i], px[j], py[j], pz[j], ncol(i), ncol(j), BG, .15);
  }
  // 突触束：核心 → 每条线（4 束），线与线之间（6 束，有关联时亮起）
  const pairs = [];
  for (let i = 1; i < NCL; i++) pairs.push([0, i]);
  for (let i = 1; i < NCL; i++) for (let j = i + 1; j < NCL; j++) pairs.push([i, j]);
  pairs.forEach(([a, b], bi) => {
    const g = 6 + bi, strands = [], ns2 = a === 0 ? 10 : 12;
    for (let s = 0; s < ns2; s++) {
      const i0 = MEM[a][(R() * MEM[a].length) | 0], i1 = MEM[b][(R() * MEM[b].length) | 0];
      const p0 = new V(px[i0], py[i0], pz[i0]), p1 = new V(px[i1], py[i1], pz[i1]), mid = p0.clone().add(p1).multiplyScalar(.5);
      let c;
      if (a === 0) c = mid.clone().add(randUnit().multiplyScalar(.14));
      else { const m = Math.hypot(mid.x, mid.y) || .01, push = .2 + R() * .3 + (1 - Math.min(1, m / 1.2)) * .3; c = new V(mid.x + mid.x / m * push, mid.y + mid.y / m * push, mid.z + (R() - .5) * .5); }
      strands.push({p0, c, p1});
      const ca = COL[a], cb = COL[b], S = 12;
      let lx = p0.x, ly = p0.y, lz = p0.z;
      for (let k = 1; k <= S; k++) {
        const u = k / S, v = 1 - u, u0 = (k - 1) / S;
        const x = v * v * p0.x + 2 * v * u * c.x + u * u * p1.x, y = v * v * p0.y + 2 * v * u * c.y + u * u * p1.y, z = v * v * p0.z + 2 * v * u * c.z + u * u * p1.z;
        seg(lx, ly, lz, x, y, z, ca.map((q, t) => q + (cb[t] - q) * u0), ca.map((q, t) => q + (cb[t] - q) * u), g, .16);
        lx = x; ly = y; lz = z;
      }
    }
    BUN.push({a, b, g, strands});
  });

  const uni = {af: {value: AF}, uFade: {value: 8}, uTime: {value: 0}, uPx: {value: 800}, uGain: {value: 1}, map: {value: SPRITE}};
  const lg = new THREE.BufferGeometry();
  lg.setAttribute('position', new THREE.Float32BufferAttribute(LP, 3));
  lg.setAttribute('col', new THREE.Float32BufferAttribute(LC, 3));
  lg.setAttribute('grp', new THREE.Float32BufferAttribute(LG, 1));
  lg.setAttribute('shade', new THREE.Float32BufferAttribute(LS, 1));
  brainLines = new THREE.LineSegments(lg, new THREE.ShaderMaterial({uniforms: uni, vertexShader: VS_L, fragmentShader: FS_L, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending}));
  spin.add(brainLines);
  const pg = new THREE.BufferGeometry(), pos = new Float32Array(N * 3), col = new Float32Array(N * 3), grp = new Float32Array(N), sz = new Float32Array(N), ph = new Float32Array(N);
  for (let i = 0; i < N; i++) { pos[i * 3] = px[i]; pos[i * 3 + 1] = py[i]; pos[i * 3 + 2] = pz[i]; col.set(ncol(i), i * 3); grp[i] = ng[i]; sz[i] = ns[i]; ph[i] = R(); }
  pg.setAttribute('position', new THREE.BufferAttribute(pos, 3)); pg.setAttribute('col', new THREE.BufferAttribute(col, 3));
  pg.setAttribute('grp', new THREE.BufferAttribute(grp, 1)); pg.setAttribute('sz', new THREE.BufferAttribute(sz, 1)); pg.setAttribute('ph', new THREE.BufferAttribute(ph, 1));
  brainPts = new THREE.Points(pg, new THREE.ShaderMaterial({uniforms: uni, vertexShader: VS_P, fragmentShader: FS_P, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending}));
  spin.add(brainPts);

  // 信号脉冲（世界坐标，头亮尾暗）
  const SIGN = 1600;
  sigGeo = new THREE.BufferGeometry();
  sigGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(SIGN * 3), 3).setUsage(THREE.DynamicDrawUsage));
  sigGeo.setAttribute('col', new THREE.BufferAttribute(new Float32Array(SIGN * 3), 3).setUsage(THREE.DynamicDrawUsage));
  sigGeo.setAttribute('sz', new THREE.BufferAttribute(new Float32Array(SIGN), 1).setUsage(THREE.DynamicDrawUsage));
  sigGeo.setAttribute('al', new THREE.BufferAttribute(new Float32Array(SIGN), 1).setUsage(THREE.DynamicDrawUsage));
  const sp = new THREE.Points(sigGeo, new THREE.ShaderMaterial({uniforms: {map: {value: SPRITE}, uPx: uni.uPx}, vertexShader: VS_SIG, fragmentShader: FS_P, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending}));
  sp.frustumCulled = false; world.add(sp);
  // 任务 → 时间格的引线
  trGeo = new THREE.BufferGeometry();
  trGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(4000 * 3), 3).setUsage(THREE.DynamicDrawUsage));
  trGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(4000 * 3), 3).setUsage(THREE.DynamicDrawUsage));
  trGeo.setDrawRange(0, 0);
  const tl = new THREE.LineSegments(trGeo, new THREE.LineBasicMaterial({vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false}));
  tl.frustumCulled = false; world.add(tl);
}

/* ---------- HUD 星环 ---------- */
const lineMat = (op, col) => new THREE.LineBasicMaterial({color: col || 0xd4e8ff, transparent: true, opacity: op, blending: THREE.AdditiveBlending, depthWrite: false});
function circle(r, z, op, n = 320){ const a = new Float32Array(n * 3); for (let i = 0; i < n; i++) { const t = i / n * TAU; a[i * 3] = Math.cos(t) * r; a[i * 3 + 1] = Math.sin(t) * r; a[i * 3 + 2] = z; } const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(a, 3)); return new THREE.LineLoop(g, lineMat(op)); }
function ticks(r, n, len, every, long, op){ const a = []; for (let i = 0; i < n; i++) { const t = i / n * TAU, l = i % every === 0 ? long : len; a.push(Math.cos(t) * r, Math.sin(t) * r, 0, Math.cos(t) * (r + l), Math.sin(t) * (r + l), 0); } const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(a, 3)); return new THREE.LineSegments(g, lineMat(op)); }
function arcs(r, list, op){ const a = []; list.forEach(([t0, t1]) => { const n = Math.max(4, Math.round((t1 - t0) / .02)); for (let i = 0; i < n; i++) { const u0 = t0 + (t1 - t0) * i / n, u1 = t0 + (t1 - t0) * (i + 1) / n; a.push(Math.cos(u0) * r, Math.sin(u0) * r, 0, Math.cos(u1) * r, Math.sin(u1) * r, 0); } }); const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(a, 3)); return new THREE.LineSegments(g, lineMat(op)); }
function polarRing(r0, r1, n, tex, op){
  const pos = [], uv = [], idx = [];
  for (let i = 0; i <= n; i++) { const t = i / n * TAU, u = 1 - i / n; pos.push(Math.cos(t) * r0, Math.sin(t) * r0, 0, Math.cos(t) * r1, Math.sin(t) * r1, 0); uv.push(u, 0, u, 1); }
  for (let i = 0; i < n; i++) { const a = i * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx);
  return new THREE.Mesh(g, new THREE.MeshBasicMaterial({map: tex, transparent: true, opacity: op == null ? 1 : op, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide}));
}
function canvasTex(w, h){ const c = document.createElement('canvas'); c.width = w; c.height = h; const t = new THREE.CanvasTexture(c); t.anisotropy = renderer.capabilities.getMaxAnisotropy(); return [c.getContext('2d'), t]; }

function buildHud(){
  hud = new THREE.Group(); world.add(hud);
  hud.add(circle(1.9, 0, .55)); hud.add(circle(1.885, 0, .2));
  tickA = ticks(1.915, 240, .016, 10, .034, .55); hud.add(tickA);
  { // 写入头 = 现在
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute([0, 1.962, .01, -.026, 1.936, .01, .026, 1.936, .01], 3));
    hud.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({color: 0xa6f1ff, transparent: true, opacity: .95, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide})));
  }
  { // 72 格 × 6 道能量格：未来 24 小时，第 0 格在正上方，顺时针往后
    const w = SA * .58, pos = [], col = [], idx = [];
    for (let s = 0; s < NSEG; s++) for (let k = 0; k < 6; k++) {
      const a0 = segAng(s) - w / 2, a1 = a0 + w, r0 = 1.965 + k * .033, r1 = r0 + .02, b = pos.length / 3;
      pos.push(Math.cos(a0) * r0, Math.sin(a0) * r0, 0, Math.cos(a1) * r0, Math.sin(a1) * r0, 0, Math.cos(a0) * r1, Math.sin(a0) * r1, 0, Math.cos(a1) * r1, Math.sin(a1) * r1, 0);
      for (let q = 0; q < 4; q++) col.push(.1, .1, .1);
      idx.push(b, b + 1, b + 2, b + 2, b + 1, b + 3);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage)); g.setIndex(idx);
    barcode = new THREE.Mesh(g, new THREE.MeshBasicMaterial({vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide}));
    hud.add(barcode);
  }
  hud.add(circle(2.165, .12, .3)); hud.add(circle(2.165, -.12, .3));     // 圆柱框
  { const a = []; for (let i = 0; i < 90; i++) { const t = i / 90 * TAU; a.push(Math.cos(t) * 2.165, Math.sin(t) * 2.165, .12, Math.cos(t) * 2.165, Math.sin(t) * 2.165, -.12); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(a, 3)); hud.add(new THREE.LineSegments(g, lineMat(.14))); }
  { // 雷达扫描弧
    const n = 60, a = [], c = []; for (let i = 0; i < n; i++) { const t0 = i / n * .75, t1 = (i + 1) / n * .75; a.push(Math.cos(t0) * 1.87, Math.sin(t0) * 1.87, .005, Math.cos(t1) * 1.87, Math.sin(t1) * 1.87, .005); const k = Math.pow(i / n, 2.2); c.push(.65 * k, .95 * k, k, .65 * k, .95 * k, k); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(a, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(c, 3));
    sweep = new THREE.LineSegments(g, new THREE.LineBasicMaterial({vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false})); hud.add(sweep);
  }
  // 时刻刻度带（静止，跟能量格对齐）
  [hourCtx, hourTex] = canvasTex(HW, HH);
  hourRing = polarRing(1.74, 1.86, 360, hourTex, .9); hourRing.position.z = .004; hud.add(hourRing);
  // 文字带：即将到来的步骤
  [tapeCtx, tapeTex] = canvasTex(TW, TH);
  tapeRing = polarRing(2.18, 2.28, 360, tapeTex, .85); tapeRing.position.z = .03; hud.add(tapeRing);
  // 扇区环：四条线，跟着神经团一起转
  [ringCtx, ringTex] = canvasTex(RW, RH);
  ringRing = polarRing(2.31, 2.69, 512, ringTex, 1); ringRing.position.z = -.04; spin.add(ringRing);
  { // 虚线轨
    const dc = document.createElement('canvas'); dc.width = 2048; dc.height = 8; const x = dc.getContext('2d'); x.fillStyle = '#fff';
    for (let p = 0; p < 2048;) { const w = 4 + R() * 40, gap = 3 + R() * 22; if (R() < .82) { x.globalAlpha = .3 + R() * .6; x.fillRect(p, 1, w, 6); } p += w + gap; }
    dashRing = polarRing(2.71, 2.73, 360, new THREE.CanvasTexture(dc), .55); dashRing.position.z = -.07; hud.add(dashRing);
  }
  tickB = ticks(2.765, 360, .015, 10, .035, .42); tickB.position.z = -.1; hud.add(tickB);
  hud.add(circle(2.76, -.1, .25));
  arcsA = arcs(2.85, [[.1, .9], [1.3, 1.5], [2.2, 3.4], [3.9, 4.2], [4.6, 5.8]], .45); arcsA.position.z = -.14; hud.add(arcsA);
  arcsB = arcs(2.91, [[.5, .62], [1.0, 2.1], [2.7, 2.8], [3.2, 4.4], [5.1, 5.3], [5.6, 6.1]], .3); arcsB.position.z = -.18; hud.add(arcsB);
  coreSpr = new THREE.Sprite(new THREE.SpriteMaterial({map: SPRITE, color: 0xcfe0ff, transparent: true, opacity: .16, blending: THREE.AdditiveBlending, depthWrite: false}));
  coreSpr.scale.setScalar(2.5); world.add(coreSpr);
  for (let k = 0; k < 4; k++) { const m = new THREE.Mesh(new THREE.RingGeometry(.93, 1, 64), new THREE.MeshBasicMaterial({color: 0x45e6f5, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide})); m.visible = false; spin.add(m); scans.push({m, t: 9}); }
  selMesh = new THREE.Mesh(new THREE.RingGeometry(.86, 1, 48), new THREE.MeshBasicMaterial({color: 0xffffff, transparent: true, opacity: .85, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide}));
  selMesh.visible = false; spin.add(selMesh);
}

function buildSky(){
  const n = 260, dir = [], r0 = [], len = [], spd = [], endp = [], pos = [];
  for (let i = 0; i < n; i++) {
    let d; if (R() < .78) { const t = R() * TAU, e = (R() - .5) * .9; d = [Math.cos(t) * Math.cos(e), Math.sin(t) * Math.cos(e), Math.sin(e)]; } else { const u = randUnit(); d = [u.x, u.y, u.z]; }
    const r = R() * 15, l = .2 + R() * .9, s = .25 + R() * .7;
    for (let e = 0; e < 2; e++) { dir.push(...d); r0.push(r); len.push(l); spd.push(s); endp.push(e); pos.push(0, 0, 0); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('dir', new THREE.Float32BufferAttribute(dir, 3));
  g.setAttribute('r0', new THREE.Float32BufferAttribute(r0, 1)); g.setAttribute('len', new THREE.Float32BufferAttribute(len, 1));
  g.setAttribute('spd', new THREE.Float32BufferAttribute(spd, 1)); g.setAttribute('endp', new THREE.Float32BufferAttribute(endp, 1));
  streaks = new THREE.LineSegments(g, new THREE.ShaderMaterial({uniforms: {uTime: {value: 0}, uBoost: {value: 0}}, vertexShader: VS_ST, fragmentShader: FS_ST, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending}));
  streaks.frustumCulled = false; scene.add(streaks);
  const dn = 1200, dp = new Float32Array(dn * 3);
  for (let i = 0; i < dn; i++) { const u = randUnit(), r = 7 + R() * 26; dp[i * 3] = u.x * r; dp[i * 3 + 1] = u.y * r; dp[i * 3 + 2] = u.z * r; }
  const dg = new THREE.BufferGeometry(); dg.setAttribute('position', new THREE.BufferAttribute(dp, 3));
  dust = new THREE.Points(dg, new THREE.PointsMaterial({size: .06, map: SPRITE, color: 0x7f93b0, transparent: true, opacity: .55, blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true}));
  scene.add(dust);
}

/* ---------- 画布纹理 ---------- */
function drawAt(c, w, x, y, flip, fn){ for (const xx of [x, x - w, x + w]) { if (xx < -420 || xx > w + 420) continue; c.save(); c.translate(xx, y); if (flip) c.rotate(Math.PI); fn(c); c.restore(); } }
function drawRing(){
  const c = ringCtx; c.clearRect(0, 0, RW, RH);
  c.fillStyle = 'rgba(200,225,255,.22)';
  for (let x = 0; x < RW; x += 16) c.fillRect(x, 2, 1.5, x % 128 === 0 ? 9 : 4);
  c.fillRect(0, 44, RW, 1);
  const sw = RW / 4;
  DOM.forEach((d, i) => {
    const th = domAng(i), flip = Math.sin(th + spin.rotation.z) < -1e-4, n = D.counts[i] || 0, dn = D.done[i] || 0;
    const on = D.filter == null || D.filter === i, f = clamp(domFlash[i + 1], 0, 1);
    drawAt(c, RW, uOf(th) * RW, 70, flip, q => {
      const w = sw * .9;
      if (f > .02) { q.fillStyle = rgba(d.col, .14 * f); q.fillRect(-w / 2, -30, w, 62); }
      q.fillStyle = 'rgba(200,225,255,.14)'; q.fillRect(-w / 2, 26, w, 4);
      q.fillStyle = rgba(d.col, on ? .95 : .35); q.fillRect(-w / 2, 26, w * (n + dn ? dn / (n + dn) : 0), 4);
      q.fillRect(-w / 2, -24, 3, 46);
      q.textBaseline = 'middle'; q.textAlign = 'left';
      q.font = `800 26px ${MONO}`; q.fillStyle = on ? '#ffffff' : 'rgba(225,236,250,.45)';
      q.fillText(d.k, -w / 2 + 16, -9);
      const kw = q.measureText(d.k).width;
      q.font = `500 22px ${CJK}`; q.fillStyle = on ? rgba(d.col, 1) : 'rgba(225,236,250,.4)';
      q.fillText(d.zh, -w / 2 + 28 + kw, -8);
      q.font = `500 16px ${MONO}`; q.fillStyle = 'rgba(200,220,240,.62)';
      q.fillText(`LIVE ${n} · DONE ${dn}`, -w / 2 + 16, 13);
      q.textAlign = 'right';
      for (let p = 0; p < Math.min(8, n); p++) { q.fillStyle = rgba(d.col, .85); q.fillRect(w / 2 - 14 - p * 12, 8, 8, 8); }
    });
  });
  ringTex.needsUpdate = true;
}
function drawTape(){
  const c = tapeCtx; c.clearRect(0, 0, TW, TH);
  c.font = `500 18px ${MONO}`; c.textBaseline = 'middle';
  const items = D.upcoming.length ? D.upcoming : ['NEXUS RING · 未来 24 小时没有节点'];
  let x = 6, k = 0;
  while (x < TW && k < 200) {
    const s = items[k % items.length]; k++;
    c.fillStyle = 'rgba(166,241,255,.85)'; c.fillRect(x, 9, 2, 14);
    c.fillStyle = 'rgba(225,236,250,.8)'; c.fillText(s, x + 10, 16.5);
    x += c.measureText(s).width + 40;
    c.fillStyle = 'rgba(200,225,255,.3)'; for (let t = 0; t < 4; t++) c.fillRect(x - 26 + t * 5, 14, 2, 5);
  }
  tapeTex.needsUpdate = true;
}
/* 时刻刻度：每个整点贴在它对应的能量格旁边；正上方写 NOW */
function drawHours(){
  const c = hourCtx; c.clearRect(0, 0, HW, HH);
  const now = Date.now(), d = new Date(now);
  c.textBaseline = 'middle'; c.textAlign = 'center';
  const put = (th, s, hl) => drawAt(c, HW, uOf(th) * HW, 20, Math.sin(th) < -.05, q => {
    q.font = `${hl ? 700 : 500} ${hl ? 20 : 17}px ${MONO}`; q.fillStyle = hl ? 'rgba(166,241,255,1)' : 'rgba(205,220,245,.7)'; q.fillText(s, 0, 0);
  });
  put(Math.PI / 2, 'NOW', true);
  d.setMinutes(0, 0, 0);
  for (let h = 1; h <= 24; h++) {
    const t = +d + h * 36e5, s = (t - now) / 12e5;      // 第几格
    if (s < .8 || s > 71.2) continue;
    const hr = new Date(t).getHours();
    if (hr % 3 && s > 9) continue;                      // 近处每小时一个，远处每 3 小时
    put(Math.PI / 2 - s * SA, pad(hr), false);
  }
  hourTex.needsUpdate = true;
}

/* ---------- 相机 ---------- */
const MODES = [{id: 'orbit', zh: '环绕'}, {id: 'front', zh: '正视'}, {id: 'tilt', zh: '斜看'}, {id: 'close', zh: '贴近'}];
let modeI = 0;
const cam = {pos: null, tgt: null, want: null, wantT: null, yaw: 0, pitch: 0, zoom: 1, userT: 0};
function camWant(t){
  const Dd = fitD * cam.zoom;
  let az = 0, el = 0, r = Dd, tx = 0, ty = 0;
  switch (MODES[modeI].id) {
    case 'orbit': az = .42 * Math.sin(t * .07); el = .2 + .12 * Math.sin(t * .051); break;
    case 'front': az = .03 * Math.sin(t * .13); el = .025 * Math.cos(t * .11); break;
    case 'tilt':  az = .8 + .06 * Math.sin(t * .09); el = .28 + .05 * Math.sin(t * .07); break;
    case 'close': az = 1.02 + .12 * Math.sin(t * .05); el = -.16 + .07 * Math.sin(t * .07); r = Dd * .5; tx = .9; ty = .3; break;
  }
  az += cam.yaw; el = clamp(el + cam.pitch, -1.25, 1.25);
  cam.want.set(r * Math.sin(az) * Math.cos(el) + tx, r * Math.sin(el) + ty, r * Math.cos(az) * Math.cos(el));
  cam.wantT.set(tx, ty, 0);
}

/* ---------- 任务星点 ---------- */
function taskLocal(id, di){
  const C = CL[di + 1], h = hash(id), a = (h % 1000) / 1000 * TAU, b = ((h >> 10) % 1000) / 1000 * Math.PI - Math.PI / 2, r = .1 + ((h >> 20) % 1000) / 1000 * .24;
  return new THREE.Vector3(C.x + Math.cos(a) * Math.cos(b) * r, C.y + Math.sin(a) * Math.cos(b) * r, C.z + Math.sin(b) * r * .8);
}
function syncTasks(){
  const keep = new Set();
  D.tasks.forEach(t => {
    keep.add(t.id);
    let o = taskSpr.get(t.id);
    if (!o) {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({map: SPRITE, color: 0xffffff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false}));
      o = {s, p: taskLocal(t.id, t.domain)}; s.position.copy(o.p); spin.add(s); taskSpr.set(t.id, o);
    }
    o.t = t; o.col = hex3(t.late ? BAD : DOM[t.domain].col);
  });
  taskSpr.forEach((o, id) => { if (!keep.has(id)) { spin.remove(o.s); o.s.material.dispose(); taskSpr.delete(id); } });
}

/* ---------- 信号 ---------- */
const tmpA = () => new THREE.Vector3();
function bezier(p0, c, p1){ return (u, out) => { const v = 1 - u; return out.set(v * v * p0.x + 2 * v * u * c.x + u * u * p1.x, v * v * p0.y + 2 * v * u * c.y + u * u * p1.y, v * v * p0.z + 2 * v * u * c.z + u * u * p1.z); }; }
/* local = 曲线在 spin 内（随神经团转），否则在世界坐标 */
function send(path, col, dur, opt = {}){
  if (signals.length > 60) return;
  signals.push({path, col, dur, u: 0, local: !!opt.local, sz: opt.sz || .085, tr: opt.tr || 7, gap: opt.gap || .028, cb: opt.cb});
}
function bundleTo(di){ return BUN.find(b => b.a === 0 && b.b === di + 1); }
function coreToTask(o, col, cb){
  const b = bundleTo(o.t.domain), s = b.strands[(Math.random() * b.strands.length) | 0];
  send(bezier(s.p0, s.c, o.p), col, 1.3, {local: true, cb});
}
function taskToTime(o){
  const t = o.t; if (t.nextSeg < 0) return;
  const p0 = spin.localToWorld(o.p.clone()), th = segAng(t.nextSeg), p1 = new THREE.Vector3(Math.cos(th) * 1.965, Math.sin(th) * 1.965, 0);
  const m = p0.clone().add(p1).multiplyScalar(.5); m.z += .35;
  send(bezier(p0, m, p1), hex3(DOM[t.domain].col), 1.6, {sz: .07, cb: () => { segFlash[t.nextSeg] = 1; }});
}
let sigTmp = null;
function writeSignals(){
  const P = sigGeo.attributes.position.array, C = sigGeo.attributes.col.array, S = sigGeo.attributes.sz.array, A = sigGeo.attributes.al.array;
  let n = 0; const max = S.length;
  for (const s of signals) {
    for (let k = 0; k < s.tr && n < max; k++) {
      const u = s.u - k * s.gap; if (u < 0 || u > 1) continue;
      s.path(u, sigTmp); if (s.local) spin.localToWorld(sigTmp);
      P[n * 3] = sigTmp.x; P[n * 3 + 1] = sigTmp.y; P[n * 3 + 2] = sigTmp.z;
      const w = k === 0 ? .45 : 0;
      C[n * 3] = s.col[0] + (1 - s.col[0]) * w; C[n * 3 + 1] = s.col[1] + (1 - s.col[1]) * w; C[n * 3 + 2] = s.col[2] + (1 - s.col[2]) * w;
      S[n] = s.sz * (1 - k / s.tr * .7); A[n] = 1 - k / s.tr; n++;
    }
  }
  for (let i = n; i < Math.min(max, n + 80); i++) S[i] = 0;
  ['position', 'col', 'sz', 'al'].forEach(k => sigGeo.attributes[k].needsUpdate = true);
  sigGeo.setDrawRange(0, n);
}
function scanAt(p){ const s = scans.find(x => !x.m.visible); if (!s) return; s.m.visible = true; s.t = 0; s.m.position.copy(p); }

/* ---------- 每帧 ---------- */
let sigAcc = 0;
let wp = null;
function updateScene(dt){
  const nowSel = D.selId;
  // 活跃度：团里任务越多越亮，今天要做的越多脉冲越快
  for (let i = 0; i < NCL; i++) {
    let t;
    if (i === 0) t = .42 + .1 * Math.sin(animT * 2.2) + Math.min(.4, D.today * .04);
    else { const n = D.counts[i - 1] || 0; t = n ? .3 + Math.min(.5, n * .08) + .2 * Math.sin(animT * (3 + n) + i * 1.7) : .06; }
    t += domFlash[i] * 1.4;
    AF[i * 2] += (t - AF[i * 2]) * (1 - Math.exp(-dt * 6));
  }
  AF[BG * 2] = .16 + boost * .12;
  BUN.forEach(b => {                                     // 核心束：该线有今天的事就亮；线间束：两条线之间有关联就亮
    const lk = b.a === 0 ? (D.counts[b.b - 1] ? .25 : .05) : (D.links.some(([x, y]) => (x === b.a - 1 && y === b.b - 1) || (x === b.b - 1 && y === b.a - 1)) ? .45 + .25 * Math.sin(animT * 3) : .03);
    AF[b.g * 2] += (lk - AF[b.g * 2]) * (1 - Math.exp(-dt * 3));
  });
  for (let g = 0; g < 16; g++) {                          // 聚焦：只看某条线时，其它压暗
    let tgt = 1;
    if (D.filter != null) {
      const f = D.filter + 1;
      if (g < NCL) tgt = g === f ? 1 : .18; else if (g === BG) tgt = .35;
      else { const b = BUN[g - 6]; tgt = b && (b.a === f || b.b === f) ? 1.4 : .1; }
    }
    AF[g * 2 + 1] += (tgt - AF[g * 2 + 1]) * (1 - Math.exp(-dt * 4));
  }
  for (let i = 0; i < NCL; i++) domFlash[i] *= Math.exp(-dt * 2.2);
  boost *= Math.exp(-dt * .9);
  const u = brainLines.material.uniforms;
  u.uTime.value = animT; u.uFade.value = camera.position.length() - 1.7;
  u.uGain.value += ((bloomOn && composer ? .62 : 1) * sizeGain - u.uGain.value) * (1 - Math.exp(-dt * 4));

  spin.rotation.z = animT * .035;                         // 约 3 分钟一圈
  tickA.rotation.z = animT * .02; tickB.rotation.z = -animT * .008;
  tapeRing.rotation.z = -animT * .028; dashRing.rotation.z = animT * .05;
  arcsA.rotation.z = animT * .09; arcsB.rotation.z = -animT * .06;
  sweep.rotation.z = -animT * .85;

  // 能量格：有节点的格按领域着色、充能；逾期红；两道充能波反向扫过；第 0 格（现在）呼吸
  const bc = barcode.geometry.attributes.color.array;
  for (let s = 0; s < NSEG; s++) {
    const items = D.buckets[s] || [], th = segAng(s);
    const w = Math.exp(-(wrapPI(th - animT * .42) ** 2) / .045) + Math.exp(-(wrapPI(th + animT * .27 + 2.1) ** 2) / .03);
    const load = items.length ? .5 + Math.min(.5, items.length * .2) : .08;
    const jit = load * (.55 + .45 * Math.sin(animT * (1.1 + ((s * 7) % 6) * .22) + s * 2.3)) * 1.8;
    const lit = Math.min(6, items.length * 2.2 + jit + w * 2.2 + (s === 0 ? 2.5 : 0));
    const first = items[0], fc = first == null ? null : hex3(first === 'late' ? BAD : DOM[first].col);
    const dim = first != null && first !== 'late' && D.filter != null && D.filter !== first;
    for (let k = 0; k < 6; k++) {
      const on = clamp(lit - (5 - k), 0, 1);
      let r = .78, g = .9, b = 1;
      if (fc && !dim) { r = fc[0]; g = fc[1]; b = fc[2]; }
      let br = .07 + on * (s === 0 ? .75 + .25 * Math.sin(animT * 6) : .85) * (1 + w * .6) * (dim ? .3 : 1);
      const fl = segFlash[s]; if (fl > .01) br = Math.max(br, fl * 1.5);
      for (let q = 0; q < 4; q++) { const o = ((s * 6 + k) * 4 + q) * 3; bc[o] = r * br; bc[o + 1] = g * br; bc[o + 2] = b * br; }
    }
    segFlash[s] *= Math.exp(-dt * 3.2);
  }
  barcode.geometry.attributes.color.needsUpdate = true;

  // 任务星点：越急越大，逾期红色闪烁，选中加白圈
  selMesh.visible = false;
  taskSpr.forEach(o => {
    const t = o.t, on = D.filter == null || D.filter === t.domain, sel = t.id === nowSel;
    const pulse = t.late ? .55 + .45 * Math.sin(animT * 8) : .8 + .2 * Math.sin(animT * 2 + hash(t.id) % 7);
    o.s.material.color.setRGB(o.col[0], o.col[1], o.col[2]);
    o.s.material.opacity = (on || sel ? 1 : .12) * pulse;
    o.s.scale.setScalar((.13 + t.urg * .14) * (sel ? 1.5 : 1));
    if (sel) { selMesh.visible = true; selMesh.position.copy(o.p); selMesh.scale.setScalar(.11 + .015 * Math.sin(animT * 4)); selMesh.quaternion.copy(camera.quaternion); }
  });

  // 引线：每个任务 → 下一步所在的时间格（选中的任务画出整条工作流）
  const TP = trGeo.attributes.position.array, TC = trGeo.attributes.color.array; let tn = 0;
  const addCurve = (p0, p1, col, a) => {
    const m = p0.clone().add(p1).multiplyScalar(.5); m.z += .35; const f = bezier(p0, m, p1), A = new THREE.Vector3(), B = new THREE.Vector3();
    for (let k = 0; k < 14 && tn < 3990; k++) { f(k / 14, A); f((k + 1) / 14, B); const fa = a * (.35 + .65 * (k / 14));
      TP.set([A.x, A.y, A.z, B.x, B.y, B.z], tn * 3); TC.set([col[0] * fa, col[1] * fa, col[2] * fa, col[0] * fa, col[1] * fa, col[2] * fa], tn * 3); tn += 2; }
  };
  taskSpr.forEach(o => {
    const t = o.t, sel = t.id === nowSel, on = D.filter == null || D.filter === t.domain;
    if (!on && !sel) return;
    const p0 = spin.localToWorld(wp.copy(o.p)).clone();
    const segs = sel ? t.segs : (t.nextSeg >= 0 ? [t.nextSeg] : []);
    segs.forEach(s => { const th = segAng(s); addCurve(p0, new THREE.Vector3(Math.cos(th) * 1.96, Math.sin(th) * 1.96, 0), o.col, sel ? .9 : .32); });
  });
  D.links.forEach(([, , ia, ib]) => {                     // 同人 / 同地：两颗星之间的白色细线
    const a = taskSpr.get(ia), b = taskSpr.get(ib); if (!a || !b) return;
    const p0 = spin.localToWorld(wp.copy(a.p)).clone(), p1 = spin.localToWorld(wp.copy(b.p)).clone();
    addCurve(p0, p1, [.85, .92, 1], .35 + .15 * Math.sin(animT * 2));
  });
  trGeo.attributes.position.needsUpdate = true; trGeo.attributes.color.needsUpdate = true; trGeo.setDrawRange(0, tn);

  // 信号：定时从核心派一束到某个任务，再沿引线落到它的时间格
  if ((sigAcc += dt) > 1.1 && taskSpr.size) {
    sigAcc = 0;
    const list = [...taskSpr.values()].filter(o => D.filter == null || D.filter === o.t.domain);
    if (list.length) { const o = list[(Math.random() * list.length) | 0]; coreToTask(o, o.col, () => { domFlash[o.t.domain + 1] = Math.max(domFlash[o.t.domain + 1], .5); taskToTime(o); }); }
  }
  for (let i = signals.length - 1; i >= 0; i--) {
    const s = signals[i]; s.u += dt / s.dur;
    if (s.u >= 1 && !s.done) { s.done = true; if (s.cb) s.cb(); }
    if (s.u >= 1 + s.tr * s.gap) signals.splice(i, 1);
  }
  writeSignals();
  scans.forEach(s => { if (!s.m.visible) return; s.t += dt; const k = s.t / 1.2; if (k >= 1) { s.m.visible = false; return; } s.m.scale.setScalar(.07 + .38 * k); s.m.material.opacity = (1 - k) * .9; s.m.quaternion.copy(camera.quaternion); });
  coreSpr.material.opacity = .1 + AF[0] * .14 + boost * .05;
  streaks.material.uniforms.uTime.value = animT; streaks.material.uniforms.uBoost.value = boost;
  dust.rotation.y = animT * .004; dust.rotation.x = animT * .002;
}

let uiAcc = 0, hourAcc = 99, fps = 60, fpsN = 0, fpsT = 0, lowT = 0;
function frame(now){
  requestAnimationFrame(frame);
  if (document.hidden || !ok) { last = now; return; }
  const real = (now - last) / 1000, dt = Math.min(.1, real); last = now;
  animT += dt;
  if ((uiAcc += dt) > .5) { uiAcc = 0; drawRing(); }
  if ((hourAcc += dt) > 30) { hourAcc = 0; drawHours(); }
  if (cam.userT > 0) cam.userT -= dt; else { cam.yaw *= Math.exp(-dt * .5); cam.pitch *= Math.exp(-dt * .5); }
  camWant(animT);
  const k = 1 - Math.exp(-dt * 1.5);
  cam.pos.lerp(cam.want, k); cam.tgt.lerp(cam.wantT, k);
  camera.position.copy(cam.pos); camera.lookAt(cam.tgt);
  updateScene(dt);
  if (bloomOn && composer) composer.render(); else renderer.render(scene, camera);
  fpsN++; fpsT += Math.min(real, 2);                     // 手机持续掉帧：先降清晰度，再关辉光
  if (fpsT >= 1) {
    fps = Math.round(fpsN / fpsT); fpsN = 0; fpsT = 0;
    lowT = fps < 28 ? lowT + 1 : 0;
    if (lowT >= 3) { lowT = 0; if (pr > 1) { pr = 1; layout(); } else if (bloomOn) bloomOn = false; }
  }
}

function layout(){
  const r = host.getBoundingClientRect();
  W = Math.max(1, r.width); H = Math.max(1, r.height);
  renderer.setPixelRatio(pr); renderer.setSize(W, H, false);
  if (composer) { composer.setPixelRatio(pr); composer.setSize(W, H); }
  camera.aspect = W / H;
  const t = Math.tan(camera.fov * Math.PI / 360), Rr = 2.2 * (opts.fit || 1);               // 手机竖屏：让能量格贴近屏幕边，外圈装饰弧允许略出画
  fitD = Math.max(Rr * H / (.97 * W * t), Rr / (.97 * t));
  camera.updateProjectionMatrix();
  brainLines.material.uniforms.uPx.value = H * pr / (2 * t);
  sizeGain = clamp(Rr * H / (fitD * t) / 900, .45, 1);
}

/* ---------- 交互：单指拖动转 3D 视角，双指缩放，点星看任务，点团只看这条线 ---------- */
const v3 = () => new THREE.Vector3();
function screenOf(p, local){ const v = v3().copy(p); if (local) spin.localToWorld(v); v.project(camera); return [(v.x + 1) / 2 * W, (1 - v.y) / 2 * H, v.z]; }
function pick(x, y){
  let best = null, bd = 30;
  taskSpr.forEach(o => { if (D.filter != null && D.filter !== o.t.domain) return; const [sx, sy, sz] = screenOf(o.p, true); if (sz > 1) return; const d = Math.hypot(sx - x, sy - y); if (d < bd) { bd = d; best = {task: o.t.id}; } });
  if (best) return best;
  bd = 64;
  CL.forEach((p, i) => { const [sx, sy] = screenOf(p, true), d = Math.hypot(sx - x, sy - y); if (d < (i === 0 ? 40 : bd)) { bd = d; best = {dom: i === 0 ? null : i - 1}; } });
  return best;
}
function bindInput(){
  const pts = new Map(); let drag = null, pinch = null;
  cv.addEventListener('pointerdown', e => {
    pts.set(e.pointerId, {x: e.clientX, y: e.clientY});
    try { cv.setPointerCapture(e.pointerId); } catch (_) {}
    if (pts.size === 1) drag = {x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, moved: false};
    else if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = {d: Math.hypot(a.x - b.x, a.y - b.y), z: cam.zoom}; drag = null; }
  });
  cv.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, {x: e.clientX, y: e.clientY});
    if (pinch && pts.size === 2) { const [a, b] = [...pts.values()]; cam.zoom = clamp(pinch.z * pinch.d / Math.max(10, Math.hypot(a.x - b.x, a.y - b.y)), .45, 1.6); cam.userT = 8; return; }
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y; drag.x = e.clientX; drag.y = e.clientY;
    if (Math.abs(e.clientX - drag.sx) + Math.abs(e.clientY - drag.sy) > 6) drag.moved = true;
    if (drag.moved) { cam.yaw -= dx * .008; cam.pitch += dy * .006; cam.userT = 8; }
  });
  const up = e => {
    pts.delete(e.pointerId);
    if (pts.size < 2) pinch = null;
    if (!drag || e.type === 'pointercancel') { drag = null; return; }
    const was = drag.moved; drag = null;
    if (was) return;
    const r = cv.getBoundingClientRect(), hit = pick(e.clientX - r.left, e.clientY - r.top);
    if (hit && hit.task) opts.onTask(hit.task);
    else if (hit) opts.onDomain(hit.dom);
  };
  cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
  cv.addEventListener('wheel', e => { e.preventDefault(); cam.zoom = clamp(cam.zoom * Math.exp(e.deltaY * .0012), .45, 1.6); cam.userT = 4; }, {passive: false});
  cv.addEventListener('dblclick', () => { cam.yaw = cam.pitch = 0; cam.zoom = 1; });
}

/* ---------- 对外 ---------- */
window.Ring3D = {
  init(el, o){
    try {
      THREE = window.THREE; if (!THREE) throw new Error('three.js 没加载');
      host = el; opts = o; DOM = o.domains;
      COL.push([.92, .95, 1]); DOM.forEach(d => COL.push(hex3(d.col)));
      cv = document.createElement('canvas'); cv.className = 'gl'; host.appendChild(cv);
      renderer = new THREE.WebGLRenderer({canvas: cv, antialias: true, alpha: true, powerPreference: 'high-performance'});
      renderer.setClearColor(0x000000, 0);
      pr = Math.min(window.devicePixelRatio || 1, 2);
      scene = new THREE.Scene();
      camera = new THREE.PerspectiveCamera(38, 1, .05, 200);
      cam.pos = new THREE.Vector3(0, .4, 14); cam.tgt = new THREE.Vector3(); cam.want = new THREE.Vector3(); cam.wantT = new THREE.Vector3();
      world = new THREE.Group(); scene.add(world);
      spin = new THREE.Group(); world.add(spin);
      SPRITE = spriteTexture(); sigTmp = new THREE.Vector3(); wp = new THREE.Vector3();
      buildBrain(); buildHud(); buildSky();
      if (THREE.EffectComposer && THREE.UnrealBloomPass && THREE.RenderPass) {
        composer = new THREE.EffectComposer(renderer);
        composer.addPass(new THREE.RenderPass(scene, camera));
        composer.addPass(new THREE.UnrealBloomPass(new THREE.Vector2(512, 512), .62, .42, .3));
      } else bloomOn = false;
      layout(); bindInput();
      addEventListener('resize', layout);
      ok = true;
      const redraw = () => { drawRing(); drawTape(); drawHours(); };
      redraw(); if (document.fonts && document.fonts.ready) document.fonts.ready.then(redraw);
      last = performance.now(); requestAnimationFrame(frame);
      return true;
    } catch (e) { console.error('3D 星环初始化失败，退回 2D', e); if (cv) cv.remove(); return false; }
  },
  update(data){
    if (!ok) return;
    const tapeChanged = JSON.stringify(data.upcoming) !== JSON.stringify(D.upcoming);
    D = data; syncTasks(); drawRing(); if (tapeChanged) drawTape();
  },
  burst(id){ if (!ok) return; const o = taskSpr.get(id); if (!o) return; boost = Math.min(1.4, boost + .8); domFlash[0] = 1; for (let k = 0; k < 3; k++) setTimeout(() => coreToTask(o, [1, 1, 1], () => { domFlash[o.t.domain + 1] = 1; scanAt(o.p); taskToTime(o); }), k * 160); },
  pulse(id){ if (!ok) return; const o = taskSpr.get(id); if (!o) return; domFlash[o.t.domain + 1] = 1; scanAt(o.p);
    const b = bundleTo(o.t.domain), s = b.strands[0]; send(bezier(o.p, s.c, s.p0), hex3('#2fd27a'), 1.1, {local: true, cb: () => { domFlash[0] = 1; boost = Math.min(1.4, boost + .4); }}); },
  cycleMode(){ modeI = (modeI + 1) % MODES.length; cam.yaw = cam.pitch = 0; return MODES[modeI].zh; },
  modeName(){ return MODES[modeI].zh; },
  get fps(){ return fps; }
};
})();
