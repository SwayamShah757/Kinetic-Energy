/* avatar.js — the user's 3D avatar: loading, customization, saving.
 * Base model and clothing/hair: CC0 assets in assets/models/ (see README).
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { Rig } from './rig.js?v=2';

export const AVATAR_KEY = 'kinetic.avatar';

export const OPTIONS = {
  skin: ['#f3d2bd', '#e8b99a', '#d6a07e', '#c08a64', '#a36e4b', '#85553a', '#6a412b', '#4e2f20'],
  hairColor: ['#17120f', '#3b2a1e', '#6b4428', '#a06a3a', '#d8b46a', '#9a3b1e', '#b9b9b9', '#3fa7c9'],
  eyes: ['#4a2f19', '#2a1a10', '#7a5a2a', '#3f6b3a', '#3d6fa8', '#7d8a94'],
  cloth: ['#f2f4f7', '#1d2433', '#2f6fd6', '#3fc4e4', '#f0a45a', '#c8323c', '#2f8f5b', '#7a4fd0', '#6b7480'],
  hair: [['short', 'Short'], ['sleek', 'Sleek'], ['bob', 'Bob'], ['ponytail', 'Ponytail'], ['long', 'Long'], ['afro', 'Curly'], ['none', 'Bald']],
  brows: [['natural', 'Natural'], ['bold', 'Bold'], ['thin', 'Thin']],
  beard: [['none', 'None'], ['stubble', 'Stubble'], ['mustache', 'Mustache'], ['beard', 'Beard']],
  face: [['oval', 'Oval'], ['square', 'Square'], ['soft', 'Soft'], ['long', 'Long']],
  top: [['tee', 'Training tee'], ['hoodie', 'Hoodie'], ['fencing', 'Fencing jacket']],
  bottom: [['pants', 'Pants'], ['shorts', 'Shorts']],
  build: [['slim', 'Slim'], ['athletic', 'Athletic'], ['strong', 'Strong'], ['broad', 'Broad']],
};

export const DEFAULT_AVATAR = {
  v: 1, skin: '#c08a64', height: 1.75, build: 'athletic',
  hair: 'short', hairColor: '#3b2a1e', eyes: '#4a2f19', brows: 'natural', beard: 'none', face: 'oval',
  top: 'tee', topColor: '#2f6fd6', bottom: 'pants', bottomColor: '#1d2433', shoesColor: '#f2f4f7',
  headband: false, headbandColor: '#f0a45a', glasses: false, mask: false,
};

// Keep only values this version knows, so an old or damaged save can't break loading.
export function cleanAvatar(a) {
  const out = { ...DEFAULT_AVATAR };
  if (!a || typeof a !== 'object' || Array.isArray(a)) return out;
  for (const k of Object.keys(DEFAULT_AVATAR)) {
    const v = a[k], d = DEFAULT_AVATAR[k];
    if (v == null || typeof v !== typeof d) continue;
    if (OPTIONS[k] && Array.isArray(OPTIONS[k][0]) && !OPTIONS[k].some(o => o[0] === v)) continue;
    if (typeof d === 'string' && d[0] === '#' && !/^#[0-9a-f]{6}$/i.test(v)) continue;
    out[k] = v;
  }
  out.v = DEFAULT_AVATAR.v;
  out.height = Number.isFinite(out.height) ? Math.min(2.05, Math.max(1.4, out.height)) : DEFAULT_AVATAR.height;
  return out;
}
export function loadAvatar() {
  let raw = null;
  try { raw = localStorage.getItem(AVATAR_KEY); } catch (e) { return { ...DEFAULT_AVATAR }; }
  if (!raw) return { ...DEFAULT_AVATAR };
  let a = null;
  try { a = JSON.parse(raw); } catch (e) {}
  const out = cleanAvatar(a);
  // Repair a damaged save in place.
  const fixed = JSON.stringify(out);
  if (fixed !== raw && (!a || Object.keys(out).some(k => a[k] !== out[k]))) { try { localStorage.setItem(AVATAR_KEY, fixed); } catch (e) {} }
  return out;
}
export function resetAvatar() {
  try { localStorage.removeItem(AVATAR_KEY); } catch (e) {}
  return { ...DEFAULT_AVATAR };
}
export function hasAvatar() { try { return !!localStorage.getItem(AVATAR_KEY); } catch (e) { return false; } }
export function saveAvatar(a) {
  a = cleanAvatar(a);
  try { localStorage.setItem(AVATAR_KEY, JSON.stringify(a)); } catch (e) {}
  window.dispatchEvent(new CustomEvent('kinetic:avatarchange', { detail: a }));
}

const loader = new GLTFLoader();
// Load the model's textures through <img>, which the page's security policy always allows.
loader.register((parser) => {
  parser.textureLoader = new THREE.TextureLoader(parser.options.manager);
  return { name: 'KINETIC_img_textures' };
});
const cache = {};
function withTimeout(p, ms, what) {
  let t;
  return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error(what + ' took too long to load')), ms); })]).finally(() => clearTimeout(t));
}
function loadModel(name) {
  if (!cache[name]) {
    const url = 'assets/models/' + name + '.glb?v=3';
    const get = (u) => withTimeout(loader.loadAsync(u), 20000, name);
    cache[name] = get(url).catch(() => get(url + '&r=' + Date.now())).then(g => g.scene);
    cache[name].catch(() => { delete cache[name]; });
  }
  return cache[name];
}

const ZONES = { feet: 1, legs: 2, torso: 8, shorts: 256, hoodie: 1024 };
const TOPS = { tee: ['top_tee', ZONES.torso], hoodie: ['top_hoodie', ZONES.hoodie], fencing: ['top_fencing', ZONES.hoodie] };
const BOTTOMS = { pants: ['bottom_pants', ZONES.legs], shorts: ['bottom_shorts', ZONES.shorts] };
const BUILD = { slim: 0.9, athletic: 1.0, strong: 1.08, broad: 1.16 };
const BASE_HEIGHT = 1.66;

function tint(mat, hex) {
  const gain = (mat.userData.tint && mat.userData.tint.gain) || 1;
  mat.color.set(hex).multiplyScalar(gain);
}

// Soften printed details on garments so they read as plain sportswear.
function flatten(mat, amount) {
  mat.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace('#include <map_fragment>',
      '#ifdef USE_MAP\n vec4 sampledDiffuseColor = texture2D( map, vMapUv );\n sampledDiffuseColor.rgb = mix(sampledDiffuseColor.rgb, vec3(0.5), ' + amount.toFixed(2) + ');\n diffuseColor *= sampledDiffuseColor;\n#endif');
  };
  mat.customProgramCacheKey = () => 'flat' + amount;
}

// Fencing jacket: the long-sleeve garment without its hood, cut closer to the body,
// with a diagonal front closure, seams and quilting painted in the shader.
function fencingJacket(g, mat) {
  const col = g.attributes._cccollar;
  if (col && g.index) {
    const src = g.index.array, out = [];
    for (let t = 0; t < src.length; t += 3) if (col.getX(src[t]) < 0.5 && col.getX(src[t + 1]) < 0.5 && col.getX(src[t + 2]) < 0.5) out.push(src[t], src[t + 1], src[t + 2]);
    g.setIndex(out);
  }
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const torso = 1 - THREE.MathUtils.smoothstep(Math.abs(x), 0.15, 0.24);
    // Pull the loose hem and belly in toward the body.
    const low = 1 - THREE.MathUtils.smoothstep(y, 1.0, 1.25);
    const f = 1 - torso * (0.04 + 0.08 * low);
    x *= f;
    z = 0.03 + (z - 0.03) * (1 - torso * (0.05 + 0.1 * low));
    pos.setXYZ(i, x, y, z);
  }
  g.setAttribute('restPos', pos.clone());
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = 'attribute vec3 restPos;\nvarying vec3 vRest;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvRest = restPos;');
    sh.fragmentShader = 'varying vec3 vRest;\n' + sh.fragmentShader.replace('#include <map_fragment>', `
      {
        vec3 r = vRest;
        float ax = abs(r.x);
        float front = smoothstep(0.02, 0.06, r.z);
        float torso = 1.0 - smoothstep(0.15, 0.2, ax);
        // Diagonal closure from the left collar down to the right hip.
        float zx = mix(0.07, -0.05, smoothstep(0.86, 1.4, r.y));
        float zip = (1.0 - smoothstep(0.002, 0.005, abs(r.x - zx))) * front * torso;
        float flap = (1.0 - smoothstep(0.0, 0.004, abs(r.x - zx - 0.018))) * front * torso;
        // Shoulder yoke and side seams.
        float yoke = (1.0 - smoothstep(0.0015, 0.004, abs(r.y - (1.33 - ax * 0.25)))) * (1.0 - smoothstep(0.17, 0.2, ax));
        float side = (1.0 - smoothstep(0.002, 0.005, abs(r.z - 0.02))) * smoothstep(0.1, 0.12, ax) * torso * (1.0 - smoothstep(1.15, 1.2, r.y));
        // Quilted padding on the weapon-arm side.
        float q = abs(fract((r.x + r.y) * 22.0) - 0.5) + abs(fract((r.y - r.x) * 22.0) - 0.5);
        float quilt = smoothstep(0.82, 0.95, q) * (1.0 - smoothstep(-0.12, -0.04, r.x));
        float hem = 1.0 - smoothstep(0.85, 0.86, r.y);
        float cuff = smoothstep(0.455, 0.46, ax);
        float shade = 1.0 - 0.35 * zip - 0.15 * flap - 0.18 * yoke - 0.15 * side - 0.07 * quilt - 0.08 * hem - 0.12 * cuff;
        diffuseColor.rgb *= 0.5 * shade;
      }`);
  };
  mat.customProgramCacheKey = () => 'fencingJacket';
  mat.roughness = 0.75;
}

function hideZones(mesh, mask) {
  const g = mesh.geometry;
  const z = g.attributes._cczone;
  if (!z) return;
  if (!g.userData.fullIndex) g.userData.fullIndex = g.index.array.slice();
  const src = g.userData.fullIndex, out = [];
  const hid = i => (Math.round(z.getX(i)) & mask) !== 0;
  for (let t = 0; t < src.length; t += 3) {
    if (hid(src[t]) && hid(src[t + 1]) && hid(src[t + 2])) continue;
    out.push(src[t], src[t + 1], src[t + 2]);
  }
  g.setIndex(out);
}

export class Avatar {
  constructor() {
    this.root = new THREE.Group();   // placed in the scene
    this.space = new THREE.Group();  // scaled for height; rig works in its local space
    this.root.add(this.space);
    this.parts = {};
    this.meshes = [];
    this.token = 0;
  }

  async init(cfg) {
    const src = await loadModel('body');
    const model = cloneSkinned(src);
    this.model = model;
    this.space.add(model);
    this.byMat = {};
    model.traverse(o => {
      if (!o.isSkinnedMesh) return;
      o.geometry = o.geometry.clone();
      o.material = o.material.clone();
      o.skeleton.boneInverses = o.skeleton.boneInverses.map(b => b.clone());
      o.frustumCulled = false;
      o.castShadow = true;
      this.byMat[o.material.name] = o;
      this.meshes.push(o);
    });
    this.body = this.byMat.Skin;
    this.skeleton = this.body.skeleton;
    this.rig = new Rig(this.space, model);
    this.setupBuild();
    this.setupBeard();
    this.makeHeadMount();
    this.browBase = this.byMat.Eyebrow.geometry.attributes.position.array.slice();
    try { await this.update(cfg || loadAvatar()); }
    catch (e) {
      // If the saved look can't be built, fall back to the default avatar.
      console.warn('Avatar look failed, using the default:', e);
      await this.update(resetAvatar());
    }
    return this;
  }

  /* Build: each bone gets a thickness scale. The scale is applied to the skinned
     vertices around that bone (instead of bone.scale, which would also stretch and
     shear every child bone). */
  setupBuild() {
    const r = this.rig.base;
    const seg = (a, b, w) => ({ a: r[a].p, b: r[b].p, w });
    this.buildSeg = {};
    const set = (n, s) => { this.buildSeg[n] = s; };
    set('pelvis', seg('pelvis', 'spine_01', 1));
    set('spine_01', seg('spine_01', 'spine_02', 1.1));
    set('spine_02', seg('spine_02', 'spine_03', 1.1));
    set('spine_03', seg('spine_03', 'neck_01', 0.9));
    for (const s of ['l', 'r']) {
      set('clavicle_' + s, seg('clavicle_' + s, 'upperarm_' + s, 0.8));
      set('upperarm_' + s, seg('upperarm_' + s, 'lowerarm_' + s, 1));
      set('lowerarm_' + s, seg('lowerarm_' + s, 'hand_' + s, 0.8));
      set('thigh_' + s, seg('thigh_' + s, 'calf_' + s, 1));
      set('calf_' + s, seg('calf_' + s, 'foot_' + s, 0.8));
    }
  }

  applyBuild(mesh, k) {
    const g = mesh.geometry;
    const pos = g.attributes.position;
    if (!g.userData.basePos) g.userData.basePos = pos.array.slice();
    const base = g.userData.basePos;
    const lenKey = this.lenAmount || 0;
    if (g.userData.buildK === k && g.userData.lenKey === lenKey) return;
    g.userData.buildK = k; g.userData.lenKey = lenKey;
    const si = g.attributes.skinIndex, sw = g.attributes.skinWeight;
    const bones = mesh.skeleton.bones;
    const p = new THREE.Vector3(), c = new THREE.Vector3(), ab = new THREE.Vector3(), d = new THREE.Vector3(), acc = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      p.fromArray(base, i * 3);
      acc.set(0, 0, 0);
      if (k !== 1) {
        for (let j = 0; j < 4; j++) {
          const w = sw.getComponent(i, j);
          if (w <= 0) continue;
          const s = this.buildSeg[bones[si.getComponent(i, j)].name];
          if (!s) continue;
          ab.subVectors(s.b, s.a);
          const t = THREE.MathUtils.clamp(d.subVectors(p, s.a).dot(ab) / ab.lengthSq(), 0, 1);
          c.copy(s.a).addScaledVector(ab, t);
          d.subVectors(p, c);
          acc.addScaledVector(d, (k - 1) * s.w * w);
        }
      }
      pos.setXYZ(i, p.x + acc.x, p.y + acc.y, p.z + acc.z);
    }
    pos.needsUpdate = true;
    this.stretchMesh(mesh);
  }

  // Move vertices with their lengthened bones and update the bind matrices to match.
  stretchMesh(mesh) {
    const g = mesh.geometry, pos = g.attributes.position;
    const sk = mesh.skeleton;
    if (!sk.userData0) sk.userData0 = sk.boneInverses.map(b => b.clone());
    const T = this.rig.lengths;
    sk.bones.forEach((b, i) => {
      const inv = sk.boneInverses[i].copy(sk.userData0[i]);
      if (T && T[b.name]) {
        const d = T[b.name].p.clone().sub(T[b.name].o);
        inv.multiply(new THREE.Matrix4().makeTranslation(-d.x, -d.y, -d.z));
      }
    });
    if (!T) return;
    const si = g.attributes.skinIndex, sw = g.attributes.skinWeight;
    const ts = sk.bones.map(b => T[b.name]);
    const v = new THREE.Vector3(), o = new THREE.Vector3(), acc = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i);
      acc.set(0, 0, 0);
      let wsum = 0;
      for (let j = 0; j < 4; j++) {
        const w = sw.getComponent(i, j);
        if (w <= 0) continue;
        const t = ts[si.getComponent(i, j)];
        if (t) t.map(v, o); else o.copy(v);
        acc.addScaledVector(o, w); wsum += w;
      }
      if (wsum > 0) pos.setXYZ(i, acc.x / wsum, acc.y / wsum, acc.z / wsum);
    }
    pos.needsUpdate = true;
  }

  makeHeadMount() {
    // A mount in model space, attached to the head bone so accessories follow the head.
    const mount = new THREE.Group();
    this.space.add(mount);
    this.space.updateMatrixWorld(true);
    this.rig.bones.head.attach(mount);
    this.headMount = mount;
    this.acc = {};

    const band = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 40, 1, true), new THREE.MeshStandardMaterial({ roughness: 0.8, side: THREE.DoubleSide }));
    band.scale.set(0.083, 0.026, 0.104);
    band.position.set(0, 1.598, 0.047);
    band.rotation.x = -0.06;
    this.acc.headband = band;

    const gl = new THREE.Group();
    const frameM = new THREE.MeshStandardMaterial({ color: 0x15171c, roughness: 0.35, metalness: 0.3 });
    const lensM = new THREE.MeshStandardMaterial({ color: 0x9fd8ff, transparent: true, opacity: 0.18, roughness: 0.05 });
    for (const s of [-1, 1]) {
      const rim = new THREE.Mesh(new THREE.TorusGeometry(0.019, 0.002, 8, 32), frameM);
      rim.scale.set(1.15, 0.85, 1);
      rim.position.set(s * 0.03, 1.553, 0.15);
      const lens = new THREE.Mesh(new THREE.CircleGeometry(0.018, 24), lensM);
      lens.scale.copy(rim.scale); lens.position.copy(rim.position);
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.003, 0.004, 0.12), frameM);
      arm.position.set(s * 0.066, 1.558, 0.09);
      arm.rotation.y = s * -0.25;
      gl.add(rim, lens, arm);
    }
    const bridge = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.003, 0.003), frameM);
    bridge.position.set(0, 1.558, 0.153);
    gl.add(bridge);
    this.acc.glasses = gl;

    const mask = new THREE.Group();
    const cv = document.createElement('canvas'); cv.width = cv.height = 64;
    const cx = cv.getContext('2d');
    cx.fillStyle = '#1a1d22'; cx.fillRect(0, 0, 64, 64);
    cx.strokeStyle = '#6b727c'; cx.lineWidth = 3;
    for (let i = 0; i <= 64; i += 16) { cx.beginPath(); cx.moveTo(i, 0); cx.lineTo(i, 64); cx.moveTo(0, i); cx.lineTo(64, i); cx.stroke(); }
    const tex = new THREE.CanvasTexture(cv); tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.repeat.set(14, 10); tex.colorSpace = THREE.SRGBColorSpace;
    const shell = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 24, Math.PI * 0.5 - Math.PI * 0.62, Math.PI * 1.24, 0.12, Math.PI * 0.78),
      new THREE.MeshStandardMaterial({ map: tex, roughness: 0.5, metalness: 0.4, side: THREE.DoubleSide }));
    shell.scale.set(0.098, 0.135, 0.122);
    shell.position.set(0, 1.555, 0.06);
    const white = new THREE.MeshStandardMaterial({ color: 0xeef0f2, roughness: 0.85, side: THREE.DoubleSide });
    const back = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16, Math.PI * 1.5 - Math.PI * 0.4, Math.PI * 0.8, 0.1, Math.PI * 0.62), white);
    back.scale.set(0.095, 0.132, 0.118); back.position.copy(shell.position);
    const bib = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.105, 0.07, 28, 1, true, -Math.PI * 0.5, Math.PI), white);
    bib.position.set(0, 1.425, 0.075); bib.scale.z = 0.85;
    const trim = new THREE.Mesh(new THREE.TorusGeometry(1, 0.06, 8, 40, Math.PI), white);
    trim.rotation.x = Math.PI / 2; trim.scale.set(0.08, 0.1, 0.1); trim.position.set(0, 1.462, 0.06);
    mask.add(shell, back, bib, trim);
    this.acc.mask = mask;

    for (const o of Object.values(this.acc)) { o.visible = false; mount.add(o); }

    // High stand-up collar for the fencing jacket, attached to the neck.
    const neckMount = new THREE.Group();
    this.space.add(neckMount);
    this.space.updateMatrixWorld(true);
    this.rig.bones.neck_01.attach(neckMount);
    const cw = new THREE.MeshStandardMaterial({ color: 0xe9ebef, roughness: 0.75, side: THREE.DoubleSide });
    const collar = new THREE.Group();
    const band2 = new THREE.Mesh(new THREE.CylinderGeometry(0.064, 0.095, 0.07, 32, 1, true), cw);
    band2.position.set(0, 1.415, 0.028); band2.scale.z = 0.95;
    const rim2 = new THREE.Mesh(new THREE.TorusGeometry(0.064, 0.004, 8, 32), new THREE.MeshStandardMaterial({ color: 0xc9ced6, roughness: 0.7 }));
    rim2.rotation.x = Math.PI / 2; rim2.position.set(0, 1.45, 0.028); rim2.scale.y = 0.95;
    const tab = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.04, 0.008), cw);
    tab.position.set(-0.035, 1.425, 0.09); tab.rotation.y = -0.5;
    collar.add(band2, rim2, tab);
    collar.visible = false;
    neckMount.add(collar);
    this.collar = collar;
  }

  // Facial hair is painted onto the skin in the shader, using each point's rest position.
  setupBeard() {
    const g = this.body.geometry;
    g.setAttribute('restPos', g.attributes.position.clone());
    const u = this.beardU = { uBeard: { value: 0 }, uBeardColor: { value: new THREE.Color() } };
    const m = this.body.material;
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, u);
      sh.vertexShader = 'attribute vec3 restPos;\nvarying vec3 vRest;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvRest = restPos;');
      sh.fragmentShader = 'uniform float uBeard;\nuniform vec3 uBeardColor;\nvarying vec3 vRest;\n' + sh.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
      if (uBeard > 0.5 && vRest.z > 0.04) {
        float x = abs(vRest.x), y = vRest.y;
        float front = smoothstep(0.05, 0.09, vRest.z);
        float mus = smoothstep(1.497, 1.500, y) * (1.0 - smoothstep(1.508, 1.513, y)) * (1.0 - smoothstep(0.022, 0.032, x)) * smoothstep(0.12, 0.135, vRest.z);
        float top = 1.512 + max(0.0, x - 0.03) * 0.45;
        float jaw = smoothstep(1.438, 1.452, y) * (1.0 - smoothstep(top - 0.008, top + 0.004, y)) * front;
        float lips = 1.0 - smoothstep(0.8, 1.15, length(vec2(x / 0.024, (y - 1.489) / 0.0085)));
        jaw *= 1.0 - lips;
        float amt = uBeard < 1.5 ? jaw * 0.35 : (uBeard < 2.5 ? mus * 0.9 : max(jaw, mus) * 0.85);
        diffuseColor.rgb = mix(diffuseColor.rgb, uBeardColor, amt);
      }`);
    };
    m.customProgramCacheKey = () => 'beard';
  }

  async setPart(slot, file) {
    const cur = this.parts[slot];
    if (cur && cur.file === file) return cur;
    if (!file) { if (cur) this.dropPart(slot); return null; }
    const scene = await loadModel(file === 'top_fencing' ? 'top_hoodie' : file);
    if (this.want[slot] !== file) return null;
    if (this.parts[slot] && this.parts[slot].file === file) return this.parts[slot];
    if (this.parts[slot]) this.dropPart(slot);
    const list = [];
    scene.traverse(o => { if (o.isSkinnedMesh) list.push(o); });
    const meshes = list.map(o => {
      const g = o.geometry.clone();
      const mat = o.material.clone();
      if (file === 'top_fencing') fencingJacket(g, mat);
      else if (slot === 'top') flatten(mat, 0.97);
      if (slot === 'bottom') flatten(mat, 0.55);
      if (slot === 'hair') { mat.alphaTest = 0.4; }
      const m = new THREE.SkinnedMesh(g, mat);
      const bones = o.skeleton.bones.map(b => this.rig.bones[b.name]);
      m.bind(new THREE.Skeleton(bones, o.skeleton.boneInverses.map(b => b.clone())), o.bindMatrix);
      m.frustumCulled = false;
      m.castShadow = true;
      this.body.parent.add(m);
      this.meshes.push(m);
      return m;
    });
    return (this.parts[slot] = { file, meshes });
  }
  dropPart(slot) {
    for (const m of this.parts[slot].meshes) {
      m.removeFromParent(); m.geometry.dispose(); m.material.dispose();
      this.meshes.splice(this.meshes.indexOf(m), 1);
    }
    delete this.parts[slot];
  }

  async update(cfg) {
    cfg = cleanAvatar(cfg);
    this.cfg = { ...cfg };
    const my = ++this.token;
    const top = TOPS[cfg.top] || TOPS.tee, bot = BOTTOMS[cfg.bottom] || BOTTOMS.pants;
    this.want = { top: top[0], bottom: bot[0], shoes: 'shoes', hair: cfg.hair === 'none' ? null : 'hair_' + cfg.hair };
    await Promise.all(Object.entries(this.want).map(([s, f]) => this.setPart(s, f)));
    if (my !== this.token) return;

    hideZones(this.body, top[1] | bot[1] | ZONES.feet);
    if (this.parts.bottom) for (const m of this.parts.bottom.meshes) hideZones(m, top[1]);

    tint(this.body.material, cfg.skin);
    tint(this.byMat.Iris.material, cfg.eyes);
    tint(this.byMat.Eyebrow.material, cfg.hairColor);
    this.byMat.Eyebrow.material.alphaTest = cfg.brows === 'bold' ? 0.12 : cfg.brows === 'thin' ? 0.55 : 0.3;
    const bp = this.byMat.Eyebrow.geometry.attributes.position;
    const sy = cfg.brows === 'bold' ? 1.6 : cfg.brows === 'thin' ? 0.6 : 1;
    for (let i = 0; i < bp.count; i++) bp.setY(i, 1.562 + (this.browBase[i * 3 + 1] - 1.562) * sy);
    bp.needsUpdate = true;

    const k = BUILD[cfg.build] || 1;
    // Height: part comes from longer or shorter limb and spine bones, the rest from overall size.
    const H = cfg.height || 1.75;
    const amount = THREE.MathUtils.clamp((H / BASE_HEIGHT - 1) * 0.6, -0.1, 0.14);
    this.lenAmount = Math.round(amount * 1000) / 1000;
    if (this.rig.lenAmount !== this.lenAmount) {
      this.rig.lenAmount = this.lenAmount;
      this.addedH = this.rig.setLengths(this.lenAmount);
    }
    this.applyBuild(this.body, k);
    for (const m of Object.values(this.byMat)) {
      if (m === this.body) continue;
      if (m === this.byMat.Eyebrow) this.stretchMesh(m);
      else this.applyBuild(m, 1);
    }
    const colors = { top: cfg.top === 'fencing' ? '#f4f5f7' : cfg.topColor, bottom: cfg.bottomColor, shoes: cfg.shoesColor, hair: cfg.hairColor };
    for (const [s, part] of Object.entries(this.parts)) for (const m of part.meshes) {
      tint(m.material, colors[s]);
      this.applyBuild(m, s === 'hair' ? 1 : k);
      if (s === 'hair') m.visible = !cfg.mask;
    }

    this.beardU.uBeard.value = { none: 0, stubble: 1, mustache: 2, beard: 3 }[cfg.beard] || 0;
    this.beardU.uBeardColor.value.set(cfg.hairColor);

    const face = { oval: {}, square: { face_jaw_width_incr: 1, face_chin_incr: 0.4 }, soft: { face_eye_size_incr: 0.8, face_jaw_width_decr: 0.6, face_nose_width_decr: 0.5 }, long: { face_chin_incr: 1, face_jaw_width_decr: 0.5, face_nose_width_incr: 0.4 } }[cfg.face] || {};
    for (const m of this.meshes) {
      if (!m.morphTargetDictionary) continue;
      for (const [n, i] of Object.entries(m.morphTargetDictionary)) m.morphTargetInfluences[i] = face[n] || 0;
    }

    this.acc.headband.visible = !!cfg.headband && !cfg.mask;
    this.acc.headband.material.color.set(cfg.headbandColor);
    // Fit the headband just outside the current hair.
    let rx = 0.072, z0 = -0.047, z1 = 0.141;
    if (this.parts.hair) {
      const hp = this.parts.hair.meshes[0].geometry.userData.basePos;
      for (let i = 0; i < hp.length; i += 3) {
        if (Math.abs(hp[i + 1] - 1.598) > 0.012) continue;
        rx = Math.max(rx, Math.abs(hp[i])); z0 = Math.max(-0.08, Math.min(z0, hp[i + 2])); z1 = Math.max(z1, hp[i + 2]);
      }
    }
    this.acc.headband.scale.set(rx + 0.004, 0.022, (z1 - z0) / 2 + 0.004);
    this.acc.headband.position.z = (z0 + z1) / 2;
    this.acc.glasses.visible = !!cfg.glasses && !cfg.mask;
    this.acc.mask.visible = !!cfg.mask;
    this.collar.visible = cfg.top === 'fencing';

    this.scale = H / (BASE_HEIGHT + (this.addedH || 0));
    if (!Number.isFinite(this.scale) || this.scale <= 0) this.scale = 1;
    this.space.scale.setScalar(this.scale);
  }

  // Fencing foil held in the right hand.
  setFoil(on) {
    if (!this.foil && on) {
      const f = new THREE.Group();
      const steel = new THREE.MeshStandardMaterial({ color: 0xcfd6de, metalness: 0.8, roughness: 0.3 });
      const blade = new THREE.Mesh(new THREE.CylinderGeometry(0.002, 0.004, 0.85, 6), steel);
      blade.position.y = 0.5;
      const guard = new THREE.Mesh(new THREE.SphereGeometry(0.045, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), steel);
      guard.position.y = 0.07; guard.scale.y = 0.6;
      const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.12, 8), new THREE.MeshStandardMaterial({ color: 0x222222 }));
      f.add(blade, guard, grip);
      this.foil = f;
      this.space.add(f);
    }
    if (this.foil) this.foil.visible = !!on;
    this.rig.curlFingers('r', on ? 1 : 0.3);
  }
  // Sport equipment used by the technique demos.
  setProp(kind) {
    this.props = this.props || {};
    for (const p of Object.values(this.props)) p.visible = false;
    this.propKind = kind || null;
    if (kind && !this.props[kind]) {
      const g = new THREE.Group();
      const M = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.6, ...o });
      const add = (geo, m, y = 0) => { const x = new THREE.Mesh(geo, m); x.position.y = y; x.castShadow = true; g.add(x); return x; };
      if (kind === 'bat') {
        const pts = [[0.0, -0.08], [0.022, -0.08], [0.022, -0.065], [0.013, -0.05], [0.014, 0.25], [0.03, 0.5], [0.032, 0.72], [0.0, 0.74]].map(([r, y]) => new THREE.Vector2(r, y));
        add(new THREE.LatheGeometry(pts, 16), M(0xc89b62, { roughness: 0.45 }));
      } else if (kind === 'baseball') {
        add(new THREE.SphereGeometry(0.037, 16, 12), M(0xf6f3ea));
        const glove = new THREE.Mesh(new THREE.SphereGeometry(0.09, 16, 12), M(0x7a4a26));
        glove.scale.set(0.9, 1.15, 0.45); glove.castShadow = true;
        this.glove = glove; this.space.add(glove);
      } else if (kind === 'soccer') {
        const cv = document.createElement('canvas'); cv.width = 128; cv.height = 64;
        const c = cv.getContext('2d'); c.fillStyle = '#fff'; c.fillRect(0, 0, 128, 64); c.fillStyle = '#111';
        for (let i = 0; i < 12; i++) { c.beginPath(); c.arc((i % 6) * 22 + 10 + (i > 5 ? 10 : 0), i > 5 ? 46 : 18, 7, 0, Math.PI * 2); c.fill(); }
        const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace;
        add(new THREE.SphereGeometry(0.11, 20, 14), M(0xffffff, { map: t }));
      } else if (kind === 'kettlebell') {
        add(new THREE.SphereGeometry(0.1, 16, 12), M(0x2a2d33, { metalness: 0.4, roughness: 0.4 }), -0.08);
        add(new THREE.TorusGeometry(0.06, 0.015, 8, 16, Math.PI), M(0x2a2d33, { metalness: 0.4 }), 0.0);
      }
      this.props[kind] = g;
      this.space.add(g);
    }
    if (kind) this.props[kind].visible = true;
    if (this.glove) this.glove.visible = kind === 'baseball';
    if (kind === 'bat' || kind === 'kettlebell') { this.rig.curlFingers('l', 1); this.rig.curlFingers('r', 1); }
    else if (kind === 'baseball') { this.rig.curlFingers('l', 0.6); this.rig.curlFingers('r', 0.6); }
    else { this.rig.curlFingers('l', 0.3); if (kind) this.rig.curlFingers('r', 0.3); }
  }

  placeProp(demo, t, P, releasePose) {
    const kind = demo.prop, g = this.props && this.props[kind];
    if (!g || this.propKind !== kind) return;
    const r = this.rig, k = r.poseScale;
    const hand = (s) => r.spaceP(r.bones['hand_' + s]).lerp(r.spaceP(r.bones['middle_01_' + s]), 0.7);
    const released = demo.release != null && t > demo.release;
    if (kind === 'bat') {
      g.position.copy(hand('l').lerp(hand('r'), 0.5));
      g.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), P.prop || new THREE.Vector3(0, 1, 0));
    } else if (kind === 'kettlebell') {
      g.position.copy(hand('l').lerp(hand('r'), 0.5));
    } else if (kind === 'baseball') {
      this.glove.position.copy(hand('l'));
      this.glove.quaternion.copy(r.spaceQ(r.bones.hand_l));
      if (released) {
        if (!demo._from || demo._fromK !== k) { demo._from = releasePose().right_wrist.clone(); demo._fromK = k; }
        const u = t - demo.release;
        g.position.copy(demo._from).add(new THREE.Vector3(0, 0.6 * u - 4.9 * u * u, 14 * u));
        g.visible = u < 0.8;
      } else { g.visible = true; g.position.copy(hand('r')); }
    } else if (kind === 'soccer') {
      if (demo.dribble) g.position.set(0, 0.11, P.pelvis.z + 0.55 * k + Math.sin(t * 9) * 0.05);
      else {
        const u = released ? t - demo.release : 0;
        g.position.set(-0.05 * k, 0.11 + Math.max(0, 3 * u - 4.9 * u * u) * (demo.id === 'kick' ? 1 : 0), 0.42 * k + u * (demo.id === 'kick' ? 12 : 6));
      }
      g.rotation.x = g.position.z * 4;
    }
  }

  // Place the foil at the right hand, pointing along dir (avatar space).
  aimFoil(dir) {
    if (!this.foil || !this.foil.visible) return;
    const h = this.rig.spaceP(this.rig.bones.hand_r);
    const m = this.rig.spaceP(this.rig.bones.middle_01_r);
    this.foil.position.copy(h.lerp(m, 0.6));
    this.foil.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
  }
}
