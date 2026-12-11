import { BALL_R } from './dribble.js';

/**
 * Free-ball physics: a spinning sphere against the hoop hardware and the floor.
 *
 * Everything here is deterministic and runs on a fixed step, so a shot can be
 * simulated ahead of time (predictShot) and will play out identically live.
 */
export const RIM_Y = 3.048;           // rim height
export const RIM_X = 12.7254;         // rim centre, distance from mid-court
export const RIM_IN = 0.2286;         // inside radius of the ring
export const RING_R = 0.2366;         // centreline radius of the ring rod
export const ROD_R = 0.0085;
export const BOARD_X = 13.1064;       // backboard face
export const PHYS_HZ = 360;
const H = 1 / PHYS_HZ;
const G = 9.81;
const K_I = 2 / 3;                    // thin-ish shell: I = K m R^2
const K_DRAG = 0.0203;                // 0.5 rho Cd A / m
const K_MAGNUS = 0.0026;              // lift from spin
const STICK = 1 / (1 + 1 / K_I);      // tangential effective mass ratio

export const SURF = {
  floor: { e: 0.81, mu: 0.62 },
  rim: { e: 0.56, mu: 0.48 },
  board: { e: 0.72, mu: 0.42 },
  pad: { e: 0.42, mu: 0.6 },
};

const HALF_L = 14.3256;
/** style 'floor': a padded stanchion on the baseline; 'hung': the board hangs on pipes from the roof. */
function makeHoop(sg, index, style = 'floor') {
  const bx = (a, b, y0, y1, z, type) => ({
    x0: sg > 0 ? a : -b, x1: sg > 0 ? b : -a, y0, y1, z0: -z, z1: z, type,
  });
  const cap = (xa, ya, xb, yb, r, type = 'pad', z = 0) => ({ ax: sg * xa, ay: ya, bx: sg * xb, by: yb, r, type, z });
  const boxes = [
    bx(BOARD_X, BOARD_X + 0.06, 2.862, 3.9624, 0.92, 'board'),
    bx(12.9456, BOARD_X, 2.9625, 3.0475, 0.065, 'rim'),           // rim bracket
    bx(13.1856, 13.3656, 4.12, 4.72, 0.4, 'pad'),                 // shot clock
  ];
  const caps = [];
  if (style === 'hung') {
    for (const z of [-0.46, 0.46]) {
      caps.push(cap(14.4, 3.05, 14.4, 9.1, 0.04, 'pad', z));      // drop pipe
      caps.push(cap(14.4, 3.10, BOARD_X + 0.08, 3.10, 0.04, 'pad', z));
      caps.push(cap(14.4, 3.86, BOARD_X + 0.08, 3.86, 0.04, 'pad', z));
    }
  } else {
    boxes.push(
      bx(HALF_L + 1.5, HALF_L + 3.6, 0, 0.9, 0.6, 'pad'),         // stanchion base
      bx(HALF_L + 1.26, HALF_L + 1.5, 0, 1.8, 0.68, 'pad'),       // front pad
    );
    caps.push(
      cap(HALF_L + 2.2, 0.85, HALF_L + 0.75, 3.02, 0.17),         // mast
      cap(HALF_L + 0.8, 3.02, HALF_L - 1.08, 3.42, 0.13),         // boom
    );
  }
  return { index, sg, cx: sg * RIM_X, cz: 0, boxes, caps };
}
export const HOOPS = [makeHoop(1, 0), makeHoop(-1, 1)];

// low walls around the floor: bowl front wall and the scorer's table side
const WALLS = [
  { axis: 'x', at: 19.5, dir: -1, h: 1.15 },
  { axis: 'x', at: -19.5, dir: 1, h: 1.15 },
  { axis: 'z', at: 10.5, dir: -1, h: 1.15 },
  { axis: 'z', at: -9.0, dir: 1, h: 0.8 },
];

/** The ball's surroundings in another building: how the baskets are held up, where the walls are. */
export function setVenue(hoopStyle, walls) {
  HOOPS.forEach((h, i) => Object.assign(h, makeHoop(h.sg, i, hoopStyle)));
  WALLS.length = 0;
  WALLS.push(...walls);
}

export function makeState() {
  return {
    x: 0, y: 1, z: 0, vx: 0, vy: 0, vz: 0, wx: 0, wy: 0, wz: 0,
    t: 0, py: 1, pend: 0, net: 0, scored: 0, still: 0,
  };
}

