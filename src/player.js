import * as THREE from 'three';
import { Rig, basisQuat, qx, qy, qz } from './rig.js';
import { DribbleCurve, BALL_R } from './dribble.js';
import { BallSim, HOOPS, RIM_Y, RING_R, predictShot, flyStep } from './ballphys.js';
import { SHOT, shotWindows, judgeRelease, planShot, LAY, LAY_RB, DUNK, layWindows, planLayup, layupApproach } from './shot.js';
import { MOVE, HOP, solveBounce, bounceY, hopS } from './moves.js';
import { TAU, clamp, lerp, saturate, smoothstep, frac, angleDelta, damp, curve, spring } from './util.js';

export const SPEED = { walk: 1.6, run: 4.7, sprint: 7.1 };

// playable floor (hardwood incl. aprons) and things you can't run through
const BOUNDS = { x: 16.45, zNear: 8.75, zFar: -8.55 };
const OBSTACLES = [
  { x0: 15.45, x1: 18.0, z0: -0.72, z1: 0.72 },      // east stanchion base
  { x0: -18.0, x1: -15.45, z0: -0.72, z1: 0.72 },    // west stanchion base
];
/** What stands on the floor differs by building: stanchion bases in one, balcony columns in another. */
export function setObstacles(list) {
  OBSTACLES.length = 0;
  OBSTACLES.push(...list);
}
const BODY_R = 0.34;

const V = () => new THREE.Vector3();
const Q = () => new THREE.Quaternion();
const _a = V(), _b = V(), _c = V(), _d = V(), _e = V();
const _f = V(), _n = V(), _w = V(), _p1 = V(), _p2 = V(), _p3 = V();
const _q1 = Q(), _q2 = Q(), _q3 = Q(), _q4 = Q(), _q5 = Q(), _q6 = Q();
const ZERO = { x: 0, z: 0 };
const DEG = Math.PI / 180;
const hermite = (p0, m0, p1, m1, s) => {
  const s2 = s * s, s3 = s2 * s;
  return (2 * s3 - 3 * s2 + 1) * p0 + (s3 - 2 * s2 + s) * m0 + (-2 * s3 + 3 * s2) * p1 + (s3 - s2) * m1;
};
const scurve = (pts, x) => {
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (x <= pts[i][0]) return lerp(pts[i - 1][1], pts[i][1], smoothstep(pts[i - 1][0], pts[i][0], x));
  }
  return pts[pts.length - 1][1];
};
const SIDES = [['L', 1], ['R', -1]];
const UP = new THREE.Vector3(0, 1, 0);
const DOWN = new THREE.Vector3(0, -1, 0);
const COM = new THREE.Vector3(0, 1.05, 0);      // roughly the body's centre of mass, model space
// posting up: back to the basket, inside `range` of the rim. `turn`: how far the hips stay open (rad)
const POST = { range: 7.4, speed: 2.3, turn: 0.42, hook: 4.4, hookMin: 1.1, dunk: 2.6, dunkMin: 0.7, fadeV: 2.2, Tg: 0.46 };

// passing: `wind` s from the ball being in the hands to it leaving them (two hands, one hand); m/s on the way
const PASS = { wind: [0.19, 0.14], follow: 0.34, speed: 13.5, long: 16.5, slow: 2.6, chest: 1.2, reach: 0.52 };
const _fs = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, wx: 0, wy: 0, wz: 0 };
/** Launch velocity that carries the ball from p0 to tg in T seconds, through drag and spin. */
function aimAt(p0, tg, T, w, out) {
  out.x = (tg.x - p0.x) / T; out.y = (tg.y - p0.y) / T + 4.905 * T; out.z = (tg.z - p0.z) / T;
  const n = Math.max(4, Math.ceil(T * 120)), h = T / n, s = _fs;
  for (let it = 0; it < 5; it++) {
    s.x = p0.x; s.y = p0.y; s.z = p0.z; s.vx = out.x; s.vy = out.y; s.vz = out.z; s.wx = w.x; s.wy = w.y; s.wz = w.z;
    for (let i = 0; i < n; i++) flyStep(s, h);
    out.x += (tg.x - s.x) / T; out.y += (tg.y - s.y) / T; out.z += (tg.z - s.z) / T;
  }
  return out;
}

export class Player {
  constructor(model, ball) {
    this.group = new THREE.Group();
    this.group.add(model);
    this.model = model;
    this.ball = ball;
    model.traverse((o) => {
      if (o.isMesh) {
        o.castShadow = true;
        o.frustumCulled = false;
      }
    });
    const rig = this.rig = new Rig(model);
    rig.defineLimb('armL', 'upperarm_L', 'forearm_L', 'hand_L', new THREE.Vector3(0, 0, -1));
    rig.defineLimb('armR', 'upperarm_R', 'forearm_R', 'hand_R', new THREE.Vector3(0, 0, -1));
    rig.defineLimb('legL', 'thigh_L', 'shin_L', 'foot_L', new THREE.Vector3(0, 0, 1));
    rig.defineLimb('legR', 'thigh_R', 'shin_R', 'foot_R', new THREE.Vector3(0, 0, 1));
    // rest hand frames: Y along the fingers, Z out of the palm
    this.invHand = {};
    for (const [s, palmX] of [['L', -1], ['R', 1]]) {
      const dir = _a.subVectors(rig.get(`hand_${s}`).restPos, rig.get(`forearm_${s}`).restPos);
      this.invHand[s] = basisQuat(dir, _b.set(palmX, 0, 0), Q()).invert();
    }
    this.ankleFromBall = V().subVectors(rig.get('foot_L').restPos, rig.get('toe_L').restPos);
    this.ankleFromBall.x = 0;
    this.ballRestY = rig.get('toe_L').restPos.y;
    this.hipRestY = rig.get('pelvis').restPos.y;

    // --- locomotion state
    this.pos = V();
    this.vel = V();
    this.heading = Math.PI / 2;           // facing +X
    this.headingS = { x: this.heading, v: 0 };
    this.speed = 0;
    this.acc = V();                        // smoothed world acceleration
    this.accLocal = { x: 0, z: 0 };
    this.velLocal = { x: 0, z: 0 };
    this.gait = 0;                         // 0..1, left foot strikes at 0
    this.moveBlend = 0;
    this.pitchS = { x: 0.3, v: 0 };
    this.rollS = { x: 0, v: 0 };
    this.headYawS = { x: 0, v: 0 };
    this.stepDir = { x: 0, z: 1 };

    // --- dribble state
    this.curve = new DribbleCurve();
    this.dribble = 0.2;
    this.sample = { y: 1, vy: 0, contact: 1 };
    this.ballPolar = { r: 0.42, a: this.heading - 0.78, rS: { x: 0.42, v: 0 }, aS: { x: this.heading - 0.78, v: 0 } };
    this.ballPos = V();
    this.ballPrev = V();
    this.ballVel = V();
    this.palmVy = 0;
    this.palmPrevY = 1.0;
    this.events = [];
    this.time = 0;
    this._squeakCd = 0;
    this.legOver = { L: 0, R: 0 };
    this.armOver = { L: 0, R: 0 };

    // --- shooting / loose ball state
    this.sim = new BallSim();
    // 'dribble' | 'hands' (shot or pass in progress) | 'free' (his ball, out of his hands) | 'off' (a teammate has it)
    this.mode = 'dribble';
    this.mate = null;                     // the other Orbiter on the floor, when there is one
    this.thr = null;                      // pass in progress
    this.ready = 0;                       // 0..1: hands up for a pass on its way
    this.dest = null;                     // where he is running to without the ball, if anywhere: a pass leads him no further
    this.shot = null;
    this.lay = null;                      // layup in progress
    this.free = null;
    this.jumpY = 0;
    this.catchT = 1;
    this.catchDur = 0.24;
    this.catchK = { a: 0, b: 0, t: 1, tau: 0.045 };   // decaying height offset after a catch
    this.quick = false;                   // a pass just caught in both hands: it can go straight up without a dribble
    // --- ball hand + moves
    this.hand = -1;                       // -1 right, +1 left
    this.handS = -1;                      // smoothed copy: drives the stance
    const hb = (w) => ({ w, n: V().set(0, -1, 0), f: V().set(0, 0, 1) });
    this.hb = { L: hb(0), R: hb(1) };     // how much each hand belongs to the ball, and how it sits on it
    this.mv = null;                       // hand-switch move in progress
    this.mvS = { crouch: 0, pitch: 0, yaw: 0, roll: 0, sway: 0, stag: 0, stagH: 1 };
    this.hop = null;                      // side step / step back in progress
    this.hopW = 0;
    this.footLocal = { L: { x: 0.17, z: 0.2, y: 0 }, R: { x: -0.17, z: 0.06, y: 0 } };
    this.footBlend = { t: 1, L: { x: 0, z: 0 }, R: { x: 0, z: 0 } };
    this._buf = null;
    this._wantShot = false;
    this.crouch = 0.115;
    this.armLen = rig.limbs.armR.l1 + rig.limbs.armR.l2;
    this.shR = V().copy(rig.get('upperarm_R').restPos);
    this.shL = V().copy(rig.get('upperarm_L').restPos);
    this.focus = { x: 0, z: 0, spread: 0, w: 0 };
    this._held = false;
    this.posting = false;                 // back to the basket
    this.postW = 0;
    // --- playing against someone
    this.hoopLock = null;                 // index of the only basket in play (half court), or null: the nearer one
    this.feed = true;                     // a loose ball is passed back by someone off the floor (shootaround)
    this.contest = 0;                     // 0..1, how well the shot in progress is being guarded
    this.blockers = [];                   // bodies (anything with a pos) that can close the lane to the rim
    this._hitCd = { rim: 0, board: 0, floor: 0, pad: 0 };
    this.hbQ = { L: Q(), R: Q() };
    this._simCb = (type, speed, hoop) => this._onBallHit(type, speed, hoop);
  }

  /**
   * wish: desired move direction in world XZ scaled by stick deflection (|wish| <= 1).
   * shoot: true while the shot button is held.
   * post: true while the player wants his back to the basket.
   */
  update(dt, wish, sprint, shoot = false, post = false, flashy = false) {
    this.time += dt;
    this.events.length = 0;
    {
      // posting up needs the ball on the floor, the rim in range and the player in front of the glass
      const h = HOOPS[this._hoopIdx()];
      const px = h.cx - this.pos.x, pz = h.cz - this.pos.z;
      this.posting = post && this.mode === 'dribble' && !this.shot && !this.lay && !this.hop && !this.thr
        && px * px + pz * pz < POST.range * POST.range && h.sg * px > -0.4;
    }
    const pressed = shoot && !this._held;
    this._held = shoot;
    if (pressed && this.mode === 'dribble') this._wantShot = true;
    if (!shoot) this._wantShot = false;
    const mvBusy = !!this.mv && this.mv.phase !== 'done';
    // a shot waits for the ball to be in a hand and, out of a hop, for the lead foot to be down
    if (this._wantShot && !this.shot && !this.lay && this.mode === 'dribble' && (this.catchT >= 1 || this.quick) && !mvBusy
      && !(this.hop && this.hop.t < this.hop.T * 0.84)) {
      this._wantShot = false;
      const hopped = !!this.hop;
      if (hopped) this._endHop();
      this.mv = null;
      // out of the post it is a turnaround, fadeaway, hook or dunk; attacking the rim on the move
      // is a layup; anything else is a jumper
      if (this.posting) this._startPostShot(wish, sprint);
      else if (hopped || !this._startLayup(wish, sprint, flashy)) this._startShot();
      this.posting = false;
    }
    const bf = this._buf;
    if (bf) {
      if (this.time - bf.at > (bf.pass ? 0.5 : 0.28) || this.mode !== 'dribble' || this.shot || this.lay) this._buf = null;
      else if (!mvBusy && !this.hop) {
        this._buf = null;
        if (bf.pass) this._startPass(bf.pass);
        else if (bf.hop) this._startHop(bf.hop, bf.side); else this._startMove(bf.move);
      }
    }
    if (this.thr) this._passClock(dt);
    if (this.shot) this._shotClock(dt, shoot);
    if (this.lay) this._layClock(dt, shoot);
    const sh = this.shot, ly = this.lay;
    const scripted = !!ly && ly.t < ly.Tl;
    const locked = (!!sh && sh.t < SHOT.land + 0.06) || scripted;
    this.jumpY = 0;
    if (sh && sh.t > SHOT.takeoff && sh.t < SHOT.land) {
      const u = sh.t - SHOT.takeoff;
      this.jumpY = SHOT.v0 * u - 4.905 * u * u;
    }
    if (scripted && ly.t > ly.Tg) {
      const u = ly.t - ly.Tg;
      this.jumpY = ly.hang && ly.hang.has ? ly.hang.y : Math.max(0, ly.vz0 * u - 4.905 * u * u);
    }
    this._move(dt, locked ? ZERO : wish, sprint && !locked && !this.posting, locked && !scripted);
    this._gaitAndDribble(dt);
    this._ball(dt);
    this._pose(dt, locked ? ZERO : wish);
    this._focus(dt);
    if (ly && ly.hang) this._hangApply(dt);
    else {
      this.group.position.set(this.pos.x, this.jumpY, this.pos.z);
      this.group.rotation.set(0, this.heading, 0);
    }
  }

  /** The basket in play for where he stands. */
  _hoopIdx() {
    return this.hoopLock !== null ? this.hoopLock : this.pos.x >= 0 ? 0 : 1;
  }

  /** In the air, or hanging on the rim. */
  get airborne() {
    return this.jumpY > 0.03 || !!(this.lay && this.lay.hang);
  }

  /** Has the ball on the floor or in his hands. */
  get hasBall() {
    return this.mode === 'dribble' || this.mode === 'hands';
  }

  /** The dribble is knocked away: the ball is loose and anyone's. */
  strip(v, w = { x: 0, y: 0, z: 0 }) {
    if (this.mode !== 'dribble') return false;
    const b = this.ballPos;
    this.sim.launch({ x: b.x, y: Math.max(b.y, BALL_R + 0.02), z: b.z }, v, w);
    this.mv = null; this._buf = null; this._wantShot = false;
    this.mode = 'free';
    this.free = { t: 0, shot: false, hoop: this._hoopIdx(), resolved: true, made: false, since: 0, floor: 0, catchable: false, passCd: 1.2, loose: true, grace: 0.34 };
    this.ball.scale.set(1, 1, 1);
    this.events.push({ type: 'strip' });
    return true;
  }

  /** A shot in the air is swatted: it is no longer a shot, just a loose ball. */
  deflect(v, w = { x: 0, y: 0, z: 0 }) {
    const f = this.free;
    if (this.mode !== 'free' || !f || f.away) return false;
    const b = this.ballPos;
    this.sim.launch({ x: b.x, y: b.y, z: b.z }, v, w);
    f.shot = false; f.resolved = true; f.made = false; f.blocked = true;
    f.loose = true; f.catchable = false; f.grace = f.t + 0.3; f.since = 0; f.floor = 0; f.passCd = 1.2;
    this.events.push({ type: 'blocked' });
    return true;
  }

  /** A pass in the air gets a hand on it: nobody's ball now. */
  tip(v, w = { x: 0, y: 0, z: 0 }) {
    const f = this.free;
    if (this.mode !== 'free' || !f || f.away || !f.pass) return false;
    const b = this.ballPos;
    this.sim.launch({ x: b.x, y: b.y, z: b.z }, v, w);
    f.pass = false; f.to = null;
    f.loose = true; f.catchable = false; f.grace = f.t + 0.3; f.since = 0; f.floor = 0; f.passCd = 1.2;
    this.events.push({ type: 'tipped' });
    return true;
  }

  /** A dunk is met at the rim before it gets there. */
  stuff(v, w = { x: 0, y: 0, z: 0 }) {
    const ly = this.lay;
    if (!ly || !ly.dunk || ly.released || this.mode !== 'hands') return false;
    const b = this.ballPos;
    this.sim.launch({ x: b.x, y: b.y, z: b.z }, v, w);
    ly.released = true; ly.relT = ly.t; ly.plan = { kind: 'stuffed', made: false };
    ly.held = false; ly.grabTried = true; ly.vAir0 = ly.vAir; ly.vAir *= 0.5;
    this.mode = 'free';
    this.free = { t: 0, shot: false, hoop: ly.hoop, resolved: true, made: false, blocked: true, since: 0, floor: 0, catchable: false, passCd: 1.2, loose: true, grace: 0.3 };
    this.ball.scale.set(1, 1, 1);
    this.events.push({ type: 'release', zone: 'red', kind: 'stuffed', dunk: true });
    this.events.push({ type: 'blocked' });
    return true;
  }

  /** Someone else has the ball: its position is theirs to write (into ballPos). */
  takeAway() {
    this.mv = null; this._buf = null; this._wantShot = false;
    this.mode = 'free';
    this.free = { t: 0, shot: false, hoop: this._hoopIdx(), resolved: true, made: false, since: 0, floor: 0, catchable: false, passCd: 1e9, away: true };
    this.ball.scale.set(1, 1, 1);
  }

  /** Back to a standing dribble at a spot on the floor, whatever was going on. off: without the ball. */
  reset(x, z, heading = Math.PI / 2, off = false) {
    this.pos.set(x, 0, z);
    this.vel.set(0, 0, 0);
    this.acc.set(0, 0, 0);
    this.heading = this.headingS.x = heading; this.headingS.v = 0;
    this.speed = 0;
    this.mv = this.hop = this.shot = this.lay = this.free = this._buf = this.thr = null;
    this._wantShot = false; this._held = false;
    this.posting = false; this.postW = 0;
    this.ready = 0;
    this.dest = null;
    this.mode = off ? 'off' : 'dribble';
    this.hand = this.handS = -1;
    this.hb.L.w = 0; this.hb.R.w = 1;
    this.catchT = 1; this.catchK.t = 1; this.quick = false;
    this.jumpY = 0; this.hopW = 0;
    this.dribble = 0.2;
    const bp = this.ballPolar;
    bp.rS.x = 0.42; bp.rS.v = 0; bp.aS.x = heading - 0.78; bp.aS.v = 0;
    this.focus.w = 0;
    if (!off) this.ball.scale.set(1, 1, 1);
    this.group.rotation.set(0, heading, 0);
    for (let i = 0; i < 30; i++) this.update(1 / 60, ZERO, false);
    this.events.length = 0;
  }

  // -------------------------------------------------------------- passing ---
  /** Throw it to a teammate: now, or as soon as the ball is back in a hand. */
  pass(to = this.mate) {
    if (!to || to === this || to.mode !== 'off' || this.mode !== 'dribble' || this.shot || this.lay || this.thr) return false;
    this._buf = { pass: to, at: this.time };
    return true;
  }

