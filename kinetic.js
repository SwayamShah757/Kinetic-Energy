/* kinetic.js — wires the avatar creator, technique demos, avatar replay and leaderboard into the app. */
import * as THREE from 'three';
import { Stage, reducedMotion } from './stage.js?v=3';
import { Avatar, OPTIONS, loadAvatar, saveAvatar, hasAvatar, resetAvatar } from './avatar.js?v=3';
import { SCENES, sceneForSport, sportForMovement } from './scenes.js?v=2';
import { DEMOS, sample, poseAvatar, idlePose, duration } from './demos.js?v=2';
import { Retarget, canRetarget } from './retarget.js?v=3';
import * as LB from './leaderboard.js?v=2';

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function el(html) { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; }
const app = () => window.MoveChatApp;

function fail3d(host, e, retry) {
  console.warn('3D view unavailable:', e);
  host.querySelector('.k-3d-fail')?.remove();
  const why = String((e && e.message) || e || '').slice(0, 120);
  const box = el('<div class="k-3d-fail" role="alert"><p><b>Your avatar couldn\'t load.</b></p>' +
    '<p class="k-3d-why">' + esc(why) + '</p>' +
    '<div class="k-row"><button type="button" class="btn" data-f3="retry">Try again</button>' +
    '<button type="button" class="btn btn-primary" data-f3="reset">Reset avatar</button></div></div>');
  box.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-f3]'); if (!b) return;
    ev.stopPropagation();
    if (b.dataset.f3 === 'reset') resetAvatar();
    if (retry) retry(); else location.reload();
  });
  host.appendChild(box);
}
// Show a loading note, and turn a stalled load into a visible error.
function loading3d(host) {
  const n = el('<p class="k-3d-loading">Loading your avatar…</p>');
  host.appendChild(n);
  return () => n.remove();
}

/* ================= Avatar creator ================= */
let creator = null;
function swatches(key, list) {
  return '<div class="k-swatches" role="group">' + list.map(c => '<button type="button" class="k-sw" data-k="' + key + '" data-v="' + c + '" style="--c:' + c + '" aria-label="' + c + '"></button>').join('') +
    '<label class="k-sw k-sw-custom" title="Custom color"><input type="color" data-color="' + key + '" aria-label="Custom color"></label></div>';
}
function chips(key, list) {
  return '<div class="k-chips" role="group">' + list.map(([v, l]) => '<button type="button" class="k-chip" data-k="' + key + '" data-v="' + v + '">' + l + '</button>').join('') + '</div>';
}
const field = (label, body) => '<div class="k-field"><span class="k-label">' + label + '</span>' + body + '</div>';
const toggle = (key, label) => '<label class="k-toggle"><input type="checkbox" data-t="' + key + '"><span>' + label + '</span></label>';

const TABS = {
  Body: () => field('Skin tone', swatches('skin', OPTIONS.skin)) + field('Build', chips('build', OPTIONS.build)) +
    field('Height <output id="kHeightOut"></output>', '<input type="range" min="1.4" max="2.05" step="0.01" data-r="height" aria-label="Height">'),
  Face: () => field('Face shape', chips('face', OPTIONS.face)) + field('Eye color', swatches('eyes', OPTIONS.eyes)) +
    field('Brows', chips('brows', OPTIONS.brows)) + field('Facial hair', chips('beard', OPTIONS.beard)),
  Hair: () => field('Style', chips('hair', OPTIONS.hair)) + field('Color', swatches('hairColor', OPTIONS.hairColor)),
  Outfit: () => field('Top', chips('top', OPTIONS.top)) + field('Top color', swatches('topColor', OPTIONS.cloth)) +
    field('Bottom', chips('bottom', OPTIONS.bottom)) + field('Bottom color', swatches('bottomColor', OPTIONS.cloth)) +
    field('Shoes', swatches('shoesColor', OPTIONS.cloth)),
  Extras: () => field('Accessories', toggle('headband', 'Headband') + swatches('headbandColor', OPTIONS.cloth) + toggle('glasses', 'Glasses') + toggle('mask', 'Fencing mask')),
};


/* ================= Selfie avatar (on-device only) ================= */
const MP_BASE = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0';
const MP_MODEL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
let landmarkerP = null;
// MediaPipe prints harmless status lines through console.error/warn; hide only those.
for (const k of ['error', 'warn']) {
  const orig = console[k].bind(console);
  console[k] = (...args) => {
    if (typeof args[0] === 'string' && /^(INFO: |[IW]\d{4} )/.test(args[0])) return;
    orig(...args);
  };
}
function getLandmarker() {
  if (!landmarkerP) {
    landmarkerP = (async () => {
      const { FilesetResolver, FaceLandmarker } = await import(MP_BASE + '/vision_bundle.mjs');
      const files = await FilesetResolver.forVisionTasks(MP_BASE + '/wasm');
      return FaceLandmarker.createFromOptions(files, { baseOptions: { modelAssetPath: MP_MODEL, delegate: 'CPU' }, runningMode: 'IMAGE', numFaces: 1 });
    })();
    landmarkerP.catch(() => { landmarkerP = null; });
  }
  return landmarkerP;
}
function dropLandmarker() {
  const p = landmarkerP; landmarkerP = null;
  if (p) p.then(l => l.close()).catch(() => {});
}
const hexRgb = (h) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const lum = (c) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
function nearest(list, c, w = 1) {
  let best = list[0], bd = Infinity;
  for (const h of list) {
    const o = hexRgb(h);
    const d = Math.abs(lum(o) - lum(c)) * w + Math.hypot(o[0] - c[0], o[1] - c[1], o[2] - c[2]);
    if (d < bd) { bd = d; best = h; }
  }
  return best;
}
// Median color of small patches around points (in pixels).
function sampleColor(img, pts, r) {
  const { data, width, height } = img, px = [];
  for (const [x, y] of pts) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
    const X = Math.round(x + dx), Y = Math.round(y + dy);
    if (X < 0 || Y < 0 || X >= width || Y >= height) continue;
    const i = (Y * width + X) * 4;
    px.push([data[i], data[i + 1], data[i + 2]]);
  }
  if (!px.length) return null;
  px.sort((a, b) => lum(a) - lum(b));
  const mid = px.slice(Math.floor(px.length * 0.25), Math.ceil(px.length * 0.75));
  return [0, 1, 2].map(k => mid.reduce((s, p) => s + p[k], 0) / mid.length);
}

// Turn face landmarks and pixels into avatar options.
function estimateLook(img, L) {
  const W = img.width, H = img.height;
  const P = (i) => [L[i].x * W, L[i].y * H];
  const D = (a, b) => Math.hypot(P(a)[0] - P(b)[0], P(a)[1] - P(b)[1]);
  const faceW = D(234, 454), faceH = D(10, 152);
  const r = Math.max(1, Math.round(faceW * 0.025));
  const out = {}, found = [];

  const skin = sampleColor(img, [P(50), P(280), P(151), P(205), P(425), P(9)], r);
  if (skin) {
    // Match mainly on lightness and warmth, against the skin palette.
    const s = skin.map(v => v * 0.9);
    out.skin = nearest(OPTIONS.skin, s, 1.5);
    found.push('skin tone');
  }

  // Hair: look just above the forehead, along the face's up direction.
  const top = P(10), chin = P(152);
  const up = [(top[0] - chin[0]) / faceH, (top[1] - chin[1]) / faceH];
  const side = [-up[1], up[0]];
  // Walk upward from the forehead until the color stops looking like skin.
  let hair = null;
  const at = (a, b) => [top[0] + up[0] * faceH * a + side[0] * faceW * b, top[1] + up[1] * faceH * a + side[1] * faceW * b];
  for (let a = 0.04; a <= 0.3; a += 0.03) {
    const band = [-0.18, -0.09, 0, 0.09, 0.18].map(b => at(a, b));
    const col = sampleColor(img, band, r);
    if (!col) break;
    if (!skin || Math.hypot(col[0] - skin[0], col[1] - skin[1], col[2] - skin[2]) > 45) {
      hair = sampleColor(img, [-0.15, -0.07, 0, 0.07, 0.15].map(b => at(a + 0.03, b)), r) || col;
      break;
    }
  }
  if (hair) {
    const chroma = Math.max(...hair) - Math.min(...hair);
    out.hairColor = chroma < 14 ? (lum(hair) > 110 ? '#b9b9b9' : lum(hair) > 60 ? '#3b2a1e' : '#17120f') : nearest(OPTIONS.hairColor.slice(0, 7), hair, 1.5);
    found.push('hair color');
  }

  // Face shape from width-to-length and jaw-to-cheek ratios.
  const ratio = faceW / faceH;
  const jaw = D(172, 397) / faceW;
  if (ratio < 0.74) out.face = 'long';
  else if (jaw > 0.84) out.face = 'square';
  else if (ratio > 0.84) out.face = 'soft';
  else out.face = 'oval';
  found.push('face shape');

  // Eye color from the iris ring, skipping the dark pupil.
  if (L.length >= 478) {
    const pts = [];
    for (const c of [468, 473]) {
      const C = P(c), R = D(c, c + 1);
      if (R < 3) continue;
      for (let a = 0; a < 8; a++) pts.push([C[0] + Math.cos(a * Math.PI / 4) * R * 0.6, C[1] + Math.sin(a * Math.PI / 4) * R * 0.6]);
    }
    const eye = pts.length ? sampleColor(img, pts, 0) : null;
    if (eye) {
      const [er, eg, eb] = eye, l = lum(eye);
      if (eb > er + 12 && l > 45) out.eyes = '#3d6fa8';
      else if (eg > er + 6 && l > 45) out.eyes = '#3f6b3a';
      else if (Math.abs(er - eb) < 10 && l > 90) out.eyes = '#7d8a94';
      else if (l < 45) out.eyes = '#2a1a10';
      else if (l > 95) out.eyes = '#7a5a2a';
      else out.eyes = '#4a2f19';
      found.push('eye color');
    }
  }
  return { look: out, found };
}