export function setState(s, p, v, w) {
  s.x = p.x; s.y = p.y; s.z = p.z;
  s.vx = v.x; s.vy = v.y; s.vz = v.z;
  s.wx = w.x; s.wy = w.y; s.wz = w.z;
  s.t = 0; s.py = p.y; s.pend = 0; s.net = 0; s.scored = 0; s.still = 0;
  return s;
}

/** Impulse response of the ball at a contact with unit normal n (pointing into the ball). */
export function bounce(s, nx, ny, nz, e, mu) {
  const vn = s.vx * nx + s.vy * ny + s.vz * nz;
  if (vn >= 0) return 0;
  // velocity of the contact point, r = -n R
  const rx = -nx * BALL_R, ry = -ny * BALL_R, rz = -nz * BALL_R;
  const cx = s.vx + (s.wy * rz - s.wz * ry);
  const cy = s.vy + (s.wz * rx - s.wx * rz);
  const cz = s.vz + (s.wx * ry - s.wy * rx);
  const cn = cx * nx + cy * ny + cz * nz;
  const tx = cx - cn * nx, ty = cy - cn * ny, tz = cz - cn * nz;
  // soft contacts lose their bounce so the ball can settle and roll
  const sp = -vn;
  const ee = sp < 0.12 ? 0 : sp < 0.6 ? e * (sp - 0.12) / 0.48 : e;
  const jn = (1 + ee) * sp;
  const vt = Math.hypot(tx, ty, tz);
  if (vt > 1e-9) {
    const jt = Math.min(mu * jn, vt * STICK);
    const k = -jt / vt;
    const fx = tx * k, fy = ty * k, fz = tz * k;
    s.vx += fx; s.vy += fy; s.vz += fz;
    const q = 1 / (K_I * BALL_R * BALL_R);
    s.wx += (ry * fz - rz * fy) * q;
    s.wy += (rz * fx - rx * fz) * q;
    s.wz += (rx * fy - ry * fx) * q;
  }
  s.vx += nx * jn; s.vy += ny * jn; s.vz += nz * jn;
  return sp;
}

function contact(s, nx, ny, nz, pen, type, hoop, cb) {
  s.x += nx * pen; s.y += ny * pen; s.z += nz * pen;
  const m = SURF[type];
  const sp = bounce(s, nx, ny, nz, m.e, m.mu);
  if (sp > 0.35 && cb) cb(type, sp, hoop);
}

