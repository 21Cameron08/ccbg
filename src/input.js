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
    this.flick = null;               // right-stick flick this frame: { x, y } unit vector (screen right / up)
    this.mod = false;                // LT held: flicks become footwork instead of ball moves
    this.post = false;               // LB held: post up
    this._rs = { armed: true, peak: 0, x: 0, y: 0, t: 0 };
    target.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      this.keys.add(e.code);
      this.pressed.add(e.code);
      if (/^Key|^Arrow|^Space|^Shift/.test(e.code)) this.usedGamepad = false;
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
    this.flick = null;
    let mod = false, post = false;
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
      const padSprint = rt > 0.3 || !!(p.buttons[5] && p.buttons[5].pressed);
      const padShoot = !!(p.buttons[2] && p.buttons[2].pressed);
      if (padSprint) sprint = true;
      if (padShoot) shoot = true;
      const lt = p.buttons[6] ? p.buttons[6].value : 0;
      mod = lt > 0.3;
      post = !!(p.buttons[4] && p.buttons[4].pressed);        // LB: back to the basket while held
      if (padSprint || padShoot || mod || post) this.usedGamepad = true;
      // right stick: a move fires the moment the stick is thrown past the gate, in the
      // direction it is travelling; it re-arms when the stick comes back to centre
      const rx = p.axes[2] || 0, ry = -(p.axes[3] || 0);
      const rm = Math.hypot(rx, ry);
      const rs = this._rs;
      if (rm < 0.32) rs.armed = true;
      else if (rs.armed && rm > 0.62) {
        rs.armed = false;
        this.flick = { x: rx / rm, y: ry / rm };
        this.usedGamepad = true;
      }
      const yBtn = p.buttons[3] && p.buttons[3].pressed;
      if (yBtn && !this._padY) this.pressed.add('KeyC');
      this._padY = yBtn;
      const aBtn = !!(p.buttons[0] && p.buttons[0].pressed);       // A / cross: pass
      if (aBtn && !this._padA) { this.pressed.add('KeyI'); this.usedGamepad = true; }
      this._padA = aBtn;
      break;
    }
    this.raw.x = x; this.raw.y = y;
    this.sprint = sprint;
    this.shoot = shoot;
    this.mod = mod;
    this.post = post;
    // short smoothing turns 8-way key taps into continuous stick-like sweeps
    const a = damp(18, dt);
    this.move.x += (x - this.move.x) * a;
    this.move.y += (y - this.move.y) * a;
  }

  endFrame() {
    this.pressed.clear();
  }
}
