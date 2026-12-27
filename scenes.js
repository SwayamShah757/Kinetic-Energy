/* scenes.js — 3D sport environments.
 * To add a scene: add an entry to SCENES and map a sport to it in SPORT_SCENES.
 * The play area runs along the Z axis, centered on the origin, floor at y = 0.
 */
import * as THREE from 'three';

const mat = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.8, ...o });
function box(g, w, h, d, x, y, z, m) {
  const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
  b.position.set(x, y, z); b.receiveShadow = true; g.add(b); return b;
}
function plane(g, w, d, x, y, z, m) {
  const p = new THREE.Mesh(new THREE.PlaneGeometry(w, d), m);
  p.rotation.x = -Math.PI / 2; p.position.set(x, y, z); p.receiveShadow = true; g.add(p); return p;
}
function canvasTex(w, h, draw, rx = 1, ry = 1) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rx, ry); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}
function lights(g, { sky = 0xffffff, ground = 0x404040, hemi = 1.3, sun = 2.2, sunColor = 0xffffff } = {}) {
  g.add(new THREE.HemisphereLight(sky, ground, hemi));
  const d = new THREE.DirectionalLight(sunColor, sun);
  d.position.set(3, 7, 4);
  d.castShadow = true;
  d.shadow.mapSize.set(1024, 1024);
  Object.assign(d.shadow.camera, { left: -5, right: 5, top: 5, bottom: -5, near: 1, far: 20 });
  d.shadow.bias = -0.0005;
  g.add(d, d.target);
  const rim = new THREE.DirectionalLight(0x9fdcff, 0.8); rim.position.set(-4, 3, -5); g.add(rim);
  return d;
}

function piste() {
  const g = new THREE.Group();
  const sun = lights(g, { ground: 0x5a4630 });
  const wood = canvasTex(256, 256, (c, w, h) => {
    for (let i = 0; i < 8; i++) {
      c.fillStyle = i % 2 ? '#b98a58' : '#c49663'; c.fillRect(i * 32, 0, 32, h);
      c.fillStyle = 'rgba(80,50,20,.25)'; c.fillRect(i * 32, 0, 1, h); c.fillRect(i * 32, (i * 71) % h, 32, 1);
    }
  }, 14, 14);
  plane(g, 40, 40, 0, -0.01, 0, mat(0xffffff, { map: wood, roughness: 0.55 }));
  // 14 m piste, 1.8 m wide, plus 1.5 m run-off at each end.
  const metal = mat(0x8d97a3, { metalness: 0.35, roughness: 0.45 });
  box(g, 1.8, 0.02, 17, 0, -0.01, 0, metal);
  const warn = mat(0x5c6672, { metalness: 0.3, roughness: 0.5 });
  for (const s of [-1, 1]) plane(g, 1.8, 2, 0, 0.001, s * 6, warn);
  const line = mat(0xffffff, { roughness: 0.6 });
  for (const z of [0, -2, 2, -5, 5, -7, 7]) plane(g, 1.8, 0.05, 0, 0.002, z, line);
  for (const s of [-1, 1]) plane(g, 0.05, 17, s * 0.9, 0.002, 0, line);
  // Walls and backdrop
  const wall = mat(0x1b3556);
  box(g, 0.3, 8, 30, -8, 4, 0, wall);
  box(g, 0.3, 8, 30, 8, 4, 0, wall);
  box(g, 16, 8, 0.3, 0, 4, -13, wall);
  box(g, 16, 8, 0.3, 0, 4, 13, wall);
  const banner = canvasTex(512, 128, (c, w, h) => {
    c.fillStyle = '#04162f'; c.fillRect(0, 0, w, h);
    c.fillStyle = '#5dd5f1'; c.fillRect(0, h - 14, w, 14);
    c.fillStyle = '#f0a45a'; c.fillRect(0, 0, w, 8);
    c.fillStyle = '#e8f4f8'; c.font = 'bold 64px sans-serif'; c.textAlign = 'center'; c.fillText('KINETIC', w / 2, 84);
  });
  const bm = mat(0xffffff, { map: banner });
  for (const z of [-5, 0, 5]) {
    const b = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 0.9), bm);
    b.position.set(-7.8, 4.2, z); b.rotation.y = Math.PI / 2; g.add(b);
  }
  // Bleachers
  const seat = mat(0x2c5d8a), step = mat(0x3a4656);
  for (let i = 0; i < 5; i++) {
    box(g, 0.8, 0.4 * (i + 1), 14, -4.2 - i * 0.8, 0.2 * (i + 1), 0, step);
    box(g, 0.35, 0.06, 14, -4.1 - i * 0.8, 0.4 * (i + 1) + 0.03, 0, seat);
  }
  // Ceiling lights
  const lamp = new THREE.MeshBasicMaterial({ color: 0xfff6e0 });
  for (const z of [-6, -2, 2, 6]) box(g, 1.6, 0.08, 0.5, 0, 6.5, z, lamp);
  // Scoring box
  box(g, 0.5, 0.8, 0.5, -2.2, 0.4, 3.2, mat(0x222831));
  box(g, 0.08, 0.4, 0.9, -2.2, 1.0, 3.2, mat(0x111111));
  box(g, 0.1, 0.12, 0.2, -2.2, 1.05, 3.45, new THREE.MeshBasicMaterial({ color: 0xff3b3b }));
  box(g, 0.1, 0.12, 0.2, -2.2, 1.05, 2.95, new THREE.MeshBasicMaterial({ color: 0x3bff7a }));
  return { group: g, background: 0x142a45, fog: null, sun };
}

