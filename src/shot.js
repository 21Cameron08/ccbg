import { BALL_R } from './dribble.js';
import { HOOPS, RIM_Y, BOARD_X, SURF, makeState, flyStep, bounce, predictShot } from './ballphys.js';
import { clamp, curve, saturate } from './util.js';

const G = 9.81;
const DEG = Math.PI / 180;

/** Shot timeline, seconds from the button press. */
export const SHOT = {
  gather: 0.30,     // ball is in both hands at the pocket
  set: 0.54,        // ball reaches the set point
  takeoff: 0.40,
  air: 0.60,        // hang time
  ideal: 0.60,      // perfect moment to let go of the button
  auto: 0.80,       // held this long: the shot goes anyway, late
  minUp: 0.33,      // earliest the arm can start its stroke
  stroke: 0.09,     // button release -> ball leaves the fingers
  end: 1.36,
};
SHOT.land = SHOT.takeoff + SHOT.air;
SHOT.v0 = G * SHOT.air / 2;

/** Half-widths (seconds) of the green and yellow release windows. */
export function shotWindows(dist, speed = 0) {
  let green = curve([[0, 0.046], [2.5, 0.044], [7, 0.031], [10, 0.022], [15, 0.014]], dist);
  if (speed > 2.5) green *= 0.82;
  return { green, yellow: 0.125 };
}

/** Timing error (seconds, negative = early) -> zone and make chance. */
export function judgeRelease(err, win, dist) {
  const a = Math.abs(err);
  if (a <= win.green) return { zone: 'green', p: 1, sev: 0 };
  if (a <= win.yellow) {
    const u = (a - win.green) / (win.yellow - win.green);
    const range = curve([[0, 1.08], [4, 1], [7, 0.9], [10, 0.62], [14, 0.35]], dist);
    return { zone: 'yellow', p: clamp((0.76 - 0.64 * Math.pow(u, 0.8)) * range, 0.04, 0.85), sev: 0 };
  }
  return { zone: 'red', p: 0, sev: saturate((a - win.yellow) / 0.2) };
}

function baseAngle(D, dh) {
  const extra = curve([[0.3, 18], [1.5, 9], [3, 6], [7, 4.5], [12, 2.5]], D);
  return clamp(45 + 0.5 * Math.atan2(dh, Math.max(D, 0.05)) / DEG + extra, 44, 80) * DEG;
}

const _f = makeState();
const _L = { v: { x: 0, y: 0, z: 0 }, w: { x: 0, y: 0, z: 0 }, av: { x: 0, y: 0, z: 0 }, tof: 0, speed: 0 };

/**
 * Launch velocity that carries the ball from p0 through the point (tx, ty, tz)
 * on the way down, at launch elevation theta, accounting for drag and spin.
 */
function solveLaunch(p0, tx, ty, tz, theta, spin) {
  const dx = tx - p0.x, dz = tz - p0.z;
  const D = Math.hypot(dx, dz);
  if (D < 0.02) return null;
  const ux = dx / D, uz = dz / D, dh = ty - p0.y;
  const ct = Math.cos(theta), st = Math.sin(theta);
  const den = D * st / ct - dh;
  if (den < 0.03) return null;
  const s0 = Math.sqrt(G * D * D / (2 * ct * ct * den));
  const L = _L;
  L.w.x = -uz * spin; L.w.y = 0; L.w.z = ux * spin;
  const h = 1 / 180;
  const fly = (sp) => {
    const s = _f;
    s.x = p0.x; s.y = p0.y; s.z = p0.z;
    s.vx = ux * ct * sp; s.vy = st * sp; s.vz = uz * ct * sp;
    s.wx = L.w.x; s.wy = 0; s.wz = L.w.z;
    let prog = 0, py = s.y, pp = 0, n = 0;
    while (n++ < 1500) {
      pp = prog; py = s.y;
      flyStep(s, h);
      prog = (s.x - p0.x) * ux + (s.z - p0.z) * uz;
      if (prog >= D) {
        const a = (D - pp) / (prog - pp);
        L.tof = (n - 1 + a) * h;
        return py + (s.y - py) * a - ty;
      }
      if (s.y < -0.5) return -99;
    }
    return -99;
  };
  let lo = s0 * 0.92, hi = s0 * 1.3;
  for (let i = 0; i < 4 && fly(hi) < 0; i++) hi *= 1.25;
  for (let i = 0; i < 4 && fly(lo) > 0; i++) lo *= 0.85;
  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) / 2;
    if (fly(mid) < 0) lo = mid; else hi = mid;
  }
  const sp = (lo + hi) / 2;
  if (sp > 19) return null;
  const miss = fly(sp);
  if (Math.abs(miss) > 0.02 || _f.vy > 0) return null;
  L.speed = sp;
  L.v.x = ux * ct * sp; L.v.y = st * sp; L.v.z = uz * ct * sp;
  L.av.x = _f.vx; L.av.y = _f.vy; L.av.z = _f.vz;
  return L;
}