/** Advance one fixed step. cb(type, impactSpeed, hoopIndex) reports contacts and 'score'. */
export function stepBall(s, cb) {
  const sp = Math.hypot(s.vx, s.vy, s.vz);
  let ax = -K_DRAG * sp * s.vx + K_MAGNUS * (s.wy * s.vz - s.wz * s.vy);
  let ay = -G - K_DRAG * sp * s.vy + K_MAGNUS * (s.wz * s.vx - s.wx * s.vz);
  let az = -K_DRAG * sp * s.vz + K_MAGNUS * (s.wx * s.vy - s.wy * s.vx);

  // the net grabs a ball that has dropped through the ring: it soaks up speed
  // and funnels the ball down its narrowing throat
  if (s.net) {
    const h = HOOPS[s.net - 1];
    const dx = s.x - h.cx, dz = s.z - h.cz;
    const depth = RIM_Y - s.y;
    if (depth > 0.56 || depth < -0.03) s.net = 0;
    else {
      const k = depth < 0.03 ? 0 : depth > 0.15 ? 1 : (depth - 0.03) / 0.12;
      ax += -5 * s.vx * k; az += -5 * s.vz * k;
      ay += -3.0 * s.vy * k;
      // room the cords leave around the ball at this depth (they stretch a little)
      const netR = depth < 0.15 ? RIM_IN - (RIM_IN - 0.175) * depth / 0.15
        : depth < 0.30 ? 0.175 - 0.04 * (depth - 0.15) / 0.15 : 0.135 - 0.01 * Math.min((depth - 0.30) / 0.13, 1);
      const room = Math.max(netR - BALL_R, 0) + 0.05;
      const r = Math.hypot(dx, dz);
      if (r > room && r > 1e-6) {
        const nx = dx / r, nz = dz / r;
        const vr = s.vx * nx + s.vz * nz;
        const f = -(420 * (r - room) + 26 * Math.max(vr, 0)) * k;
        ax += nx * f; az += nz * f;
      }
      const d = 1 - 5 * H * k;
      s.wx *= d; s.wy *= d; s.wz *= d;
    }
  }

  s.py = s.y;
  s.vx += ax * H; s.vy += ay * H; s.vz += az * H;
  s.x += s.vx * H; s.y += s.vy * H; s.z += s.vz * H;
  s.t += H;

  // floor
  if (s.y < BALL_R) {
    contact(s, 0, 1, 0, BALL_R - s.y, 'floor', -1, cb);
    // rolling resistance
    if (Math.abs(s.vy) < 0.3) {
      const d = 1 - 0.55 * H;
      s.vx *= d; s.vz *= d; s.wx *= d; s.wz *= d; s.wy *= 1 - 2 * H;
    }
  }
  for (let i = 0; i < WALLS.length; i++) {
    const w = WALLS[i];
    if (s.y > w.h) continue;
    const c = w.axis === 'x' ? s.x : s.z;
    const pen = BALL_R - (c - w.at) * w.dir;
    if (pen > 0 && pen < 0.5) {
      if (w.axis === 'x') contact(s, w.dir, 0, 0, pen, 'pad', -1, cb);
      else contact(s, 0, 0, w.dir, pen, 'pad', -1, cb);
    }
  }

  for (let hi = 0; hi < 2; hi++) {
    const h = HOOPS[hi];
    if (Math.abs(s.x - h.cx) > 5.6 || Math.abs(s.z) > 1.6) continue;
    const dx = s.x - h.cx, dz = s.z - h.cz;
    const rho = Math.hypot(dx, dz);

    // ring
    if (Math.abs(s.y - RIM_Y) < BALL_R + ROD_R && rho > 1e-6 && Math.abs(rho - RING_R) < BALL_R + ROD_R) {
      const k = RING_R / rho;
      const ex = dx - dx * k, ey = s.y - RIM_Y, ez = dz - dz * k;
      const d = Math.hypot(ex, ey, ez);
      const pen = BALL_R + ROD_R - d;
      if (pen > 0 && d > 1e-7) contact(s, ex / d, ey / d, ez / d, pen, 'rim', hi, cb);
    }
    // boxes
    for (let i = 0; i < h.boxes.length; i++) {
      const b = h.boxes[i];
      const qx = s.x < b.x0 ? b.x0 : s.x > b.x1 ? b.x1 : s.x;
      const qy = s.y < b.y0 ? b.y0 : s.y > b.y1 ? b.y1 : s.y;
      const qz = s.z < b.z0 ? b.z0 : s.z > b.z1 ? b.z1 : s.z;
      const ex = s.x - qx, ey = s.y - qy, ez = s.z - qz;
      const d2 = ex * ex + ey * ey + ez * ez;
      if (d2 >= BALL_R * BALL_R) continue;
      if (d2 > 1e-12) {
        const d = Math.sqrt(d2);
        contact(s, ex / d, ey / d, ez / d, BALL_R - d, b.type, hi, cb);
      } else {
        // centre inside the box: leave through the nearest face
        const px0 = s.x - b.x0, px1 = b.x1 - s.x, py1 = b.y1 - s.y, py0 = s.y - b.y0;
        const m = Math.min(px0, px1, py0, py1);
        if (m === px0) contact(s, -1, 0, 0, px0 + BALL_R, b.type, hi, cb);
        else if (m === px1) contact(s, 1, 0, 0, px1 + BALL_R, b.type, hi, cb);
        else if (m === py1) contact(s, 0, 1, 0, py1 + BALL_R, b.type, hi, cb);
        else contact(s, 0, -1, 0, py0 + BALL_R, b.type, hi, cb);
      }
    }
    // mast and boom, or the pipes a hung board rides on (capsules in a plane of constant z)
    for (let i = 0; i < h.caps.length; i++) {
      const c = h.caps[i];
      const sx = c.bx - c.ax, sy = c.by - c.ay;
      let u = ((s.x - c.ax) * sx + (s.y - c.ay) * sy) / (sx * sx + sy * sy);
      u = u < 0 ? 0 : u > 1 ? 1 : u;
      const ex = s.x - (c.ax + sx * u), ey = s.y - (c.ay + sy * u), ez = s.z - c.z;
      const d = Math.hypot(ex, ey, ez);
      const pen = BALL_R + c.r - d;
      if (pen > 0 && d > 1e-7) contact(s, ex / d, ey / d, ez / d, pen, c.type, hi, cb);
    }

    // through the ring?
    if (rho < RIM_IN) {
      if (s.py > RIM_Y && s.y <= RIM_Y && !s.scored) { s.pend = hi + 1; s.net = hi + 1; }
      if (s.pend === hi + 1) {
        if (s.y > RIM_Y + 0.03) s.pend = 0;
        else if (s.y < RIM_Y - 0.16) {
          s.pend = 0;
          s.scored = hi + 1;
          if (cb) cb('score', -s.vy, hi);
        }
      }
    } else if (s.pend === hi + 1 && s.y > RIM_Y) s.pend = 0;
  }

  // a ball that comes to rest on the hardware gets nudged off
  if (s.y > 2.5 && sp < 0.1) {
    if (++s.still > PHYS_HZ * 0.6) {
      s.vx -= Math.sign(s.x) * 0.7; s.vy += 0.4; s.vz += 0.25;
      s.still = 0;
    }
  } else s.still = 0;
}