  /** Standing or strolling it is a two-hand chest pass; on the run, a push off the dribble hand. */
  _startPass(to) {
    const two = this.speed < PASS.slow;
    this.thr = {
      t: 0, to, two, hand: this.hand, wind: PASS.wind[two ? 0 : 1],
      gathered: this.dribble < this.curve.pRelease, gatherT: 0, released: false, relT: null,
      dl: { x: 0, z: 1 }, relW: { L: V(), R: V() },
    };
    this.mv = null; this._wantShot = false; this.posting = false;
    this.mode = 'hands';
    this.events.push({ type: 'passStart' });
  }

  _passClock(dt) {
    const th = this.thr;
    th.t += dt;
    if (!th.released) {
      if (!th.gathered && th.t > 0.3) { th.gathered = true; th.gatherT = th.t; }
      // which way the receiver is, seen from the passer's own chest (kept in front of him)
      const dx = th.to.pos.x - this.pos.x, dz = th.to.pos.z - this.pos.z;
      const sh = Math.sin(this.heading), ch = Math.cos(this.heading);
      let lx = dx * ch - dz * sh, lz = dx * sh + dz * ch;
      const l = Math.hypot(lx, lz) || 1;
      lx /= l; lz = Math.max(lz / l, 0.25);
      const n = Math.hypot(lx, lz);
      th.dl.x = lx / n; th.dl.z = lz / n;
      if (th.gathered && th.t - th.gatherT >= th.wind) this._passRelease();
    } else if (th.t - th.relT > PASS.follow) this.thr = null;
  }

  /** Ball centre in model space while a pass is being wound up and pushed out. */
  _passBallLocal(t, out) {
    const th = this.thr, u = t - th.gatherT, d = th.dl;
    const push = Math.pow(saturate((u - th.wind * 0.42) / (th.wind * 0.58)), 1.6);
    if (th.two) out.set(0, 1.17 - this.crouch * 0.5, 0.2);              // pulled in to the chest
    else out.set(th.hand * 0.23, 1.04 - this.crouch * 0.4, 0.13);       // on the hip, behind the hand
    const r = th.two ? 0.37 : 0.44;
    out.x += d.x * r * push; out.y += 0.05 * push; out.z += d.z * r * push;
    return out;
  }

  _passRelease() {
    const th = this.thr, to = th.to, b = this.ballPos;
    const p0 = { x: b.x, y: Math.max(b.y, BALL_R + 0.05), z: b.z };
    // at his chest, a little on the passer's side of it, and out in front of where he is going
    // a short one is on a line; the further it has to go the more it is thrown, and the higher it hangs
    const time = (dd) => clamp(dd / lerp(PASS.speed, PASS.long, saturate((dd - 8) / 14)), 0.16, 2.4);
    // where he will be by then: on his way to wherever he is going, and no further than that
    const at = { x: 0, z: 0 };
    const lead = (T) => {
      at.x = to.pos.x + to.vel.x * T; at.z = to.pos.z + to.vel.z * T;
      const g = to.dest;
      if (g && to.speed * T > Math.hypot(g.x - to.pos.x, g.z - to.pos.z)) { at.x = g.x; at.z = g.z; }
    };
    let T = time(Math.hypot(to.pos.x - p0.x, to.pos.z - p0.z));
    lead(T);
    let dx = at.x - p0.x, dz = at.z - p0.z, d = Math.hypot(dx, dz) || 1;
    T = time(d);
    lead(T);
    const tx = at.x, tz = at.z;
    dx = tx - p0.x; dz = tz - p0.z; d = Math.hypot(dx, dz) || 1;
    const back = Math.min(0.28, d * 0.4);
    const tg = { x: tx - dx / d * back, y: PASS.chest, z: tz - dz / d * back };
    const k = 6 / d, w = { x: -dz * k, y: 0, z: dx * k };            // backspin
    this.sim.launch(p0, aimAt(p0, tg, T, w, { x: 0, y: 0, z: 0 }), w);
    th.released = true; th.relT = th.t;
    this.mode = 'free';
    // nobody else's until it has had time to get there; after that it is a loose ball
    this.free = { t: 0, shot: false, hoop: this._hoopIdx(), resolved: true, made: false, since: 0, floor: 0, catchable: false, passCd: T + 1.2, loose: true, grace: T + 0.3, pass: true, to, T, at };
    this.ball.scale.set(1, 1, 1);
    this.events.push({ type: 'throw', strength: saturate(d / 9) });
  }

  /** A teammate has it now. */
  _giveUp() {
    this.free = null; this._buf = null; this._wantShot = false;
    this.mode = 'off';
  }

  /** Without the ball: watch it, and take it if it comes his way. */
  _offBall(dt) {
    const m = this.mate;
    if (!m || m.mode === 'off') return;
    this.ballPrev.copy(this.ballPos);
    this.ballPos.copy(m.ballPos);
    this.ballVel.copy(m.ballVel);
    const f = m.mode === 'free' ? m.free : null;
    if (!f || f.away) return;
    const dx = this.ballPos.x - this.pos.x, dz = this.ballPos.z - this.pos.z, d2 = dx * dx + dz * dz, y = this.ballPos.y;
    const mine = f.pass && f.to === this && !f.catchable;
    if (mine ? f.t > 0.04 && d2 < PASS.reach * PASS.reach && y > 0.25 && y < 2.3
      : f.catchable && d2 < 0.74 * 0.74 && y < 1.95 && !this.airborne) {
      // the camera's eye comes across with the ball
      const fo = this.focus, mf = m.focus;
      fo.x = mf.x; fo.z = mf.z; fo.w = mf.w; fo.spread = mf.spread;
      m._giveUp();
      this._catch(mine);
    }
  }

  // --------------------------------------------------------- dribble moves ---
  /** type: 'cross' | 'legs' | 'back'. Runs now, or as soon as the current move lets go. */
  move(type) {
    if (this.mode !== 'dribble' || this.shot || this.lay || !MOVE[type]) return;
    this._buf = { move: type, at: this.time };
  }

  /** kind: 'side' (side: +1 the player's left, -1 right) | 'back'. */
  hopMove(kind, side = 1) {
    if (this.mode !== 'dribble' || this.shot || this.lay || this.posting) return;
    this._buf = { hop: kind, side, at: this.time };
  }

  /**
   * A right-stick flick. lx / lz: the flick in the player's own frame (left+, forward+).
   * mod (LT): footwork. Otherwise the ball follows the stick: across the body is a
   * crossover, back and across goes between the legs, straight back wraps behind the back.
   */
  stick(lx, lz, mod) {
    if (mod) {
      if (lz < -0.64) this.hopMove('back');
      else if (Math.abs(lx) > 0.64) this.hopMove('side', Math.sign(lx));
      return;
    }
    const hand = this.mv && this.mv.phase !== 'done' ? -this.mv.from : this.hand;
    const phi = Math.atan2(-hand * lx, lz) / DEG;        // 0 ahead, 90 toward the off hand, 180 behind
    if (phi >= 20 && phi <= 112) this.move('cross');
    else if (phi > 112 && phi <= 152) this.move('legs');
    else if (phi > 152 || phi < -118) this.move('back');
  }

  _local(world, out) {
    const dx = world.x - this.pos.x, dz = world.z - this.pos.z;
    const sh = Math.sin(this.heading), ch = Math.cos(this.heading);
    return out.set(dx * ch - dz * sh, world.y, dx * sh + dz * ch);
  }

  _startMove(type) {
    const def = MOVE[type], h = this.hand, cv = this.curve, sm = this.sample;
    const rb = this.runBlend || 0, sb = this.sprintBlend || 0;
    const zf = def.fwd[0] * rb + def.fwd[1] * sb;
    // any real movement uses the on-the-move shape; between the legs at a walk is done by planting instead
    const moving = type !== 'legs' || this.speed > 2.2;
    const mb = type === 'legs' ? (moving ? 1 : 0) : smoothstep(0.5, 1.5, this.speed);
    const pt = (a, b, out) => out.set(lerp(a[0], b ? b[0] : a[0], mb) * h, lerp(a[1], b ? b[1] : a[1], mb), lerp(a[2], b ? b[2] : a[2], mb) + zf);
    const m = this.mv = {
      type, def, from: h, t: 0, post: 0, bounced: false, fl: null, fresh: false, dir: 0,
      phase: sm.contact > 0.5 ? 'carry' : 'wait', carry: def.carry, down: def.down,
      cap: moving ? def.cap : 0, stride: def.gait !== null && moving,
      ahead: def.ahead0 + def.ahead[0] * smoothstep(0.5, 3.4, this.speed) + def.ahead[1] * sb,
      start: V(), p0: pt(def.p0, def.p0r, V()), p1: pt(def.p1, def.p1r, V()), ctrl: def.ctrl ? pt(def.ctrl, def.ctrlr, V()) : null,
      push: V(), local: V(), vel: V(),
    };
    this._local(this.ballPos, m.start);
    m.local.copy(m.start);
    // just pushed down by the hand: that same bounce becomes the crossover
    const since = (this.dribble - cv.pRelease) * cv.Treal;
    if (type === 'cross' && m.phase === 'wait' && this.dribble < cv.pBounce && since < cv.td * 0.6 && sm.vy < 0) {
      const vd = -sm.vy;
      m.p0.copy(m.start);
      m.down = (-vd + Math.sqrt(vd * vd + 2 * 9.81 * (m.p0.y - BALL_R))) / 9.81;
      m.carry = 0;
      m.phase = 'flight';
    }
    m.fl = solveBounce(m.p0.y, m.p1.y, m.down);
    // where it meets the floor, and so which way the hand drives it
    m.push.copy(m.p0).lerp(m.p1, m.down / m.fl.T);
    m.push.y = BALL_R;
    m.push.z += m.ahead;
    m.push.sub(m.p0).normalize();
    this.events.push({ type: 'move', move: type });
  }

  /** Ball position (player frame) through a move: carried to the release, then one real bounce. */
  _moveBall(dt) {
    const m = this.mv;
    m.t += dt;
    if (m.phase === 'carry' && m.t >= m.carry) { m.phase = 'flight'; m.t -= m.carry; }
    const prev = _p3.copy(m.local);
    let squash = 0;
    if (m.phase === 'carry') {
      const s = m.t / m.carry, e = s * s * (1.6 - 0.6 * s);        // leaves the hand already moving
      if (m.ctrl) {
        const a = (1 - e) * (1 - e), b = 2 * e * (1 - e), c = e * e;
        m.local.set(a * m.start.x + b * m.ctrl.x + c * m.p0.x, a * m.start.y + b * m.ctrl.y + c * m.p0.y, a * m.start.z + b * m.ctrl.z + c * m.p0.z);
      } else m.local.copy(m.start).lerp(m.p0, e);
    } else {
      const fl = m.fl, u = Math.min(m.t, fl.T);
      m.local.copy(m.p0).lerp(m.p1, u / fl.T);
      m.local.y = bounceY(fl, m.p0.y, m.down, u);
      m.local.z += m.ahead * Math.sin(Math.PI * Math.pow(u / fl.T, 0.8));      // pushed out ahead, then run onto
      const db = u - m.down;
      squash = 0.14 * Math.exp(-(db * db) / (0.02 * 0.02)) * saturate(fl.vi / 7);
      if (!m.bounced && u >= m.down) {
        m.bounced = true;
        this.events.push({ type: 'bounce', strength: saturate(fl.vi / 8), pos: this.ballPos });
      }
    }
    if (dt > 0) m.vel.subVectors(m.local, prev).multiplyScalar(1 / dt);
    const l = m.local, sh = Math.sin(this.heading), ch = Math.cos(this.heading);
    this.ballPos.set(this.pos.x + l.x * ch + l.z * sh, l.y - BALL_R * squash, this.pos.z - l.x * sh + l.z * ch);
    if (m.phase === 'flight' && m.t >= m.fl.T) this._moveCatch();
    return squash;
  }

  _moveCatch() {
    const m = this.mv, l = m.p1;
    this.hand = -m.from;
    const bp = this.ballPolar;
    const r = Math.hypot(l.x, l.z);
    bp.rS.x = r; bp.aS.x = this.heading + Math.atan2(l.x, l.z);
    // the hand gives with the ball: keep part of its sideways speed
    const vx = (l.x - m.p0.x) / m.fl.T, vz = (l.z - m.p0.z) / m.fl.T;
    bp.rS.v = (vx * l.x + vz * l.z) / r * 0.5;
    bp.aS.v = (vx * l.z - vz * l.x) / (r * r) * 0.5;
    this.dribble = 0;
    this.curve.sample(0, this.sample);
    this.catchT = 0;
    this.catchDur = 0.15;
    this._catchOffset(l.y - this.sample.y, m.fl.vEnd);
    m.phase = 'done';
    this.events.push({ type: 'switch', hand: this.hand });
  }

  /** The ball eases from where it was caught onto the dribble's own height curve. */
  _catchOffset(dy, vy, tau = 0.045) {
    const k = this.catchK, lam = 1 / tau;
    k.a = dy; k.b = clamp(vy, -3, 3) + lam * dy; k.t = 0; k.tau = tau;
  }

  _startHop(kind, side) {
    const def = HOP[kind];
    const dl = kind === 'back' ? { x: 0, z: -1 } : { x: side, z: 0 };
    const sh = Math.sin(this.heading), ch = Math.cos(this.heading);
    const fl = this.footLocal;
    // side step: the foot on that side reaches; step back: the rear foot lands first
    const lead = kind === 'back' ? (fl.L.z < fl.R.z ? 'L' : 'R') : (side > 0 ? 'L' : 'R');
    const hp = this.hop = {
      kind, def, t: 0, T: def.T, D: def.D, dl, lead,
      dir: { x: dl.x * ch + dl.z * sh, z: -dl.x * sh + dl.z * ch },
      heading: this.heading, pos0: V().copy(this.pos), res: V().copy(this.vel),
      c0: this.crouch, landed: {},
      feet: {},
    };
    // momentum along the hop is kept as a head start; the rest has to be planted out
    const along = Math.max(0, hp.res.x * hp.dir.x + hp.res.z * hp.dir.z);
    hp.res.x -= hp.dir.x * along; hp.res.z -= hp.dir.z * along;
    for (const [key, sgn] of SIDES) {
      const isLead = key === lead;
      const out = kind === 'side' && isLead ? 0.03 : 0;
      hp.feet[key] = {
        x0: fl[key].x, z0: fl[key].z, y0: fl[key].y, lift: V(), up: false,
        win: (isLead ? HOP.lead : HOP.trail).slice(),
        fx: sgn * (0.17 + out), fz: sgn === -this.hand ? 0.19 : 0.07,
      };
    }
    this.hopW = 1;
    this.events.push({ type: 'hop', kind, strength: 0.9 });
  }

  _endHop() {
    const fb = this.footBlend;
    fb.t = 0;
    for (const [key] of SIDES) { fb[key].x = this.footLocal[key].x; fb[key].z = this.footLocal[key].z; }
    this.hop = null;
  }

  // ------------------------------------------------------------- shooting ---
  /** opt.hook: the hand (+1 left) for a hook shot. opt.fade: world direction to drift in. opt.turn: out of the post. */
  _startShot(opt = {}) {
    const hoop = this._hoopIdx();
    const h = HOOPS[hoop];
    const dist = Math.hypot(h.cx - this.pos.x, h.cz - this.pos.z);
    const kind = opt.hook ? 'hook' : opt.fade ? 'fade' : opt.turn ? 'turn' : 'jump';
    const win = shotWindows(dist, opt.fade ? SPEED.run : this.speed);
    if (opt.fade) win.green *= 0.92;                 // falling away is the hardest of them
    if (opt.hook) win.green *= 1.08;
    this.shot = {
      t: 0, hoop, dist, t0: 0, ideal: SHOT.ideal, auto: SHOT.auto,
      kind, hook: opt.hook || 0, fade: opt.fade || null,
      win, green0: win.green, contest: 0, from: { x: this.pos.x, z: this.pos.z },
      up: null, strokeAt: null, released: false, relT: null,
      err: 0, judge: null, plan: null,
      c0: this.crouch, gathered: this.dribble < this.curve.pRelease, gatherT: 0,
      relWrist: V(), leftRel: V(), leftHeld: false,
    };
    this.mode = 'hands';
    this.events.push({ type: 'shotStart', kind });
  }

  /**
   * A shot with the back to the basket. Turbo close to the rim: turn and dunk it. Stick toward
   * the rim, close enough: a hook. Stick away from it: a fadeaway. Otherwise turn and rise.
   */
  _startPostShot(wish, sprint) {
    const hoop = this._hoopIdx(), h = HOOPS[hoop];
    const dx = h.cx - this.pos.x, dz = h.cz - this.pos.z;
    const d0 = Math.hypot(dx, dz), rx = dx / Math.max(d0, 1e-3), rz = dz / Math.max(d0, 1e-3);
    const wm = Math.hypot(wish.x, wish.z);
    const toward = wm > 0.3 ? (wish.x * rx + wish.z * rz) / wm : 0;
    const front = h.sg * rx >= 0.26;
    if (sprint && toward > -0.3 && front && d0 >= POST.dunkMin && d0 <= POST.dunk) return this._startPostDunk(hoop);
    if (toward > 0.45 && d0 >= POST.hookMin && d0 <= POST.hook && h.sg * rx > -0.1) return this._startShot({ hook: this.hand });
    if (toward < -0.3) {
      // falls away along the stick, but always with some of it straight back from the rim
      const fx = wish.x / wm - rx * 0.6, fz = wish.z / wm - rz * 0.6, fl = Math.hypot(fx, fz);
      return this._startShot({ fade: { x: fx / fl, z: fz / fl } });
    }
    return this._startShot({ turn: true });
  }

