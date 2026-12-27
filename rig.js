/* rig.js — turns joint positions into bone rotations for the avatar skeleton.
 * Used by both the technique demos and the replay driven by FencingAI data.
 * Coordinates are in the avatar's own space: meters, Y up, +Z forward, +X = avatar's left.
 */
import * as THREE from 'three';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const UP = V(0, 1, 0);

// Build an orientation from a main direction and a side reference.
function frame(dir, ref) {
  const y = dir.clone().normalize();
  let x = ref.clone().addScaledVector(y, -ref.dot(y));
  if (x.lengthSq() < 1e-8) x = Math.abs(y.y) < 0.9 ? V(0, 1, 0).cross(y) : V(1, 0, 0).cross(y);
  x.normalize();
  const z = x.clone().cross(y);
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
}
const sub = (a, b) => a.clone().sub(b);
const mid = (a, b) => a.clone().add(b).multiplyScalar(0.5);

// Two-bone IK: returns [middle, end] joint positions.
export function twoBone(root, target, l1, l2, pole) {
  const d = sub(target, root);
  const maxL = (l1 + l2) * 0.995, minL = Math.abs(l1 - l2) + 0.02;
  const len = THREE.MathUtils.clamp(d.length(), minL, maxL);
  const dir = d.lengthSq() > 1e-10 ? d.normalize() : V(0, -1, 0);
  const a = (l1 * l1 - l2 * l2 + len * len) / (2 * len);
  const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
  let bend = pole.clone().addScaledVector(dir, -pole.dot(dir));
  if (bend.lengthSq() < 1e-8) bend = V(0, 0, 1).addScaledVector(dir, -dir.z);
  bend.normalize();
  return [root.clone().addScaledVector(dir, a).addScaledVector(bend, h), root.clone().addScaledVector(dir, len)];
}

const SIDES = [['l', 'left'], ['r', 'right']];

export class Rig {
  constructor(space, model) {
    this.space = space; // group whose local space is avatar space
    this.bones = {};
    model.traverse(o => { if (o.isBone) this.bones[o.name] = o; });
    space.updateMatrixWorld(true);
    this.rest = {};
    const inv = space.matrixWorld.clone().invert();
    for (const [n, b] of Object.entries(this.bones)) {
      const m = inv.clone().multiply(b.matrixWorld);
      const p = V(), q = new THREE.Quaternion(), s = V();
      m.decompose(p, q, s);
      this.rest[n] = { p, q, lq: b.quaternion.clone(), lp: b.position.clone() };
    }
    this.base = {};
    for (const [n, r] of Object.entries(this.rest)) this.base[n] = { p: r.p.clone(), lp: r.lp.clone() };
    this.poseScale = 1; this.armScale = 1;
    this.measure();
    this.baseHipH = this.hipH;
    this.baseArm = this.len.arm1l + this.len.arm2l;
    this.restFrames = this.frames(this.restPose);
    this.curlFingers('l', 0.3); this.curlFingers('r', 0.3);
  }

  measure() {
    const R = n => this.rest[n].p;
    this.len = {};
    for (const [s] of SIDES) {
      this.len['arm1' + s] = R('upperarm_' + s).distanceTo(R('lowerarm_' + s));
      this.len['arm2' + s] = R('lowerarm_' + s).distanceTo(R('hand_' + s));
      this.len['leg1' + s] = R('thigh_' + s).distanceTo(R('calf_' + s));
      this.len['leg2' + s] = R('calf_' + s).distanceTo(R('foot_' + s));
    }
    this.ankleH = R('foot_l').y;
    this.hipH = R('pelvis').y;
    this.restPose = this.makeRestPose();
  }

