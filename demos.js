/* demos.js — technique demonstrations performed by the user's avatar.
 * Each move is a list of keyframes. A keyframe sets where the hips, feet and hands go;
 * two-bone IK fills in knees and elbows, so limbs never stretch or bend backwards.
 * Positions are in avatar meters; the opponent is toward +Z.
 */
import * as THREE from 'three';
import { twoBone } from './rig.js?v=2';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const UP = V(0, 1, 0);
const rad = THREE.MathUtils.degToRad;
const clamp = THREE.MathUtils.clamp;

// Anatomical limits for the demo poses (degrees).
export const LIMITS = { twist: 40, lean: 30, headTurn: 75, crouch: 0.45 };

/* Build a full joint pose from a compact description.
 * s.hip [x,y,z], s.yaw (deg, 0 = facing +Z), s.twist, s.lean, s.look (head yaw)
 * s.footL / s.footR [x, lift, z, yawDeg]
 * s.handL / s.handR [x,y,z] relative to the chest center, in world axes
 * s.elbowL / s.elbowR pole directions
 */
// Poses are written for the base body; scale them to the avatar's bone lengths.
function fitPose(rig, s) {
  const k = rig.poseScale || 1, ka = rig.armScale || 1;
  if (k === 1 && ka === 1) return s;
  const o = { ...s };
  o.hip = s.hip.map(v => v * k);
  for (const S of ['L', 'R']) {
    const f = s['foot' + S];
    o['foot' + S] = [f[0] * k, (f[1] || 0) * k, f[2] * k, f[3], f[4]];
    o['hand' + S] = s['hand' + S].map(v => v * ka);
  }
  return o;
}

export function buildPose(rig, s) {
  s = fitPose(rig, s);
  const R = rig.restPose;
  const yaw = rad(s.yaw || 0);
  const twist = rad(clamp(s.twist || 0, -LIMITS.twist, LIMITS.twist));
  const lean = rad(clamp(s.lean || 0, -LIMITS.lean, LIMITS.lean));
  const hip = V(...s.hip);
  const air = Math.max(0, Math.min(s.footL[1] || 0, s.footR[1] || 0));
  hip.y = clamp(hip.y, rig.hipH * (1 - LIMITS.crouch), rig.hipH + 0.3 + air);
  const qHip = new THREE.Quaternion().setFromAxisAngle(UP, yaw);
  // Lower the hips if needed so both feet can stay on their marks.
  for (const [k, side, S] of [['l', 'left', 'L'], ['r', 'right', 'R']]) {
    const f = s['foot' + S];
    const off = R[side + '_hip'].clone().sub(R.pelvis).applyQuaternion(qHip);
    const reach = (rig.len['leg1' + k] + rig.len['leg2' + k]) * 0.97;
    const dx = hip.x + off.x - f[0], dz = hip.z + off.z - f[2];
    const maxY = rig.ankleH + (f[1] || 0) + Math.sqrt(Math.max(0, reach * reach - dx * dx - dz * dz)) - off.y;
    hip.y = Math.min(hip.y, maxY);
  }
  // Lean toward +Z (the opponent) unless a lean direction is given.
  const leanAxis = V(1, 0, 0).applyAxisAngle(UP, rad(s.leanYaw || 0));
  const qLean = new THREE.Quaternion().setFromAxisAngle(leanAxis, lean);
  const qChest = qLean.clone().multiply(new THREE.Quaternion().setFromAxisAngle(UP, yaw + twist));
  const qMid = qHip.clone().slerp(qChest, 0.5);
  const at = (n, q) => R[n].clone().sub(R.pelvis).applyQuaternion(q).add(hip);
  const P = { pelvis: hip.clone() };
  P.left_hip = at('left_hip', qHip); P.right_hip = at('right_hip', qHip);
  P.spine1 = at('spine1', qHip.clone().slerp(qChest, 0.3));
  P.spine2 = at('spine2', qMid);
  for (const n of ['spine3', 'neck', 'left_collar', 'right_collar', 'left_shoulder', 'right_shoulder']) P[n] = at(n, qChest);
  const look = s.look == null ? yaw + twist : yaw + twist + clamp(THREE.MathUtils.euclideanModulo(rad(s.look) - (yaw + twist) + Math.PI, Math.PI * 2) - Math.PI, -rad(LIMITS.headTurn), rad(LIMITS.headTurn));
  const qHead = new THREE.Quaternion().setFromAxisAngle(leanAxis, lean * 0.3).multiply(new THREE.Quaternion().setFromAxisAngle(UP, look));
  P.head = R.head.clone().sub(R.neck).applyQuaternion(qHead).add(P.neck);
  P.headLeft = V(1, 0, 0).applyQuaternion(qHead);
  const chest = P.left_shoulder.clone().add(P.right_shoulder).multiplyScalar(0.5);
  P.chest = chest;

  for (const [k, side, S] of [['l', 'left', 'L'], ['r', 'right', 'R']]) {
    const f = s['foot' + S];
    const fy = rad(f[3] || 0);
    const fwd = V(Math.sin(fy), 0, Math.cos(fy));
    const ankleT = V(f[0], rig.ankleH + (f[1] || 0), f[2]);
    const [knee, ankle] = twoBone(P[side + '_hip'], ankleT, rig.len['leg1' + k], rig.len['leg2' + k], fwd.clone().add(V(0, 0.2, 0)));
    P[side + '_knee'] = knee; P[side + '_ankle'] = ankle;
    const footOff = R[side + '_foot'].clone().sub(R[side + '_ankle']).applyAxisAngle(UP, fy);
    if (f[4]) footOff.applyAxisAngle(V().crossVectors(UP, fwd), rad(f[4]));
    P[side + '_foot'] = ankle.clone().add(footOff);

    const h = s['hand' + S];
    const handT = chest.clone().add(V(...h));
    const pole = V(...(s['elbow' + S] || [k === 'l' ? 0.3 : -0.3, -1, -0.4]));
    const [elbow, wrist] = twoBone(P[side + '_shoulder'], handT, rig.len['arm1' + k], rig.len['arm2' + k], pole);
    P[side + '_elbow'] = elbow; P[side + '_wrist'] = wrist;
    const hd = s['handDir' + S] ? V(...s['handDir' + S]).normalize() : wrist.clone().sub(elbow).normalize();
    P[side + '_hand'] = wrist.clone().addScaledVector(hd, 0.1);
  }
  P.foil = s.foil ? V(...s.foil).normalize() : null;
  P.prop = s.prop ? V(...s.prop).normalize() : null;
  return P;
}