  /** Turn to the rim off two feet and throw it down. Shares the running dunk's flight, slam and hang. */
  _startPostDunk(hoop) {
    const h = HOOPS[hoop], hand = this.hand;
    const dx = h.cx - this.pos.x, dz = h.cz - this.pos.z, d0 = Math.hypot(dx, dz), rx = dx / d0, rz = dz / d0;
    // where the body is at the slam: square to the rim, both hands going up
    const BD = { x: h.cx - rx * DUNK.rB, z: h.cz - rz * DUNK.rB };
    const bx = BD.x - this.pos.x, bz = BD.z - this.pos.z, bl = Math.hypot(bx, bz);
    const far = bl > 0.6, ux = far ? bx / bl : rx, uz = far ? bz / bl : rz;
    const Tg = POST.Tg, vz0 = DUNK.vz0, Ta = 2 * vz0 / 9.81;
    const vAir = Math.min(bl * 0.75 / DUNK.at, 3.7);
    const ly = this.lay = {
      t: 0, hoop, dist: d0, hand, foot: hand < 0 ? 'L' : 'R', dunk: true, power: true,
      Tg, ts: Tg - LAY.plant, Ta, Tl: Tg + Ta, end: Tg + Ta + DUNK.recover,
      t0: Tg - 0.30, ideal: Tg + LAY.ideal, auto: Tg + LAY.auto,
      v0: this.speed, vT: vAir, vAir, vz0, gLeft: 0.5,
      dir: { x: ux, z: uz }, airDir: { x: ux, z: uz },
      PT: { x: this.pos.x, z: this.pos.z },
      RB: { x: BD.x, z: BD.z },
      win: layWindows(0, 0), green0: 0, contest: 0, from: { x: this.pos.x, z: this.pos.z },
      up: null, strokeAt: null, released: false, relT: null, err: 0, plan: null,
      judge: { zone: 'green', p: 1, sev: 0 },
      c0: this.crouch, gathered: this.dribble < this.curve.pRelease, gatherT: 0,
      planted: false, airborne: false, landed: false, pos0: V(), feet: null,
      relWrist: V(),
      tD: Tg + DUNK.at, grabT: Tg + DUNK.at + DUNK.grab, held: true, grabTried: false, hang: null,
    };
    this._dunkGrips(ly, h, rx, rz, true);
    this.mode = 'hands';
    this.events.push({ type: 'shotStart', layup: false, dunk: true, kind: 'postdunk' });
    return ly;
  }

  _shotClock(dt, held) {
    const sh = this.shot;
    sh.t += dt;
    if (sh.up === null) this._guarded(sh);
    if (sh.up === null && (!held || sh.t >= SHOT.auto)) {
      sh.up = Math.min(sh.t, SHOT.auto);
      sh.err = sh.up - SHOT.ideal;
      sh.judge = this._judge(sh, sh.dist);
      sh.strokeAt = Math.max(sh.up, SHOT.minUp);
      this.events.push({ type: 'shotJudge', zone: sh.judge.zone, err: sh.err });
    }
    if (sh.strokeAt !== null && !sh.released && sh.t >= sh.strokeAt + SHOT.stroke) this._release();
    if (sh.t >= SHOT.end) this.shot = null;
  }

  /** A hand in the shooter's face narrows the green window while the shot is still in his hands. */
  _guarded(sh) {
    sh.contest += (this.contest - sh.contest) * 0.35;
    sh.win.green = sh.green0 * (1 - (sh === this.lay ? 0.62 : 0.58) * sh.contest);    // a body at the rim bothers a layup most
  }

  /** Green still always goes in; a guarded yellow goes in less often. */
  _judge(sh, dist) {
    const j = judgeRelease(sh.err, sh.win, dist);
    if (j.zone === 'yellow') j.p *= 1 - (sh === this.lay ? 0.68 : 0.62) * sh.contest;
    j.contest = sh.contest;
    return j;
  }

  _release() {
    const sh = this.shot;
    const p0 = { x: this.ballPos.x, y: this.ballPos.y, z: this.ballPos.z };
    const plan = planShot(p0, sh.hoop, sh.judge, sh.err);
    this.sim.launch(p0, plan.v, plan.w);
    sh.released = true;
    sh.relT = sh.t;
    sh.plan = plan;
    this.mode = 'free';
    this.free = { t: 0, shot: true, hoop: sh.hoop, resolved: false, made: false, since: 0, floor: 0, catchable: false, passCd: 0 };
    this.ball.scale.set(1, 1, 1);
    this.events.push({ type: 'release', zone: sh.judge.zone, kind: plan.kind });
  }

  /** How far the hips sit below standing height through the shot. */
  _crouchAt(t) {
    const sh = this.shot, T = SHOT;
    const dipT = 0.27, dip = 0.26, absorb = 0.12;
    if (t < dipT) return lerp(sh.c0, dip, smoothstep(0, dipT, t));
    if (t < T.takeoff) {
      const d = T.takeoff - dipT;
      return hermite(dip, 0, 0, -T.v0 * d, (t - dipT) / d);     // leave the floor at jump speed
    }
    if (t < T.land) return 0.035 * smoothstep(T.takeoff, T.takeoff + 0.15, t) * (1 - smoothstep(T.land - 0.12, T.land, t));
    if (t < T.land + absorb) return hermite(0, T.v0 * absorb, 0.2, 0, (t - T.land) / absorb);
    return lerp(0.2, 0.118, smoothstep(T.land + absorb, T.end, t));
  }

  /** Ball centre in model space while it is in the shooter's hands. */
  _shotBallLocal(t, out) {
    const sh = this.shot;
    if (sh.hook) {
      // hook: from the hip out wide on the far side from the rim, swept up over the head
      const h = sh.hook, S = h > 0 ? this.shL : this.shR;
      const pre = (tt, o) => {
        const c = this._crouchAt(tt);
        const a = smoothstep(0.2, SHOT.takeoff + 0.02, tt), b = smoothstep(SHOT.takeoff - 0.06, SHOT.ideal - 0.02, tt);
        o.set(h * 0.2, 1.1 - c * 0.8, 0.2);
        o.lerp(_p1.set(h * 0.5, 1.22 - c * 0.5, 0.1), a);
        o.lerp(_p1.set(S.x + h * 0.3, S.y + 0.58, 0.04), b);
        return o;
      };
      if (sh.strokeAt === null || t < sh.strokeAt) return pre(t, out);
      const s = saturate((t - sh.strokeAt) / SHOT.stroke);
      pre(sh.strokeAt, out);
      return out.lerp(_p2.set(S.x - h * 0.06, S.y + 0.74, 0.05), Math.pow(s, 1.5));
    }
    const pre = (tt, o) => {
      const c = this._crouchAt(tt);
      const lift = smoothstep(SHOT.gather - 0.05, SHOT.set, tt);
      o.set(lerp(-0.09, -0.125, lift), lerp(1.19 - c * 0.85, 1.955 - c * 0.9, lift), lerp(0.27, 0.215, lift) + 0.05 * Math.sin(Math.PI * lift));
      o.y += 0.03 * smoothstep(SHOT.set, SHOT.auto + 0.05, tt);
      return o;
    };
    if (sh.strokeAt === null || t < sh.strokeAt) return pre(t, out);
    // the stroke: straight up and out from wherever the ball was to full extension
    const s = saturate((t - sh.strokeAt) / SHOT.stroke);
    pre(sh.strokeAt, out);
    const E = 63 * DEG;
    _p1.set(0.05, Math.sin(E), Math.cos(E)).normalize().multiplyScalar(this.armLen * 0.985).add(this.shR);
    const psi = 68 * DEG;
    _p1.y += Math.sin(psi) * 0.15 + Math.sin(psi - Math.PI / 2) * (BALL_R + 0.03);
    _p1.z += Math.cos(psi) * 0.15 + Math.cos(psi - Math.PI / 2) * (BALL_R + 0.03);
    return out.lerp(_p1, Math.pow(s, 1.5));
  }

  // --------------------------------------------------------------- layup ---
  /**
   * A one-foot layup, if the player is attacking the rim: on the move, heading at the
   * basket with the stick pushed that way, and close enough for the steps to fit.
   * With the turbo down and room to take off it is a dunk; `flashy` asks for the cock-back.
   * Returns false when it should be a jump shot instead.
   */
  _startLayup(wish, sprint = false, flashy = false) {
    const hoop = this._hoopIdx(), h = HOOPS[hoop];
    const dx = h.cx - this.pos.x, dz = h.cz - this.pos.z;
    const d0 = Math.hypot(dx, dz), v0 = this.speed;
    if (v0 < 2.4 || d0 < 0.3) return false;
    // where he is around the rim: straight on, on a wing, or along the baseline
    const out = h.sg * dx, across = -h.sg * dz;          // in front of the rim (+ toward mid-court), to its right as he faces it
    if (out < -0.2 && Math.abs(across) < 1.15) return false;                      // behind the backboard
    // from the baseline the finish is still on the open side of the rim: he runs to that spot
    const phi = clamp(Math.atan2(across, out), -DUNK.wide * DEG, DUNK.wide * DEG);
    const rx = h.sg * Math.cos(phi), rz = -h.sg * Math.sin(phi);                  // from where he finishes, toward the rim
    const lx0 = h.cx - rx * LAY_RB - this.pos.x, lz0 = h.cz - rz * LAY_RB - this.pos.z, ll = Math.hypot(lx0, lz0);
    const dL = ll + LAY_RB;
    if (dL < 1.7 || dL > 6.6) return false;
    const gx = lx0 / ll, gz = lz0 / ll;                                           // the way he has to go
    if ((this.vel.x * gx + this.vel.z * gz) / v0 < 0.57) return false;            // not going at it
    const wm = Math.hypot(wish.x, wish.z);
    if (wm < 0.3 || (wish.x * gx + wish.z * gz) / wm < 0.42) return false;        // stick isn't asking for it
    // a defender standing in the lane closes it: no laying it up through his chest
    // (right at the rim there is no run-up left to block: go up into him and take the contest)
    for (const b of dL > 2.5 ? this.blockers : []) {
      const bx = b.pos.x - this.pos.x, bz = b.pos.z - this.pos.z;
      const al = bx * gx + bz * gz, lat = Math.abs(bx * gz - bz * gx);
      if (al > 0.2 && al < Math.min(dL - 0.4, 3.2) && lat < 0.58) return false;
    }
    // outside hand on either side of the rim; down the middle it stays in the hand that has it
    const side = Math.sin(phi);                    // + : the player is to the right of the rim as they face it
    const strong = Math.abs(side) > 0.24;
    const hand0 = strong ? (side > 0 ? -1 : 1) : this.hand;
    // takeoff foot is the one opposite the shooting hand; the strides are stretched or chopped to land it
    const c = this.cadence || 1.4;
    const gapOf = (hd) => frac((hd < 0 ? 0 : 0.5) - this.gait);
    const tries = strong ? [[hand0, false], [hand0, true], [-hand0, false], [-hand0, true]]
      : [[hand0, false], [-hand0, false], [hand0, true], [-hand0, true]];
    // flying in with the turbo down is a dunk, if there is room to take off; otherwise lay it up
    // straight down the lane it goes up in both hands, chest square to the rim; from an angle, one.
    // The cock-back goes up the same way, off two feet with both hands or off one foot with one.
    const straight = Math.abs(side) < DUNK.two;
    const canDunk = sprint && v0 >= 5.4;
    const kinds = !canDunk ? ['layup'] : !flashy ? ['dunk', 'layup'] : straight ? ['cock2', 'cock1', 'dunk', 'layup'] : ['cock1', 'cock2', 'dunk', 'layup'];
    let ap = null, hand = hand0, style = 'layup', d = dL, ux = gx, uz = gz, two = false;
    const BD = { x: 0, z: 0 };
    for (const kind of kinds) {
      two = kind === 'cock2' || (kind === 'dunk' && straight);
      const rB = kind === 'layup' ? LAY_RB : DUNK.rB, off = kind === 'layup' || two ? 0 : 0.19;
      for (const [hd, loose] of tries) {
        // the dunking shoulder, not the chest, runs under the rim
        BD.x = h.cx - rx * rB - rz * hd * off; BD.z = h.cz - rz * rB + rx * hd * off;
        const bx = BD.x - this.pos.x, bz = BD.z - this.pos.z, bl = Math.hypot(bx, bz);
        ux = bx / bl; uz = bz / bl; d = bl + rB;
        ap = layupApproach(d, v0, gapOf(hd), c, loose, kind === 'layup' ? 'layup' : kind === 'cock2' ? 'power' : 'dunk');
        if (ap) { hand = hd; style = kind; break; }
      }
      if (ap) break;
    }
    const dunk = style !== 'layup';
    if (!ap || (!dunk && dL > 5.9)) return false;
    const air = ap.vAir * ap.tRel;
    const sideDeg = Math.abs(phi) / DEG;
    // coming along the baseline he is not running at the rim: the shoulders open to it in the air
    const skew = angleDelta(Math.atan2(ux, uz), Math.atan2(rx, rz));
    const ly = this.lay = {
      t: 0, hoop, dist: d0, hand, foot: hand < 0 ? 'L' : 'R', dunk, style,
      cock: style === 'cock1' || style === 'cock2', both: style === 'cock2',
      Tg: ap.Tg, ts: ap.Tg - LAY.plant, Ta: ap.Ta, Tl: ap.Tg + ap.Ta, end: ap.Tg + ap.Ta + (dunk ? DUNK.recover : LAY.recover),
      t0: ap.Tg - 0.30, ideal: ap.Tg + LAY.ideal, auto: ap.Tg + LAY.auto,
      v0, vT: ap.vT, vAir: ap.vAir, vz0: ap.vz0, gLeft: ap.gap,
      dir: { x: ux, z: uz }, airDir: { x: ux, z: uz },
      turn: Math.abs(skew) > 0.2 ? clamp(skew, -0.85, 0.85) : 0,
      PT: { x: BD.x - ux * air, z: BD.z - uz * air },
      RB: { x: BD.x, z: BD.z },
      win: layWindows(v0, sideDeg), green0: 0, contest: 0, from: { x: this.pos.x, z: this.pos.z },
      up: null, strokeAt: null, released: false, relT: null, err: 0, judge: null, plan: null,
      c0: this.crouch, gathered: this.dribble < this.curve.pRelease, gatherT: 0,
      planted: false, airborne: false, landed: false, pos0: V(), feet: null,
      relWrist: V(),
    };
    if (dunk) {
      ly.tD = ap.Tg + DUNK.at; ly.grabT = ly.tD + DUNK.grab;
      ly.held = true; ly.grabTried = false; ly.hang = null;
      ly.judge = { zone: 'green', p: 1, sev: 0 };
      this._dunkGrips(ly, h, rx, rz, two);
    }
    ly.green0 = ly.win.green;
    this.mode = 'hands';
    this.events.push({ type: 'shotStart', layup: !dunk, dunk, style });
    return true;
  }

  /** Where a dunk ends: the ball down through the middle, the hand (or both) on the near side of the iron. */
  _dunkGrips(ly, h, rx, rz, two) {
    const R = RING_R + 0.045;
    ly.rim = { x: rx, z: rz };
    ly.S = V().set(h.cx - rx * 0.03, RIM_Y + 0.15, h.cz - rz * 0.03);
    ly.G = V().set(h.cx - rx * R, RIM_Y + 0.035, h.cz - rz * R);
    ly.two = two;
    if (!two) return;
    // a hand either side of the near point, shoulder width apart; the body hangs from the middle of them
    const c = Math.cos(0.63), sn = Math.sin(0.63);
    ly.G2 = {
      L: V().set(h.cx - rx * R * c + rz * R * sn, RIM_Y + 0.035, h.cz - rz * R * c - rx * R * sn),
      R: V().set(h.cx - rx * R * c - rz * R * sn, RIM_Y + 0.035, h.cz - rz * R * c + rx * R * sn),
    };
    ly.G.set(h.cx - rx * R * c, RIM_Y + 0.035, h.cz - rz * R * c);
    ly.relW = { L: V(), R: V() };
  }

  _layClock(dt, held) {
    const ly = this.lay;
    ly.t += dt;
    if (ly.dunk) {
      ly.held = ly.held && held;                 // let go of the button and you let go of the rim
      if (!ly.released && ly.t >= ly.tD) this._dunkSlam();
      if (ly.released && !ly.grabTried && ly.t >= ly.grabT) {
        ly.grabTried = true;
        if (ly.held) this._grabRim();
      }
      if (ly.hang) this._hangDyn(dt);
      if (ly.t >= ly.end) this.lay = null;
      return;
    }
    if (ly.up === null) this._guarded(ly);
    if (ly.up === null && (!held || ly.t >= ly.auto)) {
      ly.up = Math.min(ly.t, ly.auto);
      ly.err = ly.up - ly.ideal;
      ly.judge = this._judge(ly, 0);
      ly.strokeAt = Math.max(ly.up, ly.Tg + LAY.minUp);
      this.events.push({ type: 'shotJudge', zone: ly.judge.zone, err: ly.err });
    }
    if (ly.strokeAt !== null && !ly.released && ly.t >= ly.strokeAt + LAY.stroke) this._layRelease();
    if (ly.t >= ly.end) this.lay = null;
  }

  _layRelease() {
    const ly = this.lay;
    const p0 = { x: this.ballPos.x, y: this.ballPos.y, z: this.ballPos.z };
    const plan = planLayup(p0, ly.hoop, ly.judge, ly.err);
    this.sim.launch(p0, plan.v, plan.w);
    ly.released = true;
    ly.relT = ly.t;
    ly.plan = plan;
    this.mode = 'free';
    this.free = { t: 0, shot: true, hoop: ly.hoop, resolved: false, made: false, since: 0, floor: 0, catchable: false, passCd: 0 };
    this.ball.scale.set(1, 1, 1);
    this.events.push({ type: 'release', zone: ly.judge.zone, kind: plan.kind, layup: true });
  }

  /** Hips below standing height through the layup: sink onto the plant foot, drive up, absorb the landing. */
  _layCrouch(t) {
    const ly = this.lay, dip = ly.both ? 0.3 : ly.dunk ? 0.24 : 0.2, dipT = ly.ts + 0.07, absorb = 0.13;
    if (t < ly.ts) return lerp(ly.c0, 0.15, smoothstep(0, Math.max(ly.ts, 0.05), t));
    if (t < dipT) return lerp(0.15, dip, smoothstep(ly.ts, dipT, t));
    if (t < ly.Tg) {
      const d = ly.Tg - dipT;
      return hermite(dip, 0, 0, -ly.vz0 * d, (t - dipT) / d);
    }
    if (t < ly.Tl) return 0.03 * smoothstep(ly.Tg, ly.Tg + 0.15, t) * (1 - smoothstep(ly.Tl - 0.12, ly.Tl, t));
    if (t < ly.Tl + absorb) return hermite(0, ly.vz0 * absorb, 0.21, 0, (t - ly.Tl) / absorb);
    return lerp(0.21, 0.125, smoothstep(ly.Tl + absorb, ly.end, t));
  }