function track() {
  const g = new THREE.Group();
  const sun = lights(g, { sky: 0xdff1ff, ground: 0x4d6b3a, hemi: 1.4, sun: 2.4, sunColor: 0xfff1dc });
  plane(g, 120, 120, 0, -0.01, 0, mat(0x4f8a3c));
  const lane = 1.22, lanes = 6;
  plane(g, lane * lanes, 80, 0, 0, 0, mat(0xb5483a, { roughness: 0.95 }));
  const white = mat(0xf4f4f4);
  for (let i = 0; i <= lanes; i++) plane(g, 0.05, 80, -lane * lanes / 2 + i * lane, 0.005, 0, white);
  for (const z of [-10, 0, 10, 20]) plane(g, lane * lanes, 0.06, 0, 0.006, z, white);
  // Shift so the avatar stands in the middle of a lane.
  g.children.forEach(o => { if (o.isMesh && o.position.y >= 0) o.position.x += lane / 2; });
  const stand = mat(0x8a94a3), seat = mat(0x2f6fd6);
  for (let i = 0; i < 8; i++) {
    box(g, 1, 0.5 * (i + 1), 50, -9 - i, 0.25 * (i + 1), 0, stand);
    box(g, 0.4, 0.08, 50, -8.8 - i, 0.5 * (i + 1) + 0.04, 0, seat);
  }
  const trunk = mat(0x6b4a2f), leaf = mat(0x2f6b34);
  for (let i = 0; i < 12; i++) {
    const z = -30 + i * 5.5, x = 10 + (i % 3) * 2;
    box(g, 0.3, 2, 0.3, x, 1, z, trunk);
    const t = new THREE.Mesh(new THREE.IcosahedronGeometry(1.6, 1), leaf); t.position.set(x, 3.2, z); g.add(t);
  }
  return { group: g, background: 0x9ccbee, fog: new THREE.Fog(0x9ccbee, 25, 70), sun };
}

function studio() {
  const g = new THREE.Group();
  const sun = lights(g, { ground: 0x223344, hemi: 1.5 });
  const floor = new THREE.Mesh(new THREE.CircleGeometry(1.2, 48), mat(0x1c446c, { roughness: 0.6 }));
  floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; g.add(floor);
  const ring = new THREE.Mesh(new THREE.RingGeometry(1.15, 1.2, 64), new THREE.MeshBasicMaterial({ color: 0x5dd5f1 }));
  ring.rotation.x = -Math.PI / 2; ring.position.y = 0.003; g.add(ring);
  return { group: g, background: 0x0b2748, fog: null, sun };
}