function setupSelfie(c) {
  const box = $('#kConsent', c.root);
  const S = { stream: null, token: 0 };
  const stopCam = () => {
    if (S.stream) S.stream.getTracks().forEach(t => t.stop());
    S.stream = null;
    const v = box.querySelector('video');
    if (v) { v.pause(); v.srcObject = null; }
  };
  const reset = () => { S.token++; stopCam(); box.innerHTML = ''; box.hidden = true; };
  S.reset = reset;
  const consent = () => {
    box.hidden = false;
    box.innerHTML = '<h3>Before we use your camera</h3>' +
      '<p>Kinetic can use one selfie to match your avatar\'s skin tone, face shape, hair color and eye color.</p>' +
      '<ul><li>The photo stays on this device. It is analyzed here and never uploaded or saved.</li><li>The selfie is deleted as soon as your avatar is made.</li><li>You can still change every part of your avatar afterwards.</li><li>If you are under 13, ask a parent or guardian first.</li></ul>' +
      '<label class="k-toggle"><input type="checkbox" id="kSelfieOk"><span>I agree to use a selfie on this device</span></label>' +
      '<div class="k-row"><button type="button" class="btn btn-primary" data-s="camera" disabled>Use camera</button>' +
      '<button type="button" class="btn" data-s="upload" disabled>Upload a photo</button>' +
      '<button type="button" class="btn" data-s="cancel">Not now</button></div>' +
      '<input type="file" id="kSelfieFile" accept="image/*" hidden>';
  };
  S.open = consent;
  const fallback = (msg, retry = true) => {
    stopCam();
    box.innerHTML = '<h3>Selfie didn\'t work</h3><p>' + esc(msg) + '</p><p class="hint">No photo was kept.</p>' +
      '<div class="k-row">' + (retry ? '<button type="button" class="btn btn-primary" data-s="upload">Upload a photo</button>' : '') +
      '<button type="button" class="btn" data-s="cancel">Customize manually</button></div><input type="file" id="kSelfieFile" accept="image/*" hidden>';
  };
  const startCam = async () => {
    const my = ++S.token;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return fallback('This browser can\'t open a camera here. You can upload a photo instead.');
    box.innerHTML = '<p>Starting your camera…</p><div class="k-row"><button type="button" class="btn" data-s="cancel">Cancel</button></div>';
    try {
      const st = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
      if (my !== S.token) { st.getTracks().forEach(t => t.stop()); return; }
      S.stream = st;
      box.innerHTML = '<video class="k-cam" playsinline muted autoplay></video><p class="hint">Face the camera in good light.</p>' +
        '<div class="k-row"><button type="button" class="btn btn-primary" data-s="snap">Take selfie</button><button type="button" class="btn" data-s="cancel">Cancel</button></div>';
      const v = box.querySelector('video'); v.srcObject = st; await v.play().catch(() => {});
      getLandmarker().catch(() => {});
    } catch (e) {
      if (my === S.token) fallback('We couldn\'t use your camera. You can upload a photo instead.');
    }
  };
  // Copy a frame into a temporary canvas, analyze it, and wipe everything.
  const analyze = async (source, w, h, cleanup) => {
    const my = ++S.token;
    const cv = document.createElement('canvas');
    const sc = Math.min(1, 720 / Math.max(w, h));
    cv.width = Math.max(1, Math.round(w * sc)); cv.height = Math.max(1, Math.round(h * sc));
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(source, 0, 0, cv.width, cv.height);
    if (cleanup) cleanup();
    stopCam();
    box.innerHTML = '<p>Matching your avatar on this device…</p>';
    let res = null, err = null, img = null;
    try {
      const lm = await Promise.race([getLandmarker(), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 30000))]);
      const out = lm.detect(cv);
      const L = out.faceLandmarks && out.faceLandmarks[0];
      if (L) { img = ctx.getImageData(0, 0, cv.width, cv.height); res = estimateLook(img, L); }
      else err = 'noface';
    } catch (e) { err = 'model'; }
    finally {
      if (img) img.data.fill(0);
      ctx.clearRect(0, 0, cv.width, cv.height);
      cv.width = 0; cv.height = 0;
      dropLandmarker();
    }
    if (my !== S.token) return;
    if (err === 'model') return fallback('The face-matching model couldn\'t load. Check your internet connection or customize your avatar yourself.', false);
    if (err === 'noface') return fallback('We couldn\'t find a face in that photo. Try again facing the camera.');
    Object.assign(c.cfg, res.look);
    reset();
    c.tabTo('Face'); c.apply();
    const note = $('#kSelfieNote', c.root);
    note.hidden = false;
    note.textContent = 'Matched your ' + res.found.join(', ') + '. Your selfie was deleted and never left this device. Adjust anything you like below.';
  };
  box.addEventListener('change', (e) => {
    if (e.target.id === 'kSelfieOk') box.querySelectorAll('[data-s="camera"],[data-s="upload"]').forEach(b => { b.disabled = !e.target.checked; });
    if (e.target.id === 'kSelfieFile') {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!f) return;
      const my = S.token;
      createImageBitmap(f).then(bm => {
        if (my !== S.token) { bm.close(); return; }
        analyze(bm, bm.width, bm.height, () => bm.close());
      }).catch(() => fallback('That file couldn\'t be read as a photo.'));
    }
  });
  box.addEventListener('click', (e) => {
    const b = e.target.closest('[data-s]'); if (!b) return;
    const a = b.dataset.s;
    if (a === 'camera') startCam();
    if (a === 'upload') $('#kSelfieFile', box).click();
    if (a === 'cancel') { reset(); dropLandmarker(); }
    if (a === 'snap') {
      const v = box.querySelector('video');
      if (v && v.videoWidth) analyze(v, v.videoWidth, v.videoHeight);
    }
  });
  return S;
}