/** Drag-and-spin flight with no collisions, for aiming. */
export function flyStep(s, h) {
  const sp = Math.hypot(s.vx, s.vy, s.vz);
  const ax = -K_DRAG * sp * s.vx + K_MAGNUS * (s.wy * s.vz - s.wz * s.vy);
  const ay = -G - K_DRAG * sp * s.vy + K_MAGNUS * (s.wz * s.vx - s.wx * s.vz);
  const az = -K_DRAG * sp * s.vz + K_MAGNUS * (s.wx * s.vy - s.wy * s.vx);
  s.vx += ax * h; s.vy += ay * h; s.vz += az * h;
  s.x += s.vx * h; s.y += s.vy * h; s.z += s.vz * h;
}

const _ps = makeState();
const _res = { made: false, rim: 0, board: 0, other: 0, floor: 0, first: '', t: 0, rimLast: -1, boardLast: -1 };
function _collect(type, sp) {
  const r = _res;
  if (type === 'score') { r.made = true; return; }
  if (!r.first) r.first = type;
  if (type === 'rim') { if (_ps.t - r.rimLast > 0.05) r.rim++; r.rimLast = _ps.t; }
  else if (type === 'board') { if (_ps.t - r.boardLast > 0.05) r.board++; r.boardLast = _ps.t; }
  else if (type === 'floor') r.floor++;
  else r.other++;
}

/** Play a launch forward until it scores or is clearly done. Returns a shared result object. */
export function predictShot(p, v, w) {
  const s = setState(_ps, p, v, w);
  const r = _res;
  r.made = false; r.rim = r.board = r.other = r.floor = 0; r.first = ''; r.rimLast = r.boardLast = -1;
  const max = PHYS_HZ * 7;
  let up = p.y > 2.5;
  for (let i = 0; i < max; i++) {
    stepBall(s, _collect);
    if (r.made || r.floor) break;
    if (s.y > 2.5) up = true;
    if (up && !s.pend && s.y < 2.35 && s.vy < 0) break;
  }
  r.t = s.t;
  return r;
}

/** The live ball: fixed-step simulation with interpolated output for rendering. */
export class BallSim {
  constructor() {
    this.s = makeState();
    this.pos = { x: 0, y: 1, z: 0 };
    this.prev = { x: 0, y: 1, z: 0 };
    this.acc = 0;
  }

  launch(p, v, w) {
    setState(this.s, p, v, w);
    this.prev.x = p.x; this.prev.y = p.y; this.prev.z = p.z;
    this.pos.x = p.x; this.pos.y = p.y; this.pos.z = p.z;
    this.acc = 0;
  }

  update(dt, cb) {
    const s = this.s, pr = this.prev;
    this.acc += dt;
    let n = 0;
    while (this.acc >= H && n++ < 40) {
      pr.x = s.x; pr.y = s.y; pr.z = s.z;
      stepBall(s, cb);
      this.acc -= H;
    }
    if (this.acc > H) this.acc = 0;
    const a = this.acc / H;
    this.pos.x = pr.x + (s.x - pr.x) * a;
    this.pos.y = pr.y + (s.y - pr.y) * a;
    this.pos.z = pr.z + (s.z - pr.z) * a;
  }
}
