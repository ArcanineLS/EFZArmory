import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from '../vendor/meshopt_decoder.module.js';

const app = document.getElementById('app');
const pickerEl = document.getElementById('picker');
let D;                      // data.json
let DOTD = null;            // data/dotd.json: Dawn of the Dead server armory (prices, level locks)
let liveHash = null;        // weapon page: hash that reopens the build being edited
let viewer = null;          // active 3D viewer
let modKey = null;          // Escape handler of the modding screen

// ------------------------------------------------------------------ helpers
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (v, d = 2) => (Math.round(v * 10 ** d) / 10 ** d).toString();
const signed = (v, d = 1) => (v > 0 ? '+' : '') + fmt(v, d);
const icon = (tpl, cls = '') => `<img class="${cls}" src="icons/${tpl}.webp" alt="" loading="lazy" onerror="this.style.visibility='hidden'">`;
const CLASS = {
  AssaultRifle: 'Assault rifles', AssaultCarbine: 'Carbines', MarksmanRifle: 'Marksman rifles', SniperRifle: 'Bolt-action rifles',
  Smg: 'SMGs', Pistol: 'Pistols', Revolver: 'Revolvers', Shotgun: 'Shotguns', MachineGun: 'Machine guns',
  Launcher: 'Grenade launchers', GrenadeLauncher: 'Grenade launchers', RocketLauncher: 'Rocket launchers',
};
const CATEGORY = {
  FlashHider: 'Flash hiders & brakes', MuzzleCombo: 'Muzzle adapters', Silencer: 'Suppressors', PistolGrip: 'Pistol grips',
  IronSight: 'Iron sights', Collimator: 'Reflex sights', CompactCollimator: 'Compact reflex sights', OpticScope: 'Scopes',
  AssaultScope: 'Assault scopes', SpecialScope: 'Special scopes', TacticalCombo: 'Tactical devices', AuxiliaryMod: 'Auxiliary parts',
  Charge: 'Charging handles', Gasblock: 'Gas blocks', CylinderMagazine: 'Cylinders', SpringDrivenCylinder: 'Cylinders',
  Handguard: 'Handguards', Mount: 'Mounts', Magazine: 'Magazines', Barrel: 'Barrels', Stock: 'Stocks', Receiver: 'Receivers',
  Foregrip: 'Foregrips', Bipod: 'Bipods', Flashlight: 'Flashlights',
};
const catName = c => CATEGORY[c] || CLASS[c] || c;
const FIRE = { single: 'Semi', fullauto: 'Auto', burst: 'Burst', doublet: 'Double', pump: 'Pump', semi: 'Semi' };
const ROLE = { STD: 'Standard', AP: 'Armor-piercing', AP2: 'Enhanced penetration', HP: 'Expanding', SUB: 'Subsonic', TR: 'Tracer' };

// ------------------------------------------------------------------ Dawn of the Dead server layer
const dotdOn = () => !!DOTD && state.dotd;
const money = n => '$' + Number(n).toLocaleString('en-US');
const shop = k => (dotdOn() ? DOTD.items[k] : null);
const priceTag = k => (shop(k) ? money(shop(k).p) : 'Not sold');
const priceChip = k => (dotdOn() ? `<span class="pr${shop(k) ? '' : ' none'}">${shop(k) ? money(shop(k).p) : 'not sold'}</span>` : '');
const levelText = r => (r.l ? `DOTD level ${r.l}` : 'No level lock');
function shopLine(k) {
  if (!dotdOn()) return '';
  const r = shop(k);
  return r ? `<div class="shop"><b>${money(r.p)}</b><span>${levelText(r)}</span></div>` : '<div class="shop none">Not sold at the armory</div>';
}
function shopTags(k) {
  if (!dotdOn()) return '';
  const r = shop(k);
  return r ? `<span class="tag shop">Armory ${money(r.p)}</span><span class="tag shop">${levelText(r)}</span>` : '<span class="tag shop none">Not sold on Dawn of the Dead</span>';
}

function slotLabel(name) {
  const base = name.replace(/_?\d+$/, '');
  const n = D.slotNames[name] || D.slotNames[base];
  if (n) return n;
  if (base.startsWith('camora')) return 'CHAMBER';
  if (base === 'mod_launcher') return 'UBGL';
  return base.replace(/^mod_/, '').replace(/_/g, ' ').toUpperCase();
}

// ------------------------------------------------------------------ build rules (port of TW/Core.lua)
const parentOf = p => { const i = p.lastIndexOf('/'); return i < 0 ? '' : p.slice(0, i); };
const slotOf = p => p.slice(p.lastIndexOf('/') + 1);

function slotDef(rootTpl, tree, path) {
  const par = parentOf(path);
  const item = D.items[par === '' ? rootTpl : tree[par]];
  return item && (item.s || []).find(s => s.n === slotOf(path));
}

function calcStats(key, tree) {
  const W = D.weapons[key], base = D.items[W.tpl];
  let weight = base.w, ergo = base.e || 0, recoil = 0, velocity = 0, accuracy = 0, loudness = 0;
  let capacity = W.nativeCap || 0, silenced = !!base.integralSuppressor;
  for (const tpl of Object.values(tree)) {
    const p = D.items[tpl];
    if (!p) continue;
    weight += p.w || 0; ergo += p.e || 0; recoil += p.r || 0; velocity += p.v || 0; accuracy += p.a || 0; loudness += p.l || 0;
    if (p.clip || p.internalMagazine) capacity = p.cap || 0;
    if (p.c === 'Silencer' || p.integralSuppressor) silenced = true;
  }
  const rf = Math.max(0.05, 1 + recoil / 100);
  return {
    weight, ergonomics: Math.max(0, Math.min(100, ergo)), recoilUp: (base.ru || 0) * rf, recoilBack: (base.rb || 0) * rf,
    velocity, accuracy, loudness, capacity, silenced, missing: requiredMissing(W.tpl, tree),
  };
}

function requiredMissing(rootTpl, tree) {
  const missing = [];
  const inspect = (tpl, parent) => {
    for (const s of D.items[tpl]?.s || []) {
      const path = parent === '' ? s.n : parent + '/' + s.n;
      if (s.q && !tree[path]) missing.push(path);
    }
  };
  inspect(rootTpl, '');
  for (const [path, tpl] of Object.entries(tree)) inspect(tpl, path);
  return missing.sort();
}

// Sandbox FirearmRange: the mod's default, or the Dawn of the Dead server's value when its toggle is on.
const rangeMul = () => (dotdOn() && DOTD.range ? DOTD.range : D.mod.range);
const refCache = {};
const refStats = key => refCache[key] ||= calcStats(key, D.weapons[key].presets[D.weapons[key].def]);

function pzStats(key, s) {
  const W = D.weapons[key], b = W.base, ref = refStats(key);
  let radius = 1, volume = 1;
  if (s.silenced) {
    const strength = Math.max(0.6, Math.min(1.4, -(s.loudness || -25) / 25));
    radius = Math.max(0.15, 1 - 0.70 * strength); volume = Math.max(0.25, 1 - 0.55 * strength);
  }
  const dv = Math.max(-40, Math.min(40, s.velocity - ref.velocity));
  return {
    aimingTime: Math.floor(b.AimingTime * (100 + ref.ergonomics) / (100 + s.ergonomics) + 0.5),
    recoilDelay: Math.max(1, Math.floor(b.RecoilDelay * s.recoilUp / (ref.recoilUp || 1) + 0.5)),
    maxRange: Math.max(5, Math.floor((b.MaxRangeBase || b.MaxRange) * rangeMul() * (1 + dv / 200) + 0.5)),
    hitChance: b.HitChance + Math.max(-8, Math.min(8, Math.floor((s.accuracy - ref.accuracy) / 4 + 0.5))),
    soundRadius: Math.max(1, Math.floor(b.SoundRadius * radius + 0.5)),
    maxAmmo: s.capacity,
  };
}

function conflicts(rootTpl, tree) {
  const installed = new Set([rootTpl, ...Object.values(tree)]), out = [];
  for (const tpl of installed) for (const x of D.items[tpl]?.x || []) {
    if (x !== tpl && installed.has(x) && tpl < x) out.push([tpl, x]);
  }
  return out;
}

/** Install tpl at path (or remove with null); children that still fit their slots stay. */
function replacePart(rootTpl, tree, path, tpl) {
  const next = {}, prefix = path + '/';
  const kids = [];
  for (const [p, t] of Object.entries(tree)) {
    if (p === path) continue;
    if (p.startsWith(prefix)) kids.push([p, t]); else next[p] = t;
  }
  if (!tpl) return next;
  next[path] = tpl;
  kids.sort((a, b) => a[0].split('/').length - b[0].split('/').length);
  for (const [p, t] of kids) {
    if (parentOf(p) !== path && !next[parentOf(p)]) continue;
    const def = slotDef(rootTpl, next, p);
    const par = D.items[next[parentOf(p)]];
    if (def && D.filters[def.f].includes(t) && par.fr?.[def.n]) next[p] = t;
  }
  return next;
}