function buildCreator() {
  const root = el('<div class="k-modal" id="kAvatar" hidden role="dialog" aria-modal="true" aria-labelledby="kAvatarTitle"><div class="k-modal-box k-creator">' +
    '<div class="k-creator-view"><div class="k-stage" id="kAvatarStage"></div><p class="k-stage-hint">Drag to rotate · scroll to zoom</p>' +
    '<div class="k-viewbtns"><button type="button" class="k-chip" data-view="body">Full body</button><button type="button" class="k-chip" data-view="face">Face</button></div></div>' +
    '<div class="k-creator-side">' +
    '<div class="k-creator-head"><div><p class="k-kicker" id="kAvatarKicker">Your athlete</p><h2 id="kAvatarTitle">Create your avatar</h2></div>' +
    '<button type="button" class="k-x" data-a="close" aria-label="Close">×</button></div>' +
    '<button type="button" class="k-selfie" data-a="selfie"><span aria-hidden="true">📷</span> Use a selfie <em>on-device</em></button>' +
    '<div class="k-consent k-selfie-box" id="kConsent" hidden></div>' +
    '<p class="k-selfie-note" id="kSelfieNote" role="status" hidden></p>' +
    '<div class="k-tabs" role="tablist">' + Object.keys(TABS).map(t => '<button type="button" role="tab" data-tab="' + t + '">' + t + '</button>').join('') + '</div>' +
    '<div class="k-tabbody" id="kTabBody"></div>' +
    '<div class="k-creator-foot"><button type="button" class="btn" data-a="random">Surprise me</button><span class="k-grow"></span>' +
    '<button type="button" class="btn" data-a="back" id="kAvatarBack">Back</button><button type="button" class="btn btn-primary" data-a="save" id="kAvatarSave">Save avatar</button></div>' +
    '</div></div></div>');
  document.body.appendChild(root);
  const c = { root, cfg: loadAvatar(), tab: 'Body', onDone: null, onBack: null };
  const host = $('#kAvatarStage', root);
  const done = loading3d(host);
  const fail = (e) => { done(); c.failed = true; fail3d(host, e, () => openCreator({ onboarding: c.onboarding, onDone: c.onDone, onBack: c.onBack })); };
  try {
    c.stage = new Stage(host, { scene: 'studio', cam: [0.6, 1.15, 3.6], target: [0, 0.92, 0] });
    c.stage.onLost = fail;
    c.avatar = new Avatar();
    c.ready = c.avatar.init(c.cfg).then(a => {
      done();
      c.stage.scene.add(a.root);
      c.stage.onFrame = (dt, t) => poseAvatar(a, idlePose(reducedMotion() ? 0 : t));
      root.dataset.ready = '1';
    }).catch(fail);
  } catch (e) { fail(e); }

  const setView = (v) => {
    if (!c.stage) return;
    const h = c.cfg.height;
    if (v === 'face') c.stage.view([0.12, h * 0.93, 0.75], [0, h * 0.92, 0.05]);
    else c.stage.view([0.6, 1.15, 3.6], [0, 0.92, 0]);
  };
  const sync = () => {
    root.querySelectorAll('[data-k]').forEach(b => b.setAttribute('aria-pressed', String(c.cfg[b.dataset.k] === b.dataset.v)));
    root.querySelectorAll('[data-color]').forEach(i => { i.value = c.cfg[i.dataset.color]; });
    root.querySelectorAll('[data-t]').forEach(i => { i.checked = !!c.cfg[i.dataset.t]; });
    const r = $('[data-r="height"]', root);
    if (r) { r.value = c.cfg.height; $('#kHeightOut', root).textContent = Math.round(c.cfg.height * 100) + ' cm'; }
  };
  const apply = () => { sync(); if (c.ready) c.ready.then(() => { if (!c.failed) return c.avatar.update(c.cfg); }).catch(fail); };
  const tab = (t) => {
    c.tab = t;
    root.querySelectorAll('[data-tab]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === t)));
    $('#kTabBody', root).innerHTML = TABS[t]();
    sync();
    setView(t === 'Face' || t === 'Hair' ? 'face' : 'body');
  };
  c.tabTo = tab; c.apply = apply;
  c.selfie = setupSelfie(c);
  root.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.tab) return tab(b.dataset.tab);
    if (b.dataset.view) return setView(b.dataset.view);
    if (b.dataset.k) { c.cfg[b.dataset.k] = b.dataset.v; return apply(); }
    const a = b.dataset.a;
    if (a === 'selfie') { $('#kSelfieNote', root).hidden = true; if ($('#kConsent', root).hidden) c.selfie.open(); else c.selfie.reset(); }
    if (a === 'random') {
      const pick = (l) => l[Math.floor(Math.random() * l.length)];
      Object.assign(c.cfg, { skin: pick(OPTIONS.skin), hair: pick(OPTIONS.hair)[0], hairColor: pick(OPTIONS.hairColor.slice(0, 7)), eyes: pick(OPTIONS.eyes), face: pick(OPTIONS.face)[0], build: pick(OPTIONS.build)[0], top: pick(OPTIONS.top.slice(0, 2))[0], topColor: pick(OPTIONS.cloth), bottom: pick(OPTIONS.bottom)[0], bottomColor: pick(OPTIONS.cloth), shoesColor: pick(OPTIONS.cloth) });
      apply();
    }
    if (a === 'save') { saveAvatar(c.cfg); closeCreator(true); }
    if (a === 'close') closeCreator(false);
    if (a === 'back') { const f = c.onBack; closeCreator(null); f && f(); }
  });
  root.addEventListener('input', (e) => {
    const i = e.target;
    if (i.dataset.color) c.cfg[i.dataset.color] = i.value;
    else if (i.dataset.t) c.cfg[i.dataset.t] = i.checked;
    else if (i.dataset.r) c.cfg[i.dataset.r] = +i.value;
    else return;
    apply();
  });
  root.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') closeCreator(false); });
  return c;
}

function openCreator({ onboarding = false, onDone = null, onBack = null } = {}) {
  if (creator && creator.failed) {
    if (creator.stage) creator.stage.dispose();
    creator.root.remove(); creator = null;
  }
  if (!creator) creator = buildCreator();
  const c = creator;
  c.cfg = loadAvatar(); c.onDone = onDone; c.onBack = onBack; c.onboarding = onboarding;
  c.lastFocus = document.activeElement;
  $('#kAvatarKicker').textContent = onboarding ? 'Step 2 · Make it yours' : 'Your athlete';
  $('#kAvatarTitle').textContent = hasAvatar() ? 'Edit your avatar' : 'Create your avatar';
  $('#kAvatarSave').textContent = onboarding ? 'Save and continue →' : 'Save avatar';
  $('#kAvatarBack').hidden = !onBack;
  c.selfie.reset(); $('#kSelfieNote').hidden = true;
  c.root.hidden = false;
  document.documentElement.classList.add('k-lock');
  if (c.stage) { c.stage.active = true; c.stage.resize(); requestAnimationFrame(() => c.stage.resize()); }
  c.tabTo('Body'); c.apply();
  setTimeout(() => $('#kAvatarSave').focus({ preventScroll: true }), 30);
}
function closeCreator(saved) {
  const c = creator;
  c.selfie.reset(); dropLandmarker();
  c.root.hidden = true;
  if (c.stage) c.stage.active = false;
  document.documentElement.classList.remove('k-lock');
  try { localStorage.setItem('kinetic.avatarSeen', '1'); } catch (e) {}
  if (saved === null) return;
  const f = c.onDone; c.onDone = null;
  if (f) f(); else if (c.lastFocus && c.lastFocus.focus) c.lastFocus.focus({ preventScroll: true });
}

/* ================= Sections ================= */
const nav = el('<nav class="k-nav" aria-label="Kinetic sections">' +
  '<button type="button" data-sec="analyze" aria-current="page">Analyze</button>' +
  '<button type="button" data-sec="demos">Technique demos</button>' +
  '<button type="button" data-sec="board">Leaderboard</button>' +
  '<label class="k-inline k-sportpick">Sport <select class="select" id="kSport" aria-label="Sport"></select></label></nav>');
$('.topbar').after(nav);

const demosSec = el('<section class="k-section" id="kDemos" hidden aria-labelledby="kDemosTitle">' +
  '<div class="card k-demos"><div class="card-head"><h2 id="kDemosTitle">Technique demos</h2>' +
  '<div class="k-row"><label class="k-inline">Sport <select class="select" id="kDemoSport"></select></label>' +
  '<label class="k-inline">Background <select class="select" id="kDemoScene"></select></label></div></div>' +
  '<div class="k-demo-grid" id="kDemoGrid"><div class="k-stage k-demo-stage" id="kDemoStage"><span class="k-badge">Your avatar</span></div>' +
  '<div class="k-real" id="kReal" hidden><div class="k-real-frame" id="kRealFrame"></div>' +
  '<p class="k-real-title" id="kRealTitle"></p><p class="k-real-note">Watch the real fencer, then match your avatar\'s move. The two play separately, so slow your avatar to 0.5× to follow along.</p></div>' +
  '<aside class="k-demo-side"><div class="k-moves" id="kMoves"></div><p class="k-tip" id="kDemoTip"></p>' +
  '<div class="k-row"><button type="button" class="btn btn-icon" id="kDemoPlay" aria-label="Pause">❚❚</button>' +
  '<select class="select" id="kDemoSpeed" aria-label="Speed"><option value="0.25">0.25×</option><option value="0.5">0.5×</option><option value="1" selected>1×</option></select>' +
  '<button type="button" class="btn" id="kDemoReset">Reset view</button></div>' +
  '<input type="range" id="kDemoScrub" min="0" max="1000" value="0" aria-label="Demo timeline">' +
  '<button type="button" class="btn" data-open-avatar>Edit avatar</button></aside></div></div></section>');
const boardSec = el('<section class="k-section" id="kBoard" hidden aria-labelledby="kBoardTitle"></section>');
nav.after(demosSec, boardSec);

