import { damp } from './util.js';

/** Keyboard + gamepad input, reduced to a smoothed analog move vector. */
export class Input {
  constructor(target = window) {
    this.keys = new Set();
    this.pressed = new Set();
    this.move = { x: 0, y: 0 };      // smoothed: x = screen right, y = screen up
    this.raw = { x: 0, y: 0 };
    this.sprint = false;
    this.shoot = false;
    this.usedGamepad = false;
    target.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      this.keys.add(e.code);
      this.pressed.add(e.code);
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
    });
    target.addEventListener('keyup', (e) => this.keys.delete(e.code));
    target.addEventListener('blur', () => this.keys.clear());
  }

  /** True once per key press. */
  hit(code) {
    return this.pressed.has(code);
  }

  update(dt) {
    const k = this.keys;
    let x = 0, y = 0;
    if (k.has('KeyA') || k.has('ArrowLeft')) x -= 1;
    if (k.has('KeyD') || k.has('ArrowRight')) x += 1;
    if (k.has('KeyW') || k.has('ArrowUp')) y += 1;
    if (k.has('KeyS') || k.has('ArrowDown')) y -= 1;
    let sprint = k.has('ShiftLeft') || k.has('ShiftRight');
    let shoot = k.has('Space');
    let mag = Math.hypot(x, y);
    if (mag > 1) { x /= mag; y /= mag; }

    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    this.padHit = false;
    for (const p of pads) {
      if (!p) continue;
      let gx = p.axes[0] || 0, gy = -(p.axes[1] || 0);
      let gm = Math.hypot(gx, gy);
      const dead = 0.16;
      if (gm > dead) {
        const s = Math.min((gm - dead) / (1 - dead), 1) / gm;
        x = gx * s; y = gy * s;
        this.usedGamepad = true;
      }
      const rt = p.buttons[7] ? p.buttons[7].value : 0;
      if (rt > 0.3 || (p.buttons[5] && p.buttons[5].pressed)) sprint = true;
      if (p.buttons[2] && p.buttons[2].pressed) shoot = true;
      const yBtn = p.buttons[3] && p.buttons[3].pressed;
      if (yBtn && !this._padY) this.pressed.add('KeyC');
      this._padY = yBtn;
      break;
    }
    this.raw.x = x; this.raw.y = y;
    this.sprint = sprint;
    this.shoot = shoot;
    // short smoothing turns 8-way key taps into continuous stick-like sweeps
    const a = damp(18, dt);
    this.move.x += (x - this.move.x) * a;
    this.move.y += (y - this.move.y) * a;
  }

  endFrame() {
    this.pressed.clear();
  }
}