// ------------------------------------------------------------------ build suggestions
// Part stats add up, so the best part for a slot is its own score plus the best its own slots can carry.
const GOALS = {
  balanced: { label: 'Balanced', hint: 'Low recoil and good handling together', score: p => -(p.r || 0) + (p.e || 0) * 0.7 - (p.w || 0) * 0.5 },
  recoil: { label: 'Lowest recoil', hint: 'Every part that tames the kick', score: p => -(p.r || 0) + (p.e || 0) * 0.05 - (p.w || 0) * 0.1 },
  ergo: { label: 'Best handling', hint: 'Highest ergonomics: fastest aiming', score: p => (p.e || 0) - (p.r || 0) * 0.05 - (p.w || 0) * 0.1 },
  quiet: { label: 'Quiet', hint: 'Suppressed, as silent as the gun allows', score: p => -(p.l || 0) * 2 + (p.c === 'Silencer' ? 40 : 0) - (p.r || 0) * 0.5 + (p.e || 0) * 0.2 },
  mag: { label: 'Biggest magazine', hint: 'Most rounds, then balanced', score: p => (p.clip || p.internalMagazine ? (p.cap || 0) * 2 : 0) - (p.r || 0) * 0.3 + (p.e || 0) * 0.2 },
  light: { label: 'Lightest', hint: 'Only what the gun needs to fire', score: p => -(p.w || 0) * 10 + (p.e || 0) * 0.01 },
};
const OPTICS = new Set(['Collimator', 'CompactCollimator', 'OpticScope', 'AssaultScope', 'SpecialScope']);
function suggestBuild(key, goal, onlySold) {
  const W = D.weapons[key], raw = GOALS[goal].score, memo = new Map();
  const isSight = p => p.c === 'IronSight' || OPTICS.has(p.c);
  const score = p => (goal !== 'light' && isSight(p) ? 3 : 0) + raw(p) +   // a gun wants sights
    (goal !== 'light' && goal !== 'mag' && (p.clip || p.internalMagazine) ? Math.min(p.cap || 0, W.base.MaxAmmo || 0) * 0.5 : 0);   // reach the standard capacity
  const must = sl => sl.q || sl.n === 'mod_magazine';
  const opts = sl => {
    const all = D.filters[sl.f].filter(t => D.items[t] && !banned.has(t));
    if (!onlySold || !DOTD) return all;
    const sold = all.filter(t => DOTD.items[t]);
    return sold.length || !must(sl) ? sold : all;
  };
  const slotsOf = tpl => (D.items[tpl].s || []).filter(sl => D.items[tpl].fr?.[sl.n]);
  const best = tpl => {
    if (memo.has(tpl)) return memo.get(tpl);
    let v = score(D.items[tpl]);
    memo.set(tpl, v);                                   // guards against parts that can carry each other
    for (const sl of slotsOf(tpl)) {
      let m = -Infinity;
      for (const t of opts(sl)) m = Math.max(m, best(t));
      if (m > -Infinity && (must(sl) || m > 0)) v += m;
    }
    memo.set(tpl, v);
    return v;
  };
  const banned = new Set();
  let tree, count, installed, blockers, optic;
  const clashes = t => (D.items[t].x || []).some(x => installed.has(x)) || [...installed].some(i => (D.items[i].x || []).includes(t));
  const fill = (tpl, parent) => {
    for (const sl of slotsOf(tpl)) {
      let pick = null, val = -Infinity;
      for (const t of opts(sl)) {
        if ((count[t] || 0) >= (D.items[t].copies || 1) || clashes(t) || (optic && OPTICS.has(D.items[t].c))) continue;   // one optic is enough
        const v = best(t);
        if (v > val) { val = v; pick = t; }
      }
      if (!pick && must(sl)) {                          // everything that fits clashes with a part already chosen
        const want = opts(sl).sort((a, b) => best(b) - best(a))[0];
        if (want) for (const i of installed) if (i !== W.tpl && ((D.items[i].x || []).includes(want) || (D.items[want].x || []).includes(i))) blockers.add(i);
      }
      if (!pick || !(must(sl) || val > 0)) continue;
      const path = parent === '' ? sl.n : parent + '/' + sl.n;
      tree[path] = pick; count[pick] = (count[pick] || 0) + 1; installed.add(pick);
      if (OPTICS.has(D.items[pick].c)) optic = true;
      fill(pick, path);
    }
  };
  for (let pass = 0; pass < 12; pass++) {              // drop the blocking part and try again
    tree = {}; count = {}; installed = new Set([W.tpl]); blockers = new Set(); optic = false;
    fill(W.tpl, '');
    if (!blockers.size) break;
    for (const b of blockers) banned.add(b);
    memo.clear();
  }
  // prune: an optional part that carries nothing and adds nothing (an empty mount, a spare rail)
  for (let again = true; again;) {
    again = false;
    for (const path of Object.keys(tree)) {
      const part = D.items[tree[path]], sl = slotDef(W.tpl, tree, path);
      if (must(sl) || score(part) > 0 || Object.keys(tree).some(q => q.startsWith(path + '/'))) continue;
      delete tree[path]; again = true;
    }
  }
  return tree;
}

// ------------------------------------------------------------------ in-game build codes (port of TW/Builds.lua)
//   TWB2|<weapon>|<name>|<parent>.<slot>=<template>,...|<adler32>   — what PUBLISH gives and OPEN CODE takes
const depthOf = p => p.split('/').length;
function adler32(text) {
  let a = 1, b = 0;
  for (let i = 0; i < text.length; i++) { a = (a + text.charCodeAt(i)) % 65521; b = (b + a) % 65521; }
  return ((b * 65536 + a) >>> 0).toString(16).padStart(8, '0');
}
const cleanBuildName = n => String(n || '').replace(/[\x00-\x1f\x7f|]/g, ' ').trim().slice(0, 40);
function encodeBuild(key, tree, name) {
  const paths = Object.keys(tree).sort((a, b) => depthOf(a) - depthOf(b) || (a < b ? -1 : a > b ? 1 : 0));
  const index = {};
  const parts = paths.map((path, i) => {
    index[path] = i + 1;
    const slot = slotOf(path), par = parentOf(path);
    const code = (slot.startsWith('mod_') ? slot.slice(4) : '!' + slot).replace(/_/g, '-');
    return `${par === '' ? 0 : index[par]}.${code}=${tree[path]}`;
  });
  name = cleanBuildName(name);
  const nm = name ? [...name].map(c => c.charCodeAt(0).toString(16).padStart(4, '0').slice(-4)).join('') : '-';
  const body = ['TWB2', key, nm, parts.length ? parts.join(',') : '-'].join('|');
  return body + '|' + adler32(body);
}
/** Returns {key, tree, name, dropped} or {error}. */
function decodeBuild(text) {
  text = String(text || '').replace(/\s/g, '');
  const f = text.split('|').filter(Boolean);
  const raw = {};
  let key, name = '';
  if (f[0] === 'TWB1') {
    key = f[1];
    for (const part of f.slice(2)) { const m = /^([\w/]+)=(\w+)$/.exec(part); if (!m) return { error: 'This is not a valid build code.' }; raw[m[1]] = m[2]; }
  } else {
    if (f[0] !== 'TWB2') return { error: 'This is not a build code — it should start with TWB2.' };
    if (f.length !== 5 || adler32(f.slice(0, 4).join('|')) !== f[4].toLowerCase()) return { error: 'The code is cut off or was edited (checksum does not match).' };
    key = f[1];
    if (f[2] !== '-') {
      if (f[2].length % 4 || /[^0-9a-f]/i.test(f[2])) return { error: 'This is not a valid build code.' };
      name = f[2].match(/.{4}/g).map(h => String.fromCharCode(parseInt(h, 16))).join('');
    }
    const paths = [];
    if (f[3] !== '-') for (const part of f[3].split(',')) {
      const m = /^(\d+)\.([\w\-!]+)=(\w+)$/.exec(part);
      if (!m || +m[1] > paths.length) return { error: 'This is not a valid build code.' };
      const slot = m[2].replace(/-/g, '_');
      const path = (+m[1] === 0 ? '' : paths[m[1] - 1] + '/') + (slot[0] === '!' ? slot.slice(1) : 'mod_' + slot);
      paths.push(path); raw[path] = m[3];
    }
  }
  const W = D.weapons[key];
  if (!W) return { error: `This site does not know the weapon “${key}”.` };
  // keep only parts that fit their slot, parents first
  const tree = {};
  let dropped = 0;
  for (const path of Object.keys(raw).sort((a, b) => depthOf(a) - depthOf(b))) {
    const par = parentOf(path), def = (par === '' || tree[par]) && slotDef(W.tpl, tree, path);
    if (def && D.items[raw[path]] && D.filters[def.f].includes(raw[path])) tree[path] = raw[path]; else dropped++;
  }
  return { key, tree, name: cleanBuildName(name), dropped };
}
const shareHash = (key, tree) => `#/w/${key}/b/` + btoa(JSON.stringify(tree)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// ------------------------------------------------------------------ 3D viewer
const gltfLoader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const texLoader = new THREE.TextureLoader();
const meshCache = new Map(), matCache = new Map();

function loadMesh(tpl) {
  if (!meshCache.has(tpl)) {
    meshCache.set(tpl, gltfLoader.loadAsync(`models/${tpl}.glb`).then(g => g.scene.children[0]).catch(() => null));
  }
  return meshCache.get(tpl);
}
function material(tex, hot) {
  const k = tex + (hot ? '*' : '');
  if (!matCache.has(k)) {
    let map = null;
    if (tex) {
      map = texLoader.load(`tex/${tex}.webp`, () => viewer?.render());
      map.flipY = false; map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 4;
    }
    const m = new THREE.MeshStandardMaterial({ map, color: map ? 0xffffff : 0x8a8f88, roughness: 0.62, metalness: 0.15, side: THREE.DoubleSide });
    if (hot) { m.emissive = new THREE.Color(0xd9a441); m.emissiveIntensity = 0.55; }
    matCache.set(k, m);
  }
  return matCache.get(k);
}
// item space (x right, y to the muzzle, z up) -> three (muzzle +x, up +y)
const BASIS = new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0));
const frameMatrix = f => new THREE.Matrix4().set(f[0], f[1], f[2], f[3], f[4], f[5], f[6], f[7], f[8], f[9], f[10], f[11], 0, 0, 0, 1);