function cyl(g, r0, r1, h, x, y, z, m, seg = 16) {
  const c = new THREE.Mesh(new THREE.CylinderGeometry(r0, r1, h, seg), m);
  c.position.set(x, y, z); c.receiveShadow = true; g.add(c); return c;
}
function disc(g, r, x, y, z, m) {
  const d = new THREE.Mesh(new THREE.CircleGeometry(r, 48), m);
  d.rotation.x = -Math.PI / 2; d.position.set(x, y, z); d.receiveShadow = true; g.add(d); return d;
}
function ring(g, r, w, x, y, z, m) {
  const d = new THREE.Mesh(new THREE.RingGeometry(r - w, r, 64), m);
  d.rotation.x = -Math.PI / 2; d.position.set(x, y, z); g.add(d); return d;
}
function grassTex(a, b) {
  return canvasTex(256, 256, (c, w, h) => {
    c.fillStyle = a; c.fillRect(0, 0, w, h / 2);
    c.fillStyle = b; c.fillRect(0, h / 2, w, h / 2);
    for (let i = 0; i < 1500; i++) { c.fillStyle = i % 2 ? 'rgba(0,0,0,.06)' : 'rgba(255,255,255,.05)'; c.fillRect((i * 97) % w, (i * 57) % h, 2, 3); }
  }, 1, 8);
}
function bannerMat(text) {
  return mat(0xffffff, { map: canvasTex(512, 128, (c, w, h) => {
    c.fillStyle = '#04162f'; c.fillRect(0, 0, w, h);
    c.fillStyle = '#5dd5f1'; c.fillRect(0, h - 14, w, 14);
    c.fillStyle = '#f0a45a'; c.fillRect(0, 0, w, 8);
    c.fillStyle = '#e8f4f8'; c.font = 'bold 60px sans-serif'; c.textAlign = 'center'; c.fillText(text, w / 2, 84);
  }) });
}
function sign(g, w, h, x, y, z, ry, m) {
  const s = new THREE.Mesh(new THREE.PlaneGeometry(w, h), m);
  s.position.set(x, y, z); s.rotation.y = ry; g.add(s); return s;
}