  /* Bone-length scaling. Legs, spine and arms are lengthened along their own axes;
     the head, hands and feet keep their size. Returns the height added (meters).
     Avatar.applyLengths() moves the mesh to match and rebinds the skin. */
  setLengths(amount) {
    const O = n => this.base[n].p;
    const stretch = {
      spine_01: ['spine_02', 0.5], spine_02: ['spine_03', 0.5], spine_03: ['neck_01', 0.4],
    };
    for (const [s] of SIDES) {
      stretch['thigh_' + s] = ['calf_' + s, 1];
      stretch['calf_' + s] = ['foot_' + s, 1];
      stretch['upperarm_' + s] = ['lowerarm_' + s, 0.8];
      stretch['lowerarm_' + s] = ['hand_' + s, 0.8];
    }
    const T = {};
    const walk = (b, parentT) => {
      const n = b.name, o = O(n);
      const p = parentT ? parentT.map(o) : o.clone();
      const st = stretch[n];
      const axis = st ? sub(O(st[0]), o).normalize() : V(0, 1, 0);
      const k = st ? amount * st[1] : 0;
      const len = st ? O(st[0]).distanceTo(o) : 0;
      const t = { o, p, axis, k, len, map(v, out = V()) {
        out.subVectors(v, o);
        if (k) { const a = THREE.MathUtils.clamp(out.dot(axis), 0, len); out.addScaledVector(axis, a * k); }
        return out.add(p);
      } };
      T[n] = t;
      for (const c of b.children) if (c.isBone) walk(c, t);
    };
    walk(this.bones.pelvis, null);
    // Keep the feet on the floor.
    const lift = O('foot_l').y - T.foot_l.p.y;
    for (const t of Object.values(T)) t.p.y += lift;
    this.lengths = amount ? T : null;
    for (const [n, t] of Object.entries(T)) {
      const b = this.bones[n], par = b.parent;
      this.rest[n].p.copy(t.p);
      if (T[par.name]) {
        const local = sub(t.p, T[par.name].p).applyQuaternion(this.rest[par.name].q.clone().invert());
        this.rest[n].lp.copy(local);
      } else {
        const pq = this.spaceQ(par).invert();
        this.rest[n].lp.copy(this.base[n].lp).add(sub(t.p, t.o).applyQuaternion(pq));
      }
      b.position.copy(this.rest[n].lp);
    }
    this.measure();
    this.poseScale = this.hipH / this.baseHipH;
    this.armScale = (this.len.arm1l + this.len.arm2l) / this.baseArm;
    return T.head.p.y - O('head').y;
  }

  makeRestPose() {
    const R = n => this.rest[n].p.clone();
    const P = { pelvis: R('pelvis'), spine1: R('spine_01'), spine2: R('spine_02'), spine3: R('spine_03'), neck: R('neck_01'), head: R('head') };
    for (const [s, side] of SIDES) {
      P[side + '_hip'] = R('thigh_' + s); P[side + '_knee'] = R('calf_' + s); P[side + '_ankle'] = R('foot_' + s); P[side + '_foot'] = R('ball_' + s);
      P[side + '_collar'] = R('clavicle_' + s); P[side + '_shoulder'] = R('upperarm_' + s); P[side + '_elbow'] = R('lowerarm_' + s);
      P[side + '_wrist'] = R('hand_' + s); P[side + '_hand'] = R('middle_01_' + s);
    }
    return P;
  }

  // Orientation frames for each driven bone, computed the same way for rest and target.
  frames(P) {
    const F = {};
    const hipL = sub(P.left_hip, P.right_hip).normalize();
    const shL = sub(P.left_shoulder, P.right_shoulder).normalize();
    const hipC = mid(P.left_hip, P.right_hip), shC = mid(P.left_shoulder, P.right_shoulder);
    const torso = sub(shC, hipC).normalize();
    const low = sub(P.spine1, hipC).normalize();
    const upv = sub(P.neck, P.spine2).normalize();
    // Pelvis and chest frames; the spine blends between them.
    const pelvisF = frame(torso.clone().lerp(low, 0.35), hipL);
    const chestF = frame(torso.clone().lerp(upv, 0.35), shL);
    F.pelvis = pelvisF;
    F.spine_01 = pelvisF.clone().slerp(chestF, 0.3);
    F.spine_02 = pelvisF.clone().slerp(chestF, 0.65);
    F.spine_03 = chestF;
    const neckD = sub(P.head, P.neck).normalize();
    F.neck_01 = frame(neckD.clone().lerp(torso, 0.4), shL);
    F.head = frame(neckD.clone().lerp(torso, 0.3), P.headLeft || shL);
    for (const [s, side] of SIDES) {
      const sg = s === 'l' ? 1 : -1;
      const sh = P[side + '_shoulder'], el = P[side + '_elbow'], wr = P[side + '_wrist'], ha = P[side + '_hand'];
      const chestFwd = V().crossVectors(shL, torso).normalize();
      F['clavicle_' + s] = frame(sub(sh, P[side + '_collar']), chestFwd);
      const a1 = sub(el, sh).normalize(), a2 = sub(wr, el).normalize();
      // Elbow hinge: the bend-plane normal, blended toward a stable default when the arm is straight.
      const defA = chestFwd.clone().cross(a1).multiplyScalar(1);
      const armH = this.hinge(a1, a2, defA, P[side + '_armHinge']);
      F['upperarm_' + s] = frame(a1, armH);
      F['lowerarm_' + s] = frame(a2, armH);
      F['hand_' + s] = frame(sub(ha, wr), P[side + '_handRef'] || armH);

      const hp = P[side + '_hip'], kn = P[side + '_knee'], an = P[side + '_ankle'], ft = P[side + '_foot'];
      const l1 = sub(kn, hp).normalize(), l2 = sub(an, kn).normalize();
      const footD = sub(ft, an);
      const footFlat = V(footD.x, 0, footD.z);
      if (footFlat.lengthSq() < 1e-6) footFlat.copy(V().crossVectors(hipL, UP));
      footFlat.normalize();
      const defL = V().crossVectors(l1, footFlat).normalize(); // points to the leg's left
      const legH = this.hinge(l1, l2, defL);
      F['thigh_' + s] = frame(l1, legH);
      F['calf_' + s] = frame(l2, legH);
      F['foot_' + s] = frame(footD, V().crossVectors(UP, footFlat));
      void sg;
    }
    return F;
  }