/* ================= Sport picker ================= */
// 'auto' follows the analyzed clip; picking a sport sets the scene, demos and leaderboard.
const sportOpts = () => Object.entries(LB.SPORTS).map(([k, v]) => '<option value="' + k + '">' + v.label + '</option>').join('');
let chosenSport = 'auto';
try { const v = localStorage.getItem('kinetic.sport'); if (LB.SPORTS[v]) chosenSport = v; } catch (e) {}
$('#kSport').innerHTML = '<option value="auto">Auto-detect</option>' + sportOpts();
$('#kSport').value = chosenSport;
function activeSport() {
  if (chosenSport !== 'auto') return chosenSport;
  const m = app() && app().state.metrics;
  return m ? sportForMovement(m.movement, m) : 'fencing';
}
function syncSport() {
  const s = activeSport();
  if (demo && demo.sport !== s) setDemoSport(s);
  if (replay.stage) setReplaySport(s);
  showSportScore();
  board.sport = s;
  window.dispatchEvent(new CustomEvent('kinetic:sport', { detail: s }));
  if (!boardSec.hidden) renderBoard();
}
function chooseSport(v) {
  chosenSport = LB.SPORTS[v] ? v : 'auto';
  $('#kSport').value = chosenSport;
  try { localStorage.setItem('kinetic.sport', chosenSport); } catch (e) {}
  syncSport();
}
$('#kSport').addEventListener('change', (e) => chooseSport(e.target.value));

function showSection(s) {
  document.body.dataset.ksec = s;
  demosSec.hidden = s !== 'demos';
  boardSec.hidden = s !== 'board';
  nav.querySelectorAll('[data-sec]').forEach(b => b.dataset.sec === s ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  if (s === 'demos') { ensureDemos(); if (demo) showReal(); }
  else stopReal();
  if (s === 'board') { if (chosenSport !== 'auto' || (app() && app().state.metrics)) board.sport = activeSport(); renderBoard(); }
  if (demo && demo.stage) { demo.stage.active = s === 'demos'; if (s === 'demos') { demo.stage.resize(); requestAnimationFrame(() => demo.stage.resize()); } }
  if (replay.stage && s === 'analyze') requestAnimationFrame(() => replay.stage.resize());
  if (s === 'analyze') window.dispatchEvent(new Event('resize'));
  window.scrollTo(0, 0);
}
nav.addEventListener('click', (e) => { const b = e.target.closest('[data-sec]'); if (b) showSection(b.dataset.sec); });

/* ================= Technique demos ================= */
let demo = null;
const sceneOptions = (auto) => '<option value="auto">Auto (' + SCENES[auto].label + ')</option>' + Object.entries(SCENES).map(([id, s]) => '<option value="' + id + '">' + s.label + '</option>').join('');

function ensureDemos() {
  if (demo && demo.failed) {
    if (demo.stage) demo.stage.dispose();
    $('#kDemoStage .k-3d-fail')?.remove();
    $('#kDemoStage .k-3d-loading')?.remove();
    delete demosSec.dataset.ready;
    demo = null;
  }
  if (demo) return;
  const host = $('#kDemoStage');
  const first = activeSport();
  demo = { sport: first, idx: 0, t: 0, playing: !reducedMotion(), speed: 1 };
  $('#kDemoSport').innerHTML = Object.keys(DEMOS).map(s => '<option value="' + s + '">' + LB.SPORTS[s].label + '</option>').join('');
  const me = demo, done = loading3d(host);
  const fail = (e) => { done(); me.failed = true; if (demo === me) fail3d(host, e, ensureDemos); };
  try {
    demo.stage = new Stage(host, { scene: sceneForSport(first), cam: [3.4, 1.5, 1.6], target: [0, 0.9, 0.3] });
    demo.stage.onLost = fail;
    demo.avatar = new Avatar();
    demo.avatar.init(loadAvatar()).then(a => {
      done();
      if (demo !== me) return;
      demo.stage.scene.add(a.root);
      a.setFoil(demo.sport === 'fencing');
      a.setProp(DEMOS[demo.sport][demo.idx].prop);
      demo.stage.onFrame = (dt) => {
        const d = DEMOS[demo.sport][demo.idx];
        if (demo.playing) demo.t += dt * demo.speed;
        const T = duration(d);
        if (demo.t > T + 0.4) demo.t = 0;
        const tt = Math.min(demo.t, T - 1e-3);
        const P = poseAvatar(a, sample(d, tt), d, tt);
        $('#kDemoScrub').value = Math.round(tt / T * 1000);
        demo.stage.follow(new THREE.Vector3(0, 0.9 + Math.max(0, P.pelvis.y - a.rig.hipH) * a.scale * 0.6, 0.3 + P.pelvis.z * a.scale * 0.6), 0.05);
      };
      demosSec.dataset.ready = '1';
    }).catch(fail);
  } catch (e) { fail(e); }
  setDemoSport(first);
  syncPlay();
  $('#kDemoSport').onchange = (e) => chooseSport(e.target.value);
  $('#kDemoScene').onchange = (e) => demo.stage && demo.stage.setScene(e.target.value === 'auto' ? sceneForSport(demo.sport) : e.target.value);
  $('#kMoves').onclick = (e) => { const b = e.target.closest('[data-move]'); if (b) setMove(+b.dataset.move); };
  $('#kDemoPlay').onclick = () => { demo.playing = !demo.playing; syncPlay(); };
  $('#kDemoSpeed').onchange = (e) => { demo.speed = +e.target.value; };
  $('#kDemoReset').onclick = () => demo.stage && demo.stage.resetView();
  $('#kDemoScrub').oninput = (e) => { demo.playing = false; syncPlay(); demo.t = e.target.value / 1000 * duration(DEMOS[demo.sport][demo.idx]); };
}
function syncPlay() { const b = $('#kDemoPlay'); b.textContent = demo.playing ? '❚❚' : '▶'; b.setAttribute('aria-label', demo.playing ? 'Pause' : 'Play'); }
function setDemoSport(s) {
  demo.sport = s;
  $('#kDemoSport').value = s;
  const auto = sceneForSport(s);
  $('#kDemoScene').innerHTML = sceneOptions(auto);
  if (demo.stage) demo.stage.setScene(auto);
  $('#kMoves').innerHTML = DEMOS[s].map((d, i) => '<button type="button" class="k-chip" data-move="' + i + '">' + d.label + '</button>').join('');
  setMove(0);
}
function setMove(i) {
  demo.idx = i;
  const d = DEMOS[demo.sport][i];
  // With reduced motion, show the key moment instead of autoplaying.
  demo.t = demo.playing ? 0 : (d.keys ? d.keys[Math.floor(d.keys.length / 2)][0] : 0.3);
  document.querySelectorAll('#kMoves [data-move]').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.move === i)));
  $('#kDemoTip').textContent = d.tip;
  if (demo.avatar && demo.avatar.rig) { demo.avatar.setFoil(demo.sport === 'fencing'); demo.avatar.setProp(d.prop); }
  showReal();
}