function gym() {
  const g = new THREE.Group();
  const sun = lights(g, { ground: 0x30343c, hemi: 1.4 });
  const rubber = canvasTex(128, 128, (c, w, h) => {
    c.fillStyle = '#2b2f36'; c.fillRect(0, 0, w, h);
    for (let i = 0; i < 500; i++) { c.fillStyle = i % 3 ? 'rgba(255,255,255,.07)' : 'rgba(93,213,241,.25)'; c.fillRect((i * 53) % w, (i * 91) % h, 2, 2); }
    c.fillStyle = 'rgba(0,0,0,.35)'; c.fillRect(0, 0, w, 2); c.fillRect(0, 0, 2, h);
  }, 16, 16);
  plane(g, 24, 24, 0, -0.005, 0, mat(0xffffff, { map: rubber, roughness: 0.95 }));
  // Lifting platform
  box(g, 2.4, 0.02, 2.4, 0, -0.01, 0, mat(0xb48a5a, { roughness: 0.6 }));
  for (const s of [-1, 1]) plane(g, 0.5, 2.4, s * 0.95, 0.002, 0, mat(0x1d2026));
  const wall = mat(0x2a3442), trim = mat(0x5dd5f1, { emissive: 0x0b3a48 });
  box(g, 0.3, 6, 20, -6, 3, 0, wall); box(g, 0.3, 6, 20, 6, 3, 0, wall);
  box(g, 12, 6, 0.3, 0, 3, -8, wall); box(g, 12, 6, 0.3, 0, 3, 8, wall);
  box(g, 0.05, 0.08, 16, -5.83, 3.2, 0, trim);
  // Mirror wall
  box(g, 0.04, 2.2, 8, -5.82, 1.5, 0, mat(0x9fb4c8, { metalness: 0.6, roughness: 0.15 }));
  sign(g, 3.2, 0.8, -5.8, 4.1, 0, Math.PI / 2, bannerMat('KINETIC'));
  sign(g, 3.2, 0.8, 0, 3.6, -7.8, 0, bannerMat('KINETIC'));
  const steel = mat(0x1b1e24, { metalness: 0.5, roughness: 0.4 }), chrome = mat(0xc8ced6, { metalness: 0.8, roughness: 0.25 });
  const plate = mat(0xc8323c), plate2 = mat(0x2f6fd6);
  // Squat racks
  for (const z of [-4.5, 4.5]) {
    const x = -3.6;
    for (const dx of [-0.5, 0.5]) for (const dz of [-0.6, 0.6]) box(g, 0.08, 2.3, 0.08, x + dx, 1.15, z + dz, steel);
    for (const dx of [-0.5, 0.5]) box(g, 0.08, 0.08, 1.28, x + dx, 2.3, z, steel);
    for (const dz of [-0.6, 0.6]) box(g, 1.08, 0.08, 0.08, x, 2.3, z + dz, steel);
    const bar = cyl(g, 0.015, 0.015, 2.1, x + 0.6, 1.4, z, chrome, 8); bar.rotation.x = Math.PI / 2;
    for (const s of [-1, 1]) { const p = cyl(g, 0.22, 0.22, 0.06, x + 0.6, 1.4, z + s * 0.85, plate, 24); p.rotation.x = Math.PI / 2; }
  }
  // Dumbbell rack
  box(g, 0.5, 0.06, 3, -5.2, 0.6, 0, steel); box(g, 0.5, 0.06, 3, -5.3, 0.95, 0, steel);
  for (let i = 0; i < 8; i++) for (const [y, x] of [[0.7, -5.2], [1.05, -5.3]]) {
    const z = -1.3 + i * 0.37;
    const h = cyl(g, 0.015, 0.015, 0.3, x, y, z, chrome, 6); h.rotation.z = Math.PI / 2;
    for (const s of [-1, 1]) { const d = cyl(g, 0.07, 0.07, 0.06, x + s * 0.12, y, z, steel, 10); d.rotation.z = Math.PI / 2; }
  }
  // Bench and plyo boxes
  box(g, 0.35, 0.08, 1.3, 3.8, 0.45, -4, mat(0x222222));
  for (const dz of [-0.5, 0.5]) box(g, 0.3, 0.42, 0.06, 3.8, 0.21, -4 + dz, steel);
  box(g, 0.6, 0.5, 0.6, -2.6, 0.25, 2.6, mat(0xc49a68));
  box(g, 0.6, 0.35, 0.6, -2.6, 0.175, 3.3, mat(0xb48a5a));
  for (let i = 0; i < 4; i++) cyl(g, 0.22, 0.22, 0.05, 3.6, 0.03 + i * 0.055, 4, i % 2 ? plate : plate2, 24);
  // Vertical-jump measuring pole
  cyl(g, 0.03, 0.03, 3.2, -1.6, 1.6, -1.4, chrome, 8);
  for (let i = 0; i < 12; i++) box(g, 0.3, 0.015, 0.05, -1.45, 2.1 + i * 0.08, -1.4, i % 2 ? mat(0xf0a45a) : mat(0x5dd5f1));
  const lamp = new THREE.MeshBasicMaterial({ color: 0xfff6e0 });
  for (const z of [-5, 0, 5]) box(g, 2, 0.06, 0.4, 0, 5.2, z, lamp);
  return { group: g, background: 0x1e2632, fog: null, sun };
}