  hinge(a, b, fallback, override) {
    if (override) return override.clone().normalize();
    const n = V().crossVectors(a, b);
    const amt = n.length();
    const fb = fallback.clone().normalize();
    if (amt < 1e-4) return fb;
    n.normalize();
    // Keep the hinge on the same side as the default so the limb never flips 180°.
    if (n.dot(fb) < 0) n.negate();
    const w = THREE.MathUtils.smoothstep(amt, 0.08, 0.35);
    return fb.lerp(n, w).normalize();
  }

  // Current rig-space rotation of an object.
  spaceQ(o) {
    const q = new THREE.Quaternion();
    const chain = [];
    for (let x = o; x && x !== this.space; x = x.parent) chain.push(x);
    for (let i = chain.length - 1; i >= 0; i--) q.multiply(chain[i].quaternion);
    return q;
  }
  spaceP(o) {
    this.space.updateMatrixWorld(true);
    return this.space.worldToLocal(o.getWorldPosition(V()));
  }
  setQ(name, q) {
    const b = this.bones[name];
    const pq = this.spaceQ(b.parent);
    b.quaternion.copy(pq.invert().multiply(q));
  }
  drive(name, F) {
    const delta = F[name].clone().multiply(this.restFrames[name].clone().invert());
    this.setQ(name, delta.multiply(this.rest[name].q));
  }

  // Curl the fingers: amount 0 = open, 1 = fist.
  curlFingers(side, amount) {
    const R = n => this.rest[n].p;
    const s = side;
    const along = sub(R('middle_01_' + s), R('hand_' + s)).normalize();
    const across = sub(R('index_01_' + s), R('pinky_01_' + s)).normalize();
    // Palm faces down/inward in the rest pose.
    let palm = V().crossVectors(along, across).normalize();
    if (palm.y > 0) palm.negate();
    const axis = V().crossVectors(along, palm).normalize();
    for (const f of ['index', 'middle', 'ring', 'pinky']) {
      for (let i = 1; i <= 3; i++) {
        const n = f + '_0' + i + '_' + s, b = this.bones[n];
        if (!b) continue;
        const local = axis.clone().applyQuaternion(this.rest[n].q.clone().invert());
        b.quaternion.copy(this.rest[n].lq).multiply(new THREE.Quaternion().setFromAxisAngle(local, amount * (i === 1 ? 1.1 : 1.3)));
      }
    }
    const tn = 'thumb_02_' + s;
    if (this.bones[tn]) {
      const local = axis.clone().applyQuaternion(this.rest[tn].q.clone().invert());
      this.bones[tn].quaternion.copy(this.rest[tn].lq).multiply(new THREE.Quaternion().setFromAxisAngle(local, amount * 0.5));
    }
  }

  // Apply a joint-position pose. rootPos moves the pelvis.
  apply(P, opts = {}) {
    const F = this.frames(P);
    const pel = this.bones.pelvis;
    pel.position.copy(this.rest.pelvis.lp);
    const target = opts.root || P.pelvis;
    // Move pelvis in rig space.
    const parent = pel.parent;
    const pq = this.spaceQ(parent);
    const offset = sub(target, this.rest.pelvis.p).applyQuaternion(pq.invert());
    pel.position.add(offset);
    for (const n of ['pelvis', 'spine_01', 'spine_02', 'spine_03', 'neck_01', 'head']) this.drive(n, F);
    for (const [s] of SIDES) {
      // Clavicles only follow part of the way; big clavicle swings look wrong.
      const cn = 'clavicle_' + s;
      const delta = F[cn].clone().multiply(this.restFrames[cn].clone().invert());
      const chestD = F.spine_03.clone().multiply(this.restFrames.spine_03.clone().invert());
      this.setQ(cn, chestD.slerp(delta, 0.35).multiply(this.rest[cn].q));
      for (const n of ['upperarm_', 'lowerarm_', 'hand_', 'thigh_', 'calf_', 'foot_']) this.drive(n + s, F);
    }
  }

  reset() {
    for (const [n, b] of Object.entries(this.bones)) { b.quaternion.copy(this.rest[n].lq); b.position.copy(this.rest[n].lp); }
    this.curlFingers('l', 0.3); this.curlFingers('r', 0.3);
  }
}