/* ---------- Standing pose for the avatar creator ---------- */
export function idlePose(t = 0) {
  const b = Math.sin(t * 1.6) * 0.004;
  return {
    hip: [0, 0.862 + b, 0.013], yaw: 0,
    footL: [0.13, 0, 0.02, 8], footR: [-0.13, 0, 0.02, -8],
    handL: [0.25, -0.5, 0.05], handR: [-0.25, -0.5, 0.05],
    elbowL: [0.3, 0, -1], elbowR: [-0.3, 0, -1],
  };
}

/* ---------- Fencing (right-handed) ---------- */
// En garde: right foot forward pointing at the opponent, left foot back and turned out.
const GUARD = {
  hip: [0, 0.74, 0], yaw: 62, twist: -8, lean: 3, look: 0,
  footR: [0.02, 0, 0.3, 0], footL: [-0.02, 0, -0.3, 85],
  handR: [0.02, -0.16, 0.42], elbowR: [0.1, -1, 0], handDirR: [0, 0.15, 1],
  handL: [0.04, 0.12, -0.42], elbowL: [0.1, -0.6, -0.8], handDirL: [0, 1, 0.3],
  foil: [0, 0.45, 1],
};
const K = (o) => ({ ...GUARD, ...o });
// Shift a whole keyframe along Z.
function shift(k, dz) {
  const o = { ...k };
  o.hip = [k.hip[0], k.hip[1], k.hip[2] + dz];
  o.footR = [k.footR[0], k.footR[1], k.footR[2] + dz, k.footR[3]];
  o.footL = [k.footL[0], k.footL[1], k.footL[2] + dz, k.footL[3]];
  return o;
}
const LUNGE = K({
  hip: [0, 0.6, 0.42], yaw: 55, twist: -10, lean: 10,
  footR: [0.02, 0, 0.85, 0], footL: [-0.02, 0, -0.25, 85],
  handR: [0.0, -0.02, 0.72], elbowR: [0.2, -1, 0], handDirR: [0, 0.05, 1],
  handL: [0.06, -0.3, -0.62], elbowL: [0.3, 0.2, -1], handDirL: [0, -0.3, -1],
  foil: [0, 0.08, 1],
});