function baseball() {
  const g = new THREE.Group();
  const sun = lights(g, { sky: 0xdff1ff, ground: 0x5a6b3a, hemi: 1.4, sun: 2.4, sunColor: 0xfff1dc });
  plane(g, 140, 140, 0, -0.01, 0, mat(0xffffff, { map: grassTex('#4c8a3a', '#56963f'), roughness: 1 }));
  const dirt = mat(0xb07a4c, { roughness: 1 }), white = mat(0xf4f4f4);
  // Dirt area around the athlete, with home plate and batter's boxes.
  disc(g, 3.2, 0, 0, 0, dirt);
  const shape = new THREE.Shape();
  shape.moveTo(-0.215, 0.2); shape.lineTo(0.215, 0.2); shape.lineTo(0.215, 0); shape.lineTo(0, -0.215); shape.lineTo(-0.215, 0); shape.closePath();
  const hp = new THREE.Mesh(new THREE.ShapeGeometry(shape), white);
  hp.rotation.x = -Math.PI / 2; hp.rotation.z = Math.PI; hp.position.set(0.95, 0.004, 0.2); hp.receiveShadow = true; g.add(hp);
  for (const s of [-1, 1]) {
    const cx = 0.95 + s * 0.95;
    for (const dz of [-0.9, 0.9]) plane(g, 1.2, 0.05, cx, 0.005, 0.2 + dz, white);
    for (const dx of [-0.6, 0.6]) plane(g, 0.05, 1.8, cx + dx, 0.005, 0.2, white);
  }
  // Foul lines
  for (const s of [-1, 1]) { const l = plane(g, 0.08, 40, 0.75 + s * 14.2, 0.004, 14.4, white); l.rotation.z = s * Math.PI / 4; }
  // Infield and bases
  disc(g, 9, 0.75, -0.004, 22, dirt);
  disc(g, 2.4, 0.75, 0.002, 18, dirt);
  plane(g, 0.6, 0.15, 0.75, 0.006, 18, white);
  for (const [x, z] of [[-8, 9], [9.5, 9], [0.75, 28]]) { const b = box(g, 0.4, 0.06, 0.4, x, 0.03, z, white); b.rotation.y = Math.PI / 4; }
  // Outfield wall and scoreboard
  const fence = mat(0x1f4d3a);
  for (let i = -6; i <= 6; i++) {
    const a = i * 0.13, r = 42;
    const w = box(g, 5.6, 2.6, 0.3, 0.75 + Math.sin(a) * r, 1.3, Math.cos(a) * r, fence); w.rotation.y = a;
    const t = box(g, 5.6, 0.12, 0.32, 0.75 + Math.sin(a) * r, 2.62, Math.cos(a) * r, mat(0xf0c040)); t.rotation.y = a;
  }
  box(g, 10, 4, 0.5, 0.75, 5, 44, mat(0x123524));
  sign(g, 8, 2, 0.75, 5, 43.7, Math.PI, bannerMat('KINETIC'));
  // Backstop and stands
  const stand = mat(0x8a94a3), seat = mat(0x2f6fd6);
  for (let i = 0; i < 7; i++) {
    box(g, 30, 0.5 * (i + 1), 1, 0, 0.25 * (i + 1), -10 - i, stand);
    box(g, 30, 0.08, 0.4, 0, 0.5 * (i + 1) + 0.04, -9.8 - i, seat);
  }
  const net = canvasTex(64, 64, (c) => { c.strokeStyle = '#222'; c.lineWidth = 2; c.strokeRect(0, 0, 64, 64); }, 60, 16);
  const netM = new THREE.MeshBasicMaterial({ map: net, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false });
  sign(g, 16, 4, 0.75, 2, -6, 0, netM);
  for (let x = -8; x <= 8; x += 4) cyl(g, 0.05, 0.05, 4, 0.75 + x, 2, -6, mat(0x333333), 6);
  // Dugouts
  for (const s of [-1, 1]) {
    const d = new THREE.Group(); d.position.set(s * 9, 0, -1); d.rotation.y = s * -0.5; g.add(d);
    box(d, 1.6, 0.1, 5, 0, 2.1, 0, fence); box(d, 0.1, 2.1, 5, s * 0.8, 1.05, 0, fence);
    box(d, 0.4, 0.06, 4.6, s * 0.4, 0.45, 0, mat(0x9a7a55));
  }
  // Light towers
  for (const [x, z] of [[-22, 10], [22, 10], [-18, -14], [18, -14]]) {
    cyl(g, 0.2, 0.3, 14, x, 7, z, mat(0x6b7480), 8);
    box(g, 3, 1.5, 0.4, x, 14.5, z, new THREE.MeshBasicMaterial({ color: 0xfff8e0 }));
  }
  return { group: g, background: 0x9ccbee, fog: new THREE.Fog(0x9ccbee, 30, 90), sun };
}