function gauss(rnd) {
  const u = Math.max(rnd(), 1e-9), v = rnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

const _b = makeState();

/**
 * Choose a launch for a shot released from p0 at the given hoop.
 *
 * The outcome is decided by the release (green: make, red: miss, yellow: by
 * chance), then a launch is searched for whose simulated flight - rim, glass,
 * net and all - really produces that outcome. Nothing is steered in the air.
 */
export function planShot(p0, hoopIdx, quality, err = 0, rnd = Math.random) {
  const hoop = HOOPS[hoopIdx];
  const dx = hoop.cx - p0.x, dz = hoop.cz - p0.z;
  const D = Math.hypot(dx, dz);
  const ux = D > 0.05 ? dx / D : hoop.sg, uz = D > 0.05 ? dz / D : 0;
  const lx = -uz, lz = ux;
  const th0 = baseAngle(D, RIM_Y - p0.y);
  const spin = 13 + rnd() * 5;
  let budget = 120;
  const plan = { v: { x: 0, y: 0, z: 0 }, w: { x: 0, y: 0, z: 0 }, made: false, kind: '', rim: 0, board: 0, tries: 0, dist: D };

  const keep = (L, r, kind) => {
    plan.v.x = L.v.x; plan.v.y = L.v.y; plan.v.z = L.v.z;
    plan.w.x = L.w.x; plan.w.y = L.w.y; plan.w.z = L.w.z;
    plan.made = r.made; plan.kind = kind; plan.rim = r.rim; plan.board = r.board;
    plan.tries = 120 - budget;
    return plan;
  };
  const tryPoint = (tx, ty, tz, theta) => {
    if (budget-- <= 0) return null;
    const L = solveLaunch(p0, tx, ty, tz, theta, spin);
    return L ? predictShot(p0, L.v, L.w) : null;
  };
  // aim at a point in the rim plane: a metres long of centre, b metres wide
  const tryRim = (a, b, dth) => tryPoint(hoop.cx + ux * a + lx * b, RIM_Y, hoop.cz + uz * a + lz * b, th0 + dth);

  const swish = () => {
    for (let i = 0; i < 12; i++) {
      const r = i === 0 ? tryRim(0, 0, 0) : tryRim(gauss(rnd) * 0.022, gauss(rnd) * 0.03, gauss(rnd) * 1.4 * DEG);
      if (r && r.made && !r.rim && !r.board) return keep(_L, r, 'swish');
    }
    return null;
  };
  const rimIn = () => {
    for (let i = 0; i < 34; i++) {
      const mag = 0.075 + rnd() * 0.13;
      const pick = rnd();
      let phi;
      if (pick < 0.5) phi = (rnd() - 0.5) * 100 * DEG;                            // back iron
      else if (pick < 0.86) phi = (rnd() < 0.5 ? -1 : 1) * (55 + rnd() * 60) * DEG; // sides
      else phi = Math.PI + (rnd() - 0.5) * 70 * DEG;                              // front
      const r = tryRim(mag * Math.cos(phi), mag * Math.sin(phi), gauss(rnd) * 2.5 * DEG);
      if (r && r.made && r.rim) return keep(_L, r, r.board ? 'rim+glass' : 'rim');
    }
    return null;
  };
  // off the glass: aim at the board so the rebound drops through the ring
  const bank = () => {
    const xc = hoop.sg * (BOARD_X - BALL_R);
    const hxm = 2 * xc - hoop.cx;
    const par = (xc - p0.x) / (hxm - p0.x);
    if (!(par > 0 && par < 1)) return null;
    let za = p0.z + (hoop.cz - p0.z) * par, ya = RIM_Y + 0.42;
    const thB = baseAngle(Math.hypot(xc - p0.x, za - p0.z), ya - p0.y) - 1.5 * DEG;
    for (let i = 0; i < 6; i++) {
      const L = solveLaunch(p0, xc, ya, za, thB, spin);
      if (!L) return null;
      const s = _b;
      s.vx = L.av.x; s.vy = L.av.y; s.vz = L.av.z; s.wx = L.w.x; s.wy = L.w.y; s.wz = L.w.z;
      bounce(s, -hoop.sg, 0, 0, SURF.board.e, SURF.board.mu);
      const tb = (hoop.cx - xc) / s.vx;
      if (!(tb > 0)) return null;
      const yh = ya + s.vy * tb - 0.5 * G * tb * tb, zh = za + s.vz * tb;
      ya -= (yh - RIM_Y - 0.03) * 0.85;
      za -= (zh - hoop.cz) * 0.85;
      if (ya < RIM_Y + 0.14 || ya > 3.86 || Math.abs(za) > 0.84) return null;
    }
    for (let i = 0; i < 16; i++) {
      const j = i === 0 ? 0 : 1;
      const r = tryPoint(xc, ya + gauss(rnd) * 0.025 * j, za + gauss(rnd) * 0.025 * j, thB + gauss(rnd) * 1.2 * DEG * j);
      if (r && r.made && r.board && r.first === 'board') return keep(_L, r, 'bank');
    }
    return null;
  };

  const wantMake = quality.zone === 'green' || (quality.zone === 'yellow' && rnd() < quality.p);
  if (wantMake) {
    const side = Math.acos(clamp(ux * hoop.sg, -1, 1)) / DEG;        // 0 = straight on
    const bankOK = D > 0.9 && D < 6.2 && side > 20 && side < 64;
    const pBank = bankOK ? (D < 3.4 ? 0.42 : 0.2) : (D > 1 && D < 4.2 && side < 20 ? 0.04 : 0);
    const pRim = quality.zone === 'green' ? 0.2 : 0.5;
    const order = [];
    if (rnd() < pBank) order.push(bank);
    if (rnd() < pRim) order.push(rimIn);
    order.push(swish, rimIn);
    if (pBank > 0) order.push(bank);
    for (const f of order) {
      const got = f();
      if (got) return got;
    }
    // unusual spots (deep corner behind the glass, right under the rim): hunt wider
    budget = Math.max(budget, 50);
    for (const dth of [0, 5, 10, -4, 15, 20, 26]) {
      for (const [a, b] of [[0, 0], [0.03, 0], [-0.03, 0], [0, 0.04], [0, -0.04]]) {
        const r = tryRim(a, b, dth * DEG);
        if (r && r.made) return keep(_L, r, r.board ? 'glass' : r.rim ? 'rim' : 'swish');
      }
    }
  }

  // a miss: the worse the release, the further off line and length it is
  const yellow = quality.zone === 'yellow';
  const sev = quality.sev || 0;
  const early = err < 0;
  budget = Math.max(budget, 60);
  for (let i = 0; i < 40; i++) {
    let mag = yellow ? 0.13 + rnd() * 0.16 : 0.17 + rnd() * 0.24 + sev * (0.08 + rnd() * 0.5);
    mag *= 1 + i * 0.07;
    const short = rnd() < (early ? 0.7 : 0.3);
    const phi = clamp(gauss(rnd) * 38, -85, 85) * DEG;
    const a = (short ? -1 : 1) * mag * Math.cos(phi), b = mag * Math.sin(phi);
    const dth = (gauss(rnd) * 2 + (early ? -2 : 2) * sev) * DEG;
    const r = tryRim(a, b, dth);
    if (r && !r.made) {
      const kind = !r.first || r.first === 'floor' ? 'airball' : r.rim ? 'rim out' : r.board ? 'glass' : 'miss';
      return keep(_L, r, kind);
    }
  }
  budget = 12;
  for (const a of [-0.8, -1.2, 0.9, -1.8]) {
    const r = tryRim(a, 0, 0);
    if (r && !r.made) return keep(_L, r, 'airball');
  }
  // nothing solvable from here: just loft it at the rim
  const sp = 7;
  plan.v.x = ux * sp * 0.6; plan.v.y = sp * 0.8; plan.v.z = uz * sp * 0.6;
  plan.w.x = -uz * spin; plan.w.z = ux * spin;
  const r = predictShot(p0, plan.v, plan.w);
  plan.made = r.made; plan.kind = 'heave'; plan.rim = r.rim; plan.board = r.board;
  return plan;
}
