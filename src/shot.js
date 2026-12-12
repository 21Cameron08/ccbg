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

// ------------------------------------------------------------------ layup ---
/** One-foot layup timeline. Times in the air are seconds after the takeoff foot leaves the floor. */
export const LAY = {
  plant: 0.19,      // takeoff foot on the floor
  ideal: 0.24,      // perfect moment to let go of the button: just before the top of the jump
  auto: 0.42,       // still holding on the way down: it goes anyway, late
  minUp: 0.10,      // earliest the arm can finish
  stroke: 0.05,     // button release -> ball leaves the fingers
  recover: 0.30,    // landing -> back to normal
};

/** Layups are easier to time than jumpers; speed and a tight angle take some of that back. */
export function layWindows(speed, sideDeg) {
  let green = curve([[2.4, 0.078], [4.7, 0.064], [7.1, 0.05]], speed);
  if (sideDeg > 58) green *= 0.86;
  return { green, yellow: 0.165 };
}

/**
 * Launch for a layup released from p0 (close to the rim, below it).
 * Same contract as planShot: the outcome comes from the release, then a launch
 * is searched for whose real flight off the glass / over the rim produces it.
 */
export function planLayup(p0, hoopIdx, quality, err = 0, rnd = Math.random) {
  const hoop = HOOPS[hoopIdx];
  const dx = hoop.cx - p0.x, dz = hoop.cz - p0.z;
  const D = Math.hypot(dx, dz);
  const ux = D > 0.03 ? dx / D : hoop.sg, uz = D > 0.03 ? dz / D : 0;
  const lx = -uz, lz = ux;
  const spin = 3 + rnd() * 4;                  // a little backspin off the fingertips
  const w = { x: -uz * spin, y: 0, z: ux * spin };
  const v = { x: 0, y: 0, z: 0 };
  const plan = { v: { x: 0, y: 0, z: 0 }, w, made: false, kind: '', rim: 0, board: 0, tries: 0, dist: D, layup: true };
  let tries = 0;
  // flights are well under half a second: plain ballistics picks the launch, the full sim judges it
  const to = (tx, ty, tz, T) => {
    v.x = (tx - p0.x) / T; v.y = (ty - p0.y) / T + 0.5 * G * T; v.z = (tz - p0.z) / T;
    tries++;
    return predictShot(p0, v, w);
  };
  const keep = (r, kind) => {
    plan.v.x = v.x; plan.v.y = v.y; plan.v.z = v.z;
    plan.made = r.made; plan.kind = kind; plan.rim = r.rim; plan.board = r.board; plan.tries = tries;
    return plan;
  };

  // off the glass: reach the board just past the top of the arc, so it kisses and drops
  const xc = hoop.sg * (BOARD_X - BALL_R);
  const glassAim = { y: 0, z: 0, T: 0, ok: false };
  const solveGlass = (kT) => {
    const hxm = 2 * xc - hoop.cx;
    const par = (xc - p0.x) / (hxm - p0.x);
    if (!(par > 0.05 && par < 1)) return false;
    let ya = RIM_Y + 0.34, za = p0.z + (hoop.cz - p0.z) * par, T = 0;
    const s = _b;
    for (let i = 0; i < 9; i++) {
      T = Math.sqrt(2 * Math.max(ya - p0.y, 0.06) / G) * kT;
      s.vx = (xc - p0.x) / T; s.vy = (ya - p0.y) / T - 0.5 * G * T; s.vz = (za - p0.z) / T;
      s.wx = w.x; s.wy = 0; s.wz = w.z;
      bounce(s, -hoop.sg, 0, 0, SURF.board.e, SURF.board.mu);
      const tb = (hoop.cx - xc) / s.vx;
      if (!(tb > 0)) return false;
      const yh = ya + s.vy * tb - 0.5 * G * tb * tb, zh = za + s.vz * tb;
      ya -= (yh - RIM_Y - 0.03) * 0.8;
      za -= (zh - hoop.cz) * 0.8;
      if (ya < RIM_Y + 0.13 || ya > 3.8 || Math.abs(za - hoop.cz) > 0.8) return false;
    }
    glassAim.y = ya; glassAim.z = za; glassAim.T = T; glassAim.ok = true;
    return true;
  };
  const glass = () => {
    for (const kT of [1.12, 1.04, 1.22]) {
      if (!solveGlass(kT)) continue;
      for (let i = 0; i < 8; i++) {
        const j = i === 0 ? 0 : 1;
        const r = to(xc, glassAim.y + gauss(rnd) * 0.02 * j, glassAim.z + gauss(rnd) * 0.02 * j, glassAim.T * (1 + gauss(rnd) * 0.03 * j));
        if (r.made && r.board && r.first === 'board') return keep(r, r.rim ? 'glass+rim' : 'glass');
      }
    }
    return null;
  };
  // over the front: a low arc that just clears the rim and settles in
  const rollT = (apex) => {
    const vy = Math.sqrt(2 * G * Math.max(apex - p0.y, 0.02));
    return (vy + Math.sqrt(Math.max(vy * vy - 2 * G * (RIM_Y + 0.02 - p0.y), 0))) / G;
  };
  const roll = () => {
    for (let i = 0; i < 14; i++) {
      const apex = Math.max(RIM_Y, p0.y) + 0.24 + rnd() * 0.2;
      const a = i === 0 ? 0 : gauss(rnd) * 0.03, b = i === 0 ? 0 : gauss(rnd) * 0.03;
      const r = to(hoop.cx + ux * a + lx * b, RIM_Y + 0.02, hoop.cz + uz * a + lz * b, rollT(apex));
      if (r.made && !r.board) return keep(r, r.rim ? 'roll+rim' : 'roll');
    }
    return null;
  };

  const side = Math.acos(clamp(ux * hoop.sg, -1, 1)) / DEG;          // 0 = straight on
  const wantMake = quality.zone === 'green' || (quality.zone === 'yellow' && rnd() < quality.p);
  if (wantMake) {
    const order = rnd() < (side > 16 ? 0.9 : 0.4) ? [glass, roll] : [roll, glass];
    for (const f of order) {
      const got = f();
      if (got) return got;
    }
    // awkward spot: anything that goes in
    for (let i = 0; i < 30; i++) {
      const r = to(hoop.cx + gauss(rnd) * 0.05, RIM_Y + 0.02, hoop.cz + gauss(rnd) * 0.05, rollT(Math.max(RIM_Y, p0.y) + 0.2 + rnd() * 0.5));
      if (r.made) return keep(r, r.board ? 'glass' : 'roll');
    }
  }

  // a miss: early leaves it short on the front of the rim, late is too hard off the glass
  const sev = quality.sev || 0;
  const early = err < 0;
  const haveGlass = solveGlass(1.12);
  for (let i = 0; i < 46; i++) {
    const grow = 1 + i * 0.06;
    let r;
    if (haveGlass && rnd() < (early ? 0.3 : 0.75)) {
      // too high / too hard / off line on the glass
      const up = (0.10 + rnd() * 0.16 + sev * 0.25) * grow * (rnd() < 0.8 ? 1 : -0.6);
      const wide = gauss(rnd) * (0.07 + sev * 0.1) * grow;
      r = to(xc, glassAim.y + up, glassAim.z + wide, glassAim.T * (1 - (0.08 + rnd() * 0.14) * (early ? -0.4 : 1)));
    } else {
      const mag = (0.17 + rnd() * 0.12 + sev * 0.2) * grow;
      const phi = clamp(gauss(rnd) * 35, -80, 80) * DEG;
      const a = (early || rnd() < 0.35 ? -1 : 1) * mag * Math.cos(phi), b = mag * Math.sin(phi);
      r = to(hoop.cx + ux * a + lx * b, RIM_Y + 0.02, hoop.cz + uz * a + lz * b, rollT(Math.max(RIM_Y, p0.y) + 0.2 + rnd() * 0.25));
    }
    if (!r.made && (i > 28 || (r.first && r.first !== 'floor'))) {
      const kind = !r.first || r.first === 'floor' ? 'airball' : r.rim ? 'rim out' : r.board ? 'glass out' : 'miss';
      return keep(r, kind);
    }
  }
  // nothing found: leave it well short
  const r = to(hoop.cx - ux * 0.6, RIM_Y - 0.2, hoop.cz - uz * 0.6, 0.35);
  return keep(r, r.made ? 'roll' : 'airball');
}