function pitch() {
  const g = new THREE.Group();
  const sun = lights(g, { sky: 0xdff1ff, ground: 0x4d6b3a, hemi: 1.4, sun: 2.4, sunColor: 0xfff1dc });
  plane(g, 140, 140, 0, 0, 0, mat(0xffffff, { map: grassTex('#3f8a3a', '#4a9842'), roughness: 1 }));
  const white = mat(0xf4f4f4);
  // Goal ahead at +Z, penalty box around the athlete.
  const gz = 11;
  plane(g, 60, 0.12, 0, 0.005, gz, white);
  plane(g, 40, 0.12, 0, 0.005, gz - 16.5, white);
  for (const s of [-1, 1]) {
    plane(g, 0.12, 16.5, s * 20, 0.005, gz - 8.25, white);
    plane(g, 0.12, 5.5, s * 9.16, 0.005, gz - 2.75, white);
    plane(g, 0.12, 60, s * 30, 0.005, gz - 30, white);
  }
  plane(g, 18.3, 0.12, 0, 0.005, gz - 5.5, white);
  disc(g, 0.12, 0, 0.006, 0.4, white);
  plane(g, 60, 0.12, 0, 0.005, gz - 50, white);
  ring(g, 9.15, 0.12, 0, 0.006, gz - 50, white);
  // Goal
  const post = mat(0xffffff, { roughness: 0.4 });
  for (const s of [-1, 1]) cyl(g, 0.06, 0.06, 2.44, s * 3.66, 1.22, gz, post, 10);
  const cb = cyl(g, 0.06, 0.06, 7.44, 0, 2.44, gz, post, 10); cb.rotation.z = Math.PI / 2;
  const netT = canvasTex(64, 64, (c) => { c.strokeStyle = '#fff'; c.lineWidth = 3; c.strokeRect(0, 0, 64, 64); }, 40, 14);
  const netM = new THREE.MeshBasicMaterial({ map: netT, transparent: true, opacity: 0.7, side: THREE.DoubleSide, depthWrite: false });
  sign(g, 7.32, 2.44, 0, 1.22, gz + 1.8, 0, netM);
  for (const s of [-1, 1]) sign(g, 1.8, 2.44, s * 3.66, 1.22, gz + 0.9, Math.PI / 2, netM);
  plane(g, 7.32, 1.8, 0, 2.44, gz + 0.9, netM);
  // Ad boards and stands
  const ad = bannerMat('KINETIC');
  for (let i = -4; i <= 4; i++) {
    box(g, 4, 0.9, 0.1, i * 4.2, 0.45, gz + 4, mat(0x04162f));
    sign(g, 3.6, 0.8, i * 4.2, 0.45, gz + 3.94, Math.PI, ad);
  }
  const stand = mat(0x8a94a3), seat = mat(0xc8323c), seat2 = mat(0x2f6fd6);
  for (let i = 0; i < 8; i++) {
    box(g, 60, 0.6 * (i + 1), 1.2, 0, 0.3 * (i + 1), gz + 8 + i * 1.2, stand);
    box(g, 60, 0.1, 0.5, 0, 0.6 * (i + 1) + 0.05, gz + 7.8 + i * 1.2, seat);
    box(g, 1.2, 0.6 * (i + 1), 60, -34 - i * 1.2, 0.3 * (i + 1), -10, stand);
    box(g, 0.5, 0.1, 60, -33.8 - i * 1.2, 0.6 * (i + 1) + 0.05, -10, seat2);
  }
  for (let i = -3; i <= 3; i++) {
    box(g, 0.1, 0.9, 4, -12, 0.45, i * 4.2 - 6, mat(0x04162f));
    sign(g, 3.6, 0.8, -11.94, 0.45, i * 4.2 - 6, Math.PI / 2, ad);
  }
  // Training cones
  const cone = mat(0xf07a20);
  for (const [x, z] of [[-2.5, -1.5], [-2.5, 0.5], [-2.5, 2.5], [2.5, -1.5]]) cyl(g, 0.02, 0.12, 0.25, x, 0.125, z, cone, 12);
  return { group: g, background: 0x9ccbee, fog: new THREE.Fog(0x9ccbee, 30, 90), sun };
}

export const SCENES = {
  piste: { label: 'Fencing piste', build: piste },
  track: { label: 'Running track', build: track },
  gym: { label: 'Gym', build: gym },
  baseball: { label: 'Baseball field', build: baseball },
  pitch: { label: 'Soccer pitch', build: pitch },
  studio: { label: 'Studio', build: studio },
};

// Automatic sport -> scene mapping.
export const SPORT_SCENES = {
  fencing: 'piste',
  sprint: 'track',
  running: 'track',
  vertical_jump: 'gym',
  pitching: 'baseball',
  batting: 'baseball',
  soccer: 'pitch',
  squat: 'gym',
};

export function sceneForSport(sport) { return SPORT_SCENES[sport] || 'studio'; }

// Pick a sport from the measured movement (metrics.js).
export function sportForMovement(movement, metrics) {
  if (movement === 'run') return 'sprint';
  if (movement === 'jump') return 'vertical_jump';
  if (movement === 'squat') return 'squat';
  const s = (metrics && metrics.sports) || {};
  if (s.fencing) return 'fencing';
  if (s.pitching) return 'pitching';
  if (s.batting) return 'batting';
  if (s.soccer) return 'soccer';
  return 'fencing';
}