function placement(rootTpl, tree, path) {
  const m = new THREE.Matrix4();
  let parent = rootTpl, cur = '';
  for (const slot of path.split('/')) {
    cur = cur === '' ? slot : cur + '/' + slot;
    const f = D.items[parent]?.fr?.[slot];
    if (!f) return null;
    m.multiply(frameMatrix(f));
    parent = tree[cur];
  }
  return m;
}

class Viewer {
  constructor(host) {
    this.host = host;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    host.prepend(this.renderer.domElement);
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(32, 16 / 9, 0.005, 60);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x596058, 3.2));
    const key = new THREE.DirectionalLight(0xfff4e0, 3.4); key.position.set(1.5, 2.5, 3);
    const rim = new THREE.DirectionalLight(0xbfd4ff, 1.6); rim.position.set(-2, 1, -3);
    this.camera.add(key, rim); this.scene.add(this.camera);
    this.root = new THREE.Group(); this.root.matrixAutoUpdate = false; this.root.matrix.copy(BASIS);
    this.scene.add(this.root);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.addEventListener('change', () => this.render());
    this.ro = new ResizeObserver(() => this.resize()); this.ro.observe(host);
    this.token = 0; this.hot = null;
    this.resize();
  }
  resize() {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
    this.render();
  }
  render() { this.renderer.render(this.scene, this.camera); this.onRender?.(); }
  /** Screen position (css px) of the origin of an item-space matrix. */
  anchor(m) {
    const p = new THREE.Vector3().setFromMatrixPosition(m).applyMatrix4(BASIS).project(this.camera);
    return [(p.x + 1) / 2 * this.host.clientWidth, (1 - p.y) / 2 * this.host.clientHeight];
  }
  async show(rootTpl, tree, refit) {
    const token = ++this.token;
    const entries = [{ path: '', tpl: rootTpl, m: new THREE.Matrix4() }];
    for (const [path, tpl] of Object.entries(tree)) {
      const m = placement(rootTpl, tree, path);
      if (m) entries.push({ path, tpl, m });
    }
    const meshes = await Promise.all(entries.map(e => loadMesh(e.tpl)));
    if (token !== this.token) return;
    this.root.clear();
    let tris = 0;
    entries.forEach((e, i) => {
      if (!meshes[i]) return;
      const holder = new THREE.Group();
      holder.matrixAutoUpdate = false; holder.matrix.copy(e.m);
      const mesh = meshes[i].clone();
      mesh.userData = { path: e.path, tex: D.items[e.tpl].tex };
      mesh.material = material(mesh.userData.tex, false);
      holder.add(mesh); this.root.add(holder);
      tris += D.items[e.tpl].tris || 0;
    });
    this.tris = tris; this.parts = entries.length;
    if (refit) this.fit();
    this.highlight(this.hot);
    this.render();
    const st = this.host.querySelector('.vstat');
    if (st) st.textContent = `${this.parts} parts · ${tris.toLocaleString()} tris`;
  }
  fit(pad = 1) {
    this.scene.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(this.root);
    if (box.isEmpty()) return;
    const size = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
    const t = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const dist = Math.max(size.x / this.camera.aspect, size.y * 1.15) / (2 * t) * 1.18 * pad + size.z;
    this.controls.target.copy(c);
    this.camera.position.copy(c).add(new THREE.Vector3(0.22, 0.14, 1).normalize().multiplyScalar(dist));
    this.camera.near = dist / 200; this.camera.far = dist * 50; this.camera.updateProjectionMatrix();
    this.controls.minDistance = dist * 0.08; this.controls.maxDistance = dist * 4;
    this.controls.update();
  }
  highlight(path) {
    this.hot = path;
    this.root.traverse(o => {
      if (!o.isMesh) return;
      const on = path != null && (o.userData.path === path || o.userData.path.startsWith(path + '/'));
      o.material = material(o.userData.tex, on);
    });
    this.render();
  }
  dispose() {
    this.token++; this.ro.disconnect(); this.controls.dispose();
    this.renderer.dispose(); this.renderer.forceContextLoss?.(); this.renderer.domElement.remove();
  }
}

function mountViewer(host) {
  try { viewer = new Viewer(host); window.efzViewer = viewer; window.efz = { suggestBuild, calcStats, conflicts, GOALS, data: D }; }
  catch (e) { host.insertAdjacentHTML('beforeend', '<p class="loading">3D view needs WebGL, which this browser has turned off.</p>'); viewer = null; }
  return viewer;
}

// ------------------------------------------------------------------ pages
const weaponClass = k => CLASS[D.items[D.weapons[k].tpl].c] || D.items[D.weapons[k].tpl].c;
const state = { dotd: (() => { try { return localStorage.getItem('efz-dotd') === '1'; } catch { return false; } })(), aim: (() => { try { return Math.min(10, Math.max(0, +localStorage.getItem('efz-aim') || 0)); } catch { return 0; } })(), wq: '', wclass: '', wcal: '', wsort: 'name', pq: '', pcat: '', pgun: '', plimit: 120 };