export const DEMOS = {
  fencing: [
    { id: 'engarde', label: 'En garde', tip: 'Feet about shoulder-width apart and at right angles. Knees bent over the toes, weapon arm relaxed in front, back arm up for balance.',
      keys: [[0, GUARD], [1.2, K({ hip: [0, 0.725, 0.01] })], [2.4, GUARD]] },
    { id: 'advance', label: 'Advance', tip: 'Step forward with the front foot first, then bring the back foot up the same distance. Stay low and keep your stance width.',
      keys: [[0, GUARD],
        [0.35, K({ hip: [0, 0.745, 0.08], footR: [0.02, 0.05, 0.45, 0, -12] })],
        [0.6, K({ hip: [0, 0.74, 0.16], footR: [0.02, 0, 0.6, 0] })],
        [0.85, K({ hip: [0, 0.745, 0.24], footR: [0.02, 0, 0.6, 0], footL: [-0.02, 0.04, -0.15, 85] })],
        [1.1, shift(GUARD, 0.3)], [1.6, shift(GUARD, 0.3)]] },
    { id: 'retreat', label: 'Retreat', tip: 'Move the back foot first, then the front foot. Keep your guard up and your weight centered.',
      keys: [[0, shift(GUARD, 0.3)],
        [0.35, K({ hip: [0, 0.745, 0.22], footR: [0.02, 0, 0.6, 0], footL: [-0.02, 0.04, -0.15, 85] })],
        [0.6, K({ hip: [0, 0.74, 0.14], footR: [0.02, 0, 0.6, 0], footL: [-0.02, 0, -0.3, 85] })],
        [0.85, K({ hip: [0, 0.745, 0.06], footR: [0.02, 0.05, 0.45, 0] })],
        [1.1, GUARD], [1.6, GUARD]] },
    { id: 'lunge', label: 'Lunge', tip: 'Extend the weapon arm first, then push off the back leg and land the front foot heel first. Front knee stays over the ankle; back arm drops for balance.',
      keys: [[0, GUARD],
        [0.3, K({ handR: [0, -0.05, 0.7], foil: [0, 0.12, 1], hip: [0, 0.73, 0.06] })],
        [0.5, { ...LUNGE, hip: [0, 0.64, 0.32], footR: [0.02, 0.08, 0.7, 0, -15], handL: [0.05, -0.1, -0.55] }],
        [0.75, LUNGE], [1.6, LUNGE]] },
    { id: 'recovery', label: 'Recovery', tip: 'Push back off the front foot and pull with the back leg to return to en garde. Bring the weapon arm back under control.',
      keys: [[0, LUNGE],
        [0.35, { ...LUNGE, hip: [0, 0.64, 0.3], footR: [0.02, 0.06, 0.65, 0], handR: [0.01, -0.1, 0.55], handL: [0.05, -0.05, -0.5], foil: [0, 0.25, 1] }],
        [0.7, GUARD], [1.4, GUARD]] },
    { id: 'parry4', label: 'Parry 4', tip: 'Move the blade across to your inside line with a small forearm motion. Keep the elbow close and the point up.',
      keys: [[0, GUARD],
        [0.3, K({ handR: [0.14, -0.12, 0.4], elbowR: [0.3, -1, 0], handDirR: [0.25, 0.35, 1], foil: [0.45, 0.6, 1], twist: -2 })],
        [0.8, K({ handR: [0.14, -0.12, 0.4], elbowR: [0.3, -1, 0], handDirR: [0.25, 0.35, 1], foil: [0.45, 0.6, 1], twist: -2 })],
        [1.2, GUARD], [1.6, GUARD]] },
    { id: 'fleche', label: 'Flèche', tip: 'Extend the arm, let your body fall forward, and drive the back leg through past the front leg.',
      keys: [[0, GUARD],
        [0.3, K({ handR: [0, -0.04, 0.7], foil: [0, 0.1, 1], lean: 12, hip: [0, 0.74, 0.15] })],
        [0.6, K({ hip: [0, 0.76, 0.55], yaw: 40, lean: 18, handR: [0, -0.02, 0.72], foil: [0, 0.05, 1], footR: [0.02, 0, 0.3, 0], footL: [0.12, 0.12, 0.45, 20], handL: [0.15, -0.2, -0.5], elbowL: [0.4, 0, -1], handDirL: [0, -0.3, -1] })],
        [0.9, K({ hip: [0, 0.78, 0.95], yaw: 30, lean: 12, handR: [0, -0.04, 0.7], foil: [0, 0.05, 1], footR: [-0.05, 0.08, 0.6, 0], footL: [0.14, 0, 1.1, 10], handL: [0.2, -0.25, -0.5], elbowL: [0.4, 0, -1], handDirL: [0, -0.3, -1] })],
        [1.3, K({ hip: [0, 0.8, 1.25], yaw: 25, lean: 5, footR: [-0.1, 0, 1.35, 0], footL: [0.14, 0, 1.1, 10], handR: [0, -0.15, 0.5], handL: [0.25, -0.4, -0.15], elbowL: [0.5, -0.3, -1], handDirL: [0, -1, 0] })],
        [1.9, K({ hip: [0, 0.8, 1.25], yaw: 25, lean: 5, footR: [-0.1, 0, 1.35, 0], footL: [0.14, 0, 1.1, 10], handR: [0, -0.15, 0.5], handL: [0.25, -0.4, -0.15], elbowL: [0.5, -0.3, -1], handDirL: [0, -1, 0] })]] },
  ],
};

