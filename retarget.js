/* retarget.js — drives the user's avatar with their own FencingAI joint data.
 * Each of the 24 measured joints is mapped onto the avatar skeleton; bone rotations
 * are solved from the measured limb directions (see rig.js).
 */
import * as THREE from 'three';

const NAMES = ['pelvis', 'spine1', 'spine2', 'spine3', 'neck', 'head'];
for (const s of ['left', 'right']) for (const j of ['hip', 'knee', 'ankle', 'foot', 'collar', 'shoulder', 'elbow', 'wrist', 'hand']) NAMES.push(s + '_' + j);

export function canRetarget(pose) {
  return NAMES.every(n => pose.index[n] != null);
}

export class Retarget {
  constructor(pose, metrics) {
    this.pose = pose;
    this.fps = pose.fps;
    const ground = isFinite(metrics.ground) ? metrics.ground : 0;
    // PoseKit space is right-handed with X = athlete's right and -Z = facing.
    // Avatar space has +X = left and +Z = forward, so turn 180° about Y.
    const deg = metrics.horizontal && metrics.horizontal.axisAngleDeg;
    const ang = Number.isFinite(deg) ? THREE.MathUtils.degToRad(deg) : 0;
    // Line the direction of travel up with the strip (Z axis).
    const turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -ang);
    const f0 = pose.frames[0][pose.index.pelvis] || [0, 0, 0];
    const ox = isFinite(f0[0]) ? f0[0] : 0, oz = isFinite(f0[2]) ? f0[2] : 0;
    this.frames = [];
    let prev = null;
    const ok = (p) => p && isFinite(p[0]) && isFinite(p[1]) && isFinite(p[2]);
    const conv = (p) => new THREE.Vector3(-(p[0] - ox), p[1] - ground, -(p[2] - oz)).applyQuaternion(turn);
    // Start from the first measured value of each joint, so early gaps don't collapse the body.
    const first = {};
    for (const n of NAMES) { const fr = pose.frames.find(f => f && ok(f[pose.index[n]])); first[n] = fr ? conv(fr[pose.index[n]]) : new THREE.Vector3(0, 1, 0); }
    for (const fr of pose.frames) {
      const P = {};
      for (const n of NAMES) {
        const p = fr && fr[pose.index[n]];
        if (ok(p)) P[n] = conv(p);
        else P[n] = (prev ? prev[n] : first[n]).clone();
      }
      this.frames.push(P);
      prev = P;
    }
    // Light smoothing to remove frame-to-frame jitter.
    const src = this.frames;
    this.frames = src.map((P, i) => {
      const out = {};
      for (const n of NAMES) {
        const v = new THREE.Vector3(); let w = 0;
        for (let k = -2; k <= 2; k++) {
          const q = src[THREE.MathUtils.clamp(i + k, 0, src.length - 1)][n];
          const wt = 3 - Math.abs(k); v.addScaledVector(q, wt); w += wt;
        }
        out[n] = v.multiplyScalar(1 / w);
      }
      return out;
    });
    // Which way the athlete faces on average, so the camera can start in front of them.
    const fwd = new THREE.Vector3();
    for (const P of this.frames) {
      const left = P.left_shoulder.clone().sub(P.right_shoulder); left.y = 0;
      fwd.add(left.cross(new THREE.Vector3(0, 1, 0)).normalize());
    }
    this.facing = fwd.lengthSq() > 1e-6 ? fwd.normalize() : new THREE.Vector3(0, 0, 1);
    // Athlete leg length, used to scale the motion onto the avatar.
    const legs = this.frames.filter((_, i) => i % 5 === 0).map(P => P.left_hip.distanceTo(P.left_knee) + P.left_knee.distanceTo(P.left_ankle)).sort((a, b) => a - b);
    const leg = legs[legs.length >> 1];
    this.legLen = Number.isFinite(leg) && leg > 0.2 && leg < 2 ? leg : 0.8;
    const ankles = this.frames.map(P => Math.min(P.left_ankle.y, P.right_ankle.y)).sort((a, b) => a - b);
    this.floor = ankles[Math.floor(ankles.length * 0.05)] || 0;
  }

  // Interpolated pose at a fractional frame.
  at(f) {
    const n = this.frames.length;
    f = THREE.MathUtils.clamp(f, 0, n - 1);
    const i = Math.floor(f), j = Math.min(n - 1, i + 1), u = f - i;
    const A = this.frames[i], B = this.frames[j], P = {};
    for (const k of NAMES) P[k] = A[k].clone().lerp(B[k], u);
    return P;
  }

  apply(avatar, f) {
    const rig = avatar.rig;
    const P = this.at(f);
    const s = (rig.len.leg1l + rig.len.leg2l) / this.legLen;
    // Keep the head upright relative to the neck: the measured head joint sits behind the neck.
    const up = P.neck.clone().sub(P.spine2).normalize();
    const hd = P.head.clone().sub(P.neck).normalize();
    P.head = P.neck.clone().addScaledVector(up.clone().lerp(hd, 0.25).normalize(), 0.1);
    // FencingAI's foot joint is the toe; match the avatar's ankle-to-ball slope.
    for (const side of ['left', 'right']) {
      const d = P[side + '_foot'].clone().sub(P[side + '_ankle']);
      const flat = Math.hypot(d.x, d.z) || 0.1;
      d.y = d.y * 0.6 - flat * 0.2;
      P[side + '_foot'] = P[side + '_ankle'].clone().add(d);
    }
    // Root: place the avatar so its hip center follows the measured hip center.
    const hipC = P.left_hip.clone().add(P.right_hip).multiplyScalar(0.5);
    const R = rig.restPose;
    const restHipC = R.left_hip.clone().add(R.right_hip).multiplyScalar(0.5);
    const root = new THREE.Vector3(hipC.x * s, (hipC.y - this.floor) * s + rig.ankleH, hipC.z * s).add(R.pelvis.clone().sub(restHipC));
    if (!isFinite(root.x + root.y + root.z)) root.copy(R.pelvis);
    rig.apply(P, { root });
    if (!isFinite(rig.bones.pelvis.quaternion.x + rig.bones.head.quaternion.x)) { rig.reset(); return R.pelvis.clone(); }
    // Ground contact: nudge vertically so the lower ankle matches the measured one.
    const want = (Math.min(P.left_ankle.y, P.right_ankle.y) - this.floor) * s + rig.ankleH;
    const have = Math.min(rig.spaceP(rig.bones.foot_l).y, rig.spaceP(rig.bones.foot_r).y);
    if (isFinite(want - have)) root.y += want - have;
    rig.apply(P, { root });
    return root;
  }
}
