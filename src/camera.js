import * as THREE from 'three';
import { clamp, damp } from './util.js';

const _t = new THREE.Vector3();
const _p = new THREE.Vector3();

/**
 * Two game cameras.
 *  broadcast: classic sideline TV angle that trucks and pans with the ball handler.
 *  court:     low, behind the play, looking down the floor.
 * Each defines which way "up" on the stick points in world space.
 */
export const CAMERAS = {
  broadcast: {
    label: 'Broadcast',
    fov: 23,
    right: new THREE.Vector3(1, 0, 0),
    forward: new THREE.Vector3(0, 0, -1),
    place(player, pos, look) {
      const x = clamp(player.pos.x, -14.5, 14.5);
      pos.set(x * 0.7, 8.0, 20.5 + player.pos.z * 0.14);
      look.set(x * 0.97, 1.0, player.pos.z * 0.72 - 0.2);
    },
  },
  court: {
    label: 'On court',
    fov: 46,
    right: new THREE.Vector3(0, 0, 1),
    forward: new THREE.Vector3(1, 0, 0),
    place(player, pos, look) {
      pos.set(player.pos.x - 7.4, 3.5, player.pos.z * 0.82);
      look.set(player.pos.x + 3.2, 1.15, player.pos.z * 0.9);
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
  }

  get def() { return CAMERAS[this.mode]; }

  cycle() {
    const keys = Object.keys(CAMERAS);
    this.mode = keys[(keys.indexOf(this.mode) + 1) % keys.length];
    return this.def.label;
  }

  update(dt, player) {
    const d = this.def;
    d.place(player, _p, _t);
    const a = this.snap ? 1 : damp(4.2, dt);
    const b = this.snap ? 1 : damp(6.5, dt);
    this.snap = false;
    this.pos.lerp(_p, a);
    this.look.lerp(_t, b);
    this.fov += (d.fov - this.fov) * a;
    const cam = this.camera;
    if (Math.abs(cam.fov - this.fov) > 0.01) {
      cam.fov = this.fov;
      cam.updateProjectionMatrix();
    }
    cam.position.copy(this.pos);
    cam.lookAt(this.look);
  }
}