/* Real technique videos shown beside the avatar for each sport and move (checked YouTube videos). */
const REAL = {
  fencing: {
    engarde: ['IPnVcjNRMmk', 'Stance and en garde in sixte', 'The French Fencing Factory'],
    advance: ['EnxtOnSlf6U', 'Fencing Advance and Retreat', 'Fencing4You'],
    retreat: ['8VWYUu5jS9I', 'Footwork Drills: Advance Retreat', 'Fencing Master'],
    lunge: ['yY0LwH47n6Y', 'Guide To Lunging In Fencing', 'Sports and Fitness'],
    recovery: ['VIpovG7tDrs', 'Intro to Fencing: Lunge and recover back', 'Northwest Fencing Center'],
    parry4: ['hQ8Tfj_6lIo', 'How to Think About Parry 4', 'S-Class'],
    fleche: ['W61CSN-09j8', 'Training the Flèche', 'OSM Fencing'],
  },
  sprint: {
    sprint: ['6m_fjNhRhkY', 'Proper Sprinting Form In 3 Steps', 'Outperform'],
    start: ['xXqGZamvZjw', 'Sprinting Technique - Maximizing Block Starts', 'Outperform'],
    jog: ['Lhrae87EpWM', '3 Minutes to Correct your Running Form', 'Richard Diaz'],
    highknees: ['FvjmPRU3zn4', 'How to do High Knees | Forever Living UK & Ireland', 'Forever Living Products UK'],
  },
  vertical_jump: {
    cmj: ['7FYEeFt9PD8', 'How To Jump Higher In Less Than 5 Minutes', 'Isaiah Rivera'],
    squatjump: ['A-cFYWvaHr0', 'How To Do A Squat Jump | The Right Way | Well+Good', 'Well+Good'],
    landing: ['lCxMeAhj8A0', 'ACL Injury Prevention: Jumping and Landing Technique', 'Hospital for Special Surgery'],
  },
  pitching: {
    pitch: ['MZcV3PEwJrM', 'Perfect Your Pitching Mechanics', 'CHIPS Performance'],
    balance: ['zaIwgV3g1lk', 'The Balance Point Drill Every Pitcher Should Know', 'Figure It Out Baseball'],
    follow: ['caKHZl_J8KY', 'Finishing Pitches Like a Pro With This Follow Through Drill', 'Figure It Out Baseball'],
  },
  batting: {
    swing: ['4FxVlX7Lyd0', 'Intro To Hitting A Baseball - 5 Easy Steps For Beginners - Swing Basics', 'Northern Baseball Training'],
    stance: ['Bc2NidSLUSc', 'Baseball tutorial for kids: Batting Stance', 'FitKid App'],
    load: ['6T5KqcXHyEw', 'Hitting Drill - Load, Stride, Pause Drill - (Baseball & Softball)', 'Kevin & Kids Batting "Baseball & Softball"'],
  },
  soccer: {
    kick: ['p-wJcfbtJPQ', 'Pro Tips: Striking the Soccer Ball with Your Laces', 'Sportsy'],
    pass: ['MO73sagJ2ak', 'How to Pass a Soccer Ball With the Inside of Your Foot', 'Soccer Handbook'],
    dribble: ['naEccnjzLxM', 'THE BASICS OF DRIBBLING I beginner tutorial', 'Unisport'],
  },
  squat: {
    squat: ['P-yaD24bUE8', 'Bodyweight Squat Tutorial - Proper Form and Technique', 'Runna'],
    goblet: ['gCESNsDsbqk', 'Goblet Squats: Proper Form & Technique', 'BuiltLean®'],
    pause: ['nknf16JJTZo', 'The Paused Squat: Gym Shorts (How To)', 'Barbell Logic'],
  },
};
let realId = '';
function stopReal() { $('#kRealFrame').innerHTML = ''; realId = ''; }
function showReal() {
  const d = demo && DEMOS[demo.sport][demo.idx];
  const v = d && REAL[demo.sport] ? REAL[demo.sport][d.id] : null;
  $('#kReal').hidden = !v;
  $('#kDemoGrid').classList.toggle('k-has-real', !!v);
  if (!v || demosSec.hidden) { stopReal(); return; }
  if (realId === v[0]) return;
  realId = v[0];
  // The iframe is only created for the move being viewed.
  $('#kRealFrame').innerHTML = '<iframe loading="lazy" title="' + esc(d.label + ': ' + v[1]) + '" src="https://www.youtube-nocookie.com/embed/' + v[0] + '?rel=0&modestbranding=1&playsinline=1&enablejsapi=1&origin=' + encodeURIComponent(location.origin) + '"' +
    ' referrerpolicy="strict-origin-when-cross-origin" allow="accelerometer; encrypted-media; gyroscope; picture-in-picture; fullscreen" allowfullscreen></iframe>';
  $('#kRealTitle').innerHTML = '<b>Real ' + esc(d.label) + ':</b> <a href="https://www.youtube.com/watch?v=' + v[0] + '" target="_blank" rel="noopener">' + esc(v[1]) + '</a> · ' + esc(v[2]);
}

/* ================= Avatar replay in results ================= */
const replay = { mode: 'avatar' };
function setupReplay() {
  const wrap = $('.viewer-wrap');
  const bar = el('<div class="k-replay-bar"><div class="k-seg" role="group" aria-label="Replay style">' +
    '<button type="button" data-mode="avatar" aria-pressed="true">Avatar</button><button type="button" data-mode="stick" aria-pressed="false">Stick figure</button></div>' +
    '<select class="select" id="kReplayScene" aria-label="Background"></select></div>');
  const host = el('<div class="k-stage k-replay-stage" id="kReplayStage"></div>');
  wrap.append(host, bar);
  replay.score = el('<p class="k-sportscore" id="kSportScore"></p>');
  $('#replayGrid').after(replay.score);
  replay.wrap = wrap; replay.host = host;
  bar.addEventListener('click', (e) => { const b = e.target.closest('[data-mode]'); if (b) setReplayMode(b.dataset.mode); });
  $('#kReplayScene').onchange = (e) => replay.stage && replay.stage.setScene(e.target.value === 'auto' ? sceneForSport(replay.sport) : e.target.value);
  const hint = $('.viewer-card .card-head .hint');
  if (hint) hint.textContent = 'Your movement data drives your avatar · drag to rotate';
}
function setReplayMode(m) {
  replay.mode = m;
  replay.wrap.classList.toggle('k-avatar-mode', m === 'avatar');
  replay.wrap.querySelectorAll('[data-mode]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === m)));
  $('#kReplayScene').hidden = m !== 'avatar';
  if (replay.stage) { replay.stage.active = m === 'avatar'; replay.stage.resize(); }
  if (m === 'stick') window.dispatchEvent(new Event('resize'));
}
function onClip() {
  const st = app().state;
  if (!st.pose) return;
  showSection('analyze');
  if (!replay.wrap) setupReplay();
  showSportScore();
  if (!canRetarget(st.pose)) { replay.rt = null; setReplayMode('stick'); replay.autoStick = true; return; }
  if (replay.autoStick) { replay.autoStick = false; replay.mode = 'avatar'; }
  replay.sport = activeSport();
  if (demo && demo.sport !== replay.sport) setDemoSport(replay.sport);
  $('#kReplayScene').innerHTML = sceneOptions(sceneForSport(replay.sport));
  replay.rt = new Retarget(st.pose, st.metrics);
  if (replay.failed) {
    if (replay.stage) replay.stage.dispose();
    replay.host.innerHTML = '';
    delete replay.host.dataset.ready;
    replay.stage = null; replay.failed = false; replay.mode = 'avatar';
  }
  if (!replay.stage) {
    const done = loading3d(replay.host);
    let stg = null;
    // Keep the error visible; the Stick figure button is still there as a fallback.
    const fail = (e) => { done(); if (stg && replay.stage !== stg) return; replay.failed = true; fail3d(replay.host, e, onClip); };
    try {
      replay.stage = stg = new Stage(replay.host, { scene: sceneForSport(replay.sport), cam: [3.2, 1.5, 1.8], target: [0, 0.9, 0] });
      replay.stage.onLost = fail;
      replay.avatar = new Avatar();
      replay.avatar.init(loadAvatar()).then(a => {
        done();
        if (replay.stage !== stg) return;
        replay.stage.scene.add(a.root);
        replay.stage.onFrame = () => {
          const s = app().state;
          if (!s.pose || !replay.rt) return;
          let f = s.frame;
          if (s.playing) f += s.hasVideo ? 0 : Math.min(1, s.accum);
          const root = replay.rt.apply(a, f);
          replay.stage.follow(new THREE.Vector3(root.x * a.scale, 1.05, root.z * a.scale), replay.snap ? 1 : 0.15);
          replay.snap = false;
        };
        replay.host.dataset.ready = '1';
      }).catch(fail);
    } catch (e) { fail(e); setReplayMode('avatar'); return; }
  }
  replay.stage.setScene(sceneForSport(replay.sport));
  const fdir = replay.rt.facing.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), 0.5);
  replay.stage.view([fdir.x * 4.0, 1.6, fdir.z * 4.0], [0, 1.05, 0]);
  replay.snap = true;
  setReplayMode(replay.mode);
}
function showSportScore() {
  if (!replay.score) return;
  const S = LB.SPORTS[activeSport()], sc = S.score(app().state.metrics);
  replay.score.innerHTML = '<b>' + esc(S.label) + ':</b> ' + esc(S.name) + ' — ' + (sc ? '<b>' + sc.value + ' ' + esc(unitLabel(S.unit)) + '</b>' : 'not found in this clip');
}
function setReplaySport(s) {
  replay.sport = s;
  $('#kReplayScene').innerHTML = sceneOptions(sceneForSport(s));
  if (replay.stage) replay.stage.setScene(sceneForSport(s));
}
window.addEventListener('kinetic:clip', onClip);

/* ================= Leaderboard + privacy ================= */
const board = { sport: 'fencing', scope: 'worldwide', place: '', age: '' };
function placesFor(scope) {
  const out = new Set();
  for (const [c, sts] of Object.entries(LB.LOCATIONS)) for (const [s, rs] of Object.entries(sts)) {
    if (scope === 'country') out.add(c); else if (scope === 'state') out.add(s); else rs.forEach(r => out.add(r));
  }
  return [...out].sort();
}
const opts = (list, sel, blank) => (blank != null ? '<option value="">' + blank + '</option>' : '') + list.map(o => { const [v, l] = Array.isArray(o) ? o : [o, o]; return '<option value="' + esc(v) + '"' + (v === sel ? ' selected' : '') + '>' + esc(l) + '</option>'; }).join('');

const unitLabel = (u) => u === '%height' ? '%' : u;

function currentAge() {
  const p = LB.loadPrivacy();
  const chat = LB.toBoardAge(app() && app().state.ageGroup);
  return chat || p.ageGroup;
}