  /** Ball centre in model space: tucked on the hip, swept up past the shoulder, laid up off the fingers. */
  _layBallLocal(t, out) {
    const ly = this.lay, h = ly.hand;
    const sh = h > 0 ? this.shL : this.shR;
    if (ly.dunk) {
      // tucked, swung up and cocked behind the head, then thrown down through the rim
      const a = smoothstep(ly.ts - 0.03, ly.Tg + 0.03, t), b = smoothstep(ly.Tg - 0.04, ly.Tg + 0.26, t);
      out.set(h * 0.2, 1.06 - (this.crouch - 0.12) * 0.7, 0.21);
      if (ly.cock) {
        // the cock-back: up over the top, then wound all the way back behind the head
        const b1 = smoothstep(ly.Tg - 0.05, ly.Tg + 0.17, t), b2 = smoothstep(ly.Tg + 0.11, ly.Tg + 0.31, t);
        if (ly.two) {
          out.lerp(_p1.set(h * 0.06, 1.34, 0.3), a);
          out.lerp(_p1.set(0, sh.y + 0.55, 0.12), b1);
          out.lerp(_p1.set(0, sh.y + 0.43, sh.z - 0.31), b2);
        } else {
          out.lerp(_p1.set(h * 0.22, 1.36, 0.29), a);
          out.lerp(_p1.set(sh.x + h * 0.03, sh.y + 0.6, sh.z - 0.06), b1);
          out.lerp(_p1.set(sh.x + h * 0.07, sh.y + 0.4, sh.z - 0.37), b2);
        }
        const k = smoothstep(ly.tD - 0.13, ly.tD, t);
        this._local(ly.S, _p2); _p2.y -= this.jumpY;
        return out.lerp(_p2, k * k);
      }
      if (ly.two) {
        // both hands: up the middle of the chest to over the forehead
        out.lerp(_p1.set(h * 0.06, 1.34, 0.3), a);
        out.lerp(_p1.set(0, sh.y + 0.53, 0.13), b);
      } else {
        out.lerp(_p1.set(h * 0.22, 1.36, 0.29), a);
        out.lerp(_p1.set(sh.x + h * 0.02, sh.y + 0.6, sh.z - 0.1), b);
      }
      const k = smoothstep(ly.tD - 0.15, ly.tD, t);
      this._local(ly.S, _p2); _p2.y -= this.jumpY;
      return out.lerp(_p2, k * k);
    }
    const pre = (tt, o) => {
      const a = smoothstep(ly.ts - 0.03, ly.Tg + 0.03, tt), b = smoothstep(ly.Tg - 0.05, ly.Tg + 0.20, tt);
      o.set(h * 0.2, 1.06 - (this.crouch - 0.12) * 0.7, 0.21);
      o.lerp(_p1.set(h * 0.22, 1.36, 0.29), a);
      o.lerp(_p1.set(sh.x - h * 0.02, sh.y + 0.69, sh.z + 0.2), b);
      return o;
    };
    if (ly.strokeAt === null || t < ly.strokeAt) return pre(t, out);
    const s = saturate((t - ly.strokeAt) / LAY.stroke);
    pre(ly.strokeAt, out);
    _p2.set(sh.x - h * 0.03, sh.y + 0.76, sh.z + 0.27);
    return out.lerp(_p2, Math.pow(s, 1.5));
  }

  // ---------------------------------------------------------------- dunk ---
  _dunkSlam() {
    const ly = this.lay;
    const p0 = { x: this.ballPos.x, y: this.ballPos.y, z: this.ballPos.z };
    const v = { x: ly.rim.x * 1.0, y: -7.5, z: ly.rim.z * 1.0 };
    const w = { x: -ly.rim.z * 6, y: 0, z: ly.rim.x * 6 };
    const hp = HOOPS[ly.hoop];
    // knocked off his line on the way up: he never gets it over the rim
    // or a defender is up there with him and it doesn't go
    const met = Math.random() < (ly.two ? 0.3 : 0.45) * this.contest * this.contest;     // two hands are harder to take it from
    const off = met || Math.hypot(p0.x - hp.cx, p0.z - hp.cz) > 0.4 || p0.y < RIM_Y + 0.02;
    if (off) {
      v.x = ly.rim.x * 2.6; v.z = ly.rim.z * 2.6; v.y = 1.2;
      if (met) { p0.y = Math.min(p0.y, RIM_Y + 0.02); v.y = 2.2; }
      ly.held = false; ly.grabTried = true;
    } else if (!predictShot(p0, v, w).made) {
      // not quite over the middle: put it there
      p0.x = hp.cx; p0.z = hp.cz; p0.y = Math.max(p0.y, RIM_Y + 0.14);
      v.x = 0; v.z = 0;
    }
    this.sim.launch(p0, v, w);
    ly.released = true;
    ly.relT = ly.t;
    ly.plan = { kind: 'dunk', made: !off };
    ly.vAir0 = ly.vAir;
    ly.vAir *= 0.45;                              // the rim takes most of the run out of him
    this.mode = 'free';
    this.free = { t: 0, shot: true, hoop: ly.hoop, resolved: false, made: false, since: 0, floor: 0, catchable: false, passCd: 0 };
    this.ball.scale.set(1, 1, 1);
    this.events.push({ type: 'release', zone: off ? 'red' : 'green', kind: 'dunk', dunk: true });
    if (!off) this.events.push({ type: 'dunk', strength: 1, two: !!ly.two, cock: !!ly.cock });
  }

  /** Still holding the button with a hand on the iron: the body becomes a weight on the end of that arm. */
  _grabRim() {
    const ly = this.lay;
    // a cock-back is thrown down with the whole body: it carries him through under the rim and back
    const big = !!ly.cock, kb = big ? 1.5 : 1;
    const leg = (w, z, v) => ({ a: 0, v: v * kb, b: 0.25, bv: 0, w, z });
    ly.hang = {
      phase: 'hang', t: 0, dropT: 0,
      s: 0, sv: big ? clamp(0.5 * ly.vAir0 + 1.5, 2.5, 3.1) : clamp(0.42 * ly.vAir0, 1.2, 1.9), sa: 0,      // fore-aft swing (rad, + = feet forward)
      damp: big ? 0.5 : 0.85,
      r: 0, rv: ly.two ? 0 : -ly.hand * 0.5 * kb,             // side to side
      psi: 0, pv: ly.two ? 0 : ly.hand * 1.5 * kb,            // twist under the one arm; two hands hold him square
      legs: ly.hand < 0 ? { L: leg(5.2, 0.15, 3.6), R: leg(6.3, 0.19, 2.3) } : { L: leg(6.3, 0.19, 2.3), R: leg(5.2, 0.15, 3.6) },
      arm: { a: 0, v: 2.0 },
      hm0: null, hm2: { L: null, R: null }, q: Q(), q0: Q(), C: V(), Cv: V(), has: false, y: 0,
    };
    ly.Tl = 1e6; ly.end = 1e6 + 1;
    this.vel.set(0, 0, 0);
    this.events.push({ type: 'grab', strength: ly.two ? 1 : 0.8 });
  }

  _hangDyn(dt) {
    const ly = this.lay, hg = ly.hang;
    hg.t += dt;
    const g = 9.81, L = 1.15;
    if (hg.phase === 'hang') {
      const sa = -(g / L) * Math.sin(hg.s) - hg.damp * hg.sv;
      hg.sv += sa * dt; hg.s += hg.sv * dt; hg.sa = sa;
      hg.rv += (-(g / L) * Math.sin(hg.r) - 1.2 * hg.rv) * dt; hg.r += hg.rv * dt;
      hg.pv += (-2.6 * hg.psi - 1.1 * hg.pv) * dt; hg.psi += hg.pv * dt;
      if (!ly.held && hg.t > 0.22) { hg.phase = 'drop'; hg.dropT = 0; hg.q0.copy(hg.q); }
    } else if (hg.phase === 'drop') {
      hg.dropT += dt;
      hg.sa = 0;
    }
    // everything below the arm trails the swing and then catches up
    for (const [key] of SIDES) {
      const l = hg.legs[key];
      l.v += (-l.w * l.w * l.a - 2 * l.z * l.w * l.v - 1.7 * hg.sa) * dt; l.a += l.v * dt;
      const bw = l.w * 1.5;
      l.bv += (-bw * bw * (l.b - 0.2 + (l.v < 0 ? 0.2 * l.v : -0.04 * l.v)) - 2 * 0.3 * bw * l.bv) * dt; l.b = clamp(l.b + l.bv * dt, 0.03, 1.3);
    }
    const am = hg.arm;
    am.v += (-64 * am.a - 4.5 * am.v - 1.4 * hg.sa) * dt; am.a += am.v * dt;
  }

  /** Place the whole body from the hand on the rim (hanging) or from its falling centre of mass (letting go). */
  _hangApply(dt) {
    const ly = this.lay, hg = ly.hang, grp = this.group;
    const hm = ly.two ? _p1.addVectors(this.rig.get('hand_L').pos, this.rig.get('hand_R').pos).multiplyScalar(0.5)
      : this.rig.get(ly.hand > 0 ? 'hand_L' : 'hand_R').pos;
    const yawQ = qy(this.heading, _q1);
    if (hg.phase === 'hang') {
      hg.q.copy(qy(this.heading + hg.psi, _q2)).multiply(qx(-hg.s, _q3)).multiply(qz(hg.r, _q4));
      grp.quaternion.copy(hg.q);
      grp.position.copy(ly.G).sub(_a.copy(hm).applyQuaternion(hg.q));
      _b.copy(COM).applyQuaternion(hg.q).add(grp.position);
      if (hg.has && dt > 0) hg.Cv.lerp(_c.subVectors(_b, hg.C).multiplyScalar(1 / dt), damp(30, dt));
      hg.C.copy(_b); hg.has = true;
    } else {
      // free fall, straightening up before the floor arrives
      hg.Cv.y -= 9.81 * dt;
      hg.C.addScaledVector(hg.Cv, dt);
      hg.q.copy(hg.q0).slerp(yawQ, smoothstep(0, 0.3, hg.dropT));
      grp.quaternion.copy(hg.q);
      grp.position.copy(hg.C).sub(_a.copy(COM).applyQuaternion(hg.q));
      if (grp.position.y <= 0 && hg.dropT > 0.08) {
        grp.position.y = 0;
        grp.quaternion.copy(yawQ);
        this.pos.x = grp.position.x; this.pos.z = grp.position.z;
        this.vel.set(hg.Cv.x * 0.5, 0, hg.Cv.z * 0.5);
        this.jumpY = 0;
        ly.vz0 = Math.min(-hg.Cv.y, 4.6);
        ly.Tl = ly.t; ly.end = ly.t + DUNK.recover;
        ly.hang = null;
        return;
      }
    }
    // the logical position follows the hips
    _a.set(0, 1, 0).applyQuaternion(hg.q).add(grp.position);
    this.pos.x = _a.x; this.pos.z = _a.z;
    this.jumpY = hg.y = grp.position.y;
  }

  // -------------------------------------------------------- loose ball ---
  _onBallHit(type, speed, hoop) {
    const f = this.free;
    if (type === 'score') {
      if (f && f.shot && !f.resolved) { f.made = true; }
      this.events.push({ type: 'score', hoop, clean: !f || !f.touched });
      return;
    }
    if (f) {
      if (type === 'floor') f.floor++;
      else f.touched = true;
    }
    const key = type in this._hitCd ? type : 'pad';
    if (this.time - this._hitCd[key] < 0.04) return;
    this._hitCd[key] = this.time;
    this.events.push({ type: type === 'floor' ? 'bounce' : type, strength: saturate(speed / (type === 'floor' ? 7 : 6)), pos: this.ballPos });
  }

  _freeBall(dt) {
    const f = this.free, sim = this.sim, s = sim.s;
    f.t += dt;
    if (f.away) {
      // in someone else's hands: they move it
      if (dt > 0) this.ballVel.subVectors(this.ballPos, this.ballPrev).multiplyScalar(1 / dt);
      this.ballPrev.copy(this.ballPos);
      this.ball.position.copy(this.ballPos);
      return;
    }
    if (f.loose && !f.catchable && f.t > f.grace) f.catchable = true;
    f.passCd -= dt;
    sim.update(dt, this._simCb);
    this.ballPrev.copy(this.ballPos);
    this.ballPos.set(sim.pos.x, sim.pos.y, sim.pos.z);
    this.ballVel.set(s.vx, s.vy, s.vz);
    const ball = this.ball;
    ball.position.copy(this.ballPos);
    const wm = Math.hypot(s.wx, s.wy, s.wz);
    if (wm > 0.01) ball.rotateOnWorldAxis(_a.set(s.wx / wm, s.wy / wm, s.wz / wm), wm * dt);

    if (f.shot && !f.resolved) {
      const done = s.scored || f.floor > 0 || (f.t > 0.35 && !s.pend && s.y < 2.3 && s.vy < 0);
      if (done) {
        f.resolved = true;
        f.catchable = true;
        f.made = !!s.scored;
        this.events.push({ type: 'result', made: f.made });
      }
    }
    if (f.resolved || !f.shot) f.since += dt;

    // someone feeds the ball back: after a couple of bounces, or right away if it leaves the floor
    const out = Math.abs(s.x) > 17.4 || s.z > 9.9 || s.z < -8.9;
    if (this.feed && f.catchable && f.passCd <= 0 && (f.floor >= 2 || f.since > 2.6 || out)) this._passBack();

    // gather it in when it is within reach
    const sh = this.shot, ly = this.lay;
    if (f.catchable && !(sh && sh.t < SHOT.land + 0.12) && !(ly && ly.t < ly.Tl + 0.12)) {
      const dx = this.ballPos.x - this.pos.x, dz = this.ballPos.z - this.pos.z;
      if (dx * dx + dz * dz < 0.74 * 0.74 && this.ballPos.y < 1.95) this._catch();
    }
  }

  _passBack() {
    const f = this.free, s = this.sim.s;
    const p = { x: clamp(s.x, -19.2, 19.2), y: Math.max(s.y, BALL_R + 0.02), z: clamp(s.z, -8.7, 10.2) };
    if (p.x !== s.x || p.z !== s.z) p.y = 1.0;
    const tx = this.pos.x + this.vel.x * 0.5, tz = this.pos.z + this.vel.z * 0.5;
    const dx = tx - p.x, dz = tz - p.z;
    const d = Math.hypot(dx, dz);
    const T = clamp(d / 8.5, 0.42, 1.25);
    const v = { x: dx / T * 1.05, y: (1.12 - p.y) / T + 4.905 * T, z: dz / T * 1.05 };
    const k = d > 0.01 ? 5 / d : 0;
    this.sim.launch(p, v, { x: -dz * k, y: 0, z: dx * k });
    f.shot = false;
    f.floor = 0;
    f.since = 0;
    f.passCd = T + 1.4;
    f.catchable = true;
    this.events.push({ type: 'pass' });
  }

  /** pass: a teammate's pass, taken in both hands at the chest before it goes down on the floor. */
  _catch(pass = false) {
    const dx = this.ballPos.x - this.pos.x, dz = this.ballPos.z - this.pos.z;
    const bp = this.ballPolar;
    bp.rS.x = clamp(Math.hypot(dx, dz), 0.2, 0.9); bp.rS.v = 0;
    bp.aS.x = Math.atan2(dx, dz); bp.aS.v = 0;
    this.catchT = 0;
    this.catchDur = pass ? lerp(0.3, 0.17, saturate((this.speed - 1.5) / 3.5)) : 0.24;     // caught on the run it goes straight down
    this.quick = pass;
    this.dribble = 0;
    this.curve.sample(0, this.sample);
    this._catchOffset(this.ballPos.y - this.sample.y, 0, pass ? 0.075 : 0.045);
    // it comes into whichever hand is on that side
    const sh = Math.sin(this.heading), ch = Math.cos(this.heading);
    this.hand = dx * ch - dz * sh >= 0 ? 1 : -1;
    this.mv = null;
    this.mode = 'dribble';
    this.free = null;
    this.events.push({ type: 'catch', pass });
  }

  /** Where the camera should be looking: the shooter, or the shot. */
  _focus(dt) {
    const fo = this.focus, f = this.free, sh = this.shot || this.lay;
    let tx = this.pos.x, tz = this.pos.z, spread = 0, want = 0;
    const live = f && f.shot && (!f.resolved || f.since < 1.1);
    if ((sh && !sh.released) || live) {
      const h = HOOPS[sh ? sh.hoop : f.hoop];
      want = 1;
      tx = (this.pos.x + h.cx) / 2; tz = (this.pos.z + h.cz) / 2;
      spread = Math.hypot(h.cx - this.pos.x, h.cz - this.pos.z);
    } else if (f && f.pass && !f.catchable) {
      // a pass in the air: both ends of it
      const to = f.to.pos;
      want = 1;
      tx = (this.pos.x + to.x) / 2; tz = (this.pos.z + to.z) / 2;
      spread = Math.hypot(to.x - this.pos.x, to.z - this.pos.z);
    }
    fo.w += (want - fo.w) * damp(want ? 5 : 2.2, dt);
    if (want) { fo.x = tx; fo.z = tz; fo.spread = spread; }
  }