/* ---------- Other sports ----------
 * Body-relative helper: hands and elbows are given in the chest's own frame
 * (x = avatar's left, y = up, z = forward) and turned into world axes here.
 */
const STAND = {
  hip: [0, 0.86, 0], yaw: 0, twist: 0, lean: 0, leanYaw: 0, look: 0,
  footL: [0.13, 0, 0, 6, 0], footR: [-0.13, 0, 0, -6, 0],
  handL: [0.24, -0.48, 0.05], handR: [-0.24, -0.48, 0.05],
  elbowL: [0.3, -0.2, -1], elbowR: [-0.3, -0.2, -1],
};
function turnY(v, deg) { const a = rad(deg), c = Math.cos(a), s = Math.sin(a); return [v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c]; }
function B(o) {
  const k = { ...STAND, ...o };
  if (o.look == null) k.look = k.yaw + k.twist;
  if (o.leanYaw == null) k.leanYaw = k.yaw;
  const a = k.yaw + k.twist;
  for (const n of ['handL', 'handR', 'elbowL', 'elbowR', 'handDirL', 'handDirR']) if (k[n]) k[n] = turnY(k[n], a);
  for (const n of ['footL', 'footR']) { const f = k[n]; k[n] = [f[0], f[1], f[2], f[3] || 0, f[4] || 0]; }
  return k;
}
const arms = (l, r, el = [0.4, -0.6, -0.6], er = [-0.4, -0.6, -0.6]) => ({ handL: l, handR: r, elbowL: el, elbowR: er });
const both = (x, y, z, e = [0.4, -0.6, -0.6]) => arms([x, y, z], [-x, y, z], e, [-e[0], e[1], e[2]]);
const feet = (w, z = 0, lift = 0, toe = 8, pitch = 0) => ({ footL: [w, lift, z, toe, pitch], footR: [-w, lift, z, -toe, pitch] });

// A running stride sampled into keyframes. The foot travels back while planted and swings forward in the air.
function runKeys({ period = 0.62, stride = 0.42, lift = 0.42, hipY = 0.82, lean = 12, arm = 0.3, cycles = 2, n = 12, travel = 0 }) {
  const keys = [];
  for (let i = 0; i <= n * cycles; i++) {
    const ph = (i / n) * Math.PI * 2, s = Math.sin(ph), c = Math.cos(ph);
    const z0 = travel * (i / (n * cycles));
    const foot = (x, sg) => {
      const ss = s * sg, cc = c * sg;
      const up = Math.max(0, cc);
      return [x, up * lift * (0.6 + 0.4 * (1 - ss) / 2), z0 + ss * stride, 0, up * 35];
    };
    keys.push([+(i / n * period).toFixed(4), B({
      hip: [0, hipY + Math.abs(c) * 0.04, z0], twist: -s * 10, lean, look: 0,
      footL: foot(0.09, 1), footR: foot(-0.09, -1),
      ...arms([0.2, -0.22 - s * 0.1, 0.12 - s * arm], [-0.2, -0.22 + s * 0.1, 0.12 + s * arm], [0.2, -0.6, -1], [-0.2, -0.6, -1]),
    })]);
  }
  return keys;
}

const sprintSet = B({ hip: [0, 0.62, -0.1], lean: 30, look: 0, footL: [0.12, 0.04, 0.15, 0, 30], footR: [-0.12, 0.06, -0.35, 0, 40],
  ...both(0.22, -0.5, 0.12, [0.3, 0, -1]) });