function renderBoard() {
  const p = LB.loadPrivacy();
  const age = currentAge();
  if (age !== p.ageGroup) { p.ageGroup = age; LB.savePrivacy(p); }
  const S = LB.SPORTS[board.sport];
  const prov = LB.provider();
  const places = board.scope === 'worldwide' ? [] : placesFor(board.scope);
  if (places.length && !places.includes(board.place)) board.place = places.includes(p[board.scope]) ? p[board.scope] : places[0];
  const m = app() && app().state.metrics;
  const score = S.score(m);
  const gate = LB.canPost(p);
  const states = p.country ? Object.keys(LB.LOCATIONS[p.country] || {}) : [];
  const regions = p.country && p.state ? (LB.LOCATIONS[p.country][p.state] || []) : [];
  const nick = p.nickname ? LB.checkNickname(p.nickname) : null;

  boardSec.innerHTML = '<div class="k-board-grid"><div class="card">' +
    '<div class="card-head"><h2 id="kBoardTitle">Leaderboard</h2>' + (prov.sample ? '<span class="k-sample">Sample data</span>' : '') + '</div>' +
    (prov.sample ? '<p class="hint">These are made-up example players. Real rankings will appear once the leaderboard server is connected.</p>' : '') +
    '<div class="k-filters">' +
    '<label class="k-inline">Sport <select class="select" data-f="sport">' + opts(Object.entries(LB.SPORTS).map(([k, v]) => [k, v.label]), board.sport) + '</select></label>' +
    '<label class="k-inline">Area <select class="select" data-f="scope">' + opts([['worldwide', 'Worldwide'], ['country', 'Country'], ['state', 'State'], ['region', 'Region']], board.scope) + '</select></label>' +
    (places.length ? '<label class="k-inline">Place <select class="select" data-f="place">' + opts(places, board.place) + '</select></label>' : '') +
    '<label class="k-inline">Age group <select class="select" data-f="age">' + opts(LB.AGE_GROUPS, board.age, 'All ages') + '</select></label></div>' +
    '<p class="k-metric"><b>' + esc(S.name) + '.</b> ' + esc(S.explain) + '</p>' +
    '<div id="kBoardRows" class="k-rows"><p class="hint">Loading…</p></div></div>' +

    '<div class="card k-privacy"><div class="card-head"><h2>Privacy &amp; safety</h2></div>' +
    '<label class="k-toggle"><input type="checkbox" data-p="optIn"' + (p.optIn ? ' checked' : '') + '><span>Join the leaderboard</span></label>' +
    '<p class="hint">Off by default. Only your nickname, score, age group and any broad area you choose are shown.</p>' +
    '<div class="k-pform"' + (p.optIn ? '' : ' hidden') + '>' +
    '<label class="k-field"><span class="k-label">Nickname</span><input class="k-input" data-p="nickname" maxlength="20" value="' + esc(p.nickname) + '" placeholder="e.g. SwiftFox" autocomplete="off"></label>' +
    '<p class="k-note" id="kNickNote">' + (nick ? esc(nick.msg || nick.warn || '') : 'Don\'t use your real name.') + '</p>' +
    '<label class="k-field"><span class="k-label">Age group</span><select class="select" data-p="ageGroup">' + opts(LB.AGE_GROUPS, p.ageGroup, 'Choose…') + '</select></label>' +
    (p.ageGroup === 'u13' ? '<div class="k-consent"><h3>Parent or guardian permission needed</h3><p>Athletes under 13 can only join after a parent or guardian confirms by email.</p>' +
      (p.parentalConsent ? '<p class="k-note">A parent or guardian approved your account.</p>' : p.parentEmailSent ? '<p class="k-note">' + (prov.sample ? 'Request saved. Email confirmation isn\'t connected yet, so posting stays locked for now.' : 'We emailed your parent. Posting unlocks once they approve.') + '</p>' :
      '<div class="k-row"><input class="k-input" type="email" id="kParentEmail" placeholder="Parent email" autocomplete="off"><button type="button" class="btn" data-b="parent">Ask parent</button></div><p class="k-note" id="kParentNote"></p>') + '</div>' : '') +
    '<label class="k-toggle"><input type="checkbox" data-p="shareLocation"' + (p.shareLocation ? ' checked' : '') + '><span>Share my broad area (optional)</span></label>' +
    (p.shareLocation ? '<div class="k-locs"><select class="select" data-p="country" aria-label="Country">' + opts(Object.keys(LB.LOCATIONS), p.country, 'Country') + '</select>' +
      '<select class="select" data-p="state" aria-label="State">' + opts(states, p.state, 'State') + '</select>' +
      '<select class="select" data-p="region" aria-label="Region">' + opts(regions, p.region, 'Region') + '</select></div><p class="hint">We never use GPS or your exact location.</p>' : '') +
    '<div class="k-score">' + (score ? '<span>Your latest clip: <b>' + score.value + ' ' + esc(unitLabel(S.unit)) + '</b></span>' : '<span class="hint">Analyze a ' + esc(S.label.toLowerCase()) + ' clip to get a score.</span>') +
    '<button type="button" class="btn btn-primary" data-b="post"' + (score && gate.ok ? '' : ' disabled') + '>Post score</button></div>' +
    '<p class="k-note" id="kPostNote">' + (gate.ok ? '' : esc(gate.msg)) + '</p></div>' +
    '<hr><button type="button" class="btn k-danger" data-b="delete">Delete my data</button>' +
    (prov.sample ? '' : '<p class="hint">No login needed: your leaderboard identity is saved in this browser. Clearing browser data, using a private window or switching devices resets it, and you can no longer change or delete your old scores.</p>') +
    '<p class="hint">Removes your avatar, settings, theme and saved scores from this browser.</p></div></div>';

  if (!prov.sample && p.ageGroup === 'u13' && !p.parentalConsent) prov.consentStatus().then(s => { if (s === 'verified') { p.parentalConsent = true; LB.savePrivacy(p); renderBoard(); } }).catch(() => {});
  prov.list({ sport: board.sport, scope: board.scope, place: board.place, age: board.age }).then(rows => {
    const box = $('#kBoardRows'); if (!box) return;
    const list = LB.rank(rows).slice(0, 25);
    if (!list.length) { box.innerHTML = '<p class="hint">No players here yet.</p>'; return; }
    box.innerHTML = '<table class="k-table"><thead><tr><th>#</th><th>Player</th><th>Area</th><th>Age</th><th>' + esc(S.tiebreak ? 'Lunge' : 'Score') + '</th>' + (S.tiebreak ? '<th>Speed</th>' : '') + '</tr></thead><tbody>' +
      list.map((r, i) => '<tr' + (r.mine ? ' class="mine"' : '') + '><td>' + (i + 1) + '</td><td>' + esc(r.nickname) + (r.verified ? ' <span class="k-ver" title="Verified clip">✓</span>' : '') + '</td><td>' + esc(r.region || r.state || (r.country !== LB.BACKEND.noCountry && r.country) || '—') + '</td><td>' + esc((LB.AGE_GROUPS.find(a => a[0] === r.age_group) || [0, r.age_group])[1]) + '</td><td><b>' + esc(r.value) + ' ' + esc(unitLabel(r.unit)) + '</b></td>' + (S.tiebreak ? '<td>' + (r.tie != null ? esc(r.tie) + ' m/s' : '—') + '</td>' : '') + '</tr>').join('') + '</tbody></table>';
  }).catch(e => { const box = $('#kBoardRows'); if (box) box.innerHTML = '<p class="k-note">Couldn\'t load the leaderboard: ' + esc(e.message) + '</p>'; });
}