  // ------------------------------------------------------------ movement ---
  _move(dt, wish, sprint, locked = false) {
    const mag = Math.min(1, Math.hypot(wish.x, wish.z));
    let top = sprint ? SPEED.sprint : SPEED.run;
    const mvc = this.mv;
    if (mvc && mvc.phase !== 'done' && mvc.cap !== null) top = Math.min(top, mvc.cap);    // these are change-of-pace moves
    if (this.posting) top = Math.min(top, POST.speed);                                    // backing down is a grind
    const target = _a.set(0, 0, 0);
    if (mag > 0.06) {
      const sp = top * Math.pow(mag, 1.4);
      target.set(wish.x / mag * sp, 0, wish.z / mag * sp);
    }
    const vel = this.vel;
    const prev = _b.copy(vel);
    const hp = this.hop;
    if (hp) {
      // a hop owns the body: one explosive push along its line, whatever the stick says
      const u0 = hp.t / hp.T;
      hp.t += dt;
      const u1 = Math.min(hp.t / hp.T, 1);
      const rl = hp.res.length();
      if (rl > 1e-4) hp.res.multiplyScalar(Math.max(0, 1 - 30 * dt / rl));
      const v = dt > 0 ? hp.D * (hopS(u1) - hopS(u0)) / dt : 0;
      vel.set(hp.dir.x * v + hp.res.x, 0, hp.dir.z * v + hp.res.z);
      target.copy(vel);
    }
    const ly = this.lay, scripted = !!ly && ly.t < ly.Tl;
    if (scripted) {
      if (ly.hang) vel.set(0, 0, 0);
      else if (ly.power && ly.t < ly.Tg) {
        // a standing dunk: turn, then one hard step at the rim
        const rx = ly.RB.x - this.pos.x, rz = ly.RB.z - this.pos.z, rl = Math.hypot(rx, rz);
        const k = smoothstep(0.1, ly.Tg, ly.t), v = rl > 0.05 ? ly.vT * k * k : 0;
        target.set(rx / Math.max(rl, 0.05) * v, 0, rz / Math.max(rl, 0.05) * v);
        vel.lerp(target, 1 - Math.exp(-dt / 0.04));
      } else if (ly.t < ly.Tg) {
        // the last strides: run onto the takeoff spot, arriving on time and at takeoff speed
        const rx = ly.PT.x - this.pos.x, rz = ly.PT.z - this.pos.z;
        const along = rx * ly.dir.x + rz * ly.dir.z;
        const off = rx * -ly.dir.z + rz * ly.dir.x;
        const rem = Math.max(ly.Tg - ly.t + dt, dt);
        const v = clamp(2 * along / rem - ly.vT, 0.5 * ly.vT, Math.max(ly.v0, ly.vT) * 1.2);
        const lat = clamp(off / 0.12, -3, 3);
        target.set(ly.dir.x * v - ly.dir.z * lat, 0, ly.dir.z * v + ly.dir.x * lat);
        vel.lerp(target, 1 - Math.exp(-dt / 0.04));
      } else {
        if (!ly.airborne) {
          ly.airborne = true;
          const ax = ly.RB.x - this.pos.x, az = ly.RB.z - this.pos.z, al = Math.hypot(ax, az);
          if (ly.power) {
            // fly whatever is left of the way to the rim
            if (al > 0.02) { ly.airDir.x = ax / al; ly.airDir.z = az / al; }
            ly.vAir = Math.min(al / DUNK.at, 4.3);
          } else if (al > 0.2 && (ax * ly.dir.x + az * ly.dir.z) / al > 0.8) { ly.airDir.x = ax / al; ly.airDir.z = az / al; }
          this.events.push({ type: 'hop', kind: 'layup', strength: 0.7 });
        }
        vel.set(ly.airDir.x * ly.vAir, 0, ly.airDir.z * ly.vAir);
      }
      target.copy(vel);
    }
    // a fadeaway leaves the floor going backwards; a hook steps in toward the lane
    const sht = this.shot;
    const drift = locked && !!sht && (!!sht.fade || !!sht.hook);
    if (drift) {
      if (sht.fade) {
        const k = smoothstep(SHOT.takeoff - 0.1, SHOT.takeoff + 0.02, sht.t) * (1 - smoothstep(SHOT.land - 0.02, SHOT.land + 0.14, sht.t));
        target.set(sht.fade.x * POST.fadeV * k, 0, sht.fade.z * POST.fadeV * k);
      } else {
        const h = HOOPS[sht.hoop], rx = h.cx - this.pos.x, rz = h.cz - this.pos.z, rl = Math.hypot(rx, rz) || 1;
        const k = smoothstep(0.06, 0.3, sht.t) * (1 - smoothstep(SHOT.land - 0.15, SHOT.land + 0.1, sht.t)) * saturate((rl - 1.3) / 0.7);
        target.set(rx / rl * 1.2 * k, 0, rz / rl * 1.2 * k);
      }
      vel.lerp(target, 1 - Math.exp(-dt / 0.05));
    }
    const sp0 = vel.length();
    const dv = _c.subVectors(target, vel);
    // explosive first step that tapers toward top speed; hard brakes; sharp but not instant cuts
    const accel = lerp(17, 6.5, saturate(sp0 / SPEED.sprint));
    const brake = locked ? 26 : mag > 0.06 ? 18 : 15;
    const cut = lerp(15, 12.5, saturate(sp0 / SPEED.sprint));
    if (hp || scripted || drift) { /* velocity already set */ } else if (sp0 < 0.35) {
      const l = dv.length();
      if (l > 1e-6) vel.addScaledVector(dv, Math.min(1, accel * dt / l));
    } else {
      const vh = _d.copy(vel).multiplyScalar(1 / sp0);
      const dLong = dv.dot(vh);
      const lat = dv.addScaledVector(vh, -dLong);
      const latLen = lat.length();
      const stepLong = clamp(dLong, -brake * dt, accel * dt);
      vel.addScaledVector(vh, stepLong);
      if (latLen > 1e-6) vel.addScaledVector(lat, Math.min(1, cut * dt / latLen));
    }
    if (!hp && !scripted && !drift && mag <= 0.06 && vel.lengthSq() < 0.0025) vel.set(0, 0, 0);

    // integrate + collide
    const p = this.pos;
    p.addScaledVector(vel, dt);
    if (p.x > BOUNDS.x) { p.x = BOUNDS.x; vel.x = Math.min(vel.x, 0); }
    if (p.x < -BOUNDS.x) { p.x = -BOUNDS.x; vel.x = Math.max(vel.x, 0); }
    if (p.z > BOUNDS.zNear) { p.z = BOUNDS.zNear; vel.z = Math.min(vel.z, 0); }
    if (p.z < BOUNDS.zFar) { p.z = BOUNDS.zFar; vel.z = Math.max(vel.z, 0); }
    for (const o of OBSTACLES) {
      const x0 = o.x0 - BODY_R, x1 = o.x1 + BODY_R, z0 = o.z0 - BODY_R, z1 = o.z1 + BODY_R;
      if (p.x > x0 && p.x < x1 && p.z > z0 && p.z < z1) {
        const pen = [p.x - x0, x1 - p.x, p.z - z0, z1 - p.z];
        const i = pen.indexOf(Math.min(...pen));
        if (i === 0) { p.x = x0; vel.x = Math.min(vel.x, 0); }
        else if (i === 1) { p.x = x1; vel.x = Math.max(vel.x, 0); }
        else if (i === 2) { p.z = z0; vel.z = Math.min(vel.z, 0); }
        else { p.z = z1; vel.z = Math.max(vel.z, 0); }
      }
    }
    this.speed = vel.length();

    // body turns toward where you want to go; momentum catches up underneath it
    let targetHeading = this.heading;
    let omega = lerp(15, 9.5, saturate(this.speed / SPEED.sprint));
    if (locked) {
      // square up: shooting shoulder to the rim
      const h = HOOPS[this.shot.hoop];
      // a hook is shot side-on: the off shoulder points at the rim
      targetHeading = Math.atan2(h.cx - p.x, h.cz - p.z) + (sht.hook ? sht.hook * 1.36 : 0.16);
      omega = 15;
    } else if (scripted) {
      const dr = ly.airborne && !ly.power ? ly.airDir : ly.dir;
      targetHeading = Math.atan2(dr.x, dr.z) + (ly.turn ? ly.turn * smoothstep(ly.Tg - 0.04, ly.Tg + 0.24, ly.t) : 0);
      omega = 14;
    } else if (hp) {
      targetHeading = hp.heading;       // eyes stay on the defender
    } else if (this.posting) {
      // back to the basket, hips open so the ball is on the far side from it
      const h = HOOPS[this._hoopIdx()];
      targetHeading = Math.atan2(p.x - h.cx, p.z - h.cz) - this.handS * POST.turn;
      omega = 13;
    } else if (this.thr && (!this.thr.released || this.thr.t - this.thr.relT < 0.1)) {
      // chest to the man he is throwing to; on the run, only as far as the hips can open
      const to = this.thr.to.pos;
      targetHeading = Math.atan2(to.x - p.x, to.z - p.z);
      if (this.speed > PASS.slow) {
        const run = Math.atan2(vel.x, vel.z);
        targetHeading = run + clamp(angleDelta(run, targetHeading), -1.2, 1.2);
      }
      omega = 17;
    } else if (this.mode === 'off' && this.mate && (mag < 0.6 ? this.speed < 3.2 : this.ready > 0.5 && this.speed < 2.2)) {
      // without the ball, standing or sliding a step or two: square to wherever it is
      targetHeading = Math.atan2(this.mate.ballPos.x - p.x, this.mate.ballPos.z - p.z);
      omega = 8;
    } else if (mag > 0.1) targetHeading = Math.atan2(wish.x, wish.z);
    else if (this.speed > 1.2) targetHeading = Math.atan2(vel.x, vel.z);
    const hs = this.headingS;
    spring(hs, hs.x + angleDelta(hs.x, targetHeading), omega, dt);
    hs.v = clamp(hs.v, -13, 13);
    this.heading = hs.x;

    // smoothed acceleration drives the lean
    if (dt > 0) {
      _e.subVectors(vel, prev).multiplyScalar(1 / dt);
      this.acc.lerp(_e, damp(11, dt));
    }
    const sh = Math.sin(this.heading), ch = Math.cos(this.heading);
    this.velLocal.x = vel.x * ch - vel.z * sh;
    this.velLocal.z = vel.x * sh + vel.z * ch;
    this.accLocal.x = this.acc.x * ch - this.acc.z * sh;
    this.accLocal.z = this.acc.x * sh + this.acc.z * ch;

    const aMag = Math.hypot(this.accLocal.x, this.accLocal.z);
    this._squeakCd -= dt;
    if (hp && hp.t >= hp.T) this._endHop();
    if (aMag > 10.5 && this.speed > 1.6 && this._squeakCd <= 0) {
      this.events.push({ type: 'squeak', strength: saturate((aMag - 9) / 8) });
      this._squeakCd = 0.38 + Math.random() * 0.3;
    }
  }

  // ------------------------------------------------- gait + dribble clock ---
  _gaitAndDribble(dt) {
    const sp = this.speed;
    const turn = Math.abs(this.headingS.v);
    const vEff = sp + turn * 0.2;
    this.moveBlend = smoothstep(0.12, 0.9, vEff);
    this.travel = smoothstep(0.1, 0.7, sp);
    this.runBlend = smoothstep(2.4, 4.4, sp);
    this.sprintBlend = smoothstep(5.2, 6.8, sp);
    this.cadence = lerp(1.35, 0.85 + 0.15 * sp, this.travel);        // gait cycles / s
    this.duty = curve([[0, 0.64], [1.5, 0.6], [3, 0.44], [4.7, 0.32], [7.1, 0.255]], sp);
    const prevGait = this.gait;
    const mv = this.mv, hp = this.hop;
    const mvLive = !!mv && (mv.phase === 'carry' || mv.phase === 'flight');
    let gRate = this.cadence;
    if (mv && mv.stride && mv.phase !== 'done' && !mv.bounced && this.travel > 0.5) {
      // on the move the stride is timed to the bounce: quick stutter steps, or a held beat, so the legs are clear
      const c = this.cadence, cv = this.curve;
      const wait = mv.phase === 'wait' ? Math.min((1 - this.dribble) * cv.Treal / 2.6, 0.14) : 0;
      const left = mv.phase === 'flight' ? mv.down - mv.t : wait + mv.carry - (mv.phase === 'carry' ? mv.t : 0) + mv.down;
      const off = frac(mv.def.gait + (mv.from > 0 ? 0 : 0.5) - (this.gait + c * left));
      if (!mv.dir) mv.dir = off < 0.76 ? 1 : -1;
      const e = mv.dir > 0 ? frac(off + 0.1) - 0.1 : frac(off + 0.9) - 0.9;
      if (mv.phase === 'carry' && !mv.timed) {
        mv.timed = true;
        const reach = 1.2 * c * left;
        if (e > reach) mv.carry += Math.min((e - reach) / (2.2 * c), 0.14);
      }
      gRate = c + clamp(e / Math.max(left, 0.03), -0.7 * c, 1.2 * c);
    }
    if (hp) gRate = 0;
    const ly = this.lay, lyS = !!ly && ly.t < ly.Tl;
    if (lyS) {
      // strides are timed so the takeoff foot lands exactly when the plant starts; then the script has the legs
      if (ly.gLeft > 1e-6) {
        gRate = ly.gLeft / Math.max(ly.ts - ly.t + dt, dt);
        ly.gLeft -= gRate * dt;
        if (ly.gLeft < 1e-6) ly.gLeft = 0;
      } else gRate = 0;
      // a stretched stride is a longer float between steps, not a longer push on the floor
      if (gRate > 0 && gRate < this.cadence) this.duty *= Math.max(gRate / this.cadence, 0.5);
    }
    this.gaitRate = Math.max(gRate, 0.4 * this.cadence);
    if (vEff > 0.06) this.gait = frac(this.gait + gRate * dt);
    if (this.travel > 0.25 && !hp && !(lyS && ly.planted)) {
      if (this.gait < prevGait) this.events.push({ type: 'step', strength: 0.4 + 0.6 * this.runBlend });
      else if (prevGait < 0.5 && this.gait >= 0.5) this.events.push({ type: 'step', strength: 0.4 + 0.6 * this.runBlend });
    }

    // dribble tempo: its own rhythm when standing, one bounce per stride when moving
    if (this.mode === 'free' || this.mode === 'off') return;
    const sync = smoothstep(1.3, 3.0, sp);
    const cv = this.curve;
    const sh = this.shot || this.lay || this.thr;
    const gathering = this.mode === 'hands';
    if (!gathering) {
      const pw = this.postW;
      const period = clamp(lerp(0.66, 1 / this.cadence, sync), 0.47, 0.74) - 0.05 * pw;
      const hand = 0.80 + 0.05 * this.runBlend + 0.10 * this.sprintBlend - 0.07 * pw;       // kept low in the post
      const contact = 0.38 - 0.05 * this.sprintBlend;
      cv.set(Math.round(period * 400) / 400, Math.round(hand * 200) / 200, Math.round(contact * 200) / 200);
    }
    const prev = this.dribble;
    // soft phase lock: ball meets the floor as the off-hand side foot lands
    const want = this.gait + cv.pBounce + (this.hand > 0 ? 0.5 : 0);
    const pull = Math.sin(TAU * (want - this.dribble)) * 1.3 * sync;
    let rate = 1 / cv.Treal + pull;
    if (gathering) {
      // picking the ball up: hurry the last bounce home, then hold it
      if (sh.gathered) rate = 0;
      else rate = Math.max(rate, (1 - this.dribble) / Math.max((sh === this.thr ? 0.1 : 0.15) - sh.t, 0.02));
    } else if (mvLive) rate = 0;                      // the move has the ball
    else if (mv && mv.phase === 'wait') {
      // the ball is on its way down or back up: get it into the hand, then go
      mv.t += dt;
      rate = Math.max(rate, (1 - this.dribble) / Math.max(0.13 - mv.t, 0.03));
      rate = Math.min(rate, 3.2 / cv.Treal);
    } else if (this.catchT < 0.7) rate = 0;
    let next = this.dribble + rate * dt;
    if (mv && mv.phase === 'wait' && next >= 1) {
      next = 1.0001;
      mv.phase = 'carry';
      mv.t = 0;
      mv.fresh = true;
    }
    if (gathering && !sh.gathered && next >= 1) {
      next = 1.0001;
      sh.gathered = true;
      sh.gatherT = sh.t;
    }
    if (gathering && sh.gathered && sh === this.lay) this.hand = sh.hand;
    this.dribble = frac(next);
    cv.sample(this.dribble, this.sample);
    const crossed = rate > 0 && ((prev < cv.pBounce && this.dribble >= cv.pBounce) ||
      (prev > this.dribble && (prev < cv.pBounce || this.dribble >= cv.pBounce)));
    if (crossed) {
      this.events.push({ type: 'bounce', strength: saturate(cv.vi / 9), pos: this.ballPos });
      this.lastBounce = this.time;
    }
  }

  // ------------------------------------------------------------- the ball ---
  _ball(dt) {
    if (this.mode === 'free') { this._freeBall(dt); return; }
    if (this.mode === 'off') {
      this._offBall(dt);
      if (this.mode === 'off') return;        // otherwise he just caught it: it is his from this frame on
    }
    const rb = this.runBlend, sb = this.sprintBlend;
    // where the dribble lives relative to the body (x: left+, z: forward+)
    let ax = this.hand * (0.30 + 0.01 * rb - 0.04 * sb + 0.04 * this.postW);
    let az = 0.30 + 0.17 * rb + 0.17 * sb + 0.04 * this.postW;
    // inertia: the ball trails hard accelerations
    ax -= clamp(this.accLocal.x * 0.009, -0.16, 0.16);
    az -= clamp(this.accLocal.z * 0.011, -0.2, 0.2);
    const bp = this.ballPolar;
    const inHand = this.sample.contact > 0.5;
    const tr = Math.hypot(ax, az);
    const ta = this.heading + Math.atan2(ax, az);
    spring(bp.rS, tr, 18, dt);
    // swing around the body rather than through it
    const err = clamp(angleDelta(bp.aS.x, ta), -1.15, 1.15);
    spring(bp.aS, bp.aS.x + err, inHand ? 21 : 12.5, dt);
    const r = bp.rS.x, a = bp.aS.x;

    // squash for a few ms around the bounce
    const cv = this.curve;
    let dph = Math.abs(this.dribble - cv.pBounce);
    dph = Math.min(dph, 1 - dph) * cv.Treal;
    let squash = 0.14 * Math.exp(-(dph * dph) / (0.02 * 0.02)) * saturate(cv.vi / 7);

    this.ballPrev.copy(this.ballPos);
    this.ballPos.set(this.pos.x + r * Math.sin(a), this.sample.y - BALL_R * squash, this.pos.z + r * Math.cos(a));
    let spin = 1;
    const ck = this.catchK;
    if (ck.t < ck.tau * 9) {
      // a caught ball settles onto the dribble's height
      ck.t += dt;
      this.ballPos.y = Math.max(this.ballPos.y + (ck.a + ck.b * ck.t) * Math.exp(-ck.t / 0.045), BALL_R);
    }
    if (this.catchT < 1) {
      this.catchT = Math.min(1, this.catchT + dt / this.catchDur);
      if (this.catchT >= 1) this.quick = false;
      const k = smoothstep(0, 1, this.catchT);
      squash *= k; spin = k;
    }
    const mv = this.mv;
    if (mv) {
      if (mv.fresh) { mv.fresh = false; this._local(this.ballPos, mv.start); mv.local.copy(mv.start); }
      if (mv.phase === 'carry' || mv.phase === 'flight') squash = this._moveBall(dt);
      else if (mv.phase === 'done') { mv.post += dt; if (mv.post > 0.3) this.mv = null; }
    }
    const sh = this.shot || this.lay || this.thr;
    if (this.mode === 'hands') {
      // two hands on it: carry it from the dribble up through the shooting pocket
      const k = sh.gathered ? smoothstep(0, sh === this.thr ? 0.09 : 0.14, sh.t - sh.gatherT) : 0;
      const l = this.shot ? this._shotBallLocal(sh.t, _a) : this.lay ? this._layBallLocal(sh.t, _a) : this._passBallLocal(sh.t, _a);
      const shh = Math.sin(this.heading), chh = Math.cos(this.heading);
      _b.set(this.pos.x + l.x * chh + l.z * shh, l.y + this.jumpY, this.pos.z - l.x * shh + l.z * chh);
      this.ballPos.lerp(_b, k);
      squash *= 1 - k; spin = 1 - k;
    }
    if (dt > 0) this.ballVel.subVectors(this.ballPos, this.ballPrev).multiplyScalar(1 / dt);
    const ball = this.ball;
    ball.position.copy(this.ballPos);
    ball.scale.set(1 + squash * 0.5, 1 - squash, 1 + squash * 0.5);
    // roll with travel plus a little working spin off the fingers
    const hv = _a.set(this.ballVel.x, 0, this.ballVel.z);
    const hs = hv.length();
    if (hs > 0.05 && spin > 0) {
      _b.crossVectors(UP, hv).normalize();
      ball.rotateOnWorldAxis(_b, hs * dt / BALL_R * 0.55 * spin);
    }
    _b.set(Math.cos(this.heading), 0, -Math.sin(this.heading));
    ball.rotateOnWorldAxis(_b, -2.2 * dt * spin);
  }