/**
 * Footwork for a layup: how long until the takeoff foot leaves the floor, and how fast
 * the body is still travelling when it does. d: distance to the rim, v0: speed now,
 * gap: gait cycles until the takeoff foot next lands, cadence: cycles / s.
 * Returns null when the steps don't fit (too close, too far).
 */
export const LAY_RB = 0.9;           // body is this far from the rim centre when the ball leaves the hand
export const DUNK = {
  at: 0.46,         // takeoff -> the ball goes through: the top of the jump
  grab: 0.05,       // ... -> fingers on the rim
  vz0: 4.6,         // it takes a real leap to get a wrist over the rim
  rB: 0.45,         // body this far short of the rim centre at the slam
  two: 0.42,        // straighter at the rim than this (sine of the angle off dead centre): both hands
  recover: 0.34,
  wide: 78,         // finishes come from no further round the rim than this (degrees off straight on):
                    // from the baseline he runs to that spot, so the body and the ball stay in front of the glass
};
const APPROACH = {
  layup: { rB: LAY_RB, kA: 0.66, tRel: LAY.ideal + LAY.stroke, vLo: [2.0, 1.7], vHi: (v0) => clamp(v0 + 0.3, 2.2, 4.6), vPref: (v0) => clamp(v0 * 0.8, 2.6, 4.4), vz0: (v0) => 3.15 + 0.35 * saturate((v0 - 2.5) / 4.6) },
  dunk: { rB: DUNK.rB, kA: 0.78, tRel: DUNK.at, vLo: [3.4, 3.0], vHi: () => 4.7, vPref: () => 4.3, vz0: () => DUNK.vz0 },
  // off two feet: a jump stop kills most of the run, so it goes up from closer in and comes down nearer the rim
  power: { rB: DUNK.rB, kA: 0.64, tRel: DUNK.at, vLo: [2.6, 2.2], vHi: () => 3.9, vPref: () => 3.3, vz0: () => DUNK.vz0 },
};
export function layupApproach(d, v0, gap, cadence, loose = false, kind = 'layup') {
  const A = APPROACH[kind], tRel = A.tRel, kA = A.kA;
  const vHi = A.vHi(v0), vLo = A.vLo[loose ? 1 : 0];
  const fast = loose ? 2.5 : 1.75, slow = loose ? 0.45 : 0.62;
  const TgOf = (vT) => (d - A.rB - kA * tRel * vT) * 2 / (v0 + vT);
  const lo = Math.max(TgOf(vHi), LAY.plant + 0.02), hi = Math.min(TgOf(vLo), 0.74);
  if (!(hi >= lo)) return null;
  let best = null;
  for (const g of gap < 0.3 ? [gap, gap + 1] : [gap]) {
    // strides can be lengthened or chopped, within reason
    const a = Math.max(lo, LAY.plant + g / (fast * cadence)), b = Math.min(hi, LAY.plant + g / (slow * cadence));
    if (!(b >= a)) continue;
    const Tg = clamp(Math.max(TgOf(A.vPref(v0)), LAY.plant + g / (1.25 * cadence)), a, b);
    const cost = Math.abs(Math.log((g / Math.max(Tg - LAY.plant, 1e-3)) / cadence)) + (g > 1 ? 0.25 : 0);
    if (!best || cost < best.cost) best = { Tg, gap: g, cost };
  }
  if (!best) return null;
  const Tg = best.Tg;
  const vT = clamp((d - A.rB - v0 * Tg / 2) / (kA * tRel + Tg / 2), vLo, vHi);
  const vz0 = A.vz0(v0);
  return { Tg, gap: best.gap, vT, vAir: vT * kA, vz0, Ta: 2 * vz0 / G, tRel };
}