const sprintGo = B({ hip: [0, 0.72, 0.35], lean: 26, look: 0, twist: 8, footL: [0.1, 0.05, 0.15, 0, 35], footR: [-0.1, 0.25, 0.55, 0, 10],
  ...arms([0.2, -0.05, 0.35], [-0.22, -0.35, -0.3], [0.2, -0.8, -0.5], [-0.2, 0, -1]) });

const jumpReady = B({ hip: [0, 0.85, 0], ...feet(0.15), ...both(0.24, -0.46, 0.08, [0.3, 0, -1]) });
const jumpLoad = B({ hip: [0, 0.6, -0.12], lean: 28, ...feet(0.16), ...both(0.24, -0.38, -0.3, [0.3, 0.2, -1]) });
const jumpTake = B({ hip: [0, 0.9, 0], lean: 2, ...feet(0.13, 0, 0.06, 6, 35), ...both(0.2, 0.4, 0.15, [0.6, -0.2, -0.2]) });
const jumpAir = B({ hip: [0, 1.3, 0], lean: 0, ...feet(0.12, -0.02, 0.45, 6, 30), ...both(0.18, 0.48, 0.1, [0.6, -0.2, -0.2]) });
const jumpLand = B({ hip: [0, 0.66, -0.08], lean: 18, ...feet(0.16), ...both(0.24, -0.3, 0.3, [0.4, -0.6, -0.5]) });

// Pitching: right-handed, throwing toward +Z.
const pSet = B({ hip: [0, 0.85, -0.2], ...feet(0.14, -0.2), ...both(0.06, -0.18, 0.25, [0.6, -0.8, -0.2]), prop: [0, 0, 1] });
const pLift = B({ hip: [0, 0.86, -0.2], yaw: -80, look: 0, footR: [-0.05, 0, -0.25, -80], footL: [0.0, 0.45, 0.0, -60, 20],
  ...both(0.06, -0.15, 0.25, [0.6, -0.8, -0.2]), prop: [0, 0, 1] });
const pStride = B({ hip: [0, 0.72, 0.1], yaw: -80, twist: -10, look: 0, footR: [-0.05, 0, -0.3, -80], footL: [0.02, 0.05, 0.6, -20],
  ...arms([0.55, 0.0, 0.1], [-0.55, 0.05, -0.1], [0, -1, 0], [0, -1, 0]), prop: [0, 0, 1] });
const pCock = B({ hip: [0, 0.68, 0.25], yaw: -65, twist: -15, look: 0, footR: [-0.05, 0.03, -0.3, -80, 25], footL: [0.02, 0, 0.7, -15],
  ...arms([0.45, -0.05, 0.25], [-0.4, 0.3, -0.15], [0.3, -1, 0], [-1, -0.3, -0.4]), prop: [0, 0, 1] });
const pRelease = B({ hip: [0, 0.68, 0.42], yaw: -15, twist: 25, lean: 22, leanYaw: 0, look: 0, footR: [-0.05, 0.1, -0.2, -60, 45], footL: [0.02, 0, 0.7, -15],
  ...arms([0.2, -0.25, 0.15], [-0.15, 0.3, 0.4], [0.6, -0.5, -0.6], [-0.8, 0.2, -0.2]), prop: [0, 0, 1] });
const pFollow = B({ hip: [0, 0.68, 0.5], yaw: 15, twist: 20, lean: 28, leanYaw: 0, look: 0, footR: [-0.1, 0.3, 0.05, -20, 40], footL: [0.02, 0, 0.7, -15],
  ...arms([0.25, -0.25, 0.05], [0.15, -0.35, 0.3], [0.6, -0.5, -0.6], [-0.8, 0, 0.2]), prop: [0, 0, 1] });

// Batting: right-handed batter, pitcher toward +Z, plate toward +X.
const grip = (x, y, z) => arms([x, y - 0.04, z], [x, y + 0.04, z + 0.01], [0.6, -0.8, 0], [-0.6, -0.8, -0.3]);
const bFeet = { footL: [0.0, 0, 0.3, 80, 0], footR: [0.0, 0, -0.3, 90, 0] };
const bStance = B({ hip: [-0.05, 0.76, 0], yaw: 90, twist: -10, lean: 12, look: 0, ...bFeet, ...grip(-0.18, -0.05, 0.18), prop: [-0.3, 1, -0.3] });
const bLoad = B({ hip: [-0.05, 0.75, -0.06], yaw: 95, twist: -20, lean: 12, look: 0, ...bFeet, footL: [0.0, 0.06, 0.25, 80, 0], ...grip(-0.24, 0.0, 0.1), prop: [-0.4, 1, -0.5] });
const bStride = B({ hip: [-0.05, 0.74, 0.04], yaw: 80, twist: -25, lean: 14, look: 0, ...bFeet, footL: [0.0, 0, 0.42, 70, 0], ...grip(-0.22, -0.05, 0.12), prop: [-0.5, 0.9, -0.5] });
const bContact = B({ hip: [-0.02, 0.74, 0.1], yaw: 40, twist: 20, lean: 18, leanYaw: 70, look: 20, footL: [0.0, 0, 0.42, 60, 0], footR: [0.0, 0.05, -0.3, 50, 35],
  ...grip(0.0, -0.25, 0.38), prop: [1, 0.1, 0.1] });