  // ----------------------------------------------------------------- pose ---
  _swing(side, shoulder, pelvisA, outT, outPole) {
    // arms pump opposite the legs; at rest they hang ready in front of the body
    const g = this.gait, rb = this.runBlend, sb = this.sprintBlend, tv = this.travel;
    const s = -Math.cos(TAU * g) * side;
    const ox = lerp(0.0, lerp(0.07, 0.03 - 0.07 * s, rb), tv) * side;
    const oy = lerp(-0.37, lerp(-0.50, -0.31 + 0.08 * s, rb), tv);
    const oz = lerp(0.27, lerp(0.05 + 0.17 * s, 0.10 + 0.27 * s + 0.05 * sb * s, rb), tv);
    outT.set(ox, oy, oz).applyQuaternion(pelvisA).add(shoulder);
    outPole.set(side * lerp(0.34, 0.22, tv), lerp(-0.42, -0.8, tv), lerp(-0.84, -0.55, tv));
  }

  _pose(dt, wish) {
    const rig = this.rig;
    const g = this.gait, rb = this.runBlend, sb = this.sprintBlend, tv = this.travel, mb = this.moveBlend;
    const sp = this.speed;
    const cv = this.curve;
    const sh = this.shot;
    const st = sh ? sh.t : 0;
    // how much the shot owns the body
    const shotW = sh ? smoothstep(0, 0.12, st) * (1 - smoothstep(SHOT.end - 0.22, SHOT.end, st)) : 0;
    const noBall = this.mode === 'free' || this.mode === 'off';
    const bw = noBall ? 0 : 1;        // dribble-driven body motion
    const th = this.thr, tu = th && th.gathered ? th.t - th.gatherT : 0;
    const ly = this.lay, lt = ly ? ly.t : 0;
    const layW = ly ? smoothstep(0, 0.1, lt) * (1 - smoothstep(ly.end - 0.2, ly.end, lt)) : 0;
    const layAir = ly ? smoothstep(ly.ts, ly.Tg + 0.08, lt) * (1 - smoothstep(ly.Tl - 0.1, ly.Tl + 0.1, lt)) : 0;
    const ownW = Math.max(shotW, layW);
    // posting up: how much of the back-to-the-basket stance is on
    const pw = this.postW += ((this.posting ? 1 : 0) - this.postW) * damp(11, dt);
    // in the air on a fadeaway / hook
    const fadeAir = sh && sh.fade ? smoothstep(SHOT.takeoff - 0.08, SHOT.takeoff + 0.15, st) * (1 - smoothstep(SHOT.land - 0.15, SHOT.land + 0.05, st)) : 0;
    const hookAir = sh && sh.hook ? smoothstep(SHOT.takeoff - 0.12, SHOT.takeoff + 0.12, st) * (1 - smoothstep(SHOT.land - 0.22, SHOT.land - 0.02, st)) : 0;

    // --- lean: into acceleration, banked into turns
    const basePitch = 0.30 - 0.05 * rb + 0.10 * sb;
    let pitchT = basePitch + clamp(this.accLocal.z * 0.016, -0.24, 0.26);
    // sitting back into the defender
    pitchT = lerp(pitchT, 0.2 + clamp(this.accLocal.z * 0.01, -0.1, 0.1), pw);
    if (sh) {
      const sp2 = curve([[0, 0.30], [0.26, 0.36], [0.42, 0.12], [0.6, 0.02], [0.95, 0.05], [1.1, 0.28], [1.36, 0.30]], st);
      pitchT = lerp(pitchT, sp2 - 0.27 * fadeAir, shotW);        // a fadeaway leans back from the rim
    }
    // layup: lean into the last strides, come upright over the plant foot, long in the air
    if (ly) pitchT = lerp(pitchT, curve([[ly.ts - 0.1, 0.34], [ly.Tg - 0.05, 0.15], [ly.Tg + 0.14, 0.03], [ly.Tl - 0.06, 0.08], [ly.Tl + 0.1, 0.3]], lt), layW);
    // a pass: the weight goes into it with the arms
    if (th && th.gathered) pitchT += 0.1 * smoothstep(th.wind * 0.4, th.wind, tu) * (th.released ? 1 - smoothstep(0.1, PASS.follow, th.t - th.relT) : 1);
    // --- dribble moves colour the whole body: sit down into it, shoulders follow the ball
    const mv = this.mv, ms = this.mvS, hp = this.hop, fb = this.footBlend;
    const mvLive = !!mv && (mv.phase === 'carry' || mv.phase === 'flight');
    {
      const md = mv ? mv.def : null, mh = mv ? mv.from : 1;
      let env = 0, flip = 1;
      if (mv) {
        env = mv.phase === 'wait' ? 0.35 : mv.phase === 'done' ? 1 - smoothstep(0.02, 0.26, mv.post) : 1;
        flip = mv.phase === 'flight' ? 1 - 2 * smoothstep(0, mv.fl.T, mv.t) : mv.phase === 'done' ? -1 : 1;
      }
      const k = damp(20, dt);
      ms.crouch += ((md ? md.crouch * env : 0) - ms.crouch) * k;
      ms.pitch += ((md ? md.pitch * env : 0) - ms.pitch) * k;
      ms.yaw += ((md ? md.yaw * mh * env * (mv.type === 'back' ? flip : 1) : 0) - ms.yaw) * k;
      ms.roll += ((md ? md.roll * mh * env * flip : 0) - ms.roll) * k;
      ms.sway += ((md ? -md.sway * mh * env * flip : 0) - ms.sway) * k;
      const stag = mv && mv.type === 'legs' && mv.phase !== 'done' ? 1 : 0;
      if (stag) ms.stagH = mh;
      ms.stag += (stag - ms.stag) * damp(stag ? 24 : 10, dt);
      this.handS += (this.hand - this.handS) * damp(9, dt);
      if (fb.t < 1) fb.t = Math.min(1, fb.t + dt / 0.18);
    }
    const pitch = spring(this.pitchS, pitchT, sh || ly ? 20 : 11, dt) + ms.pitch * (1 - ownW);
    const roll = spring(this.rollS, clamp(-this.accLocal.x * 0.02, -0.34, 0.34), 11, dt);

    // --- pelvis
    const bobAmp = lerp(0.013, 0.036, rb);
    const bobShift = lerp(0, this.duty * 0.5 + 0.03, rb);
    const idleBob = -0.012 * Math.cos(TAU * (this.dribble - cv.pBounce)) * (1 - tv) * bw;
    let drop = lerp(0.115, 0.128, rb) - 0.012 * sb
      + bobAmp * Math.cos(2 * TAU * (g - bobShift)) * tv - idleBob + Math.abs(roll) * 0.05;
    drop += ms.crouch + 0.085 * pw;
    let hu = 0, hdx = 0, hdz = 0;
    if (hp) {
      // hop: load, leave the floor, land and sink
      hu = Math.min(hp.t / hp.T, 1);
      drop = scurve([[0, hp.c0], [0.2, 0.205], [0.46, 0.105], [0.76, 0.24], [1, 0.16]], hu);
      const ddx = this.pos.x - hp.pos0.x, ddz = this.pos.z - hp.pos0.z;
      const s0 = Math.sin(hp.heading), c0 = Math.cos(hp.heading);
      hdx = ddx * c0 - ddz * s0; hdz = ddx * s0 + ddz * c0;
    } else if (fb.t < 1) drop = lerp(0.16, drop, smoothstep(0, 1, fb.t));
    if (sh) drop = lerp(drop, this._crouchAt(st), shotW);
    if (ly) drop = lerp(drop, this._layCrouch(lt), layW);
    this.crouch = drop;
    const hipY = this.hipRestY - drop;
    const gaitYaw = -lerp(0.07, 0.15, rb) * Math.cos(TAU * g) * tv;
    const gaitRoll = lerp(0.035, 0.05, rb) * Math.sin(TAU * g) * tv;
    const sway = 0.02 * Math.sin(TAU * g) * tv * (1 - 0.6 * rb);
    const pelvis = rig.get('pelvis');
    pelvis.pos.set(sway - roll * 0.10 + ms.sway, hipY, -Math.sin(pitch) * 0.30 - 0.05 * pw);
    pelvis.A.copy(qz(roll * 0.45 + gaitRoll, _q1)).multiply(qx(pitch * 0.34, _q2)).multiply(qy(gaitYaw, _q3));

    // --- spine: counter-rotate the shoulders against the hips
    const dribTwist = 0.05 * this.handS * Math.sin(TAU * (this.dribble - cv.pRelease * 0.5)) * (1 - 0.5 * rb) * bw * (1 - ownW)
      + ms.yaw * (1 - ownW) + (ly && !ly.two ? -ly.hand * 0.2 * layAir : 0);        // shooting shoulder comes through
    const mroll = ms.roll * 0.5 + (ly && !ly.two ? ly.hand * (ly.dunk ? 0.2 : 0.13) * layAir : 0)    // and lifts toward the rim
      + (sh && sh.hook ? sh.hook * 0.22 * hookAir : 0);
    // two-hand dunk: the back arches as the ball goes up over the head, then folds over the rim
    // a cock-back bends him like a bow and snaps him shut
    let arch = 0;
    if (ly && ly.cock) {
      arch = -0.23 * smoothstep(ly.Tg, ly.Tg + 0.3, lt) * (1 - smoothstep(ly.tD - 0.13, ly.tD - 0.02, lt))
        + 0.24 * smoothstep(ly.tD - 0.12, ly.tD + 0.02, lt) * (1 - smoothstep(ly.tD + 0.08, ly.tD + 0.4, lt));
    } else if (ly && ly.two) {
      arch = -0.13 * smoothstep(ly.Tg - 0.05, ly.Tg + 0.2, lt) * (1 - smoothstep(ly.tD - 0.17, ly.tD - 0.03, lt))
        + 0.15 * smoothstep(ly.tD - 0.15, ly.tD + 0.02, lt) * (1 - smoothstep(ly.tD + 0.08, ly.tD + 0.4, lt));
    }
    rig.setRel('spine', _q4.copy(qx(pitch * 0.36 + arch, _q1)).multiply(qy(-gaitYaw * 1.1 + dribTwist * 0.5, _q2)).multiply(qz(roll * 0.25 - gaitRoll * 0.8 + mroll, _q3)));
    rig.setRel('chest', _q4.copy(qx(pitch * 0.30 + arch, _q1)).multiply(qy(-gaitYaw * 1.15 + dribTwist * 0.5, _q2)).multiply(qz(roll * 0.22 - gaitRoll * 0.5 + mroll, _q3)));
    const chest = rig.get('chest');

    const sinH = Math.sin(this.heading), cosH = Math.cos(this.heading);
    const dx = this.ballPos.x - this.pos.x, dz = this.ballPos.z - this.pos.z;
    const bx = dx * cosH - dz * sinH, bz = dx * sinH + dz * cosH;       // ball in model space
    const by = this.ballPos.y - this.jumpY;
    const bDist = Math.hypot(dx, dz);

    // --- head stays level; looks into the turn, at the rim, or after the ball
    let look = 0, lookUp = 0;
    if (sh && st < SHOT.land) { look = sh.hook ? -sh.hook * 1.05 : -0.16; lookUp = 0.2 * shotW; }
    else if (ly && lt < ly.Tl) { look = 0; lookUp = 0.3 * layW; }
    else if (th) look = clamp(angleDelta(this.heading, Math.atan2(th.to.pos.x - this.pos.x, th.to.pos.z - this.pos.z)), -1.1, 1.1) * 0.85;
    else if (noBall) {
      look = clamp(angleDelta(this.heading, Math.atan2(dx, dz)), -1.1, 1.1) * 0.8;
      lookUp = clamp(Math.atan2(by - 1.75, Math.max(bDist, 0.3)), -0.5, 0.9) * 0.5;
    } else if (this.posting) look = -this.handS * 0.95;          // over the shoulder at the rim
    else if (Math.hypot(wish.x, wish.z) > 0.1) look = clamp(angleDelta(this.heading, Math.atan2(wish.x, wish.z)), -0.9, 0.9) * 0.55;
    const headYaw = spring(this.headYawS, look, 9, dt);
    this.lookUp = (this.lookUp || 0) + (lookUp - (this.lookUp || 0)) * damp(8, dt);
    const head = rig.get('head'), neck = rig.get('neck');
    head.A.copy(qy(headYaw, _q1)).multiply(qx(pitch * 0.12 - 0.02 - this.lookUp, _q2)).multiply(qz(roll * 0.3, _q3));
    neck.A.copy(chest.A).slerp(head.A, 0.5);
    rig.fk('neck');
    rig.fk('head');

    rig.follow('clavicle_L');
    rig.follow('clavicle_R');
    const shoulderR = this.shR.copy(rig.fk('upperarm_R'));
    const shoulderL = this.shL.copy(rig.fk('upperarm_L'));

    // --- arms, three behaviours blended: free swing, a hand on the ball, shooting
    let reach = 0;
    const lf = this.mode === 'free' ? this.free : this.mode === 'off' && this.mate ? this.mate.free : null;      // the ball, if it is out of everyone's hands
    if (lf && lf.catchable && !lf.away && !(ly && lt < ly.Tl)) reach = smoothstep(1.7, 0.75, bDist) * (by < 2.1 ? 0.85 : 0);
    const tR = _p1, poleR = _p2, tL = _p3, poleL = _d;
    this._swing(-1, shoulderR, pelvis.A, tR, poleR);
    this._swing(1, shoulderL, pelvis.A, tL, poleL);
    if (pw > 0.001) {
      // the off arm is a bar across the defender: elbow out, forearm level
      for (const [key, s] of SIDES) {
        const w = pw * saturate(-s * this.handS);
        if (w <= 0) continue;
        (s > 0 ? tL : tR).lerp(_e.set(s * 0.2, -0.2, 0.17).add(s > 0 ? shoulderL : shoulderR), w);
        (s > 0 ? poleL : poleR).lerp(_c.set(s * 0.9, 0.05, -0.45), w);
      }
    }
    // dribble hand: the palm sits exactly on the ball; only the wrist angle is smoothed
    const ballTop = by + BALL_R;
    const fp = cv.flightProgress(this.dribble);
    const hover = cv.h + BALL_R - (0.10 + 0.05 * rb) * Math.sin(Math.PI * Math.pow(fp, 0.75));
    const py = (noBall || mvLive ? ballTop : Math.max(ballTop, hover)) + 0.014;
    if (dt > 0) {
      this.palmVy += ((py - this.palmPrevY) / dt - this.palmVy) * damp(26, dt);
      this.palmPrevY = py;
    }
    // wrist lags the stroke: fingers cock up on the catch, snap down on the push
    const alpha = clamp(0.12 - this.palmVy * 0.13, -0.35, 0.75);
    for (const [key, s] of SIDES) {
      const hb = this.hb[key];
      const t = s > 0 ? tL : tR, pole = s > 0 ? poleL : poleR;
      let wT = 0, rate = 14, top = false, snap = 24;
      const nT = _n.set(0, -1, 0), fT = _f.set(-s * 0.24, -0.12, 0.99), ref = _w.set(bx, by, bz);
      if (mvLive && s === mv.from) {
        // the hand driving the ball: rolls from on top of it to behind the push, then follows through
        fT.set(mv.def.f[0] * mv.from, mv.def.f[1], mv.def.f[2]);
        rate = 30;
        if (mv.phase === 'carry') {
          wT = 1;
          nT.lerp(mv.push, 0.85 * smoothstep(0, 1, mv.t / Math.max(mv.carry, 1e-3)));
        } else {
          nT.copy(mv.push);
          ref.copy(mv.p0).addScaledVector(mv.push, 0.12 * smoothstep(0, 0.07, mv.t));
          wT = 1 - smoothstep(0.04, 0.2, mv.t);
        }
      } else if (mvLive && s === -mv.from) {
        // the hand waiting for it: palm turned to meet the ball where it will arrive
        ref.copy(mv.p1);
        _e.subVectors(mv.p0, mv.p1); _e.y = 0; _e.normalize();
        nT.set(0, -0.85, 0).addScaledVector(_e, 0.5);
        fT.set(mv.def.rf[0] * mv.from, mv.def.rf[1], mv.def.rf[2]);
        if (mv.phase === 'carry') wT = 0.4 * smoothstep(0, mv.carry, mv.t);
        else { wT = 1; rate = 26; }
      } else if (s === this.hand) {
        wT = noBall ? reach : 1;
        top = true;
        fT.set(-s * 0.24, -Math.sin(alpha), Math.cos(alpha));
        snap = 40;
      }
      hb.w += (wT - hb.w) * damp(rate, dt);
      hb.n.lerp(nT.normalize(), damp(24, dt)).normalize();
      hb.f.lerp(fT.normalize(), damp(snap, dt)).normalize();
      const wrist = ref.addScaledVector(hb.n, -(BALL_R + 0.014));
      if (top) { wrist.y = Math.max(wrist.y, py); wrist.z -= 0.035 * rb; }
      wrist.addScaledVector(hb.n, -0.016).addScaledVector(hb.f, -0.088);
      t.lerp(wrist, hb.w);
      pole.lerp(_c.set(s * 0.38, -0.30, -0.87), hb.w);
      basisQuat(hb.f, hb.n, this.hbQ[key]).multiply(this.invHand[key]);
    }

    // shooting hand: under and behind the ball, wrist cocked, then snapped through
    let wR = 0, wL = 0, shotQR = null, shotQL = null;

    // without the ball and standing: the arms come down out of the dribbler's guard
    if (this.mode === 'off') {
      const w = 0.9 * (1 - tv) * (1 - reach);
      tL.lerp(_e.set(0.09, -0.57, 0.09).applyQuaternion(pelvis.A).add(shoulderL), w);
      tR.lerp(_e.set(-0.09, -0.57, 0.09).applyQuaternion(pelvis.A).add(shoulderR), w);
    }

    // a pass on its way to him: both hands come up as a target, then close on the ball
    {
      const mt = this.mate, mf = mt && mt.mode === 'free' ? mt.free : null;
      const coming = this.mode === 'off' && !!mt && ((mt.thr && !mt.thr.released && mt.thr.to === this) || (!!mf && mf.pass && mf.to === this && !mf.catchable));
      this.ready += ((coming ? 1 : 0) - this.ready) * damp(coming ? 18 : 9, dt);
      if (this.ready > 0.004) {
        const rw = this.ready, near = smoothstep(1.5, 0.6, bDist) * (by > 0.5 && by < 2.2 ? 1 : 0);
        for (const [key, s] of SIDES) {
          const isL = s > 0, shS = isL ? shoulderL : shoulderR;
          const f = _f.set(-s * 0.1, 0.78, 0.62).normalize();
          const n = _n.set(-s * 0.74, 0.05, 0.67).normalize();
          const wrist = _w.set(bx, by, bz).addScaledVector(n, -(BALL_R + 0.02)).addScaledVector(f, -0.088);
          _e.set(-s * 0.04, -0.17, 0.4).add(shS).lerp(wrist, near);
          (isL ? tL : tR).lerp(_e, rw);
          (isL ? poleL : poleR).lerp(_c.set(s * 0.7, -0.68, -0.2), rw);
          const q = basisQuat(f, n, isL ? _q4 : _q6).multiply(this.invHand[key]);
          if (isL) { wL = rw; shotQL = q; } else { wR = rw; shotQR = q; }
        }
      }
    }

    // passing: hands behind the ball, pushed out along the line to the receiver, thumbs turned down after it
    if (th && th.gathered) {
      const rel = th.released ? th.t - th.relT : 0, d = th.dl;
      const w = smoothstep(0, 0.07, tu) * (th.released ? 1 - smoothstep(0.12, PASS.follow, rel) : 1);
      const push = th.released ? 1 : smoothstep(th.wind * 0.35, th.wind, tu);
      let psi = lerp(62, 18, push);
      if (th.released) psi = lerp(18, -28, smoothstep(0, 0.1, rel));
      psi *= DEG;
      const wrap = th.two ? lerp(0.86, 0.42, push) : lerp(0.5, 0.12, push), back = Math.sqrt(1 - wrap * wrap);
      for (const [key, s] of SIDES) {
        if (!th.two && s !== th.hand) continue;
        const isL = s > 0, shS = isL ? shoulderL : shoulderR;
        const f = _f.set(d.x * Math.cos(psi), Math.sin(psi), d.z * Math.cos(psi));
        const n = _n.set(-s * d.z * wrap + d.x * back, 0, s * d.x * wrap + d.z * back);
        const q = basisQuat(f, n, isL ? _q4 : _q6).multiply(this.invHand[key]);
        const wrist = _w;
        if (!th.released) {
          wrist.set(bx, by, bz).addScaledVector(n, -(BALL_R + 0.02)).addScaledVector(f, -0.088);
          th.relW[key].subVectors(wrist, shS);
        } else {
          const ext = 0.09 * smoothstep(0, 0.1, rel);
          wrist.copy(th.relW[key]).add(shS);
          wrist.x += d.x * ext; wrist.z += d.z * ext;
        }
        (isL ? tL : tR).lerp(wrist, w);
        (isL ? poleL : poleR).lerp(_c.set(s * 0.82, -0.5, -0.28), w);
        if (isL) { wL = w; shotQL = q; } else { wR = w; shotQR = q; }
      }
    }
    if (sh && !sh.hook) {
      const relT = sh.released ? sh.relT : 1e9;
      const lift = smoothstep(SHOT.gather - 0.05, SHOT.set, Math.min(st, sh.strokeAt === null ? st : sh.strokeAt));
      const stroke = sh.strokeAt === null ? 0 : saturate((st - sh.strokeAt) / SHOT.stroke);
      let psi = lerp(55, 122, lift);
      psi = lerp(psi, 68, stroke);
      if (sh.released) psi = lerp(68, -38, smoothstep(0, 0.15, st - relT));
      psi *= DEG;
      const kf = lerp(0.088, 0.15, stroke);
      const f = _f.set(0, Math.sin(psi), Math.cos(psi));
      const n = _n.set(lerp(0.32, 0.1, lift), Math.sin(psi - Math.PI / 2), Math.cos(psi - Math.PI / 2)).normalize();
      const wrist = _w;
      if (!sh.released) {
        wrist.set(bx, by, bz).addScaledVector(n, -(BALL_R + 0.03)).addScaledVector(f, -kf);
        sh.relWrist.subVectors(wrist, shoulderR);
      } else {
        // hold the follow-through
        wrist.copy(sh.relWrist).add(shoulderR);
        wrist.y += 0.02 * smoothstep(0, 0.12, st - relT);
      }
      const outAt = Math.max(SHOT.land - 0.05, relT + 0.28);
      wR = smoothstep(0.03, 0.2, st) * (sh.released ? 1 - smoothstep(outAt, Math.max(SHOT.end - 0.02, outAt + 0.2), st) : 1);
      tR.lerp(wrist, wR);
      const k = smoothstep(0, 0.7, lift);
      poleR.lerp(_c.set(lerp(-0.62, -0.26, k), lerp(-0.30, -0.42, k), lerp(-0.72, 0.87, k)), wR);
      shotQR = basisQuat(f, n, _q6).multiply(this.invHand.R);

      // guide hand: on the side of the ball until the stroke starts, then it stays behind
      const nL = _n.set(lerp(-0.86, -0.97, lift), lerp(0.22, 0, lift), lerp(-0.30, -0.22, lift)).normalize();
      const fL = _f.set(lerp(-0.25, 0, lift), lerp(0.15, 0.94, lift), lerp(0.95, -0.30, lift)).normalize();
      const wristL = _w;
      if (sh.strokeAt === null || st < sh.strokeAt) {
        wristL.set(bx, by, bz).addScaledVector(nL, -(BALL_R + 0.03)).addScaledVector(fL, -0.088);
        sh.leftRel.subVectors(wristL, shoulderL);
      } else wristL.copy(sh.leftRel).add(shoulderL);
      wL = smoothstep(0.05, 0.22, st) * (1 - smoothstep(relT + 0.1, relT + 0.45, st));
      tL.lerp(wristL, wL);
      poleL.lerp(_c.set(0.72, -0.62, 0.25), wL);
      shotQL = basisQuat(fL, nL, _q4).multiply(this.invHand.L);
    }

    // hook: one long arm sweeps the ball up over the head, side-on to the rim; the other is a shield
    if (sh && sh.hook) {
      const h = sh.hook, isL = h > 0, relT = sh.released ? sh.relT : 1e9;
      const shS = isL ? shoulderL : shoulderR, shO = isL ? shoulderR : shoulderL;
      const tS = isL ? tL : tR, pS = isL ? poleL : poleR, tO = isL ? tR : tL, pO = isL ? poleR : poleL;
      const held = Math.min(st, sh.strokeAt === null ? st : sh.strokeAt);
      const out = smoothstep(0.2, SHOT.takeoff + 0.02, held), up = smoothstep(SHOT.takeoff - 0.06, SHOT.ideal - 0.02, held);
      const stroke = sh.strokeAt === null ? 0 : saturate((st - sh.strokeAt) / SHOT.stroke);
      // palm under the ball out wide, behind it at the top, flicked over toward the rim
      let a = lerp(lerp(8, 24, out), 60, up);
      a = lerp(a, 96, stroke);
      if (sh.released) a = lerp(96, 152, smoothstep(0, 0.14, st - relT));
      a *= DEG;
      const n = _n.set(-h * Math.sin(a), Math.cos(a), 0.12).normalize();
      const f = _f.set(h * Math.cos(a), Math.sin(a), 0.1).normalize();
      const qS = basisQuat(f, n, _q6).multiply(this.invHand[isL ? 'L' : 'R']);
      const wrist = _w;
      if (!sh.released) {
        wrist.set(bx, by, bz).addScaledVector(n, -(BALL_R + 0.03)).addScaledVector(f, -lerp(0.088, 0.13, stroke));
        sh.relWrist.subVectors(wrist, shS);
      } else {
        wrist.copy(sh.relWrist).add(shS);
        wrist.x -= h * 0.09 * smoothstep(0, 0.15, st - relT);
      }
      const outAt = Math.max(SHOT.land - 0.1, relT + 0.25);
      const wS = smoothstep(0.03, 0.2, st) * (sh.released ? 1 - smoothstep(outAt, outAt + 0.25, st) : 1);
      tS.lerp(wrist, wS);
      pS.lerp(_c.set(h * 0.9, lerp(-0.35, -0.1, up), lerp(-0.5, -0.3, up)), wS);

      const guard = smoothstep(SHOT.takeoff - 0.1, SHOT.takeoff + 0.12, st) * (1 - smoothstep(SHOT.land - 0.05, SHOT.land + 0.2, st));
      tO.lerp(_e.set(h * 0.15, -0.05, 0.25).add(shO), guard);
      pO.lerp(_c.set(-h * 0.9, 0.25, -0.1), guard);
      const nO = _n.set(h * 0.9, 0.2, -0.3).normalize();
      const fO = _f.set(h * 0.1, 0.5, 0.86).normalize();
      const wristO = _w.set(bx, by, bz).addScaledVector(nO, -(BALL_R + 0.03)).addScaledVector(fO, -0.088);
      const wO = sh.released ? 0 : smoothstep(0.04, 0.2, st) * (1 - smoothstep(SHOT.takeoff - 0.14, SHOT.takeoff + 0.03, st));
      tO.lerp(wristO, wO);
      pO.lerp(_c.set(-h * 0.6, -0.6, -0.2), wO);
      const qO = basisQuat(fO, nO, _q4).multiply(this.invHand[isL ? 'R' : 'L']);
      if (isL) { wL = wS; shotQL = qS; wR = wO; shotQR = qO; } else { wR = wS; shotQR = qS; wL = wO; shotQL = qO; }
    }

    // two-hand dunk: both hands take it up over the head and throw it down, then both stay on the iron
    if (ly && ly.dunk && ly.two) {
      const hg = ly.hang, relT = ly.released ? ly.relT : 1e9;
      const up = smoothstep(ly.ts, ly.Tg + 0.24, lt), sl = smoothstep(ly.tD - 0.15, ly.tD, lt);
      const back = ly.cock ? smoothstep(ly.Tg + 0.11, ly.Tg + 0.31, lt) : 0;      // behind the head: the hands end up under it
      let psi = lerp(lerp(lerp(96, 128, up), 162, back), 52, sl * sl);
      if (ly.released) psi = lerp(52, -35, smoothstep(0, 0.07, lt - relT));
      psi *= DEG;
      const gk = ly.released ? smoothstep(0, DUNK.grab, lt - relT) : 0;
      let w = smoothstep(0.02, 0.17, lt), hangW = 0;
      if (hg) {
        hangW = smoothstep(0, 0.3, hg.t);
        if (hg.phase === 'drop') w = 1 - smoothstep(0, 0.26, hg.dropT);
      } else if (ly.released) w = 1 - smoothstep(ly.grabT + 0.03, ly.grabT + 0.25, lt);
      if (ly.released) _q5.copy(hg && hg.has ? hg.q : qy(this.heading, _q4)).invert();
      const wrap = lerp(0.9, 0.7, up), bk = Math.sqrt(1 - wrap * wrap);       // palms on the sides early, more behind it at the top
      for (const [key, s] of SIDES) {
        const isL = s > 0, shS = isL ? shoulderL : shoulderR;
        const f = _f.set(0, Math.sin(psi), Math.cos(psi));
        const n = _n.set(-s * wrap, Math.sin(psi - Math.PI / 2) * bk, Math.cos(psi - Math.PI / 2) * bk);
        const q = basisQuat(f, n, isL ? _q4 : _q6).multiply(this.invHand[key]);
        const wrist = _w;
        if (!ly.released) {
          wrist.set(bx, by, bz).addScaledVector(n, -(BALL_R + 0.03)).addScaledVector(f, -0.088);
          ly.relW[key].subVectors(wrist, shS);
        } else {
          if (hg) {
            // hanging: both arms go long and the body settles under the hands
            if (!hg.hm2[key]) { hg.hm2[key] = this._local(ly.G2[key], V()); hg.hm2[key].y -= this.jumpY; }
            wrist.copy(hg.hm2[key]).lerp(_e.set(-s * 0.045, this.armLen * 0.97, 0.05).add(shS), hangW);
          } else {
            // both hands slap the rim on the way past
            this._local(ly.G2[key], _e); _e.y -= this.jumpY;
            wrist.copy(ly.relW[key]).add(shS).lerp(_e, gk);
          }
          _f.set(ly.rim.x * 0.85, -0.5, ly.rim.z * 0.85).applyQuaternion(_q5);
          _n.set(-ly.rim.x * 0.5, -0.85, -ly.rim.z * 0.5).applyQuaternion(_q5);
          q.slerp(basisQuat(_f, _n, _q3).multiply(this.invHand[key]), gk);
        }
        (isL ? tL : tR).lerp(wrist, w);
        (isL ? poleL : poleR).lerp(_c.set(s * lerp(0.72, 0.5, back), lerp(-0.4, -0.25, up) + 0.55 * back, lerp(-0.6, 0.65, up) + 0.3 * back), w);
        if (isL) { wL = w; shotQL = q; } else { wR = w; shotQR = q; }
      }
    }

    // dunk: cocked back on one hand, thrown down through the rim, fingers left on the iron
    if (ly && ly.dunk && !ly.two) {
      const h = ly.hand, isL = h > 0, hg = ly.hang, relT = ly.released ? ly.relT : 1e9;
      const shS = isL ? shoulderL : shoulderR, shO = isL ? shoulderR : shoulderL;
      const tS = isL ? tL : tR, pS = isL ? poleL : poleR, tO = isL ? tR : tL, pO = isL ? poleR : poleL;
      const up = smoothstep(ly.ts, ly.Tg + 0.24, lt), sl = smoothstep(ly.tD - 0.15, ly.tD, lt);
      const back = ly.cock ? smoothstep(ly.Tg + 0.11, ly.Tg + 0.31, lt) : 0;      // wound back behind the head, elbow up
      let psi = lerp(lerp(lerp(100, 150, up), 170, back), 55, sl * sl);
      if (ly.released) psi = lerp(55, -35, smoothstep(0, 0.07, lt - relT));
      psi *= DEG;
      const f = _f.set(0, Math.sin(psi), Math.cos(psi));
      const n = _n.set(-h * lerp(0.5, 0.05, up), Math.sin(psi - Math.PI / 2), Math.cos(psi - Math.PI / 2)).normalize();
      const qS = basisQuat(f, n, _q6).multiply(this.invHand[isL ? 'L' : 'R']);
      const wrist = _w;
      let wS = smoothstep(0.02, 0.17, lt), hangW = 0;
      if (!ly.released) {
        wrist.set(bx, by, bz).addScaledVector(n, -(BALL_R + 0.03)).addScaledVector(f, -0.088);
        ly.relWrist.subVectors(wrist, shS);
      } else {
        const gk = smoothstep(0, DUNK.grab, lt - relT);
        if (hg) {
          // hanging: the arm goes long and the body settles under the hand
          if (!hg.hm0) { hg.hm0 = this._local(ly.G, V()); hg.hm0.y -= this.jumpY; }
          hangW = smoothstep(0, 0.3, hg.t);
          wrist.copy(hg.hm0).lerp(_e.set(-h * 0.02, this.armLen * 0.975, 0.05).add(shS), hangW);
          if (hg.phase === 'drop') wS = 1 - smoothstep(0, 0.26, hg.dropT);
        } else {
          // a slap of the rim on the way past
          this._local(ly.G, _e); _e.y -= this.jumpY;
          wrist.copy(ly.relWrist).add(shS).lerp(_e, gk);
          wS = 1 - smoothstep(ly.grabT + 0.03, ly.grabT + 0.25, lt);
        }
        // fingers hooked over the iron, whatever the body is doing underneath
        _q5.copy(hg && hg.has ? hg.q : qy(this.heading, _q4)).invert();
        _f.set(ly.rim.x * 0.85, -0.5, ly.rim.z * 0.85).applyQuaternion(_q5);
        _n.set(-ly.rim.x * 0.5, -0.85, -ly.rim.z * 0.5).applyQuaternion(_q5);
        qS.slerp(basisQuat(_f, _n, _q3).multiply(this.invHand[isL ? 'L' : 'R']), gk);
      }
      tS.lerp(wrist, wS);
      pS.lerp(_c.set(h * lerp(0.6, 0.3, up) + h * 0.25 * back, lerp(-0.4, -0.2, up) + 0.6 * back, lerp(-0.7, 0.9, up)), wS);

      // the other arm: off the ball early, out for balance, then just hanging there
      const fly = smoothstep(ly.Tg - 0.06, ly.Tg + 0.16, lt) * (1 - smoothstep(ly.Tl - 0.05, ly.Tl + 0.2, lt));
      tO.lerp(_e.set(-h * 0.29, -0.45, 0.1).add(shO), fly * (1 - hangW));
      pO.lerp(_c.set(-h * 0.5, -0.2, -0.85), fly);
      if (back > 0) tO.lerp(_e.set(-h * 0.2, 0.18, 0.5).add(shO), back * (1 - sl) * fly);      // pointing at the rim while the ball is back
      if (hg) {
        const sw = hg.arm.a;
        tO.lerp(_e.set(-h * 0.13, -0.53 * Math.cos(sw), 0.04 + 0.53 * Math.sin(sw)).add(shO), hangW * (hg.phase === 'drop' ? 1 - smoothstep(0.05, 0.3, hg.dropT) : 1));
      }
      const nO = _n.set(h * 0.9, 0.2, -0.3).normalize();
      const fO = _f.set(h * 0.1, 0.5, 0.86).normalize();
      const wristO = _w.set(bx, by, bz).addScaledVector(nO, -(BALL_R + 0.03)).addScaledVector(fO, -0.088);
      const wO = ly.released ? 0 : smoothstep(0.04, 0.2, lt) * (1 - smoothstep(ly.Tg - 0.02, ly.Tg + 0.15, lt));
      tO.lerp(wristO, wO);
      pO.lerp(_c.set(-h * 0.6, -0.6, -0.2), wO);
      const qO = basisQuat(fO, nO, _q4).multiply(this.invHand[isL ? 'R' : 'L']);
      if (isL) { wL = wS; shotQL = qS; wR = wO; shotQR = qO; } else { wR = wS; shotQR = qS; wL = wO; shotQL = qO; }
    }

    // layup: the ball rides up on the shooting hand, the other hand lets go on the way and guards
    if (ly && !ly.dunk) {
      const h = ly.hand, isL = h > 0, relT = ly.released ? ly.relT : 1e9;
      const shS = isL ? shoulderL : shoulderR, shO = isL ? shoulderR : shoulderL;
      const tS = isL ? tL : tR, pS = isL ? poleL : poleR, tO = isL ? tR : tL, pO = isL ? poleR : poleL;
      const held = Math.min(lt, ly.strokeAt === null ? lt : ly.strokeAt);
      const up = smoothstep(ly.ts, ly.Tg + 0.2, held);
      const stroke = ly.strokeAt === null ? 0 : saturate((lt - ly.strokeAt) / LAY.stroke);
      let psi = lerp(100, 136, up);
      psi = lerp(psi, 84, stroke);
      if (ly.released) psi = lerp(84, 8, smoothstep(0, 0.16, lt - relT));
      psi *= DEG;
      const kf = lerp(0.088, 0.14, stroke);
      const f = _f.set(0, Math.sin(psi), Math.cos(psi));
      const n = _n.set(-h * lerp(0.5, 0.06, up), Math.sin(psi - Math.PI / 2), Math.cos(psi - Math.PI / 2)).normalize();
      const wrist = _w;
      if (!ly.released) {
        wrist.set(bx, by, bz).addScaledVector(n, -(BALL_R + 0.03)).addScaledVector(f, -kf);
        ly.relWrist.subVectors(wrist, shS);
      } else {
        wrist.copy(ly.relWrist).add(shS);
        wrist.y += 0.03 * smoothstep(0, 0.12, lt - relT);
      }
      const outAt = relT + 0.2;
      const wS = smoothstep(0.02, 0.17, lt) * (ly.released ? 1 - smoothstep(outAt, outAt + 0.26, lt) : 1);
      tS.lerp(wrist, wS);
      pS.lerp(_c.set(h * lerp(0.6, 0.3, up), lerp(-0.4, -0.35, up), lerp(-0.7, 0.85, up)), wS);
      const qS = basisQuat(f, n, _q6).multiply(this.invHand[isL ? 'L' : 'R']);

      const guard = smoothstep(ly.Tg - 0.06, ly.Tg + 0.16, lt) * (1 - smoothstep(ly.Tl - 0.05, ly.Tl + 0.2, lt));
      tO.lerp(_e.set(-h * 0.1, -0.16, 0.3).add(shO), guard);
      pO.lerp(_c.set(-h * 0.55, -0.7, -0.3), guard);
      const nO = _n.set(h * 0.9, 0.2, -0.3).normalize();
      const fO = _f.set(h * 0.1, 0.5, 0.86).normalize();
      const wristO = _w.set(bx, by, bz).addScaledVector(nO, -(BALL_R + 0.03)).addScaledVector(fO, -0.088);
      const wO = ly.released ? 0 : smoothstep(0.04, 0.2, lt) * (1 - smoothstep(ly.Tg - 0.02, ly.Tg + 0.15, lt));
      tO.lerp(wristO, wO);
      pO.lerp(_c.set(-h * 0.6, -0.6, -0.2), wO);
      const qO = basisQuat(fO, nO, _q4).multiply(this.invHand[isL ? 'R' : 'L']);
      if (isL) { wL = wS; shotQL = qS; wR = wO; shotQR = qO; } else { wR = wS; shotQR = qS; wL = wO; shotQL = qO; }
    }

    this.armOver.R = rig.solveLimb('armR', tR, poleR);
    const hr = rig.get('hand_R').A.copy(rig.get('forearm_R').A).multiply(qx(-0.25, _q1));
    hr.slerp(this.hbQ.R, this.hb.R.w);
    if (shotQR) hr.slerp(shotQR, wR);

    this.armOver.L = rig.solveLimb('armL', tL, poleL);
    const hl = rig.get('hand_L').A.copy(rig.get('forearm_L').A).multiply(qx(-0.25, _q1));
    hl.slerp(this.hbQ.L, this.hb.L.w);
    if (shotQL) hl.slerp(shotQL, wL);

    // --- legs: planted feet stay planted
    const vl = this.velLocal;
    if (sp > 0.25) {
      const k = damp(14, dt);
      this.stepDir.x += (vl.x / sp - this.stepDir.x) * k;
      this.stepDir.z += (vl.z / sp - this.stepDir.z) * k;
      const n = Math.hypot(this.stepDir.x, this.stepDir.z) || 1;
      this.stepDir.x /= n; this.stepDir.z /= n;
    }
    const stride = sp * this.duty / this.gaitRate;       // ground covered during one stance
    const liftH = (0.05 + 0.12 * rb + 0.09 * sb) * mb + 0.03 * (mb - tv);
    const strike = 0.22 * (1 - 0.75 * rb) * tv;
    const heelLift = (0.55 + 0.5 * rb) * tv;
    const width = lerp(0.115, 0.07, rb);
    // shot footwork: a quick hop into a square base, up on the toes, toes down in the air
    let stanceW = 0, hop = 0, shotHeel = 0;
    if (sh) {
      const k = smoothstep(0.03, 0.24, st);
      stanceW = k * (1 - smoothstep(SHOT.end - 0.25, SHOT.end, st));
      hop = 0.04 * Math.sin(Math.PI * k);
      shotHeel = st < SHOT.takeoff ? 0.75 * smoothstep(0.31, SHOT.takeoff, st)
        : lerp(0.75, 0.6, smoothstep(SHOT.takeoff, SHOT.takeoff + 0.2, st)) * (1 - smoothstep(SHOT.land - 0.03, SHOT.land + 0.07, st));
    }
    // layup footwork: plant the takeoff foot, drive the other knee, hang, land
    let lyLegs = false, ckB = 0, ckW = 0;
    if (ly && ly.cock) {
      ckB = smoothstep(ly.Tg + 0.05, ly.Tg + 0.3, lt) * (1 - smoothstep(ly.tD - 0.1, ly.tD + 0.03, lt));
      ckW = smoothstep(ly.tD - 0.08, ly.tD + 0.08, lt) * (1 - smoothstep(ly.tD + 0.14, ly.tD + 0.42, lt));
    }
    if (ly) {
      if (!ly.planted && lt >= ly.ts) {
        ly.planted = true;
        const zP = clamp(ly.vT * LAY.plant * 1.05 - 0.2, 0.25, 0.62);
        ly.feet = {};
        for (const [key, sg] of SIDES) {
          const fl = this.footLocal[key];
          const tk = key === ly.foot || ly.power || ly.both;          // a standing dunk goes up off both feet
          // a jump stop off the run: one, two, the second foot down just ahead of the first
          const lx = ly.power ? sg * 0.16 : ly.both ? sg * 0.14 : tk ? sg * 0.07 : fl.x;
          const lz = ly.power ? clamp(fl.z, -0.02, 0.2) : ly.both ? zP + (key === ly.foot ? 0.16 : 0.34) : tk ? clamp(fl.z, zP - 0.08, zP + 0.1) : fl.z;
          ly.feet[key] = {
            x: fl.x, z: fl.z, y: fl.y,
            w0: V().set(this.pos.x + fl.x * cosH + fl.z * sinH, 0, this.pos.z - fl.x * sinH + fl.z * cosH),
            w1: V().set(this.pos.x + lx * cosH + lz * sinH, 0, this.pos.z - lx * sinH + lz * cosH),
            off: null,
          };
        }
        this.events.push({ type: 'step', strength: 1 });
      }
      if (ly.planted && !ly.landed && lt >= ly.Tl) {
        ly.landed = true;
        fb.t = 0;
        for (const [key] of SIDES) { fb[key].x = this.footLocal[key].x; fb[key].z = this.footLocal[key].z; }
        this.gait = ly.hand < 0 ? 0.56 : 0.06;          // run out of it, shooting-side foot down first
        this.events.push({ type: 'step', strength: 1 });
      }
      lyLegs = ly.planted && !ly.landed;
    }
    for (const [side, sgn, off] of [['L', 1, 0], ['R', -1, 0.5]]) {
      const p = frac(g + off);
      let along, lift = 0, fpitch;
      if (p < this.duty) {
        const t = p / this.duty;
        along = stride * (0.44 - t);
        fpitch = -strike * (1 - smoothstep(0, 0.22, t)) + heelLift * smoothstep(0.55, 1, t);
      } else {
        const t = (p - this.duty) / (1 - this.duty);
        const ease = t * t * t * (t * (t * 6 - 15) + 10);
        along = stride * (-0.56 + ease);
        lift = liftH * Math.pow(Math.sin(Math.PI * Math.pow(t, 0.8)), 1.2) + 0.06 * rb * Math.sin(Math.PI * t) * (1 - t);
        fpitch = lerp(heelLift, -strike, smoothstep(0.15, 0.9, t)) + 0.35 * rb * Math.sin(Math.PI * t) * (1 - t);
      }
      // idle stance: athletic base, off-hand foot slightly forward; a quick shuffle when the ball changes hands
      let ix = sgn * 0.17, iz = lerp(0.06, 0.20, 0.5 - 0.5 * sgn * this.handS);
      let shuffle = 0.022 * (1 - this.handS * this.handS);
      let fyaw = sgn * 0.2 * (1 - mb);
      if (ms.stag > 0.001) {
        // between the legs standing still: the far leg jabs forward to open the gap
        const front = sgn === -ms.stagH;
        ix = lerp(ix, sgn * (front ? 0.19 : 0.21), ms.stag);
        iz = lerp(iz, front ? 0.33 : -0.22, ms.stag);
        shuffle += 0.14 * ms.stag * (1 - ms.stag);
      }
      if (pw > 0.001) {
        // post stance: a wide base, the foot nearer the rim dropped back
        ix = lerp(ix, sgn * 0.25, pw);
        iz = lerp(iz, 0.02 + 0.1 * sgn * this.handS, pw);
        fyaw = lerp(fyaw, sgn * 0.3, pw * (1 - mb));
      }
      if (stanceW > 0) {
        ix = lerp(ix, sgn * 0.15, stanceW);
        iz = lerp(iz, sgn > 0 ? 0.03 : 0.12, stanceW);
        fyaw = lerp(fyaw, sgn * 0.1 - 0.1, stanceW);
      }
      const mx = sgn * (width + 0.045 * ms.stag + 0.08 * pw) + this.stepDir.x * along;
      const mz = this.stepDir.z * along + 0.10;
      let fx = lerp(ix, mx, mb), fz = lerp(iz, mz, mb);
      lift += shuffle * (1 - mb);
      if (sh) { fpitch = lerp(fpitch, shotHeel, st > SHOT.land ? shotW * (1 - mb) : shotW); lift += hop * (1 - mb); }
      if (hookAir > 0 && sgn === sh.hook) {
        // hook: up off the inside foot, the shooting-side knee comes with the arm
        lift += 0.3 * hookAir; fz += 0.17 * hookAir; fpitch = lerp(fpitch, 0.5, hookAir);
      }
      if (fadeAir > 0) {
        // fadeaway: the legs swing through under a body that is leaning back
        fz += (sgn < 0 ? 0.16 : 0.07) * fadeAir; lift += (sgn < 0 ? 0.07 : 0) * fadeAir;
      }
      if (hp) {
        // hop footwork: a planted foot stays where it is on the floor while the body leaves it
        const f = hp.feet[side], isLead = side === hp.lead;
        const u0 = f.win[0], u1 = f.win[1];
        const rem = (1 - hopS(hu)) * hp.D;
        const tx = f.fx + hp.dl.x * rem, tz = f.fz + hp.dl.z * rem;      // its landing spot, seen from the moving body
        if (hu < u0) {
          fx = f.x0 - hdx; fz = f.z0 - hdz;
          // the body is leaving it behind faster than planned (a hop out of a run): pick it up now
          if (Math.hypot(fx - sgn * 0.1, fz) > 0.6) { f.win[0] = hu; f.win[1] = Math.max(f.win[1], Math.min(hu + 0.3, 0.92)); }
          lift = f.y0 * (1 - smoothstep(0, 0.06, hu));
          fpitch = isLead ? 0 : 0.55 * smoothstep(0.08, u0, hu);
        } else if (hu < u1) {
          if (!f.up) { f.up = true; f.lift.set(f.x0 - hdx, 0, f.z0 - hdz); }
          const t = (hu - u0) / (u1 - u0), e = t * t * (3 - 2 * t);
          fx = lerp(f.lift.x, tx, e); fz = lerp(f.lift.z, tz, e);
          lift = (isLead ? 0.10 : 0.14) * Math.sin(Math.PI * Math.pow(t, 0.85));
          fpitch = lerp(isLead ? 0.2 : 0.55, -0.1, smoothstep(0.15, 1, t));
        } else {
          fx = tx; fz = tz; lift = 0;
          fpitch = -0.1 * (1 - smoothstep(u1, u1 + 0.08, hu));
          if (!hp.landed[side]) { hp.landed[side] = true; this.events.push({ type: 'step', strength: isLead ? 1 : 0.6 }); }
        }
        fyaw = sgn * 0.14;
      }
      if (lyLegs && ly.hang) {
        // hanging: the legs are dead weight, swinging late behind the body and folding at the knee
        const hg = ly.hang, l = hg.legs[side], tk = side === ly.foot;
        const lm = rig.limbs[`leg${side}`], l1 = lm.l1, l2 = lm.l2;
        const a1 = l.a + (tk ? -0.05 : 0.1), a2 = a1 - l.b;
        fx = sgn * (0.11 + 0.05 * Math.abs(l.a)) - 0.3 * hg.r; fz = l1 * Math.sin(a1) + l2 * Math.sin(a2);
        lift = (l1 + l2) - (l1 * Math.cos(a1) + l2 * Math.cos(a2)) - drop + 0.02;
        fpitch = 0.6; fyaw = sgn * 0.14;
        if (hg.phase === 'drop') {
          // reaching for the floor
          const dk = smoothstep(0.04, 0.3, hg.dropT);
          fx = lerp(fx, sgn * 0.15, dk); fz = lerp(fz, tk ? -0.05 : 0.15, dk);
          lift = lerp(lift, 0, dk); fpitch = lerp(fpitch, 0.15, dk);
        }
      } else if (lyLegs) {
        const f = ly.feet[side], tk = side === ly.foot || ly.power || ly.both;
        const u = saturate((lt - ly.ts) / LAY.plant), ua = saturate((lt - ly.Tg) / ly.Ta);
        fyaw = 0;
        if (tk) {
          if (lt < ly.Tg && ly.both && side !== ly.foot) {
            // the second foot of the jump stop swings through and lands a beat later
            const k2 = smoothstep(0, 0.55, u);
            this._local(_e.copy(f.w0).lerp(f.w1, k2), _c);
            fx = _c.x; fz = _c.z;
            lift = f.y * (1 - k2) + 0.05 * Math.sin(Math.PI * k2);
            fpitch = lerp(-0.14 * (1 - smoothstep(0.4, 0.7, u)), 0.8, smoothstep(0.75, 1, u));
            if (!f.down && u >= 0.55) { f.down = true; this.events.push({ type: 'step', strength: 1 }); }
          } else if (lt < ly.Tg) {
            // heel down out in front, the body rides over it, up onto the toes
            this._local(_e.copy(f.w0).lerp(f.w1, smoothstep(0, 0.3, u)), _c);
            fx = _c.x; fz = _c.z;
            lift = f.y * (1 - smoothstep(0, 0.15, u));
            fpitch = lerp(-0.16 * (1 - smoothstep(0, 0.3, u)), 0.8, smoothstep(0.6, 1, u));
          } else {
            if (!f.off) f.off = { x: this.footLocal[side].x, z: this.footLocal[side].z };
            const a = smoothstep(0, 0.4, ua), b = smoothstep(0.68, 1, ua);
            fx = lerp(lerp(f.off.x, sgn * 0.1, a), sgn * 0.15, b);
            fz = lerp(lerp(f.off.z, -0.13, a), -0.05, b);
            lift = 0.08 * a * (1 - b);
            fpitch = lerp(0.8, 0.12, smoothstep(0.7, 1, ua));
            if (ly.cock) {
              // heels kicked up behind him while the ball is back, then whipped through with the slam
              fz += -0.24 * ckB + 0.26 * ckW; lift += 0.22 * ckB + 0.05 * ckW; fpitch = lerp(fpitch, 0.95, ckB);
            }
          }
        } else {
          // the free knee drives up and through, then reaches for the floor
          const e = smoothstep(0, 1, (lt - ly.ts) / (LAY.plant + 0.05)), d = smoothstep(0.42, 0.98, ua);
          fx = lerp(lerp(f.x, sgn * 0.11, e), sgn * 0.14, d);
          fz = lerp(lerp(f.z, 0.3, e), 0.15, d);
          lift = lerp(lerp(f.y, 0.4, e), 0, d) + 0.05 * Math.sin(Math.PI * e) * (1 - e);
          fpitch = lerp(0.55, 0, d);
          if (ly.cock) { fz += -0.34 * ckB + 0.16 * ckW; lift += -0.1 * ckB; fpitch = lerp(fpitch, 0.9, ckB); }
        }
      }
      if (fb.t < 1) {
        const k = smoothstep(0, 1, fb.t);
        fx = lerp(fb[side].x, fx, k); fz = lerp(fb[side].z, fz, k);
      }
      const fl = this.footLocal[side];
      fl.x = fx; fl.z = fz; fl.y = lift;
      const fy = this.ballRestY + lift + Math.max(0, -fpitch) * 0.12;
      const footQ = _q1.copy(qy(fyaw, _q2)).multiply(qx(fpitch, _q3));
      const ankle = _b.copy(this.ankleFromBall).applyQuaternion(footQ);
      ankle.x += fx; ankle.y += fy; ankle.z += fz;
      this.legOver[side] = rig.solveLimb(`leg${side}`, ankle, _c.set(sgn * 0.14 + this.stepDir.x * 0.3 * mb, 0, 1));
      rig.get(`foot_${side}`).A.copy(footQ);
      rig.get(`toe_${side}`).A.copy(footQ).multiply(qx(-Math.max(fpitch, 0) * 0.85, _q2));
      rig.fk(`toe_${side}`);
    }
    rig.apply();
  }
}
