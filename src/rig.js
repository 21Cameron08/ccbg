import * as THREE from 'three';

const _m = new THREE.Matrix4();
const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _x = new THREE.Vector3();
const _y = new THREE.Vector3();
const _z = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _s = new THREE.Vector3();

/** Quaternion whose Y axis is `dir` and whose Z axis leans toward `pole`. */
export function basisQuat(dir, pole, out) {
  _y.copy(dir).normalize();
  _z.copy(pole).addScaledVector(_y, -pole.dot(_y));
  if (_z.lengthSq() < 1e-10) _z.set(_y.y, _y.z, _y.x).addScaledVector(_y, -(_y.y * _y.x + _y.z * _y.y + _y.x * _y.z));
  _z.normalize();
  _x.crossVectors(_y, _z);
  _m.makeBasis(_x, _y, _z);
  return out.setFromRotationMatrix(_m);
}

/**
 * Procedural pose driver for a skinned skeleton.
 *
 * Every bone gets a model-space "articulation" quaternion A (identity = bind
 * pose), expressed in the character's own axes (+X left, +Y up, +Z forward).
 * apply() converts those into local bone rotations, so the animation code
 * never needs to know how the bones were rolled in Blender.
 */
export class Rig {
  constructor(root) {
    root.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
    this.bones = {};
    this.order = [];
    root.traverse((o) => {
      if (!o.isBone) return;
      const rest = new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld);
      const b = {
        name: o.name,
        bone: o,
        parent: o.parent && o.parent.isBone ? this.bones[o.parent.name] : null,
        restPos: new THREE.Vector3(),
        restQ: new THREE.Quaternion(),
        A: new THREE.Quaternion(),
        pos: new THREE.Vector3(),
        modelQ: new THREE.Quaternion(),
        offset: new THREE.Vector3(),
      };
      rest.decompose(b.restPos, b.restQ, _s);
      b.pos.copy(b.restPos);
      if (b.parent) {
        b.offset.subVectors(b.restPos, b.parent.restPos);
      } else {
        const pm = new THREE.Matrix4().multiplyMatrices(inv, o.parent.matrixWorld);
        b.parentInv = pm.clone().invert();
        b.parentQ = new THREE.Quaternion();
        pm.decompose(_v, b.parentQ, _s);
      }
      this.bones[o.name] = b;
      this.order.push(b);
    });
    this.root = this.order[0];
  }

  get(name) { return this.bones[name]; }

  /** Model-space position of a bone from its parent's current pose. */
  fk(name) {
    const b = this.bones[name];
    if (b.parent) b.pos.copy(b.offset).applyQuaternion(b.parent.A).add(b.parent.pos);
    return b.pos;
  }

  /** A[name] = A[parent] * delta */
  setRel(name, delta) {
    const b = this.bones[name];
    b.A.copy(b.parent.A).multiply(delta);
    this.fk(name);
    return b;
  }

  /** Inherit the parent's articulation unchanged. */
  follow(name) {
    const b = this.bones[name];
    b.A.copy(b.parent.A);
    this.fk(name);
    return b;
  }

  /** Register rest-pose aim data for a two-bone limb (call once). */
  defineLimb(key, upper, lower, end, restPole) {
    const u = this.bones[upper], l = this.bones[lower], e = this.bones[end];
    const limb = {
      u, l, e,
      l1: u.restPos.distanceTo(l.restPos),
      l2: l.restPos.distanceTo(e.restPos),
      invU: new THREE.Quaternion(),
      invL: new THREE.Quaternion(),
    };
    basisQuat(_v.subVectors(l.restPos, u.restPos), restPole, limb.invU).invert();
    basisQuat(_v.subVectors(e.restPos, l.restPos), restPole, limb.invL).invert();
    this.limbs = this.limbs || {};
    this.limbs[key] = limb;
    return limb;
  }

  /**
   * Two-bone IK in model space. `pole` is the direction the middle joint
   * should point. Returns how far the target was beyond reach (0 if reachable).
   */
  solveLimb(key, target, pole) {
    const { u, l, e, l1, l2, invU, invL } = this.limbs[key];
    this.fk(u.name);
    const S = u.pos;
    _v.subVectors(target, S);
    const dist = _v.length();
    const maxD = (l1 + l2) * 0.9995, minD = Math.abs(l1 - l2) + 0.02;
    const D = Math.min(Math.max(dist, minD), maxD);
    _v.multiplyScalar(1 / Math.max(dist, 1e-6));
    const cosA = (l1 * l1 + D * D - l2 * l2) / (2 * l1 * D);
    const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
    // bend direction perpendicular to the reach line
    _v2.copy(pole).addScaledVector(_v, -pole.dot(_v));
    if (_v2.lengthSq() < 1e-8) _v2.set(0, 0, 1).addScaledVector(_v, -_v.z);
    _v2.normalize();
    l.pos.copy(S).addScaledVector(_v, l1 * cosA).addScaledVector(_v2, l1 * sinA);
    e.pos.copy(S).addScaledVector(_v, D);
    const bend = _s.copy(_v2);
    basisQuat(_x.subVectors(l.pos, S), bend, u.A).multiply(invU);
    basisQuat(_x.subVectors(e.pos, l.pos), bend, l.A).multiply(invL);
    return Math.max(0, dist - maxD);
  }

  /** Write local transforms to the three.js bones. */
  apply() {
    for (const b of this.order) {
      b.modelQ.copy(b.A).multiply(b.restQ);
      if (b.parent) {
        b.bone.quaternion.copy(_q.copy(b.parent.modelQ).invert()).multiply(b.modelQ);
      } else {
        b.bone.quaternion.copy(_q.copy(b.parentQ).invert()).multiply(b.modelQ);
        b.bone.position.copy(b.pos).applyMatrix4(b.parentInv);
      }
    }
  }
}

export const qx = (a, out = new THREE.Quaternion()) => out.set(Math.sin(a / 2), 0, 0, Math.cos(a / 2));
export const qy = (a, out = new THREE.Quaternion()) => out.set(0, Math.sin(a / 2), 0, Math.cos(a / 2));
export const qz = (a, out = new THREE.Quaternion()) => out.set(0, 0, Math.sin(a / 2), Math.cos(a / 2));
export { _q2 as tmpQ };