boardSec.addEventListener('change', (e) => {
  const t = e.target;
  if (t.dataset.f === 'sport') return chooseSport(t.value);
  if (t.dataset.f) { board[t.dataset.f] = t.value; if (t.dataset.f === 'scope') board.place = ''; return renderBoard(); }
  const k = t.dataset.p; if (!k || k === 'nickname') return;
  const p = LB.loadPrivacy();
  p[k] = t.type === 'checkbox' ? t.checked : t.value.trim();
  if (k === 'country') { p.state = ''; p.region = ''; }
  if (k === 'state') p.region = '';
  if (k === 'ageGroup' && app()) {
    const back = { u13: 'under13', '60+': '60plus' }[p.ageGroup] || p.ageGroup || null;
    app().state.ageGroup = back;
  }
  LB.savePrivacy(p);
  renderBoard();
});
boardSec.addEventListener('input', (e) => {
  if (e.target.dataset.p !== 'nickname') return;
  const c = LB.checkNickname(e.target.value);
  $('#kNickNote').textContent = c.msg || c.warn || 'Looks good.';
  const p = LB.loadPrivacy(); p.nickname = e.target.value.trim(); LB.savePrivacy(p);
  const gate = LB.canPost(p);
  $('#kPostNote').textContent = gate.ok ? '' : gate.msg;
  $('[data-b="post"]').disabled = !(gate.ok && LB.SPORTS[board.sport].score(app().state.metrics));
});
boardSec.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-b]'); if (!b) return;
  const a = b.dataset.b;
  if (a === 'post') {
    try { await LB.postScore(board.sport, LB.SPORTS[board.sport].score(app().state.metrics)); renderBoard(); $('#kPostNote').textContent = LB.provider().sample ? 'Score posted.' : 'Score submitted. It appears after verification.'; }
    catch (err) { $('#kPostNote').textContent = err.message; }
  }
  if (a === 'parent') {
    try { await LB.requestParentalConsent($('#kParentEmail').value.trim()); const p = LB.loadPrivacy(); p.parentEmailSent = true; LB.savePrivacy(p); renderBoard(); }
    catch (err) { $('#kParentNote').textContent = err.message; }
  }
  if (a === 'delete' && confirm('Delete all your Kinetic data?')) {
    const prov = LB.provider();
    if (!prov.sample) { try { await prov.remove(); } catch (err) { alert('Couldn\'t delete leaderboard data: ' + err.message); return; } }
    LB.deleteMyData(); location.reload();
  }
});

/* ================= Mini avatar demos in the coach chat ================= */
const miniCards = [];
const MAX_MINI = 2;
const miniIO = new IntersectionObserver((entries) => {
  for (const e of entries) {
    const c = e.target._mini; if (!c) continue;
    c.visible = e.isIntersecting;
    if (c.visible) startMini(c); else stopMini(c);
  }
}, { root: $('#chatLog'), threshold: 0.15 });

function startMini(c) {
  if (c.stage || !c.root.isConnected) return;
  const live = miniCards.filter(x => x.stage);
  while (live.length >= MAX_MINI) stopMini(live.shift());
  let st;
  try { st = new Stage(c.host, { scene: sceneForSport(c.sport), cam: [3.2, 1.4, 2.0], target: [0, 0.95, 0.2], mini: true }); }
  catch (e) { c.ph.hidden = false; c.ph.textContent = '3D demo unavailable'; return; }
  c.stage = st;
  c.ph.hidden = true;
  const a = new Avatar();
  c.avatar = a;
  a.init(loadAvatar()).then(() => {
    if (c.stage !== st) return;
    st.scene.add(a.root);
    a.setFoil(c.sport === 'fencing');
    a.setProp(c.demo.prop);
    st.onFrame = (dt) => {
      if (c.playing) c.t += dt;
      const T = duration(c.demo);
      if (c.t > T + 0.4) c.t = 0;
      const tt = Math.min(c.t, T - 1e-3);
      const P = poseAvatar(a, sample(c.demo, tt), c.demo, tt);
      st.follow(new THREE.Vector3(0, 0.95 + Math.max(0, P.pelvis.y - a.rig.hipH) * a.scale * 0.6, 0.2 + P.pelvis.z * a.scale * 0.6), 0.08);
    };
    c.root.dataset.ready = '1';
  }).catch(() => { if (c.stage === st) { stopMini(c); c.ph.textContent = '3D demo unavailable'; } });
}
function stopMini(c) {
  if (!c.stage) return;
  c.stage.dispose();
  c.stage = null; c.avatar = null;
  delete c.root.dataset.ready;
  c.ph.hidden = false;
}
function pruneMini() {
  for (let i = miniCards.length - 1; i >= 0; i--) {
    const c = miniCards[i];
    if (!c.root.isConnected) { stopMini(c); miniIO.unobserve(c.root); miniCards.splice(i, 1); }
  }
}
new MutationObserver(pruneMini).observe($('#chatLog'), { childList: true });

window.addEventListener('kinetic:coachdemo', (e) => {
  const { div, answer, coach } = e.detail;
  if (!window.ChatKit || !ChatKit.demoFor) return;
  const pick = answer.demo || ChatKit.demoFor(answer, coach, chosenSport !== 'auto' ? chosenSport : null, activeSport());
  const list = DEMOS[pick.sport] || DEMOS.fencing;
  const d = list.find(x => x.id === pick.id) || list[0];
  const root = el('<div class="k-mini"><div class="k-mini-head"><b>Demo: ' + esc(LB.SPORTS[pick.sport].label + ' · ' + d.label) + '</b><span>Your avatar · drag to rotate</span></div>' +
    '<div class="k-stage k-mini-stage"><span class="k-mini-ph">Loading demo…</span></div>' +
    '<p class="k-mini-tip">' + esc(d.tip) + '</p>' +
    '<div class="k-row"><button type="button" class="btn" data-m="play"></button><button type="button" class="btn" data-m="replay">Replay</button></div></div>');
  const c = { root, host: $('.k-mini-stage', root), ph: $('.k-mini-ph', root), sport: pick.sport, demo: d, playing: !reducedMotion(), t: 0 };
  if (!c.playing) c.t = d.keys[Math.floor(d.keys.length / 2)][0];
  root._mini = c;
  const btn = $('[data-m="play"]', root);
  const sync = () => { btn.textContent = c.playing ? 'Pause' : 'Play'; };
  sync();
  root.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-m]'); if (!b) return;
    if (b.dataset.m === 'play') c.playing = !c.playing;
    else { c.t = 0; c.playing = true; }
    if (!c.stage) startMini(c);
    sync();
  });
  div.appendChild(root);
  miniCards.push(c);
  miniIO.observe(root);
  const log = $('#chatLog'); log.scrollTop = log.scrollHeight;
});

/* ================= Header + startup ================= */
const avBtn = el('<button type="button" class="btn" id="kAvatarBtn" data-open-avatar>Avatar</button>');
$('.top-actions').appendChild(avBtn);
document.addEventListener('click', (e) => { if (e.target.closest('[data-open-avatar]')) openCreator(); });

window.addEventListener('kinetic:avatarchange', (e) => {
  for (const v of [demo, replay, ...miniCards]) if (v && v.avatar && v.avatar.rig && !v.failed) v.avatar.update(e.detail).catch(err => console.warn('Avatar update failed:', err));
});
window.addEventListener('kinetic:age', (e) => {
  const p = LB.loadPrivacy(); p.ageGroup = LB.toBoardAge(e.detail); LB.savePrivacy(p);
});
// Restore a saved age group for the coach chat.
(function () {
  const g = LB.loadPrivacy().ageGroup;
  if (g && app() && !app().state.ageGroup) app().state.ageGroup = { u13: 'under13', '60+': '60plus' }[g] || g;
})();

// Clicking the header logo goes back to the home (upload) screen.
function goHome() {
  if (creator && !creator.root.hidden) closeCreator(null);
  const rec = $('.rec-modal');
  if (rec) rec.click();
  const sm = $('#streakModal');
  if (sm && !sm.hidden) $('.streak-modal-close', sm)?.click();
  if (document.documentElement.classList.contains('kt-open') && window.KineticTutorial) {
    const tour = $('.kt-root');
    if (tour) tour.hidden = false; // the tour hides itself while its avatar step is open
    window.KineticTutorial.close();
  }
  showSection('analyze');
  // Don't abandon an analysis that is still running.
  if (!(app() && app().state.busy)) $('#newClipBtn').click();
  window.scrollTo(0, 0);
  homeLogo.focus({ preventScroll: true });
}
const homeLogo = $('.topbar .logo');
homeLogo.removeAttribute('aria-hidden');
homeLogo.setAttribute('role', 'button');
homeLogo.setAttribute('tabindex', '0');
homeLogo.setAttribute('aria-label', 'Kinetic home');
homeLogo.title = 'Home';
homeLogo.addEventListener('click', goHome);
homeLogo.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  e.preventDefault(); e.stopPropagation(); goHome();
});

/* ================= Settings + background music ================= */
// A calm lofi loop generated in the browser, so there is no audio file to download.
const MUSIC_KEY = 'kinetic.music';
const music = { on: false, vol: 40, ctx: null, gain: null, src: null, buf: null, playing: false, yt: false };
try { const s = JSON.parse(localStorage.getItem(MUSIC_KEY) || '{}'); music.on = s.on === true; if (typeof s.vol === 'number') music.vol = Math.max(0, Math.min(100, s.vol)); } catch (e) {}
function saveMusic() { try { localStorage.setItem(MUSIC_KEY, JSON.stringify({ on: music.on, vol: music.vol })); } catch (e) {} }