const bFinish = B({ hip: [0, 0.78, 0.12], yaw: 10, twist: 30, lean: 5, look: 0, footL: [0.0, 0, 0.42, 50, 0], footR: [0.0, 0.08, -0.25, 20, 45],
  ...grip(0.2, 0.05, 0.12), prop: [-0.4, 0.5, -1] });

// Soccer: right-footed kick toward +Z.
const kReady = B({ hip: [0, 0.82, -0.5], lean: 8, ...feet(0.14, -0.5), ...both(0.3, -0.4, 0.1), prop: [0, 0, 1] });
const kPlant = B({ hip: [0.05, 0.76, -0.1], yaw: -10, twist: 10, lean: 5, look: 0, footL: [0.2, 0, 0.1, 5], footR: [-0.12, 0.35, -0.5, -10, 40],
  ...arms([0.55, -0.1, 0.1], [-0.4, -0.3, -0.2], [0.3, -1, 0], [-0.3, -1, 0]), prop: [0, 0, 1] });
const kStrike = B({ hip: [0.08, 0.78, 0.05], yaw: 5, twist: -10, lean: 8, look: 0, footL: [0.2, 0, 0.1, 5], footR: [-0.05, 0.1, 0.2, -15, 40],
  ...arms([0.55, -0.15, 0.0], [-0.35, -0.3, 0.15], [0.3, -1, 0], [-0.3, -1, 0]), prop: [0, 0, 1] });
const kFollow = B({ hip: [0.1, 0.82, 0.15], yaw: 15, twist: -15, lean: 0, look: 0, footL: [0.2, 0.02, 0.1, 5, 15], footR: [0.0, 0.5, 0.6, 10, 20],
  ...arms([0.45, -0.25, -0.15], [-0.2, -0.25, 0.3], [0.3, -1, 0], [-0.3, -1, 0]), prop: [0, 0, 1] });
const kEnd = B({ hip: [0.08, 0.84, 0.3], lean: 4, footL: [0.2, 0, 0.1, 5], footR: [-0.05, 0, 0.5, 0], ...both(0.3, -0.42, 0.1), prop: [0, 0, 1] });
const kPass = B({ hip: [0.08, 0.8, 0.0], lean: 6, footL: [0.2, 0, 0.1, 5], footR: [-0.05, 0.06, 0.2, -70, 0], ...both(0.35, -0.38, 0.1), prop: [0, 0, 1] });
const kPassBack = B({ hip: [0.06, 0.8, -0.08], lean: 6, footL: [0.2, 0, 0.1, 5], footR: [-0.08, 0.12, -0.3, -70, 0], ...both(0.35, -0.38, 0.1), prop: [0, 0, 1] });
const kPassEnd = B({ hip: [0.08, 0.82, 0.08], lean: 5, footL: [0.2, 0, 0.1, 5], footR: [-0.05, 0.15, 0.45, -70, 0], ...both(0.35, -0.38, 0.1), prop: [0, 0, 1] });

// Squats
const sqTop = B({ hip: [0, 0.86, 0], ...feet(0.2, 0, 0, 15), ...both(0.2, -0.05, 0.45, [0.3, -1, 0]) });
const sqMid = B({ hip: [0, 0.68, -0.12], lean: 18, ...feet(0.2, 0, 0, 15), ...both(0.2, -0.02, 0.48, [0.3, -1, 0]) });
const sqLow = B({ hip: [0, 0.5, -0.2], lean: 28, ...feet(0.2, 0, 0, 15), ...both(0.2, 0.05, 0.5, [0.3, -1, 0]) });
const goblet = both(0.05, -0.15, 0.22, [0.4, -1, 0]);
const gTop = B({ hip: [0, 0.86, 0], ...feet(0.2, 0, 0, 15), ...goblet });
const gLow = B({ hip: [0, 0.5, -0.16], lean: 20, ...feet(0.2, 0, 0, 15), ...goblet });

