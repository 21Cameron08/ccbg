import * as THREE from 'three';
import { clamp, damp, lerp } from './util.js';

const _t = new THREE.Vector3();
const _p = new THREE.Vector3();

/**
 * Two game cameras.
 *  broadcast: classic sideline TV angle that trucks and pans with the ball handler.
 *  court:     low, behind the play, looking at the basket in your half of the floor.
 * Each defines which way "up" on the stick points in world space. While a shot
 * is live both pull back and re-aim so the shooter and the rim share the frame.
 */
export const CAMERAS = {
  broadcast: {
    label: 'Broadcast',
    fov: 23,
    basis(side, right, forward) { right.set(1, 0, 0); forward.set(0, 0, -1); },
    place(s, spread, yaw, aspect, pos, look, v) {
      const x = clamp(s.x, -14.5, 14.5);
      pos.set(x * 0.7, v.h, v.d + s.z * v.dz);
      look.set(x * 0.97, v.lookY + Math.min(spread, 9) * 0.1, s.z * 0.72 - 0.2);
      // wide enough for shooter and hoop, whatever the screen shape
      const half = Math.atan((spread / 2 + 2.4) / v.dist);
      const need = 2 * Math.atan(Math.tan(half) / aspect) * 180 / Math.PI;
      return clamp(Math.max(v.fov + Math.max(spread - 6, 0) * 0.8 * v.fov / 23, need), v.fov, v.fovMax);
    },
  },
  court: {
    label: 'On court',
    fov: 46,
    basis(side, right, forward) { right.set(0, 0, side); forward.set(side, 0, 0); },
    place(s, spread, yaw, aspect, pos, look) {
      const c = Math.cos(yaw), sn = Math.sin(yaw);
      pos.set(s.x - 7.4 * c, 3.5, s.z * 0.82 - 7.4 * sn);
      look.set(s.x + 3.2 * c, 1.15 + spread * 0.1, s.z * 0.9 + 3.2 * sn);
      return 46;
    },
  },
};

export class GameCamera {
  constructor(aspect) {
    this.camera = new THREE.PerspectiveCamera(23, aspect, 0.1, 200);
    this.mode = 'broadcast';
    this.pos = new THREE.Vector3(0, 8.0, 20.5);
    this.look = new THREE.Vector3(0, 1, 0);
    this.fov = 23;
    this.snap = true;
    this.side = 1;            // which basket the court camera faces: +1 east, -1 west
    this.yaw = 0;
    this.right = new THREE.Vector3(1, 0, 0);
    this.forward = new THREE.Vector3(0, 0, -1);
    this.subject = { x: 0, z: 0 };
    // where the sideline camera sits in this building (a small gym puts it closer and lower)
    this.venue = { h: 8.0, d: 20.5, dz: 0.14, dist: 22, fov: 23, fovMax: 40, lookY: 1.0 };
  }

  /** Move the cameras into another building. */
  setVenue(v) {
    Object.assign(this.venue, v);
    this.snap = true;
  }

  get def() { return CAMERAS[this.mode]; }

  cycle() {
    const keys = Object.keys(CAMERAS);
    this.mode = keys[(keys.indexOf(this.mode) + 1) % keys.length];
    this.def.basis(this.side, this.right, this.forward);
    return this.def.label;
  }

  setMode(key) {
    if (!CAMERAS[key]) return;
    this.mode = key;
    this.def.basis(this.side, this.right, this.forward);
  }

  /** stick: current stick deflection, so steering never flips under a held direction. */
  update(dt, player, stick = 0) {
    const d = this.def;
    const f = player.focus;
    // the court camera turns around when you settle into the other half
    if (f.w < 0.05) {
      if (this.side > 0 && player.pos.x < -1.5) this.side = -1;
      else if (this.side < 0 && player.pos.x > 1.5) this.side = 1;
    }
    if (stick < 0.15 || this.snap) d.basis(this.side, this.right, this.forward);
    const yawT = this.side > 0 ? 0 : Math.PI;
    this.yaw += (yawT - this.yaw) * (this.snap ? 1 : damp(3.2, dt));

    const s = this.subject;
    s.x = lerp(player.pos.x, f.x, f.w);
    s.z = lerp(player.pos.z, f.z, f.w);
    const fovT = d.place(s, f.spread * f.w, this.yaw, this.camera.aspect, _p, _t, this.venue);
    const a = this.snap ? 1 : damp(4.2, dt);
    const b = this.snap ? 1 : damp(6.5, dt);
    this.snap = false;
    this.pos.lerp(_p, a);
    this.look.lerp(_t, b);
    this.fov += (fovT - this.fov) * a;
    const cam = this.camera;
    if (Math.abs(cam.fov - this.fov) > 0.01) {
      cam.fov = this.fov;
      cam.updateProjectionMatrix();
    }
    cam.position.copy(this.pos);
    cam.lookAt(this.look);
  }
}