function makeLoop(ctx) {
  const sr = 22050, beat = 60 / 84, beats = 16, n = Math.round(sr * beat * beats);
  const L = new Float32Array(n), R = new Float32Array(n);
  const hz = (m) => 440 * Math.pow(2, (m - 69) / 12);
  // Notes that run past the end wrap to the start, so the loop has no seam.
  const tone = (t0, midi, len, amp, pan = 0.5, soft = 1) => {
    const f = hz(midi), s0 = Math.round(t0 * beat * sr), N = Math.round(len * beat * sr);
    for (let i = 0; i < N; i++) {
      const t = i / sr, env = Math.min(1, t / 0.012) * Math.exp(-t * 2.2 / soft) * Math.min(1, (N - i) / 800);
      const v = (Math.sin(2 * Math.PI * f * t) + 0.25 * Math.sin(4 * Math.PI * f * t) * Math.exp(-t * 6)) * env * amp;
      const j = (s0 + i) % n; L[j] += v * (1 - pan); R[j] += v * pan;
    }
  };
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const drum = (t0, kind, amp) => {
    const s0 = Math.round(t0 * beat * sr), N = Math.round((kind === 'kick' ? 0.3 : kind === 'snare' ? 0.18 : 0.05) * sr);
    let ph = 0, lp = 0;
    for (let i = 0; i < N; i++) {
      const t = i / sr; let v;
      if (kind === 'kick') { ph += 2 * Math.PI * (48 + 70 * Math.exp(-t * 30)) / sr; v = Math.sin(ph) * Math.exp(-t * 12); }
      else { lp += (rnd() - lp) * (kind === 'snare' ? 0.35 : 0.7); v = lp * Math.exp(-t * (kind === 'snare' ? 22 : 70)); }
      const j = (s0 + i) % n; L[j] += v * amp; R[j] += v * amp;
    }
  };
  const chords = [[53, 57, 60, 64], [52, 55, 59, 62], [50, 53, 57, 60], [48, 52, 55, 59]]; // Fmaj7 Em7 Dm7 Cmaj7
  const melody = [[0.5, 76], [1.5, 72], [3, 74], [4.5, 74], [6, 71], [8.5, 72], [9.5, 69], [11, 72], [12.5, 71], [14, 67], [15, 72]];
  chords.forEach((ch, b) => {
    const t = b * 4;
    ch.forEach((m, i) => { tone(t + i * 0.04, m, 3.5, 0.11, 0.3 + i * 0.13, 1.6); tone(t + 2.5 + i * 0.03, m, 1.5, 0.05, 0.7 - i * 0.13); });
    tone(t, ch[0] - 12, 1.8, 0.22, 0.5, 1.2); tone(t + 2.5, ch[0] - 12, 1.2, 0.16, 0.5);
    drum(t, 'kick', 0.35); drum(t + 2.5, 'kick', 0.25); drum(t + 1, 'snare', 0.12); drum(t + 3, 'snare', 0.12);
    for (let h = 0; h < 8; h++) drum(t + h * 0.5 + (h % 2 ? 0.08 : 0), 'hat', h % 2 ? 0.03 : 0.045);
  });
  melody.forEach(([t, m]) => tone(t, m, 1.2, 0.07, 0.6, 0.8));
  const buf = ctx.createBuffer(2, n, sr);
  buf.copyToChannel(L, 0); buf.copyToChannel(R, 1);
  return buf;
}

function musicBlocked() {
  if (document.hidden || document.body.classList.contains('rec-lock')) return true;
  if (window.speechSynthesis && window.speechSynthesis.speaking) return true;
  if (music.yt && document.querySelector('#kRealFrame iframe')) return true;
  for (const v of document.querySelectorAll('video')) {
    if (!v.paused && !v.ended && v.readyState > 2 && v.offsetParent !== null) return true;
  }
  return false;
}
function musicLevel() { return (music.vol / 100) * 0.6; }
function syncMusic() {
  const want = music.on && !musicBlocked();
  if (want && !music.ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    // Browsers only start audio after a click or key press.
    if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
    music.ctx = new AC();
    music.gain = music.ctx.createGain(); music.gain.gain.value = 0;
    const lp = music.ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 3200;
    music.gain.connect(lp); lp.connect(music.ctx.destination);
    music.buf = makeLoop(music.ctx);
    music.src = music.ctx.createBufferSource(); music.src.buffer = music.buf; music.src.loop = true;
    music.src.connect(music.gain); music.src.start();
  }
  if (!music.ctx) return;
  const now = music.ctx.currentTime;
  if (want) {
    if (music.ctx.state === 'suspended') music.ctx.resume().catch(() => {});
    music.gain.gain.setTargetAtTime(musicLevel(), now, 0.15);
  } else if (music.playing) {
    music.gain.gain.setTargetAtTime(0, now, 0.06);
    setTimeout(() => { if (!music.playing && music.ctx.state === 'running') music.ctx.suspend().catch(() => {}); }, 400);
  }
  music.playing = want;
}
// YouTube demo player state (1 = playing).
window.addEventListener('message', (e) => {
  if (e.origin !== 'https://www.youtube-nocookie.com') return;
  let d; try { d = typeof e.data === 'string' ? JSON.parse(e.data) : e.data; } catch (x) { return; }
  const s = d && (d.event === 'onStateChange' ? d.info : d.info && d.info.playerState);
  if (typeof s === 'number') { music.yt = s === 1; syncMusic(); }
});
const realFrame = $('#kRealFrame');
if (realFrame) new MutationObserver(() => {
  music.yt = false;
  const f = realFrame.querySelector('iframe');
  if (f) f.addEventListener('load', () => f.contentWindow && f.contentWindow.postMessage(JSON.stringify({ event: 'listening', id: 1, channel: 'widget' }), 'https://www.youtube-nocookie.com'));
  syncMusic();
}).observe(realFrame, { childList: true });

const setBtn = el('<button type="button" class="btn" id="kSettingsBtn" aria-haspopup="dialog" aria-expanded="false" aria-controls="kSettings">⚙ Settings</button>');
$('.top-actions').appendChild(setBtn);
const setPanel = el('<div class="k-settings" id="kSettings" role="dialog" aria-labelledby="kSettingsTitle" hidden>' +
  '<div class="k-settings-head"><b id="kSettingsTitle">Settings</b><button type="button" class="k-settings-x" aria-label="Close settings">✕</button></div>' +
  '<label class="k-settings-row"><span>Background music</span><input type="checkbox" id="kMusicOn" role="switch"></label>' +
  '<label class="k-settings-row"><span>Volume</span><input type="range" id="kMusicVol" min="0" max="100" step="1"></label>' +
  '<p class="hint">Music pauses while you record or a video is playing.</p></div>');
document.body.appendChild(setPanel);
const mOn = $('#kMusicOn'), mVol = $('#kMusicVol');
mOn.checked = music.on; mVol.value = music.vol;
mOn.addEventListener('change', () => { music.on = mOn.checked; saveMusic(); syncMusic(); });
mVol.addEventListener('input', () => { music.vol = +mVol.value; saveMusic(); syncMusic(); });
function toggleSettings(open) {
  setPanel.hidden = !open; setBtn.setAttribute('aria-expanded', String(open));
  if (open) { const r = setBtn.getBoundingClientRect(); setPanel.style.top = (r.bottom + 8) + 'px'; setPanel.style.right = Math.max(8, innerWidth - r.right) + 'px'; mOn.focus(); }
}
setBtn.addEventListener('click', () => toggleSettings(setPanel.hidden));
$('.k-settings-x', setPanel).addEventListener('click', () => { toggleSettings(false); setBtn.focus(); });
document.addEventListener('click', (e) => { if (!setPanel.hidden && !setPanel.contains(e.target) && !setBtn.contains(e.target)) toggleSettings(false); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !setPanel.hidden) { toggleSettings(false); setBtn.focus(); } });
for (const ev of ['pointerdown', 'keydown']) document.addEventListener(ev, () => { if (music.on) syncMusic(); }, true);
for (const ev of ['play', 'playing', 'pause', 'ended']) document.addEventListener(ev, syncMusic, true);
document.addEventListener('visibilitychange', syncMusic);
setInterval(() => { if (music.on || music.playing) syncMusic(); }, 400);

window.Kinetic = {
  music,
  goHome,
  openAvatar: openCreator,
  chooseSport,
  activeSport,
  chosenSport: () => (chosenSport !== 'auto' ? chosenSport : null),
  minis: () => miniCards,
  showSection,
  demo: () => demo,
  replay,
  setMove: (i, t) => { setMove(i); if (t != null) { demo.playing = false; syncPlay(); demo.t = t; } },
};

// If a clip finished loading before this module did, show its avatar now.
if (app() && app().state.pose && !$('#results').hidden) onClip();

// People who finished the old tour before avatars existed get the creator once.
try {
  if (localStorage.getItem('kinetic.tutorialDone') === '1' && !hasAvatar() && !localStorage.getItem('kinetic.avatarSeen')) openCreator({ onboarding: true });
} catch (e) {}