const MORE_DEMOS = {
  sprint: [
    { id: 'sprint', label: 'Sprint stride', tip: 'Stay tall with a slight forward lean. Drive the knee up, land under your hips, and swing your arms opposite your legs.', keys: runKeys({}) },
    { id: 'start', label: 'Block start', tip: 'Push hard out of the blocks, keep your body low for the first steps, and drive your arms forward and back.',
      keys: [[0, sprintSet], [0.6, sprintSet], [0.95, sprintGo], [1.3, B({ hip: [0, 0.78, 0.8], lean: 20, twist: -8, footL: [0.1, 0.3, 1.0, 0, 15], footR: [-0.1, 0.05, 0.6, 0, 35],
        ...arms([0.22, -0.35, -0.3], [-0.2, -0.05, 0.35], [0.2, 0, -1], [-0.2, -0.8, -0.5]) })], [1.9, B({ hip: [0, 0.82, 1.0], lean: 10, ...feet(0.12, 1.0), ...both(0.25, -0.45, 0.1) })]] },
    { id: 'jog', label: 'Easy jog', tip: 'Stand tall, relax your shoulders, and let your arms swing opposite your legs.', keys: runKeys({ period: 0.78, stride: 0.28, lift: 0.2, hipY: 0.81, lean: 6, arm: 0.2 }) },
    { id: 'highknees', label: 'High knees', tip: 'Drive each knee up to hip height, stay on the balls of your feet, and pump your arms.', keys: runKeys({ period: 0.6, stride: 0.12, lift: 0.5, hipY: 0.84, lean: 4, arm: 0.28 }) },
  ],
  vertical_jump: [
    { id: 'cmj', label: 'Countermovement jump', tip: 'Dip quickly while swinging your arms back, then explode up and reach overhead. Land softly with bent knees.',
      keys: [[0, jumpReady], [0.4, jumpReady], [0.8, jumpLoad], [1.0, jumpTake], [1.3, jumpAir], [1.6, jumpTake], [1.85, jumpLand], [2.4, jumpReady], [2.8, jumpReady]] },
    { id: 'squatjump', label: 'Squat jump', tip: 'Hold a half squat for a moment, then jump straight up without dipping again.',
      keys: [[0, jumpReady], [0.5, jumpLoad], [1.3, jumpLoad], [1.5, jumpTake], [1.8, jumpAir], [2.1, jumpTake], [2.35, jumpLand], [2.9, jumpReady]] },
    { id: 'landing', label: 'Soft landing', tip: 'Land on both feet at once with knees tracking over your toes and hips sitting back.',
      keys: [[0, jumpAir], [0.3, jumpTake], [0.55, jumpLand], [1.3, jumpLand], [1.9, jumpReady]] },
  ],
  pitching: [
    { id: 'pitch', label: 'Full pitch', tip: 'Lift the front knee, stride toward the plate, then rotate your hips before your shoulders. Release in front of your body and follow through.',
      prop: 'baseball', release: 1.55, keys: [[0, pSet], [0.4, pSet], [0.9, pLift], [1.2, pStride], [1.4, pCock], [1.55, pRelease], [1.85, pFollow], [2.6, pFollow]] },
    { id: 'balance', label: 'Balance point', tip: 'Lift your front knee and stay balanced over your back leg with your hands together at your chest.',
      prop: 'baseball', keys: [[0, pSet], [0.7, pLift], [1.8, pLift], [2.5, pSet]] },
    { id: 'follow', label: 'Follow-through', tip: 'Let your throwing arm finish across your body while your back leg swings through.',
      prop: 'baseball', release: 0.5, keys: [[0, pCock], [0.3, pCock], [0.5, pRelease], [0.85, pFollow], [1.8, pFollow]] },
  ],
  batting: [
    { id: 'swing', label: 'Full swing', tip: 'Load back, take a short stride, then turn your hips and bring the bat through the zone level. Finish high over your front shoulder.',
      prop: 'bat', keys: [[0, bStance], [0.4, bStance], [0.8, bLoad], [1.05, bStride], [1.25, bContact], [1.5, bFinish], [2.3, bFinish]] },
    { id: 'stance', label: 'Batting stance', tip: 'Feet a bit wider than your shoulders, knees soft, hands near your back shoulder, eyes on the pitcher.',
      prop: 'bat', keys: [[0, bStance], [1.2, { ...bStance, hip: [-0.05, 0.75, 0] }], [2.4, bStance]] },
    { id: 'load', label: 'Load and stride', tip: 'Shift your weight back slightly, then step softly toward the pitcher while your hands stay back.',
      prop: 'bat', keys: [[0, bStance], [0.5, bLoad], [0.9, bStride], [1.6, bStride], [2.2, bStance]] },
  ],
  soccer: [
    { id: 'kick', label: 'Instep kick', tip: 'Plant your standing foot beside the ball, swing your kicking leg through, and strike with your laces. Follow through toward the target.',
      prop: 'soccer', release: 0.95, keys: [[0, kReady], [0.3, kReady], [0.75, kPlant], [0.95, kStrike], [1.25, kFollow], [1.7, kEnd], [2.4, kEnd]] },
    { id: 'pass', label: 'Inside-foot pass', tip: 'Turn your kicking foot out and pass through the middle of the ball with the inside of your foot.',
      prop: 'soccer', release: 0.9, keys: [[0, kReady], [0.6, kPassBack], [0.9, kPass], [1.2, kPassEnd], [1.8, kPassEnd]] },
    { id: 'dribble', label: 'Dribble run', tip: 'Keep the ball close with small touches and your head up.',
      prop: 'soccer', dribble: true, keys: runKeys({ period: 0.7, stride: 0.25, lift: 0.18, hipY: 0.8, lean: 10, arm: 0.18 }) },
  ],
  squat: [
    { id: 'squat', label: 'Bodyweight squat', tip: 'Sit your hips back and down until your thighs are about parallel, keep your chest up and knees over your toes, then stand tall.',
      keys: [[0, sqTop], [0.3, sqTop], [0.8, sqMid], [1.2, sqLow], [1.5, sqLow], [1.9, sqMid], [2.3, sqTop], [2.6, sqTop]] },
    { id: 'goblet', label: 'Goblet squat', tip: 'Hold a weight at your chest and squat between your knees, keeping your torso upright.',
      prop: 'kettlebell', keys: [[0, gTop], [0.3, gTop], [1.2, gLow], [1.5, gLow], [2.3, gTop], [2.6, gTop]] },
    { id: 'pause', label: 'Pause squat', tip: 'Hold the bottom position for two seconds with control, then drive up.',
      keys: [[0, sqTop], [1.0, sqLow], [3.0, sqLow], [3.9, sqTop], [4.3, sqTop]] },
  ],
};
Object.assign(DEMOS, MORE_DEMOS);