function pageWeapons() {
  const classes = {}, cals = {};
  for (const [k, w] of Object.entries(D.weapons)) { classes[weaponClass(k)] = (classes[weaponClass(k)] || 0) + 1; cals[w.cal] = w.calLabel; }
  app.innerHTML = `
    <div class="bar">
      <input type="search" id="q" placeholder="Search ${Object.keys(D.weapons).length} weapons…" value="${esc(state.wq)}" aria-label="Search weapons">
      <select id="cal" aria-label="Calibre"><option value="">All calibres</option>${Object.entries(cals).sort((a, b) => a[1].localeCompare(b[1], 'en', { numeric: true })).map(([k, l]) => `<option value="${k}"${state.wcal === k ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>
      <select id="sort" aria-label="Sort">${[['name', 'Name'], ['dmg', 'Damage'], ['rpm', 'Fire rate'], ['range', 'Range'], ['ergo', 'Ergonomics'], ['recoil', 'Lowest recoil'], ['weight', 'Lightest'], ...(dotdOn() ? [['price', 'Cheapest (armory)']] : [])].map(([v, l]) => `<option value="${v}"${state.wsort === v ? ' selected' : ''}>Sort: ${l}</option>`).join('')}</select>
      <span class="count" id="count"></span>
    </div>
    <div class="chips" id="classes">
      <button class="chip${state.wclass ? '' : ' on'}" data-c="">All</button>
      ${Object.entries(classes).sort((a, b) => b[1] - a[1]).map(([c, n]) => `<button class="chip${state.wclass === c ? ' on' : ''}" data-c="${esc(c)}">${esc(c)}<i>${n}</i></button>`).join('')}
    </div>
    <div class="grid" id="grid"></div>`;
  const draw = () => {
    const q = state.wq.trim().toLowerCase();
    let list = Object.entries(D.weapons).filter(([k, w]) =>
      (!state.wclass || weaponClass(k) === state.wclass) && (!state.wcal || w.cal === state.wcal) &&
      (!q || w.n.toLowerCase().includes(q) || k.toLowerCase().includes(q) || w.calLabel.toLowerCase().includes(q)));
    const S = k => refStats(k);
    const sorts = {
      name: (a, b) => a[1].n.localeCompare(b[1].n), dmg: (a, b) => (b[1].pz.MaxDamage || 0) - (a[1].pz.MaxDamage || 0),
      rpm: (a, b) => b[1].rpm - a[1].rpm, range: (a, b) => b[1].base.MaxRange - a[1].base.MaxRange,
      ergo: (a, b) => S(b[0]).ergonomics - S(a[0]).ergonomics, recoil: (a, b) => S(a[0]).recoilUp - S(b[0]).recoilUp,
      weight: (a, b) => S(a[0]).weight - S(b[0]).weight,
      price: (a, b) => (shop('w:' + a[0])?.p ?? 1e12) - (shop('w:' + b[0])?.p ?? 1e12),
    };
    list.sort(dotdOn() || state.wsort !== 'price' ? sorts[state.wsort] : sorts.name);
    document.getElementById('count').textContent = `${list.length} shown`;
    document.getElementById('grid').innerHTML = list.map(([k, w]) => {
      const s = S(k);
      return `<a class="card" href="#/w/${k}">${icon(w.tpl)}
        <div class="nm">${esc(w.n)}</div>
        <div class="meta"><span>${esc(w.calLabel)}</span><span>${esc(weaponClass(k))}</span></div>${shopLine('w:' + k)}
        <div class="row">
          <div>Dmg<b>${fmt(w.pz.MaxDamage ?? 0, 1)}</b></div><div>RPM<b>${w.rpm}</b></div>
          <div>Ergo<b>${fmt(s.ergonomics, 0)}</b></div><div>Recoil<b>${fmt(s.recoilUp, 0)}</b></div>
        </div></a>`;
    }).join('') || '<p class="loading">No weapons match.</p>';
  };
  draw();
  app.querySelector('#q').oninput = e => { state.wq = e.target.value; draw(); };
  app.querySelector('#cal').onchange = e => { state.wcal = e.target.value; draw(); };
  app.querySelector('#sort').onchange = e => { state.wsort = e.target.value; draw(); };
  app.querySelector('#classes').onclick = e => {
    const b = e.target.closest('.chip'); if (!b) return;
    state.wclass = b.dataset.c;
    app.querySelectorAll('#classes .chip').forEach(c => c.classList.toggle('on', c === b));
    draw();
  };
}

function modChips(p) {
  const out = [];
  if (p.e) out.push(`<span class="${p.e > 0 ? 'up' : 'down'}">E ${signed(p.e, 1)}</span>`);
  if (p.r) out.push(`<span class="${p.r < 0 ? 'up' : 'down'}">R ${signed(p.r, 1)}%</span>`);
  if (p.cap) out.push(`<span>${p.cap} rds</span>`);
  return out.join('');
}

function roundsTable(calKey, w) {
  const cal = D.calibres[calKey];
  if (!cal) return '<p class="note">No ammunition data for this calibre.</p>';
  const dmg = w ? [w.pz.MinDamage, w.pz.MaxDamage] : null;
  return `<div class="tbl-wrap"><table><thead><tr><th>Round</th><th>Type</th>${dmg ? '<th class="r">Damage</th>' : ''}${dotdOn() ? '<th class="r">Armory</th>' : ''}<th>Effect in Project Zomboid</th></tr></thead><tbody>
    ${cal.rounds.map(r => {
      let mul = 1;
      for (const f of r.fx || []) if (f[0] === 'Multiply' && f[1] === 'MaxDamage') mul = f[2];
      const name = r.vanilla ? `${esc(cal.label)} — vanilla round` : esc(r.n);
      return `<tr><td><div class="ic">${r.id ? icon(r.id, 'ico') : '<span class="ico"></span>'}<span>${name}<span class="sub">${r.vanilla ? esc(r.type) : esc(r.box || '')}</span></span></div></td>
        <td><span class="role ${esc(r.role)}" title="${esc(ROLE[r.role] || r.role)}">${esc(r.role)}</span></td>
        ${dmg ? `<td class="r">${fmt(dmg[0] * mul, 2)}–${fmt(dmg[1] * mul, 2)}</td>` : ''}
        ${dotdOn() ? `<td class="r">${r.id ? priceTag('a:' + r.id) + (shop('ab:' + r.id) ? `<span class="sub">${money(shop('ab:' + r.id).p)} / ${shop('ab:' + r.id).k} pack</span>` : '') : '–'}</td>` : ''}
        <td>${esc(r.tip || 'Ordinary. Weapon base values.')}</td></tr>`;
    }).join('')}</tbody></table></div>`;
}

function pageWeapon(key, shared) {
  const W = D.weapons[key];
  if (!W) return notFound();
  const root = D.items[W.tpl];
  let preset = W.def, tree = { ...W.presets[preset] };
  if (shared) {
    try {
      const t = JSON.parse(atob(shared.replace(/-/g, '+').replace(/_/g, '/')));
      if (Object.values(t).every(x => D.items[x])) tree = t;
    } catch { /* a broken link falls back to the default build */ }
  }
  let loaded = { ...tree };   // what Revert goes back to
  const presetNames = Object.keys(W.presets).sort((a, b) => (a === W.def ? -1 : b === W.def ? 1 : a.localeCompare(b)));
  app.innerHTML = `
    <div class="crumb"><a href="#/">Weapons</a> / ${esc(weaponClass(key))}</div>
    <div class="head"><h1>${esc(W.n)}</h1>
      <span class="tag acc">${esc(W.calLabel)}</span><span class="tag">${W.rpm} RPM</span>
      <span class="tag">${W.modes.map(m => FIRE[m] || m).join(' / ')}</span><span class="tag">${esc(key)}</span>${shopTags('w:' + key)}</div>
    <div class="split">
      <div>
        <div class="viewer" id="view">
          <div class="vtools">
            <select id="preset" aria-label="Build preset">${presetNames.map(n => `<option value="${esc(n)}">${n === W.def ? 'Default build' : 'Preset'}: ${esc(n)}</option>`).join('')}</select>
            <button class="btn" id="refit">Reset view</button>
            <button class="btn modbtn" id="modon">Weapon modding</button>
            <button class="btn" id="suggest">Suggest build</button>
            <button class="btn" id="copycode" title="Paste it in-game: Weapon builds → Open… → Build code → Open code">Copy game code</button>
          </div>
          <div class="modui" id="modui" hidden>
            <div class="modhead"><div class="mt">Weapon modding</div><div class="ms">${esc(W.n)}</div>
              <div class="mf" id="modf">
                <label><input type="checkbox" data-f="vital" checked> Vital parts</label>
                <label><input type="checkbox" data-f="func" checked> Functional mods</label>
                <label><input type="checkbox" data-f="gear" checked> Gear mods</label>
                <label><input type="checkbox" data-f="empty" checked> Empty slots</label>
              </div></div>
            <svg class="modlines" id="modlines"></svg><div id="modcells"></div>
            <div class="modbuild" id="modbuild">
              <input id="bname" placeholder="Build name" maxlength="40" aria-label="Build name">
              <button data-b="suggest" class="hl2">Suggest build…</button><button data-b="new">New build</button><button data-b="open">Open…</button>
              <button data-b="save">Save</button><button data-b="code" class="hl">Copy game code</button>
              <button data-b="paste">Paste game code…</button><button data-b="share">Copy link</button>
              <button data-b="delete" class="danger">Delete build</button>
              <div class="bmsg" id="bmsg"></div>
            </div>
            <button class="modrevert" id="modrevert">Revert</button>
            <div class="modstatus" id="modstatus"></div>
            <button class="modback" id="modoff">Back</button>
          </div>
          <span class="hint">Drag to rotate · scroll to zoom · right-drag to pan</span><span class="vstat"></span>
        </div>
        <div class="panel"><h2>Build — click a slot to change the part</h2><div id="warn"></div><ul class="tree" id="tree"></ul>
          <p class="note">Hover a slot to light the part up in the 3D view. Stats on the right update with every change.</p></div>
      </div>
      <div>
        <div class="panel" id="statpanel"></div>
        <div class="panel"><h2>Magazines that fit</h2><div id="mags"></div></div>
      </div>
    </div>
    <div class="panel"><h2>Ammunition — ${esc(W.calLabel)}</h2>${roundsTable(W.cal, W)}</div>`;

  const v = mountViewer(document.getElementById('view'));
  const treeEl = document.getElementById('tree');

  const drawStats = () => {
    const s = calcStats(key, tree), ref = refStats(key), p = pzStats(key, s), rp = pzStats(key, ref);
    const delta = (a, b, lowerBetter, d = 0) => Math.abs(a - b) < 1e-9 ? '' : `<small class="${(a < b) === !!lowerBetter ? 'up' : 'down'}">${signed(a - b, d)}</small>`;
    const row = (l, val, extra = '') => `<div class="stat"><span>${l}</span><b>${val}${extra}</b></div>`;
    const meter = (l, val, max, extra) => `<div class="meter"><div class="lbl"><span>${l}</span><b>${fmt(val, 0)}${extra}</b></div><div class="track"><div class="fill" style="width:${Math.max(2, Math.min(100, val / max * 100))}%"></div></div></div>`;
    let shopHtml = '';
    if (dotdOn()) {
      const g = shop('w:' + key);
      let sum = 0, unsold = 0;
      for (const t of Object.values(tree)) { const r = shop(t); if (r) sum += r.p; else unsold++; }
      shopHtml = `<h2 class="sub">Dawn of the Dead armory</h2><div class="stats">
        ${row('Weapon', g ? money(g.p) : 'Not sold')}${row('Unlocks at', g ? (g.l ? 'DOTD level ' + g.l : 'Level 0') : '–')}
        ${row('Fitted parts, bought one by one', money(sum))}${row('Fitted parts not sold', unsold)}</div>`;
    }
    document.getElementById('statpanel').innerHTML = `<h2 class="withsel">Stats — this build<label>Aiming skill <select id="aim">${[...Array(11).keys()].map(n => `<option${n === state.aim ? ' selected' : ''}>${n}</option>`).join('')}</select></label></h2>
      ${meter('Ergonomics', s.ergonomics, 100, delta(s.ergonomics, ref.ergonomics, false))}
      ${meter('Vertical recoil', s.recoilUp, 600, delta(s.recoilUp, ref.recoilUp, true))}
      ${meter('Horizontal recoil', s.recoilBack, 900, delta(s.recoilBack, ref.recoilBack, true))}
      <div class="stats">
        ${row('Damage', `${fmt(W.pz.MinDamage ?? 0, 2)}–${fmt(W.pz.MaxDamage ?? 0, 2)}`)}
        ${row('Fire rate', `${W.rpm} rpm`)}
        ${row('Range', `${p.maxRange} tiles`, delta(p.maxRange, rp.maxRange, false))}
        ${row('Hit chance', `${p.hitChance + (W.pz.AimingPerkHitChanceModifier || 0) * state.aim}%`, delta(p.hitChance, rp.hitChance, false))}
        ${row('Aiming time', p.aimingTime, delta(p.aimingTime, rp.aimingTime, true))}
        ${row('Recoil delay', p.recoilDelay, delta(p.recoilDelay, rp.recoilDelay, true))}
        ${row('Capacity', `${p.maxAmmo} rds`, delta(p.maxAmmo, rp.maxAmmo, false))}
        ${row('Weight', `${fmt(s.weight, 2)} kg`, delta(s.weight, ref.weight, true, 2))}
        ${row('Noise radius', `${p.soundRadius} tiles`, delta(p.soundRadius, rp.soundRadius, true))}
        ${row('Suppressed', s.silenced ? 'Yes' : 'No')}
        ${row('Crit chance', `${(W.pz.CriticalChance ?? 0) + (W.pz.AimingPerkCritModifier || 0) * state.aim}%`)}
        ${row('Crit multiplier', `×${W.pz.CritDmgMultiplier ?? '–'}`)}
        ${row('Jam chance', W.pz.JamGunChance ?? '–')}
        ${row('Durability', W.pz.ConditionMax ?? '–')}
        ${row('Targets per shot', W.pz.MaxHitCount ?? 1)}
        ${row('Pellets', W.pz.ProjectileCount ?? 1)}
      </div>
      ${shopHtml}
      <p class="note">Coloured numbers compare against the default build. Range uses ${dotdOn() && DOTD.range ? 'the Dawn of the Dead server setting' : "the mod's default sandbox multiplier"} (×${rangeMul()}). Hit and crit chance include your Aiming skill (+${W.pz.AimingPerkHitChanceModifier || 0}% hit, +${W.pz.AimingPerkCritModifier || 0}% crit per level), as the in-game tooltip does.</p>`;
    document.getElementById('aim').onchange = e => { state.aim = +e.target.value; try { localStorage.setItem('efz-aim', state.aim); } catch { /* private window */ } drawStats(); };
    const warn = [];
    if (s.missing.length) warn.push(`Not ready to fire — required slot empty: ${s.missing.map(m => esc(slotLabel(slotOf(m)))).join(', ')}`);
    for (const [a, b] of conflicts(W.tpl, tree)) warn.push(`${esc(D.items[a].sn || D.items[a].n)} conflicts with ${esc(D.items[b].sn || D.items[b].n)}`);
    document.getElementById('warn').innerHTML = warn.map(w => `<div class="warn">${w}</div>`).join('');
  };

  const slotsHtml = (tpl, parent) => {
    const item = D.items[tpl];
    const rows = (item.s || []).filter(s => item.fr?.[s.n]).map(s => {
      const path = parent === '' ? s.n : parent + '/' + s.n;
      const cur = tree[path], p = cur && D.items[cur];
      return `<li><button class="slot${p ? '' : s.q ? ' empty req' : ' empty'}" data-path="${esc(path)}">
        <span class="sl">${esc(slotLabel(s.n))}</span>
        <span class="pn">${p ? esc(p.n) : s.q ? 'Required — empty' : 'Empty'}</span>
        <span class="mods">${p ? modChips(p) + priceChip(cur) : `<span>${D.filters[s.f].length} options</span>`}</span></button>
        ${p ? slotsHtml(cur, path) : ''}</li>`;
    }).join('');
    return rows ? (parent === '' ? rows : `<ul>${rows}</ul>`) : '';
  };
  // ---- modding screen: part cells around the weapon, tied to their slots
  const FUNCTIONAL = new Set(['mod_muzzle', 'mod_scope', 'mod_sight_front', 'mod_sight_rear', 'mod_tactical', 'mod_foregrip', 'mod_magazine', 'mod_bipod', 'mod_launcher', 'mod_flashlight']);
  const viewEl = document.getElementById('view'), modUi = document.getElementById('modui');
  const cellsEl = document.getElementById('modcells'), linesEl = document.getElementById('modlines');
  const modFilter = { vital: true, func: true, gear: true, empty: true };
  let modding = false, modCells = [];
  const slotKind = s => s.q ? 'vital' : FUNCTIONAL.has(s.n.replace(/_?\d+$/, '')) ? 'func' : 'gear';
  const buildMod = () => {
    if (!modding) return;
    modCells = [];
    const walk = (tpl, parent) => {
      const item = D.items[tpl];
      for (const s of item.s || []) {
        if (!item.fr?.[s.n]) continue;
        const path = parent === '' ? s.n : parent + '/' + s.n, cur = tree[path], kind = slotKind(s);
        if (modFilter[kind] && (cur || modFilter.empty)) modCells.push({ path, s, cur, kind, m: placement(W.tpl, tree, path) });
        if (cur) walk(cur, path);
      }
    };
    walk(W.tpl, '');
    cellsEl.innerHTML = modCells.map((c, i) => {
      const p = c.cur && D.items[c.cur];
      return `<button class="mcell ${c.kind}${p ? '' : ' empty'}" data-i="${i}" title="${esc(slotLabel(c.s.n))}${p ? ': ' + esc(p.n) : ' — empty'}">
        <span class="mn">${p ? esc(p.sn || p.n) : esc(slotLabel(c.s.n))}</span>${p ? icon(c.cur) : '<span class="plus">+</span>'}
        <span class="mk">${p ? esc(slotLabel(c.s.n)) : c.s.q ? 'required' : 'empty'}</span>${p?.cap ? `<span class="mc">${p.cap}</span>` : ''}</button>`;
    }).join('');
    linesEl.innerHTML = modCells.map((c, i) => `<g class="${c.kind}" data-i="${i}"><line/><rect width="6" height="6"/>${c.kind === 'vital' ? `<text>${esc(slotLabel(c.s.n))}</text>` : ''}</g>`).join('');
    const missing = requiredMissing(W.tpl, tree), clash = conflicts(W.tpl, tree);
    const st = document.getElementById('modstatus');
    st.className = 'modstatus ' + (missing.length || clash.length ? 'bad' : 'ok');
    st.textContent = missing.length ? `Missing required parts: ${[...new Set(missing.map(m => slotLabel(slotOf(m))))].join(', ')}`
      : clash.length ? `Conflict: ${clash.map(([a, b]) => `${D.items[a].sn || D.items[a].n} / ${D.items[b].sn || D.items[b].n}`).join('; ')}`
      : 'Build complete — every required part is fitted.';
    positionMod();
  };
  const positionMod = () => {
    if (!modding || !v) return;
    const Wd = viewEl.clientWidth, H = viewEl.clientHeight, cs = Wd < 700 ? 54 : 70;
    const els = cellsEl.children, gs = linesEl.children;
    const all = modCells.map((c, i) => ({ i, a: v.anchor(c.m) }));
    const t = v.controls.target.clone().project(v.camera), mid = (1 - t.y) / 2 * H;
    let top = all.filter(c => c.a[1] < mid), bottom = all.filter(c => c.a[1] >= mid);
    while (Math.abs(top.length - bottom.length) > 2) {              // keep the two rows about even
      const [from, to] = top.length > bottom.length ? [top, bottom] : [bottom, top];
      from.sort((p, q) => Math.abs(q.a[1] - mid) - Math.abs(p.a[1] - mid));
      to.push(from.pop());
    }
    const labels = [];
    const left = Wd < 900 ? 12 : 190;                                // clear of the build panel
    const row = (list, y, dir, x1) => {
      list.sort((p, q) => p.a[0] - q.a[0]);
      const n = list.length, room = Wd - 12 - x1 - cs, two = n * (cs + 10) > room + cs;
      const step = n > 1 ? Math.min(cs + 30, room / (n - 1)) : 0, x0 = x1 + (room - step * (n - 1)) / 2;
      list.forEach((c, k) => {
        const x = x0 + k * step, yy = y + (two && k % 2 ? dir * (cs + 20) : 0);
        els[c.i].style.transform = `translate(${x}px,${yy}px)`;
        const g = gs[c.i], ln = g.firstChild, dot = ln.nextSibling, tx = dot.nextSibling;
        ln.setAttribute('x1', x + cs / 2); ln.setAttribute('y1', yy + (dir > 0 ? cs + 14 : 0));
        ln.setAttribute('x2', c.a[0]); ln.setAttribute('y2', c.a[1]);
        dot.setAttribute('x', c.a[0] - 3); dot.setAttribute('y', c.a[1] - 3);
        if (tx) {                                                   // labels of stacked slots step down
          let ly = c.a[1] + 4;
          while (labels.some(l => Math.abs(l[0] - c.a[0]) < 80 && Math.abs(l[1] - ly) < 11)) ly += 11;
          labels.push([c.a[0], ly]);
          tx.setAttribute('x', c.a[0] + 7); tx.setAttribute('y', ly);
        }
      });
    };
    const head = modUi.querySelector('.modhead').offsetHeight;
    row(top, head + 14, 1, left); row(bottom, H - cs - 14 - 70, -1, 12);
  };
  const setModding = on => {
    modding = on;
    viewEl.classList.toggle('modding', on); document.body.classList.toggle('modlock', on); modUi.hidden = !on;
    if (v) { v.resize(); v.fit(on ? 1.75 : 1); v.onRender = on ? positionMod : null; v.render(); }
    buildMod();
  };
  const hotCell = i => { for (const el of [...cellsEl.children, ...linesEl.children]) el.classList.toggle('hot', el.dataset.i === i); };
  cellsEl.onmouseover = e => { const b = e.target.closest('.mcell'); hotCell(b?.dataset.i); v?.highlight(b ? modCells[b.dataset.i].path : null); };
  cellsEl.onmouseleave = () => { hotCell(null); v?.highlight(null); };
  cellsEl.onclick = e => {
    const b = e.target.closest('.mcell'); if (!b) return;
    const c = modCells[b.dataset.i];
    openPicker(`${slotLabel(c.s.n)} — ${D.filters[c.s.f].length} parts fit`, D.filters[c.s.f], c.cur, c.s.q, tpl => {
      tree = replacePart(W.tpl, tree, c.path, tpl); redraw(false);
    });
  };
  document.getElementById('modf').onchange = e => { modFilter[e.target.dataset.f] = e.target.checked; buildMod(); };
  document.getElementById('modon').onclick = () => setModding(true);
  document.getElementById('modoff').onclick = () => setModding(false);
  modKey = e => {
    if (e.key !== 'Escape' || !modding) return;
    if (!pickerEl.hidden) pickerEl.hidden = true; else setModding(false);
  };
  document.addEventListener('keydown', modKey);

  // ---- named builds (kept in this browser) and share links
  const nameEl = document.getElementById('bname'), msgEl = document.getElementById('bmsg');
  const readSaved = () => { try { return JSON.parse(localStorage.getItem('efz-builds') || '{}'); } catch { return {}; } };
  const writeSaved = all => { try { localStorage.setItem('efz-builds', JSON.stringify(all)); return true; } catch { return false; } };
  const say = t => { msgEl.textContent = t; };
  const load = (t, name) => { tree = { ...t }; loaded = { ...t }; nameEl.value = name || ''; redraw(false); };
  const shareUrl = () => location.href.split('#')[0] + shareHash(key, tree);
  const copyText = (text, ok) => (navigator.clipboard?.writeText(text) || Promise.reject()).then(() => say(ok), () => showCode(text));
  const showCode = text => {                                         // clipboard blocked: show it to copy by hand
    pickerEl.innerHTML = `<div class="sheet" role="dialog" aria-label="Build code"><header><div class="t"><h3>Build code</h3><button class="btn" id="pclose">Close</button></div></header>
      <div class="list codebox"><p>Select all and copy, then in the game open <b>Weapon builds → Open… → Build code</b> and press <b>Open code</b>.</p><textarea readonly rows="8">${esc(text)}</textarea></div></div>`;
    pickerEl.hidden = false;
    pickerEl.onclick = e => { if (e.target === pickerEl || e.target.id === 'pclose') pickerEl.hidden = true; };
    pickerEl.querySelector('textarea').select();
  };
  const gameCode = () => {
    const missing = requiredMissing(W.tpl, tree);
    copyText(encodeBuild(key, tree, nameEl.value), missing.length ? 'Code copied — but required parts are missing.' : 'Code copied. In-game: Open… → Build code → Open code.');
  };
  const openCode = text => {
    const r = decodeBuild(text);
    if (r.error) return r.error;
    if (r.key !== key) { location.hash = shareHash(r.key, r.tree); return null; }
    load(r.tree, r.name);
    say(r.dropped ? `Opened — ${r.dropped} part${r.dropped > 1 ? 's' : ''} did not fit and were dropped.` : 'Build opened from code.');
    return null;
  };
  const pasteCode = () => {
    pickerEl.innerHTML = `<div class="sheet" role="dialog" aria-label="Paste game code"><header><div class="t"><h3>Open a build code</h3><button class="btn" id="pclose">Close</button></div></header>
      <div class="list codebox"><p>Paste a code from the game's <b>Publish…</b> button (starts with TWB2). A code for another weapon opens that weapon.</p>
      <textarea id="codein" rows="6" placeholder="TWB2|AUGA1|-|0.charge=…" aria-label="Build code"></textarea>
      <div class="coderow"><button class="btn" id="codepaste">Paste from clipboard</button><button class="btn modbtn" id="codeopen">Open code</button></div>
      <div class="warn" id="codeerr" hidden></div></div></div>`;
    pickerEl.hidden = false;
    const ta = document.getElementById('codein'), err = document.getElementById('codeerr');
    pickerEl.onclick = e => {
      if (e.target === pickerEl || e.target.id === 'pclose') pickerEl.hidden = true;
      else if (e.target.id === 'codepaste') navigator.clipboard?.readText().then(t => { ta.value = t; }, () => { err.hidden = false; err.textContent = 'The browser blocked clipboard access — press Ctrl+V in the box.'; });
      else if (e.target.id === 'codeopen') { const m = openCode(ta.value); if (m) { err.hidden = false; err.textContent = m; } else pickerEl.hidden = true; }
    };
    ta.focus();
  };
  const openBuilds = () => {
    const saved = readSaved()[key] || {};
    const opt = (attr, n, sub, t) => `<button class="opt" ${attr}="${esc(n)}"><span></span><span class="nm">${esc(n)}<small>${sub} · ${Object.keys(t).length} parts</small></span><span></span></button>`;
    pickerEl.innerHTML = `<div class="sheet" role="dialog" aria-label="Open build"><header><div class="t"><h3>Open build</h3><button class="btn" id="pclose">Close</button></div></header>
      <div class="list">${Object.keys(saved).sort().map(n => opt('data-s', n, 'Saved build', saved[n])).join('')}
      ${presetNames.map(n => opt('data-p', n, n === W.def ? 'Default preset' : 'Preset', W.presets[n])).join('')}</div></div>`;
    pickerEl.hidden = false;
    pickerEl.onclick = e => {
      const o = e.target.closest('.opt');
      if (o) { if (o.dataset.s != null) load(saved[o.dataset.s], o.dataset.s); else load(W.presets[o.dataset.p], ''); say(''); }
      if (o || e.target === pickerEl || e.target.id === 'pclose') pickerEl.hidden = true;
    };
  };
  document.getElementById('modbuild').onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    const name = nameEl.value.trim(), all = readSaved();
    if (b.dataset.b === 'suggest') openSuggest();
    else if (b.dataset.b === 'new') { load({}, ''); say('Bare weapon — fit the required parts.'); }
    else if (b.dataset.b === 'open') openBuilds();
    else if (b.dataset.b === 'save') {
      if (!name) { say('Type a build name first.'); nameEl.focus(); return; }
      (all[key] ||= {})[name] = tree;
      if (writeSaved(all)) { loaded = { ...tree }; say(`Saved “${name}” in this browser.`); } else say('This browser blocked saving. Use Copy link instead.');
    } else if (b.dataset.b === 'delete') {
      if (all[key]?.[name]) { delete all[key][name]; writeSaved(all); nameEl.value = ''; say(`Deleted “${name}”.`); } else say('No saved build with that name.');
    } else if (b.dataset.b === 'code') gameCode();
    else if (b.dataset.b === 'paste') pasteCode();
    else if (b.dataset.b === 'share') {
      const url = shareUrl();
      history.replaceState(null, '', url);
      (navigator.clipboard?.writeText(url) || Promise.reject()).then(() => say('Link copied.'), () => say('Link is in the address bar.'));
    }
  };
  document.getElementById('copycode').onclick = e => { gameCode(); e.target.textContent = 'Code copied'; setTimeout(() => { e.target.textContent = 'Copy game code'; }, 1600); };
  const openSuggest = () => {
    let onlySold = dotdOn();
    const draw = () => {
      const rows = Object.entries(GOALS).map(([g, def]) => {
        const t = suggestBuild(key, g, onlySold), st = calcStats(key, t), pz = pzStats(key, st);
        let cost = 0;
        if (dotdOn()) for (const x of Object.values(t)) cost += shop(x)?.p || 0;
        return { g, def, t, st, pz, cost };
      });
      pickerEl.innerHTML = `<div class="sheet" role="dialog" aria-label="Suggest a build"><header><div class="t"><h3>Suggest a build</h3><button class="btn" id="pclose">Close</button></div>
        <p class="sgnote">Picks the best part for every slot of the ${esc(D.items[W.tpl].sn || W.n)} for one goal. Click one to load it, then tweak any slot.</p>
        ${dotdOn() ? `<label class="sgsold"><input type="checkbox" id="sgsold"${onlySold ? ' checked' : ''}> Only parts sold at the Dawn of the Dead armory</label>` : ''}</header>
        <div class="list">${rows.map(r => `<button class="opt sg" data-g="${r.g}"><span class="nm">${esc(r.def.label)}<small>${esc(r.def.hint)}${r.st.missing.length ? ' · incomplete: no part fits a required slot' : ''}</small></span>
          <span class="d"><span>Recoil ${fmt(r.st.recoilUp, 0)} / ${fmt(r.st.recoilBack, 0)}</span><span>Ergo ${fmt(r.st.ergonomics, 0)} · ${fmt(r.st.weight, 2)} kg</span>
          <span>${r.pz.maxAmmo} rds · ${r.st.silenced ? 'suppressed' : 'loud'}${dotdOn() ? ' · ' + money(r.cost) : ''}</span></span></button>`).join('')}</div></div>`;
      pickerEl.hidden = false;
      pickerEl.onclick = e => {
        const o = e.target.closest('.opt');
        if (o) { const r = rows.find(x => x.g === o.dataset.g); load(r.t, r.def.label); say(`Loaded the “${r.def.label}” suggestion.`); }
        if (o || e.target === pickerEl || e.target.id === 'pclose') pickerEl.hidden = true;
      };
      const cb = document.getElementById('sgsold');
      if (cb) cb.onchange = () => { onlySold = cb.checked; draw(); };
    };
    draw();
  };
  document.getElementById('suggest').onclick = openSuggest;
  document.getElementById('modrevert').onclick = () => { tree = { ...loaded }; redraw(false); say('Reverted.'); };

  liveHash = () => shareHash(key, tree);
  const redraw = refit => { treeEl.innerHTML = slotsHtml(W.tpl, ''); drawStats(); buildMod(); v?.show(W.tpl, tree, refit && !modding); };
  redraw(true);

  treeEl.onmouseover = e => { const b = e.target.closest('.slot'); v?.highlight(b ? b.dataset.path : null); };
  treeEl.onmouseleave = () => v?.highlight(null);
  treeEl.onclick = e => {
    const b = e.target.closest('.slot'); if (!b) return;
    const path = b.dataset.path, def = slotDef(W.tpl, tree, path);
    openPicker(`${slotLabel(def.n)} — ${D.filters[def.f].length} parts fit`, D.filters[def.f], tree[path], def.q, tpl => {
      tree = replacePart(W.tpl, tree, path, tpl); redraw(false);
    });
  };
  document.getElementById('preset').onchange = e => { preset = e.target.value; tree = { ...W.presets[preset] }; loaded = { ...tree }; redraw(true); };
  document.getElementById('refit').onclick = () => { v?.fit(); v?.render(); };
  document.getElementById('mags').innerHTML = W.mags.length
    ? `<div class="tbl-wrap"><table><tbody>${W.mags.map(t => { const m = D.items[t]; return m ? `<tr class="link" data-href="#/p/${t}"><td><div class="ic">${icon(t, 'ico')}<span>${esc(m.n)}</span></div></td><td class="r">${m.cap || 0} rds</td>${dotdOn() ? `<td class="r">${priceTag(t)}</td>` : ''}</tr>` : ''; }).join('')}</tbody></table></div>`
    : `<p class="note">Fixed magazine${W.nativeCap ? ` — ${W.nativeCap} round${W.nativeCap > 1 ? 's' : ''} loaded directly` : ' — see the build tree'}.</p>`;
}

function openPicker(title, tpls, current, required, choose) {
  const list = tpls.filter(t => D.items[t]).sort((a, b) => D.items[a].n.localeCompare(D.items[b].n));
  const cur = current && D.items[current];
  pickerEl.innerHTML = `<div class="sheet" role="dialog" aria-label="${esc(title)}">
    <header><div class="t"><h3>${esc(title)}</h3><button class="btn" id="pclose">Close</button></div>
      <input type="search" id="pq" placeholder="Filter parts…" aria-label="Filter parts"></header>
    <div class="list" id="plist"></div></div>`;
  pickerEl.hidden = false;
  const draw = q => {
    q = q.trim().toLowerCase();
    document.getElementById('plist').innerHTML =
      (current && !q ? `<button class="opt" data-t=""><span></span><span class="nm">Remove part<small>${required ? 'Slot is required to fire' : 'Leave the slot empty'}</small></span><span></span></button>` : '') +
      list.filter(t => !q || D.items[t].n.toLowerCase().includes(q)).map(t => {
        const p = D.items[t];
        const d = (k, lowerBetter, unit = '') => {
          const val = (p[k] || 0) - (cur?.[k] || 0);
          return Math.abs(val) < 1e-9 ? '' : `<span class="${(val < 0) === lowerBetter ? 'up' : 'down'}">${k === 'e' ? 'Ergo' : k === 'r' ? 'Recoil' : 'Wt'} ${signed(val, k === 'w' ? 2 : 1)}${unit}</span>`;
        };
        return `<button class="opt${t === current ? ' cur' : ''}" data-t="${t}">${icon(t)}
          <span class="nm">${esc(p.n)}<small>${esc(catName(p.c))}${p.cap ? ` · ${p.cap} rds` : ''}${p.zoom ? ` · ${[...new Set(p.zoom.flat())].map(z => z + '×').join('/')}` : ''}${dotdOn() ? ' · ' + (shop(t) ? money(shop(t).p) : 'not sold') : ''}</small></span>
          <span class="d">${d('e', false)}${d('r', true, '%')}${d('w', true)}</span></button>`;
      }).join('');
  };
  draw('');
  const close = () => { pickerEl.hidden = true; pickerEl.innerHTML = ''; document.removeEventListener('keydown', onKey); };
  const onKey = e => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  document.getElementById('pq').oninput = e => draw(e.target.value);
  document.getElementById('pclose').onclick = close;
  pickerEl.onclick = e => {
    if (e.target === pickerEl) return close();
    const o = e.target.closest('.opt'); if (!o) return;
    close(); choose(o.dataset.t || null);
  };
  document.getElementById('pq').focus();
}

function pageParts() {
  const cats = {};
  for (const p of Object.values(D.items)) if (!p.isRoot) cats[p.c] = (cats[p.c] || 0) + 1;
  const guns = Object.entries(D.weapons).sort((a, b) => a[1].n.localeCompare(b[1].n));
  app.innerHTML = `
    <div class="bar">
      <input type="search" id="q" placeholder="Search parts…" value="${esc(state.pq)}" aria-label="Search parts">
      <select id="gun" aria-label="Fits weapon"><option value="">Fits any weapon</option>${guns.map(([k, w]) => `<option value="${k}"${state.pgun === k ? ' selected' : ''}>${esc(w.n)}</option>`).join('')}</select>
      <span class="count" id="count"></span>
    </div>
    <div class="chips" id="cats"><button class="chip${state.pcat ? '' : ' on'}" data-c="">All</button>
      ${Object.entries(cats).sort((a, b) => catName(a[0]).localeCompare(catName(b[0]))).map(([c, n]) => `<button class="chip${state.pcat === c ? ' on' : ''}" data-c="${c}">${esc(catName(c))}<i>${n}</i></button>`).join('')}</div>
    <div class="panel"><div class="tbl-wrap"><table><thead><tr><th>Part</th><th>Type</th><th class="r">Ergo</th><th class="r">Recoil</th><th class="r">Accuracy</th><th class="r">Velocity</th><th class="r">Weight</th><th class="r">Fits</th>${dotdOn() ? '<th class="r">Armory</th>' : ''}</tr></thead><tbody id="rows"></tbody></table></div>
    <button class="btn more" id="more" hidden>Show more</button></div>`;
  const draw = () => {
    const q = state.pq.trim().toLowerCase();
    const list = Object.entries(D.items).filter(([, p]) => !p.isRoot && (!state.pcat || p.c === state.pcat) &&
      (!state.pgun || p.g?.includes(state.pgun)) && (!q || p.n.toLowerCase().includes(q))).sort((a, b) => a[1].n.localeCompare(b[1].n));
    document.getElementById('count').textContent = `${list.length} parts`;
    const cell = (val, lowerBetter, unit = '') => `<td class="r${val ? ((val < 0) === lowerBetter ? ' up' : ' down') : ''}">${val ? signed(val, 1) + unit : '·'}</td>`;
    document.getElementById('rows').innerHTML = list.slice(0, state.plimit).map(([t, p]) => `<tr class="link" data-href="#/p/${t}">
      <td><div class="ic">${icon(t, 'ico')}<span>${esc(p.n)}</span></div></td><td>${esc(catName(p.c))}${p.cap ? ` · ${p.cap} rds` : ''}</td>
      ${cell(p.e, false)}${cell(p.r, true, '%')}${cell(p.a, false, '%')}${cell(p.v, false, '%')}
      <td class="r">${fmt(p.w, 3)}</td><td class="r">${p.g?.length || 0} guns</td>${dotdOn() ? `<td class="r">${priceTag(t)}</td>` : ''}</tr>`).join('');
    const more = document.getElementById('more');
    more.hidden = list.length <= state.plimit;
    more.textContent = `Show more (${list.length - state.plimit} left)`;
  };
  draw();
  app.querySelector('#q').oninput = e => { state.pq = e.target.value; state.plimit = 120; draw(); };
  app.querySelector('#gun').onchange = e => { state.pgun = e.target.value; state.plimit = 120; draw(); };
  app.querySelector('#more').onclick = () => { state.plimit += 240; draw(); };
  app.querySelector('#cats').onclick = e => {
    const b = e.target.closest('.chip'); if (!b) return;
    state.pcat = b.dataset.c; state.plimit = 120;
    app.querySelectorAll('#cats .chip').forEach(c => c.classList.toggle('on', c === b));
    draw();
  };
}

let hostIndex = null;   // tpl -> [[parentTpl, slotName]]
function hostsOf(tpl) {
  if (!hostIndex) {
    const byFilter = D.filters.map(() => []);
    for (const [t, it] of Object.entries(D.items)) for (const s of it.s || []) if (it.fr?.[s.n]) byFilter[s.f].push([t, s.n]);
    hostIndex = {};
    D.filters.forEach((f, i) => { if (byFilter[i].length) for (const t of f) (hostIndex[t] ||= []).push(...byFilter[i]); });
  }
  return hostIndex[tpl] || [];
}

function pagePart(tpl) {
  const p = D.items[tpl];
  if (!p) return notFound();
  if (p.isRoot) { const k = Object.keys(D.weapons).find(k => D.weapons[k].tpl === tpl); if (k) { location.replace('#/w/' + k); return; } }
  const row = (l, val) => `<div class="stat"><span>${l}</span><b>${val}</b></div>`;
  const sg = (val, lowerBetter, unit = '') => val ? `<span class="${(val < 0) === lowerBetter ? 'up' : 'down'}">${signed(val, 1)}${unit}</span>` : '0';
  const hosts = hostsOf(tpl);
  const direct = hosts.filter(([t]) => D.items[t].isRoot), viaParts = hosts.filter(([t]) => !D.items[t].isRoot);
  const DEV = { laser: 'Visible laser', ir: 'IR laser', irlight: 'IR illuminator', light: 'Flashlight' };
  app.innerHTML = `
    <div class="crumb"><a href="#/parts">Parts</a> / ${esc(catName(p.c))}</div>
    <div class="head"><h1>${esc(p.n)}</h1><span class="tag acc">${esc(catName(p.c))}</span>${p.clip ? '<span class="tag">Detachable magazine</span>' : ''}${p.internalMagazine ? '<span class="tag">Built-in magazine</span>' : ''}</div>
    <div class="split">
      <div>
        <div class="viewer small" id="view"><span class="hint">Drag to rotate · scroll to zoom</span><span class="vstat"></span></div>
        ${(p.s || []).length ? `<div class="panel"><h2>Slots on this part</h2>${p.s.filter(s => p.fr?.[s.n]).map(s => `<details><summary><b>${esc(slotLabel(s.n))}</b> — ${D.filters[s.f].length} parts fit${s.q ? ' · required' : ''}</summary><div class="chips">${D.filters[s.f].filter(t => D.items[t]).map(t => `<a class="chip" href="#/p/${t}">${esc(D.items[t].sn || D.items[t].n)}</a>`).join('')}</div></details>`).join('')}</div>` : ''}
      </div>
      <div>
        <div class="panel"><h2>Stats</h2><div class="stats">
          ${row('Ergonomics', sg(p.e, false))}${row('Recoil', sg(p.r, true, '%'))}
          ${row('Accuracy', sg(p.a, false, '%'))}${row('Muzzle velocity', sg(p.v, false, '%'))}
          ${row('Loudness', sg(p.l, true))}${row('Weight', fmt(p.w, 3) + ' kg')}${dotdOn() ? row('DOTD armory', priceTag(tpl)) : ''}
          ${p.cap ? row('Capacity', p.cap + ' rds') : ''}${p.zoom ? row('Magnification', [...new Set(p.zoom.flat())].map(z => z + '×').join(' / ')) : ''}
          ${p.sr ? row('Sighting range', p.sr + ' m') : ''}${p.copies ? row('Max per weapon', p.copies) : ''}
          ${p.dev?.length ? row('Modes', p.dev.map(d => DEV[d] || d).join(', ')) : ''}${p.var ? row('Also loads', p.var.map(c => esc(D.calibres[c]?.label || c)).join(', ')) : ''}
        </div></div>
        <div class="panel"><h2>Fits ${p.g?.length || 0} weapons</h2><div class="chips">${(p.g || []).map(k => D.weapons[k] ? `<a class="chip" href="#/w/${k}">${esc(D.items[D.weapons[k].tpl].sn || k)}</a>` : '').join('') || '<span class="note">No weapon lists this part.</span>'}</div></div>
        <div class="panel"><h2>Mounts on</h2>
          ${direct.length ? `<details open><summary><b>Weapon bodies</b> — ${direct.length}</summary><div class="chips">${direct.map(([t, s]) => `<a class="chip" href="#/p/${t}">${esc(D.items[t].sn || D.items[t].n)}<i>${esc(slotLabel(s))}</i></a>`).join('')}</div></details>` : ''}
          ${viaParts.length ? `<details${direct.length ? '' : ' open'}><summary><b>Other parts</b> — ${viaParts.length}</summary><div class="chips">${viaParts.map(([t, s]) => `<a class="chip" href="#/p/${t}">${esc(D.items[t].sn || D.items[t].n)}<i>${esc(slotLabel(s))}</i></a>`).join('')}</div></details>` : ''}
          ${hosts.length ? '' : '<span class="note">No slot accepts this part.</span>'}</div>
        ${p.x?.length ? `<div class="panel"><h2>Conflicts with</h2><div class="chips">${p.x.map(t => `<a class="chip" href="#/p/${t}">${esc(D.items[t].sn || D.items[t].n)}</a>`).join('')}</div></div>` : ''}
      </div>
    </div>`;
  mountViewer(document.getElementById('view'))?.show(tpl, {}, true);
}

function pageAmmo() {
  const users = {};
  for (const [k, w] of Object.entries(D.weapons)) (users[w.cal] ||= []).push(k);
  const cals = Object.entries(D.calibres).sort((a, b) => (users[b[0]]?.length || 0) - (users[a[0]]?.length || 0));
  const supplies = dotdOn() && DOTD.other.length ? `<section class="panel"><h2>Dawn of the Dead armory — supplies and vanilla-calibre rounds</h2><div class="tbl-wrap"><table><tbody>
    ${DOTD.other.map(o => `<tr><td>${esc(o.n)}<span class="sub">${esc(o.s)}${o.l ? ` · DOTD level ${o.l}` : ''}</span></td><td class="r">${money(o.p)}${o.k > 1 ? ` / ${o.k}` : ''}</td></tr>`).join('')}</tbody></table></div></section>` : '';
  app.innerHTML = `<div class="chips">${cals.map(([k, c]) => `<a class="chip" href="#/ammo/${k}">${esc(c.label)}<i>${c.rounds.length}</i></a>`).join('')}</div>` + supplies +
    cals.map(([k, c]) => `<section class="cal panel" id="cal-${k}"><h3>${esc(c.label)}</h3>
      <span class="tag">${esc(c.class)}</span> <span class="tag">${c.rounds.length} rounds</span> <span class="tag">${users[k]?.length || 0} weapons</span>
      <div class="chips who">${(users[k] || []).map(w => `<a class="chip" href="#/w/${w}">${esc(D.items[D.weapons[w].tpl].sn || w)}</a>`).join('')}</div>
      ${roundsTable(k)}</section>`).join('');
}

function notFound() { app.innerHTML = '<p class="loading">Nothing here. <a href="#/">Back to the weapons</a></p>'; }

// ------------------------------------------------------------------ router
function route() {
  viewer?.dispose(); viewer = null; liveHash = null;
  if (modKey) { document.removeEventListener('keydown', modKey); modKey = null; }
  document.body.classList.remove('modlock');
  pickerEl.hidden = true;
  const parts = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  const nav = parts[0] === 'parts' || parts[0] === 'p' ? 'parts' : parts[0] === 'ammo' ? 'ammo' : 'weapons';
  document.querySelectorAll('#nav a').forEach(a => a.classList.toggle('on', a.dataset.nav === nav));
  if (parts[0] === 'w') pageWeapon(parts[1], parts[2] === 'b' ? parts[3] : null);
  else if (parts[0] === 'p') pagePart(parts[1]);
  else if (parts[0] === 'parts') pageParts();
  else if (parts[0] === 'ammo') { pageAmmo(); if (parts[1]) { document.getElementById('cal-' + parts[1])?.scrollIntoView(); return; } }
  else pageWeapons();
  scrollTo(0, 0);
}

document.addEventListener('click', e => {
  const tr = e.target.closest('tr[data-href]');
  if (tr && !e.target.closest('a')) location.hash = tr.dataset.href;
});

fetch('data/data.json').then(r => r.json()).then(d => {
  D = d;
  fetch('data/dotd.json').then(r => (r.ok ? r.json() : null)).catch(() => null).then(x => {
    if (!x) return;
    DOTD = x;
    const b = document.getElementById('dotd');
    const paint = () => { b.setAttribute('aria-pressed', state.dotd); b.title = `${x.mod} ${x.version}: armory prices and DOTD level locks`; };
    b.hidden = false; paint();
    b.onclick = () => {
      state.dotd = !state.dotd;
      try { localStorage.setItem('efz-dotd', state.dotd ? '1' : '0'); } catch { /* private window */ }
      paint();
      if (liveHash) history.replaceState(null, '', liveHash());   // keep the build being edited
      route();
    };
    if (state.dotd) route();
  });
  document.getElementById('modver').textContent = 'mod v' + d.mod.version;
  addEventListener('hashchange', route);
  route();
}).catch(e => { app.innerHTML = `<p class="loading">Could not load data/data.json (${esc(e.message)}). Serve the folder over http — see README.</p>`; });