// Smooth interpolation through keyframes (Catmull-Rom), which eases in and out at holds.
function cr(p0, p1, p2, p3, u) {
  const u2 = u * u, u3 = u2 * u;
  return 0.5 * (2 * p1 + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 + (-p0 + 3 * p1 - 3 * p2 + p3) * u3);
}
export function duration(d) { return d.cycle ? 4 : d.keys[d.keys.length - 1][0]; }
export function sample(d, t) {
  if (d.cycle) return d.cycle(t);
  const ks = d.keys;
  const T = duration(d);
  t = ((t % T) + T) % T;
  let i = 0;
  while (i < ks.length - 2 && t > ks[i + 1][0]) i++;
  const u = (t - ks[i][0]) / (ks[i + 1][0] - ks[i][0]);
  const g = (j) => ks[clamp(j, 0, ks.length - 1)][1];
  const a = g(i - 1), b = g(i), c = g(i + 1), e = g(i + 2);
  const out = {};
  for (const key of Object.keys(b)) {
    const vb = b[key];
    if (Array.isArray(vb)) {
      const n = Math.max(vb.length, c[key].length);
      out[key] = [];
      for (let j = 0; j < n; j++) out[key].push(cr(a[key][j] || 0, vb[j] || 0, c[key][j] || 0, e[key][j] || 0, u));
    } else out[key] = cr(a[key], vb, c[key], e[key], u);
  }
  // Feet never sink into the floor.
  out.footL[1] = Math.max(0, out.footL[1]); out.footR[1] = Math.max(0, out.footR[1]);
  return out;
}

export function poseAvatar(avatar, s, demo, t) {
  const P = buildPose(avatar.rig, s);
  avatar.rig.apply(P);
  if (P.foil) avatar.aimFoil(P.foil);
  if (demo && demo.prop) avatar.placeProp(demo, t, P, () => buildPose(avatar.rig, sample(demo, demo.release || 0)));
  return P;
}
