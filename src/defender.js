import * as THREE from 'three';
import { Rig, basisQuat, qx, qy, qz } from './rig.js';
import { BALL_R } from './dribble.js';
import { HOOPS, PHYS_HZ, makeState, stepBall } from './ballphys.js';
import { LAY, DUNK } from './shot.js';
import { TAU, clamp, lerp, saturate, smoothstep, frac, angleDelta, damp, curve, spring } from './util.js';

/** How good the defender is. Times in seconds, speeds in m/s. */
export const DEF = {
  react: 0.21,         // he sees the ball handler this far in the past
  slide: 4.6,          // top speed sliding sideways in his stance
  back: 4.2,           // backpedalling
  close: 4.0,          // closing out on a shooter
  creep: 2.8,          // stepping up toward a live dribble: carefully, or he gets blown by
  run: 6.7,            // hips turned, running with or after the ball
  steal: 1.0,          // how often he reaches
  leap: 1.0,           // how often he leaves his feet for a block
  bite: 1.0,           // how easily a move fools him
  accel: 17,           // how fast his feet change direction: about what the ball handler's do
  closeAccel: 13,      // a closeout takes a moment to get going
  pickup: 8.6,         // how far from the rim he comes out to meet the ball
  jump: 3.25,          // takeoff speed of his jump (about half a metre)
  load: 0.11,          // crouch before the jump
  reachStand: 2.22,    // ball heights he can get two hands on, feet on the floor
  reachJump: 2.75,
  stealRate: 1.0,      // swipes per second while the ball is there to be had
  stealCd: [1.3, 2.4],
};
/** Three defenders: the numbers that change between them. */
export const LEVELS = {
  easy: { react: 0.24, slide: 4.4, back: 4.1, close: 3.5, creep: 2.4, run: 6.6, steal: 0.55, leap: 0.7, bite: 1.35, accel: 16, closeAccel: 10 },
  normal: { react: 0.21, slide: 4.6, back: 4.2, close: 4.0, creep: 2.8, run: 6.7, steal: 1.0, leap: 1.0, bite: 1.0, accel: 17, closeAccel: 13 },
  hard: { react: 0.16, slide: 4.9, back: 4.5, close: 4.6, creep: 3.2, run: 7.0, steal: 1.4, leap: 1.2, bite: 0.7, accel: 21, closeAccel: 16 },
};
export function setLevel(name) {
  if (LEVELS[name]) Object.assign(DEF, LEVELS[name]);
}

const V = () => new THREE.Vector3();
const Q = () => new THREE.Quaternion();
const _a = V(), _b = V(), _c = V(), _d = V(), _e = V(), _f = V(), _n = V();
const _q1 = Q(), _q2 = Q(), _q3 = Q(), _q4 = Q();
const SIDES = [['L', 1], ['R', -1]];
const gauss = () => {
  const u = Math.max(Math.random(), 1e-9), v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * v);
};
const BOUNDS = { x: 16.3, zNear: 8.6, zFar: -8.4 };

/**
 * A defender. On the ball he reads the ball handler a beat late, stays between him and the
 * rim in a stance, slides, turns and runs when beaten, puts a hand up on shots and
 * sometimes leaves his feet for the block, swipes at an exposed dribble and goes after
 * misses and loose balls.
 *
 * With a man of his own (`man`) and a partner he also plays off the ball: sagged toward the
 * rim and the ball where he can see both, stepping in front of a drive that has beaten his
 * partner, closing out when the ball is thrown to his man, getting a hand on passes thrown
 * past him, and boxing his man out while his partner goes and gets the rebound.
 */
export class Defender {
  constructor(model) {
    this.group = new THREE.Group();
    this.group.add(model);
    model.traverse((o) => {
      if (o.isMesh) { o.castShadow = true; o.frustumCulled = false; }
    });
    const rig = this.rig = new Rig(model);
    rig.defineLimb('armL', 'upperarm_L', 'forearm_L', 'hand_L', new THREE.Vector3(0, 0, -1));
    rig.defineLimb('armR', 'upperarm_R', 'forearm_R', 'hand_R', new THREE.Vector3(0, 0, -1));
    rig.defineLimb('legL', 'thigh_L', 'shin_L', 'foot_L', new THREE.Vector3(0, 0, 1));
    rig.defineLimb('legR', 'thigh_R', 'shin_R', 'foot_R', new THREE.Vector3(0, 0, 1));
    this.invHand = {};
    for (const [s, palmX] of [['L', -1], ['R', 1]]) {
      const dir = _a.subVectors(rig.get(`hand_${s}`).restPos, rig.get(`forearm_${s}`).restPos);
      this.invHand[s] = basisQuat(dir, _b.set(palmX, 0, 0), Q()).invert();
    }
    this.ankleFromBall = V().subVectors(rig.get('foot_L').restPos, rig.get('toe_L').restPos);
    this.ankleFromBall.x = 0;
    this.ballRestY = rig.get('toe_L').restPos.y;
    this.hipRestY = rig.get('pelvis').restPos.y;
    this.armLen = rig.limbs.armR.l1 + rig.limbs.armR.l2;

    this.hoop = 0;
    this.id = 0;
    this.man = null;                      // the one he guards; null: whoever has the ball (one on one)
    this.partner = null;                  // the other defender, when there are two
    this.pos = V();
    this.vel = V();
    this.acc = V();
    this.heading = -Math.PI / 2;
    this.headingS = { x: this.heading, v: 0 };
    this.speed = 0;
    this.velLocal = { x: 0, z: 0 };
    this.accLocal = { x: 0, z: 0 };
    this.stepDir = { x: 1, z: 0 };
    this.gait = 0;
    this.jumpY = 0;
    this.jmp = null;
    this.landT = 1;
    this.airW = 0;
    this.runW = 0;
    this.dropS = { x: 0.2, v: 0 };
    this.pitchS = { x: 0.3, v: 0 };
    this.rollS = { x: 0, v: 0 };
    this.headYawS = { x: 0, v: 0 };
    this.lookUp = 0;
    this.hand = { L: { t: V(), p: V(), q: Q(), set: false }, R: { t: V(), p: V(), q: Q(), set: false } };
    this.palmW = { L: V(), R: V() };
    this.ballLocal = V().set(0, 1.3, 0.3);
    this.legOver = { L: 0, R: 0 };
    this.armOver = { L: 0, R: 0 };

    this.state = 'rest';                  // 'guard' | 'recover' | 'shot' | 'board' | 'hold' | 'rest'
    this.time = 0;
    this.events = [];
    this.hists = new Map();               // what he has seen of each of them, a little while back
    this.watch = { on: false, until: 0, next: 5 };      // off the ball: caught looking at it, his man forgotten
    this.passSee = null;                  // the pass he is reacting to
    this.helpT = 0;                       // how much longer he stays in front of a drive that is not his
    this.reachW = 0;                      // 0..1: a hand going out to a pass
    this.fool = 0;                        // extra lag after biting on a move
    this.offBal = 0;                      // seconds of being off balance after a reach
    this.calm = 0;                        // no reaching while the ball is being checked
    this.stealCd = 1;
    this.swipe = null;
    this.shotSee = null;                  // the shot he is reacting to
    this.board = null;                    // what he has worked out about a ball in the air
    this.hasBall = false;
    this.contest = 0;                     // 0..1: how well he is guarding the shot going up
    this.handUp = 0;
    this.cHand = 1;
    this.chase = false;                   // off the ball and out of position: running, not sliding
    this.laneSide = 0;                    // which side of the passing lane he sits on
    this.goal = { x: 0, z: 0 };
    this._ps = makeState();
    this._squeakCd = 0;
  }

  /** Stand him somewhere, in his stance, facing `heading`. */
  reset(x, z, heading) {
    this.pos.set(x, 0, z);
    this.vel.set(0, 0, 0);
    this.acc.set(0, 0, 0);
    this.heading = this.headingS.x = heading; this.headingS.v = 0;
    this.speed = 0;
    this.jumpY = 0; this.jmp = null; this.landT = 1; this.airW = 0; this.runW = 0;
    this.state = 'guard';
    this.hists.clear();
    this.watch.on = false; this.watch.next = this.time + 2.5 + Math.random() * 4;
    this.passSee = null; this.helpT = 0; this.reachW = 0; this.chase = false; this.laneSide = 0;
    this.fool = 0; this.offBal = 0; this.stealCd = 1.2 + Math.random(); this.swipe = null;
    this.shotSee = null; this.board = null;
    this.hasBall = false;
    this.contest = 0; this.handUp = 0;
    this.hand.L.set = this.hand.R.set = false;
    this.goal.x = x; this.goal.z = z;
  }

  /** World position of a palm. */
  palm(key) { return this.palmW[key]; }

  _toLocal(wx, wy, wz, out) {
    const dx = wx - this.pos.x, dz = wz - this.pos.z;
    const sh = Math.sin(this.heading), ch = Math.cos(this.heading);
    return out.set(dx * ch - dz * sh, wy - this.jumpY, dx * sh + dz * ch);
  }

  _toWorld(l, out) {
    const sh = Math.sin(this.heading), ch = Math.cos(this.heading);
    return out.set(this.pos.x + l.x * ch + l.z * sh, l.y + this.jumpY, this.pos.z - l.x * sh + l.z * ch);
  }

  /** Where he remembers someone being at time t: his own man, unless told who. */
  _see(t, who = this._man) {
    const hs = this.hists.get(who);
    for (let i = hs.length - 1; i >= 0; i--) if (hs[i].t <= t) return hs[i];
    return hs[0];
  }

  _record(o) {
    let hs = this.hists.get(o);
    if (!hs) this.hists.set(o, hs = []);
    if (hs.length && hs[hs.length - 1].t < this.time - 0.1) hs.length = 0;      // he has not been watching him
    hs.push({ t: this.time, x: o.pos.x, z: o.pos.z, vx: o.vel.x, vz: o.vel.z });
    while (hs.length > 2 && hs[1].t < this.time - 1.3) hs.shift();
  }

  /** Off the ball and looking at it: his man can go backdoor. */
  get lost() { return this.state === 'off' && this.watch.on; }

  /**
   * pl: the ball handler. live: the possession is being played. Everything he does to the
   * ball (strip it, swat it, grab it) happens in here.
   */
  update(dt, pl, live = true) {
    this.time += dt;
    this.events.length = 0;
    const man = this._man = this.man || pl;
    this._record(man);
    if (pl !== man) this._record(pl);
    this.calm = Math.max(0, this.calm - dt);
    this.stealCd -= dt;
    this.offBal = Math.max(0, this.offBal - dt);
    this.fool = Math.max(0, this.fool - dt * 0.75);
    this._squeakCd -= dt;
    if (live) for (const ev of pl.events) this._onEvent(ev, pl);
    this._think(dt, pl, live);
    this._moveBody(dt);
    if (live) this._touchBall(dt, pl);
    this._pose(dt, pl);
    this.group.position.set(this.pos.x, this.jumpY, this.pos.z);
    this.group.rotation.set(0, this.heading, 0);
    if (this.hasBall) {
      this._toWorld(this.ballLocal, pl.ballPos);
    }
  }

  _onEvent(ev, pl) {
    const d = Math.hypot(pl.pos.x - this.pos.x, pl.pos.z - this.pos.z);
    if (ev.type === 'shotStart') {
      // a layup going up in his face is the one shot he is already waiting for
      const ready = (ev.layup || ev.dunk) && d < 1.5 ? 0.7 : 1;
      const mine = this._man === pl || this.state === 'help';
      const quick = DEF.react * (1.1 + 0.5 * Math.random()) * ready + this.fool * 0.6 + (mine ? 0 : 0.07);
      this.shotSee = { t0: this.time, at: this.time + quick, jumpAt: null, decided: false, lay: !!(ev.layup || ev.dunk), dunk: !!ev.dunk, stuff: Math.random() < 0.6, luck: Math.random(), aim: V().set(gauss() * 0.08, gauss() * 0.08, gauss() * 0.08) };
    } else if ((ev.type === 'move' || ev.type === 'hop') && this.state === 'guard' && d < 3.2) {
      // every hop buys a little; sometimes he bites on the move and is a beat slower still
      if (ev.type === 'hop') this.fool = Math.max(this.fool, 0.1);
      if (Math.random() < (ev.type === 'hop' ? 0.45 : 0.36) * DEF.bite) this.fool = Math.max(this.fool, 0.12 + Math.random() * 0.16);
    } else if ((ev.type === 'move' || ev.type === 'hop') && this.state === 'off' && d < 7) {
      // a move pulls the eyes of the man off the ball, too
      if (Math.random() < 0.22 * DEF.bite) { this.watch.on = true; this.watch.until = this.time + 0.7 + Math.random() * 0.5; }
    } else if (ev.type === 'throw') {
      // a pass: he sees it leave a beat late, and whether he can do anything about it is partly luck
      const late = this.watch.on && this._man !== pl ? 0.12 : 0;
      this.passSee = { at: this.time + DEF.react * (0.75 + 0.5 * Math.random()) + this.fool * 0.5 + late, go: Math.random() < 0.3 * DEF.steal, roll: Math.random(), done: false };
    } else if (ev.type === 'catch') {
      this.board = null;
      this.shotSee = null;
      this.passSee = null;
      if (this.state !== 'hold') this.state = 'recover';
    }
  }

  // ----------------------------------------------------------------- brain ---
  _think(dt, pl, live) {
    const p = this.pos, h = HOOPS[this.hoop], g = this.goal;
    let cap = DEF.slide, face = this.heading, ff = null, free = false;
    this.accel = DEF.accel;
    this.seeSpeed = 0;
    const man = this._man, w = this.watch;
    const see = this._see(this.time - DEF.react - this.fool - (w.on ? 0.4 : 0));
    const sh = pl.shot, ly = pl.lay;
    const shooting = (!!sh && !sh.released) || (!!ly && !ly.released);
    const f = pl.mode === 'free' ? pl.free : null;
    // a pass in the air, and whether he has seen it yet: once he has, the ball is as good as where it is going
    const passAir = !!f && !!f.pass && !f.catchable && !f.away;
    const seen = passAir && (!this.passSee || this.time >= this.passSee.at);
    const on = man === (seen ? f.to : pl);                // his man has the ball, or it is on its way to him

    if (this.hasBall) this.state = 'hold';
    else if (!live) this.state = 'rest';
    else if (passAir) {
      if (seen) this.state = on ? 'close' : 'off';
      else if (this.state !== 'guard' && this.state !== 'recover' && this.state !== 'off' && this.state !== 'help') this.state = on ? 'recover' : 'off';
    }
    else if (pl.mode === 'free') {
      // his hand stays up through the release before he turns to find the ball
      const fresh = this.state === 'shot' && this.shotSee && pl.free && pl.free.shot && !pl.free.resolved && pl.free.t < 0.22;
      if (!fresh && this.state !== 'board') { this.state = 'board'; this.board = null; }
    }
    else if (shooting && this.shotSee && this.time >= this.shotSee.at && (on || this.state === 'shot' || this._joins(pl))) this.state = 'shot';
    else if (on) { if (this.state !== 'guard' && this.state !== 'recover') this.state = 'recover'; }
    else this.state = this._helps(dt, pl, h) ? 'help' : 'off';
    if (!shooting && pl.mode !== 'free') this.shotSee = null;
    // off the ball his eyes wander to it now and then, and his man is gone before he looks back
    if (this.state === 'off' && !passAir && !w.on && this.time >= w.next) { w.on = true; w.until = this.time + 0.9 + Math.random() * 0.8; }
    if (w.on && (this.time >= w.until || this.state !== 'off')) { w.on = false; w.next = this.time + (3.5 + 4.5 * Math.random()) / DEF.bite; }

    const st = this.state;
    this.handUp += ((st === 'shot' ? 1 : 0) - this.handUp) * damp(st === 'shot' ? 14 : 8, dt);

    if (st === 'guard' || st === 'recover') {
      const easeUp = shooting ? 0.7 : 1, lead = 0.12 * easeUp;
      const px = see.x + see.vx * lead, pz = see.z + see.vz * lead;
      let dx = h.cx - px, dz = h.cz - pz;
      const D = Math.max(Math.hypot(dx, dz), 0.01), rx = dx / D, rz = dz / D;
      // how much room he gives: more far from the rim, none on a post player
      let gap = 1.25 + 0.55 * smoothstep(7.6, 10.5, D) - 0.22 * smoothstep(4.6, 2.0, D);
      if (pl.posting) gap = 0.7;
      gap = Math.min(gap, Math.max(D - 0.8, 0.25));
      const reach = Math.min(D - gap, DEF.pickup);
      const capped = D - gap > DEF.pickup;
      // shaded a little toward the hand with the ball
      const bx = pl.ballPos.x - pl.pos.x, bz = pl.ballPos.z - pl.pos.z, bl = bx * rx + bz * rz;
      const ahead = (p.x - see.x) * rx + (p.z - see.z) * rz;            // > 0: he is on the rim side of the ball
      const off = Math.abs((p.x - see.x) * rz - (p.z - see.z) * rx);
      if (st === 'guard' && ahead < 0.1 && !capped) this.state = 'recover';
      else if (st === 'recover' && ((ahead > 0.5 && off < 0.9) || capped)) this.state = 'guard';
      const vr = see.vx * rx + see.vz * rz;
      if (this.state === 'guard') {
        g.x = h.cx - rx * reach + (bx - rx * bl) * 0.3;
        g.z = h.cz - rz * reach + (bz - rz * bl) * 0.3;
        face = Math.atan2(pl.pos.x - p.x, pl.pos.z - p.z);
        const k = reach / D;
        ff = _f.set((see.vx - rx * vr) * k + (capped ? 0 : rx * vr), 0, (see.vz - rz * vr) * k + (capped ? 0 : rz * vr)).multiplyScalar(easeUp);
        cap = -1;                                         // by direction: see below
        this.seeSpeed = Math.hypot(see.vx, see.vz);
        // a slide can't stay with a sprint: he opens his hips and runs with it, eyes still on the ball
        const open = smoothstep(4.7, 5.7, this.speed);
        if (open > 0 && this.speed > 0.5) face += angleDelta(face, Math.atan2(this.vel.x, this.vel.z)) * open * 0.8;
      } else {
        // beaten: turn and run to a spot ahead of him on his way to the rim
        const lead = Math.min(1.7, Math.max(D - 0.9, 0.3));
        g.x = see.x + rx * lead + see.vx * 0.22; g.z = see.z + rz * lead + see.vz * 0.22;
        cap = DEF.run;
        const tx = g.x - p.x, tz = g.z - p.z;
        face = Math.hypot(tx, tz) > 0.9 ? Math.atan2(tx, tz) : Math.atan2(pl.pos.x - p.x, pl.pos.z - p.z);
      }
    } else if (st === 'close') {
      // the ball is on its way to his man: out to where he will catch it, on the rim side of him
      const at = f.at || f.to.pos;
      const dx = h.cx - at.x, dz = h.cz - at.z, D = Math.max(Math.hypot(dx, dz), 0.01);
      const gap = Math.min(1.3, Math.max(D - 0.8, 0.25));
      g.x = at.x + dx / D * gap; g.z = at.z + dz / D * gap;
      // unless he can get to the pass first
      const pk = this._pick(pl, f);
      if (pk) { g.x = pk.x; g.z = pk.z; this._leapFor(pk); }
      const d = Math.hypot(g.x - p.x, g.z - p.z);
      cap = d > 1.6 || pk ? DEF.run : DEF.close;
      face = d > 1.6 && !pk ? Math.atan2(g.x - p.x, g.z - p.z) : Math.atan2(pl.ballPos.x - p.x, pl.ballPos.z - p.z);
    } else if (st === 'help') {
      // a drive that has beaten his partner: in front of it, a step or two short of the rim
      const sb = this._see(this.time - DEF.react, pl);
      const dx = h.cx - sb.x, dz = h.cz - sb.z, D = Math.max(Math.hypot(dx, dz), 0.01);
      const k = Math.min(2.0, Math.max(D - 1.3, 0.6));
      g.x = h.cx - dx / D * k; g.z = h.cz - dz / D * k;
      const d = Math.hypot(g.x - p.x, g.z - p.z);
      cap = d > 1.4 ? DEF.run * 0.9 : -1;
      this.seeSpeed = Math.hypot(sb.vx, sb.vz);
      face = Math.atan2(pl.pos.x - p.x, pl.pos.z - p.z);
    } else if (st === 'off') {
      // ball - you - man: sagged off his man toward the rim and toward the ball, seeing both
      const sb = this._see(this.time - DEF.react, pl);
      let bx = sb.x, bz = sb.z;
      if (seen) { const at = f.at || f.to.pos; bx = at.x; bz = at.z; }
      const mx = see.x + see.vx * 0.12, mz = see.z + see.vz * 0.12;
      const rx = h.cx - mx, rz = h.cz - mz, dR = Math.max(Math.hypot(rx, rz), 0.01);
      const ux = bx - mx, uz = bz - mz, dB = Math.max(Math.hypot(ux, uz), 0.01);
      // the nearer his man is to the rim, the less room he gets: a cutter is played body to body
      const tight = smoothstep(6.6, 3.4, dR);
      const a = Math.min(0.34 * dR, 2.5, Math.max(dR - 0.5, 0)) * (1 - 0.55 * tight), b = Math.min(0.2 * dB, 1.6) * (1 - 0.6 * tight);
      g.x = mx + rx / dR * a + ux / dB * b; g.z = mz + rz / dR * a + uz / dB * b;
      {
        // a step off the line of the pass, not standing on it: a hand in the lane, not his chest
        const lx = ux / dB, lz = uz / dB, qx = g.x - mx, qz = g.z - mz;
        const al = qx * lx + qz * lz, perp = qx * lz - qz * lx;
        if (al > 0 && al < dB) {
          if (Math.abs(perp) > 0.12) this.laneSide = Math.sign(perp);
          else if (!this.laneSide) this.laneSide = mz * lx > 0 ? 1 : -1;
          const add = this.laneSide * Math.max(Math.abs(perp), 0.95 - 0.4 * tight) - perp;
          g.x += lz * add; g.z -= lx * add;
        }
      }
      const d = Math.hypot(g.x - p.x, g.z - p.z);
      if (d > 2.4) this.chase = true; else if (d < 1.2) this.chase = false;
      this.seeSpeed = Math.hypot(see.vx, see.vz);
      cap = this.chase ? DEF.run : -1;
      ff = _f.set(see.vx * 0.8, 0, see.vz * 0.8);
      // chest open to both of them: his man off one shoulder, the ball off the other
      const tmx = man.pos.x - p.x, tmz = man.pos.z - p.z, tm = Math.hypot(tmx, tmz) || 1;
      const tbx = pl.ballPos.x - p.x, tbz = pl.ballPos.z - p.z, tb = Math.hypot(tbx, tbz) || 1;
      let fx = tmx / tm + tbx / tb, fz = tmz / tm + tbz / tb;
      if (w.on || Math.hypot(fx, fz) < 0.35) { fx = tbx; fz = tbz; }
      face = this.chase ? Math.atan2(g.x - p.x, g.z - p.z) : Math.atan2(fx, fz);
    } else if (st === 'shot') {
      const ss = this.shotSee, sx = pl.pos.x, sz = pl.pos.z;
      const d = Math.hypot(sx - p.x, sz - p.z);
      face = Math.atan2(sx - p.x, sz - p.z);
      cap = DEF.close;
      this.accel = DEF.closeAccel;
      if (ly) {
        // meet the drive at the rim if he is between it and the ball; otherwise chase
        const rb = ly.RB, dRB = Math.hypot(rb.x - p.x, rb.z - p.z);
        const inFront = (p.x - sx) * ly.dir.x + (p.z - sz) * ly.dir.z > -0.2;
        if (inFront && dRB < 3.4) {
          // beside the lane he is coming down, not under him: the hand does the work
          const lx = -ly.dir.z, lz = ly.dir.x, sd = (p.x - sx) * lx + (p.z - sz) * lz >= 0 ? 1 : -1;
          g.x = rb.x - ly.dir.x * 0.3 + lx * sd * 0.5; g.z = rb.z - ly.dir.z * 0.3 + lz * sd * 0.5;
        }
        else { g.x = sx + ly.dir.x * 0.9; g.z = sz + ly.dir.z * 0.9; }
        cap = DEF.run * 0.9;
        this.accel = DEF.accel;
        if (!ss.decided) {
          ss.decided = true;
          const pj = dRB < 2.8 || d < 1.6 ? (ly.dunk ? 0.5 : 0.62) : 0.2;
          if (Math.random() < pj * DEF.leap) ss.jumpAt = ss.t0 + ly.Tg + (ly.dunk ? DUNK.at : LAY.ideal + LAY.stroke + 0.04) - DEF.load - 0.33 + gauss() * 0.06;
        }
        if (ss.jumpAt !== null && this.time >= ss.jumpAt && !this.jmp && this.landT > 0.3 && d < 1.9 && ly.t < ly.Tl) { ss.jumpAt = null; this._jump(DEF.jump * 1.2); }
      } else if (sh) {
        const dx = h.cx - sx, dz = h.cz - sz, D = Math.max(Math.hypot(dx, dz), 0.01);
        g.x = sx + dx / D * 0.8; g.z = sz + dz / D * 0.8;
        if (!ss.decided) {
          ss.decided = true;
          let pj = d < 1.3 ? 0.5 : d < 2.1 ? 0.36 : d < 2.8 ? 0.12 : 0;
          if (sh.fade) pj *= 0.8;
          if (Math.random() < pj * DEF.leap) ss.jumpAt = Math.max(this.time, ss.t0 + 0.25 + gauss() * 0.06);
        }
        if (ss.jumpAt !== null && this.time >= ss.jumpAt && !this.jmp && this.landT > 0.3 && d < 2.3) { ss.jumpAt = null; this._jump(); }
      }
    } else if (st === 'board') {
      cap = this._board(dt, pl, h);
      face = Math.atan2(pl.ballPos.x - p.x, pl.ballPos.z - p.z);
    } else {
      // holding it, or the play is dead: stand there
      g.x = p.x; g.z = p.z;
      face = st === 'hold' ? this.heading : Math.atan2(pl.pos.x - p.x, pl.pos.z - p.z);
      free = true;
    }

    // --- how well a shot is being guarded right now
    let c = 0;
    if (live && shooting && !this.hasBall) {
      const sx = pl.pos.x, sz = pl.pos.z;
      const dx = p.x - sx, dz = p.z - sz, d = Math.max(Math.hypot(dx, dz), 0.01);
      const hx = h.cx - sx, hz = h.cz - sz, hl = Math.max(Math.hypot(hx, hz), 0.01);
      const front = (dx * hx + dz * hz) / (d * hl);                     // 1: right between shooter and rim
      const ang = 0.3 + 0.7 * smoothstep(-0.45, 0.35, front);
      c = saturate((1.75 - d) / 1.0) * ang * (0.5 + 0.42 * this.handUp + 0.08 * (this.jumpY > 0.1 ? 1 : 0));
    }
    this.contest = c;

    this._steer(dt, cap, face, ff, free);
  }

  /** Go after a ball that is in the air or on the floor. Returns his speed limit. */
  _board(dt, pl, h) {
    const p = this.pos, g = this.goal, f = pl.free, s = pl.sim.s;
    if (!f || f.away) { g.x = p.x; g.z = p.z; return DEF.slide; }
    let b = this.board;
    if (!b) b = this.board = { readAt: null, next: 0, pred: null, off: { x: gauss() * 0.16, z: gauss() * 0.16 }, jumps: Math.random() < 0.78, made: false };
    const liveShot = f.shot && !f.resolved;
    const known = !liveShot || f.touched;                // he can only read a shot once it comes off something
    const man = this._man;
    if (!known) {
      // box out: a step and a half in front of the rim, on his man's side
      const dx = man.pos.x - h.cx, dz = man.pos.z - h.cz, d = Math.max(Math.hypot(dx, dz), 0.01);
      const k = Math.min(1.7, Math.max(d - 0.8, 0.5));
      g.x = h.cx + dx / d * k; g.z = h.cz + dz / d * k;
      b.readAt = null;
      return man === pl ? DEF.slide : DEF.run * 0.8;
    }
    if (b.readAt === null) b.readAt = this.time + (liveShot ? 0.16 : 0.12);
    if (this.time < b.readAt) return DEF.slide;
    if (this.time >= b.next) {
      b.next = this.time + 0.08;
      b.pred = this._predict(s, b.pred);
    }
    const pr = b.pred;
    if (pr.made) { b.made = true; g.x = p.x; g.z = p.z; return DEF.slide; }
    g.x = pr.x + b.off.x; g.z = pr.z + b.off.z;
    const d = Math.hypot(pr.x - p.x, pr.z - p.z);
    // as a pair: whoever is nearer goes and gets it, the other keeps his man off it
    const pt = this.partner;
    if (pt && pt.state === 'board' && pt.board && pt.board.pred && !pt.board.pred.made && f.since < 1.6) {
      const his = Math.hypot(pr.x - pt.pos.x, pr.z - pt.pos.z);
      const mx = pr.x - man.pos.x, mz = pr.z - man.pos.z, md = Math.hypot(mx, mz);
      if ((his < d - 0.25 || (Math.abs(his - d) <= 0.25 && pt.id < this.id)) && md > 1.3) {
        g.x = man.pos.x + mx / md * 0.85; g.z = man.pos.z + mz / md * 0.85;
        return DEF.run * 0.85;
      }
    }
    if (b.jumps) this._leapFor(pr);
    return DEF.run * 0.9;
  }

  /** Leave the floor so the hands meet a ball that is above his reach on its way to him. */
  _leapFor(pr) {
    if (pr.need <= 0 || this.jmp || this.landT <= 0.35 || Math.hypot(pr.x - this.pos.x, pr.z - this.pos.z) >= 0.6) return;
    const v0 = DEF.jump, tUp = (v0 - Math.sqrt(Math.max(v0 * v0 - 19.62 * Math.min(pr.need, 0.5), 0))) / 9.81;
    if (pr.t - this.time <= DEF.load + tUp + 0.02) this._jump();
  }

  /** The shooter is not his man: is the shot close enough to be his business anyway? */
  _joins(pl) {
    if (this.state === 'help') return true;
    const p = this.pos, d = Math.hypot(pl.pos.x - p.x, pl.pos.z - p.z), ly = pl.lay;
    if (ly) return d < 1.9 || Math.hypot(ly.RB.x - p.x, ly.RB.z - p.z) < 2.3;
    return d < 2.0;
  }

  /** Has the ball beaten his partner on the way to the rim, with him placed to do something about it? */
  _helps(dt, pl, h) {
    const pt = this.partner, p = this.pos;
    let want = false;
    if (pt && (pl.mode === 'dribble' || pl.lay) && !pl.posting) {
      const sb = this._see(this.time - DEF.react, pl);
      const dx = h.cx - sb.x, dz = h.cz - sb.z, D = Math.max(Math.hypot(dx, dz), 0.01);
      const toRim = (sb.vx * dx + sb.vz * dz) / D;
      const beaten = pt.state === 'recover' || Math.hypot(h.cx - pt.pos.x, h.cz - pt.pos.z) > D - 0.15;
      const driving = !!pl.lay || (toRim > 2.2 && D < 7.4) || (D < 3.3 && toRim > -0.5);
      want = beaten && driving && Math.hypot(h.cx - p.x, h.cz - p.z) < D + 0.4;
    }
    this.helpT = want ? 0.4 : Math.max(0, this.helpT - dt);
    return this.helpT > 0;
  }

  /** A pass to his man that he can get to first: where to meet it. Not every pass is worth the gamble. */
  _pick(pl, f) {
    const ps = this.passSee;
    if (!ps || ps.done || !ps.go) return null;
    if (this.time >= (ps.next || 0)) { ps.next = this.time + 0.08; ps.pred = this._predict(pl.sim.s, ps.pred); }
    const pr = ps.pred;
    return pr.hit && pr.t - this.time < f.T - f.t - 0.06 ? pr : null;
  }

  /** Play the ball forward: where is the first place he could get his hands on it? */
  _predict(s, out) {
    const ps = this._ps, p = this.pos;
    Object.assign(ps, s);
    out = out || { made: false, hit: false, x: 0, y: 0, z: 0, t: 0, need: 0 };
    out.made = false; out.hit = false;
    const n = Math.round(PHYS_HZ * 1.7);
    for (let i = 1; i <= n; i++) {
      stepBall(ps, null);
      if (ps.scored) { out.made = true; return out; }
      if (i % 12) continue;
      if (ps.pend || ps.net) continue;
      const y = ps.y;
      const need = y <= DEF.reachStand ? 0 : y <= DEF.reachJump && ps.vy < 1.5 ? y - DEF.reachStand : -1;
      if (need < 0) continue;
      const tau = i / PHYS_HZ;
      const d = Math.hypot(ps.x - p.x, ps.z - p.z);
      if (d <= 0.4 + 5.6 * Math.max(0, tau - 0.1)) {
        out.x = ps.x; out.y = y; out.z = ps.z; out.t = this.time + tau; out.need = need; out.hit = true;
        return out;
      }
    }
    out.x = ps.x; out.y = ps.y; out.z = ps.z; out.t = this.time + 1.7; out.need = 0;
    return out;
  }

  _jump(v = DEF.jump) {
    this.jmp = { t: 0, v };
    this.events.push({ type: 'jump' });
  }

  // ------------------------------------------------------------------ body ---
  _steer(dt, cap, face, ff, free) {
    const p = this.pos, vel = this.vel, g = this.goal;
    const prev = _b.copy(vel);
    const j = this.jmp;
    const inAir = !!j && j.t >= DEF.load;
    const want = _a.set(g.x - p.x, 0, g.z - p.z);
    const dist = want.length();
    if (free || dist < 0.02) want.set(0, 0, 0);
    else {
      want.multiplyScalar(8);                     // closes most of the gap in a tenth of a second, if his legs allow
      if (ff) want.addScaledVector(ff, 0.85);
    }
    let top = cap;
    const wl = want.length();
    if (cap < 0) {
      // in his stance the limit depends on which way he has to go: sideways, forwards or back
      const fx = Math.sin(this.heading), fz = Math.cos(this.heading);
      const fw = wl > 1e-4 ? (want.x * fx + want.z * fz) / wl : 0, lat = Math.sqrt(Math.max(0, 1 - fw * fw));
      const along = fw > 0 ? DEF.creep : DEF.back;
      top = 1 / Math.sqrt((lat / DEF.slide) ** 2 + (fw / along) ** 2);
      top = Math.max(top, Math.min(DEF.run, this.seeSpeed) * smoothstep(4.4, 5.6, this.seeSpeed));
    }
    if (this.offBal > 0) top *= 0.45;
    if (this.landT < 0.2) top *= 0.5;
    if (j && !inAir) top *= 0.3;
    if (wl > top) want.multiplyScalar(top / wl);
    if (!inAir) {
      const dv = _c.subVectors(want, vel), dl = dv.length();
      // planting a foot to stop is quicker than getting going again
      const braking = vel.dot(want) < 0 || want.lengthSq() < vel.lengthSq() * 0.25;
      const acc = braking ? Math.max(this.accel, DEF.accel * 1.1) : this.accel;
      if (dl > 1e-6) vel.addScaledVector(dv, Math.min(1, acc * dt / dl));
    }
    p.addScaledVector(vel, dt);
    if (p.x > BOUNDS.x) { p.x = BOUNDS.x; vel.x = Math.min(vel.x, 0); }
    if (p.x < -BOUNDS.x) { p.x = -BOUNDS.x; vel.x = Math.max(vel.x, 0); }
    if (p.z > BOUNDS.zNear) { p.z = BOUNDS.zNear; vel.z = Math.min(vel.z, 0); }
    if (p.z < BOUNDS.zFar) { p.z = BOUNDS.zFar; vel.z = Math.max(vel.z, 0); }
    if (Math.abs(p.z) < 1.06 && Math.abs(p.x) > 15.1) { p.x = Math.sign(p.x) * 15.1; vel.x = 0; }
    this.speed = vel.length();

    const hsp = this.headingS;
    spring(hsp, hsp.x + angleDelta(hsp.x, face), inAir ? 5 : 12, dt);
    hsp.v = clamp(hsp.v, -12, 12);
    this.heading = hsp.x;
    if (dt > 0) this.acc.lerp(_e.subVectors(vel, prev).multiplyScalar(1 / dt), damp(11, dt));
    const sh = Math.sin(this.heading), ch = Math.cos(this.heading);
    this.velLocal.x = vel.x * ch - vel.z * sh; this.velLocal.z = vel.x * sh + vel.z * ch;
    this.accLocal.x = this.acc.x * ch - this.acc.z * sh; this.accLocal.z = this.acc.x * sh + this.acc.z * ch;
    const aMag = Math.hypot(this.accLocal.x, this.accLocal.z);
    if (aMag > 12 && this.speed > 1.5 && this._squeakCd <= 0 && !inAir) {
      this.events.push({ type: 'squeak', strength: saturate((aMag - 10) / 10) * 0.7 });
      this._squeakCd = 0.45 + Math.random() * 0.4;
    }
  }

  _moveBody(dt) {
    const j = this.jmp;
    this.landT += dt;
    this.jumpY = 0;
    if (j) {
      j.t += dt;
      const u = j.t - DEF.load;
      if (u > 0) {
        this.jumpY = j.v * u - 4.905 * u * u;
        if (this.jumpY <= 0 && u > 0.1) {
          this.jumpY = 0; this.jmp = null; this.landT = 0;
          this.events.push({ type: 'step', strength: 0.9 });
        }
      }
    }
  }

  // ------------------------------------------------- hands against the ball ---
  _touchBall(dt, pl) {
    const p = this.pos, b = pl.ballPos, f = pl.free;
    if (this.hasBall) return;
    const dxb = b.x - p.x, dzb = b.z - p.z, db = Math.hypot(dxb, dzb);
    const near = (key) => this.palmW[key].distanceTo(b);

    // --- a shot just out of the shooter's hand, or a dunk on its way to the rim
    const ly = pl.lay;
    if (pl.mode === 'free' && f && f.shot && !f.resolved && !f.touched && f.t < 0.3 && this.handUp > 0.5 && this.shotSee && !f.tipped) {
      const key = this.cHand > 0 ? 'L' : 'R';
      // a hand in the way is not always a hand on it: a clean release is hard to get to, a bad one is not
      const sh = pl.shot || pl.lay, zone = sh && sh.judge ? sh.judge.zone : 'red';
      let odds = (pl.lay ? { green: 0.25, yellow: 0.42, red: 0.65 } : { green: 0.07, yellow: 0.18, red: 0.45 })[zone];
      if (pl.shot && pl.shot.fade) odds *= 0.5;
      if (pl.shot && pl.shot.hook) odds *= 0.4;
      const got = near(key) < BALL_R + (pl.lay ? 0.19 : 0.075);        // fingers reach past the palm at the rim
      if (got && this.shotSee.luck >= odds * DEF.leap) f.tipped = true;        // fingertips: it changes nothing
      else if (got) {
        const s = pl.sim.s, vh = Math.hypot(s.vx, s.vz) || 1;
        const side = (Math.random() - 0.5) * 5;
        pl.deflect({ x: -s.vx * 0.45 + (-s.vz / vh) * side, y: 0.6 + Math.random() * 1.6, z: -s.vz * 0.45 + (s.vx / vh) * side },
          { x: gauss() * 6, y: gauss() * 6, z: gauss() * 6 });
        this.events.push({ type: 'block' });
        this.board = null;
        return;
      }
    }
    if (pl.mode === 'hands' && ly && ly.dunk && !ly.released && ly.t > ly.Tg + 0.12 && this.shotSee && this.shotSee.stuff && this.handUp > 0.5 && this.jumpY > 0.15) {
      const key = this.cHand > 0 ? 'L' : 'R';
      if (near(key) < BALL_R + 0.075) {
        const h = HOOPS[this.hoop], ox = b.x - h.cx, oz = b.z - h.cz, ol = Math.hypot(ox, oz) || 1;
        pl.stuff({ x: ox / ol * (2 + Math.random() * 2), y: 0.5 + Math.random(), z: oz / ol * (2 + Math.random() * 2) + (Math.random() - 0.5) * 3 },
          { x: gauss() * 5, y: gauss() * 5, z: gauss() * 5 });
        this.events.push({ type: 'block', stuff: true });
        this.board = null;
        return;
      }
    }

    // --- a pass going by: a body in the way stops it, a hand in the lane sometimes does
    const ps = this.passSee;
    if (pl.mode === 'free' && f && f.pass && !f.catchable && !f.away && ps && !ps.done && f.t > 0.04) {
      // going: he saw it leave and has gone for it; otherwise it has to hit him, or a hand that happens to be there
      const going = ps.go && this.time >= ps.at;
      const torso = db < 0.25 && b.y > this.jumpY + 0.5 && b.y < this.jumpY + 1.6;
      const hand = Math.min(near('L'), near('R')) < BALL_R + (going ? 0.17 : 0.07);
      if (torso || hand) {
        ps.done = true;
        if (!torso && going && ps.roll < 0.55) {
          // both hands on it: his ball
          this.hasBall = true;
          this.state = 'hold';
          this._toLocal(b.x, b.y, b.z, this.ballLocal);
          pl.takeAway();
          this.events.push({ type: 'secure', pick: true, high: b.y > 1.9 });
          return;
        }
        if (torso || going || ps.roll < 0.5) {
          const s = pl.sim.s, vh = Math.hypot(s.vx, s.vz) || 1, side = (Math.random() - 0.5) * 4;
          pl.tip({ x: s.vx * 0.3 + (-s.vz / vh) * side, y: 0.8 + Math.random() * 1.8, z: s.vz * 0.3 + (s.vx / vh) * side },
            { x: gauss() * 6, y: gauss() * 6, z: gauss() * 6 });
          this.events.push({ type: 'tip', torso, going });
          this.board = null;
          return;
        }
      }
    }

    // --- a swipe at the dribble
    const sw = this.swipe;
    if (sw) {
      sw.t += dt;
      if (!sw.hit && sw.t >= 0.13) {
        sw.hit = true;
        const ok = pl.mode === 'dribble' && !pl.shot && !pl.lay && db < 1.05;
        if (ok) {
          const ux = b.x - pl.pos.x, uz = b.z - pl.pos.z, ul = Math.hypot(ux, uz) || 1;
          const mx = p.x - pl.pos.x, mz = p.z - pl.pos.z, ml = Math.hypot(mx, mz) || 1;
          const exposed = (ux * mx + uz * mz) / (ul * ml);
          const moving = !!pl.mv && (pl.mv.phase === 'carry' || pl.mv.phase === 'flight');
          const chance = 0.24 + 0.2 * saturate(exposed) + (moving ? 0.22 : 0) + (pl.speed > 5.2 ? 0.1 : 0)
            - (pl.posting ? 0.14 : 0) + 0.14 * saturate((0.8 - db) / 0.4) - (exposed < -0.2 ? 0.3 : 0);
          if (Math.random() < chance) {
            const kx = ux / ul * 0.5 + mx / ml * 0.9, kz = uz / ul * 0.5 + mz / ml * 0.9, kl = Math.hypot(kx, kz) || 1;
            const sp = 2.4 + Math.random() * 1.8, wob = (Math.random() - 0.5) * 2.2;
            pl.strip({ x: kx / kl * sp - kz / kl * wob, y: 1.1 + Math.random() * 1.2, z: kz / kl * sp + kx / kl * wob }, { x: gauss() * 5, y: gauss() * 5, z: gauss() * 5 });
            this.events.push({ type: 'poke' });
            this.board = null;
          } else this.offBal = 0.4;
        } else this.offBal = 0.3;
      }
      if (sw.t >= 0.42) this.swipe = null;
    } else if (this.state === 'guard' && pl.mode === 'dribble' && !pl.shot && !pl.lay && this.calm <= 0 && this.stealCd <= 0 && !this.jmp && this.offBal <= 0 && db < 1.0 && b.y < 1.25) {
      const ux = b.x - pl.pos.x, uz = b.z - pl.pos.z, ul = Math.hypot(ux, uz) || 1;
      const mx = p.x - pl.pos.x, mz = p.z - pl.pos.z, ml = Math.hypot(mx, mz) || 1;
      const exposed = (ux * mx + uz * mz) / (ul * ml);
      const moving = !!pl.mv && (pl.mv.phase === 'carry' || pl.mv.phase === 'flight');
      // he reaches when the ball is on his side of the dribbler's body, or crossing in front of him
      const rate = DEF.stealRate * DEF.steal * (exposed > 0.15 ? 1 : moving ? 0.7 : 0.08) * (moving ? 1.7 : 1);
      if (Math.random() < rate * dt) {
        this._toLocal(b.x, b.y, b.z, _a);
        this.swipe = { t: 0, key: _a.x >= 0 ? 'L' : 'R', hit: false };
        this.stealCd = lerp(DEF.stealCd[0], DEF.stealCd[1], Math.random());
        this.events.push({ type: 'swipe' });
      }
    }

    // --- a ball nobody has: two hands on it and it is his
    if (pl.mode === 'free' && f && !f.away && !f.made) {
      const s = pl.sim.s;
      const liveShot = f.shot && !f.resolved;
      const fair = !s.pend && !s.net && !s.scored && (!liveShot || f.touched) && f.t > (f.grace || 0.2) && !(this.board && this.board.made);
      if (fair) {
        const reach = this.jumpY > 0.05 ? 0.42 : 0.74;
        const top = DEF.reachStand + this.jumpY + 0.06;
        if (db < reach && b.y < top && b.y > this.jumpY + 0.1) {
          this.hasBall = true;
          this.state = 'hold';
          this._toLocal(b.x, b.y, b.z, this.ballLocal);
          pl.takeAway();
          this.events.push({ type: 'secure', high: b.y > 1.9 });
        }
      }
    }
  }

  // ------------------------------------------------------------------ pose ---
  _pose(dt, pl) {
    const rig = this.rig, st = this.state, sp = this.speed;
    const j = this.jmp, inAir = !!j && j.t >= DEF.load;
    const airW = this.airW += ((inAir ? 1 : 0) - this.airW) * damp(26, dt);
    const running = st === 'recover' || (st === 'board' && sp > 3.2) || (st === 'shot' && sp > 4.6) || (st === 'guard' && sp > 5.0)
      || (st === 'close' && sp > 3.0) || ((st === 'off' || st === 'help') && (sp > 4.8 || (this.chase && sp > 3.0)));
    const runW = this.runW += ((running ? 1 : 0) - this.runW) * damp(8, dt);
    const tv = smoothstep(0.1, 0.7, sp);
    const rb = runW * smoothstep(2.4, 4.4, sp);
    const turn = Math.abs(this.headingS.v);
    const vEff = sp + turn * 0.2;
    const mb = smoothstep(0.12, 0.9, vEff);

    // --- gait: quick low shuffles in the stance, real strides when running
    const cadence = lerp(lerp(1.3, 1.25 + 0.3 * sp, tv), lerp(1.35, 0.85 + 0.15 * sp, tv), runW);
    const duty = lerp(lerp(0.62, 0.38, saturate(sp / 4.6)), curve([[0, 0.64], [1.5, 0.6], [3, 0.44], [4.7, 0.32], [7.1, 0.255]], sp), runW);
    const prevGait = this.gait;
    if (vEff > 0.06 && !j) this.gait = frac(this.gait + cadence * dt);
    const g = this.gait;
    if (tv > 0.25 && !j && (g < prevGait || (prevGait < 0.5 && g >= 0.5))) this.events.push({ type: 'step', strength: 0.3 + 0.4 * rb });

    // --- how low he sits and how far he leans
    const guardish = st === 'guard' || st === 'off' || st === 'help' || st === 'close' || (st === 'recover' && runW < 0.5);
    let dropT = st === 'rest' ? 0.07 : st === 'hold' ? 0.1 : st === 'shot' ? 0.1 : st === 'board' ? 0.15 : st === 'off' ? 0.17 : 0.215;
    dropT = lerp(dropT, 0.13, runW);
    let pitchT = st === 'rest' ? 0.08 : st === 'hold' ? 0.14 : st === 'shot' ? 0.1 : st === 'board' ? 0.14 : st === 'off' ? 0.27 : 0.36;
    pitchT = lerp(pitchT, 0.3 + clamp(this.accLocal.z * 0.014, -0.2, 0.24), runW);
    let om = 14;
    if (j && !inAir) { dropT = 0.31; om = 34; pitchT += 0.1; }
    else if (inAir) { dropT = 0.03; om = 40; pitchT = -0.02; }
    else if (this.landT < 0.2) { dropT = 0.24; om = 30; }
    if (this.swipe) pitchT += 0.12 * Math.sin(Math.PI * saturate(this.swipe.t / 0.42));
    const drop = spring(this.dropS, dropT, om, dt);
    const pitch = spring(this.pitchS, pitchT, 12, dt);
    const roll = spring(this.rollS, clamp(-this.accLocal.x * 0.018, -0.3, 0.3), 11, dt);

    const bobAmp = lerp(0.012, 0.034, rb);
    const hipY = this.hipRestY - drop - bobAmp * Math.cos(2 * TAU * g) * tv * (1 - airW);
    const gaitYaw = -lerp(0.03, 0.14, rb) * Math.cos(TAU * g) * tv;
    const gaitRoll = lerp(0.03, 0.05, rb) * Math.sin(TAU * g) * tv;
    const pelvis = rig.get('pelvis');
    pelvis.pos.set(-roll * 0.1, hipY, -Math.sin(pitch) * 0.3);
    pelvis.A.copy(qz(roll * 0.45 + gaitRoll, _q1)).multiply(qx(pitch * 0.34, _q2)).multiply(qy(gaitYaw, _q3));
    rig.setRel('spine', _q4.copy(qx(pitch * 0.36, _q1)).multiply(qy(-gaitYaw * 1.1, _q2)).multiply(qz(roll * 0.25 - gaitRoll * 0.8, _q3)));
    rig.setRel('chest', _q4.copy(qx(pitch * 0.30, _q1)).multiply(qy(-gaitYaw * 1.15, _q2)).multiply(qz(roll * 0.22 - gaitRoll * 0.5, _q3)));
    const chest = rig.get('chest');

    // --- eyes on the ball
    const bl = this._toLocal(pl.ballPos.x, pl.ballPos.y, pl.ballPos.z, _d);
    const bDist = Math.hypot(bl.x, bl.z);
    // off the ball his head is on his man, until the ball takes his eye
    const pf = pl.mode === 'free' ? pl.free : null, ps = this.passSee;
    const passSeen = !!pf && !!pf.pass && !pf.catchable && !pf.away && !!ps && this.time >= ps.at;
    let lx = bl.x, lz = bl.z;
    if (st === 'off' && !this.watch.on && !passSeen) { const ml = this._toLocal(this._man.pos.x, 0, this._man.pos.z, _e); lx = ml.x; lz = ml.z; }
    const look = st === 'hold' ? 0 : clamp(Math.atan2(lx, lz), -1.15, 1.15) * 0.85;
    const reach = passSeen && ps.go && !ps.done && bDist < 1.7 && !this.hasBall;
    this.reachW += ((reach ? 1 : 0) - this.reachW) * damp(reach ? 24 : 9, dt);
    const up = st === 'hold' ? 0 : clamp(Math.atan2(bl.y - 1.7, Math.max(bDist, 0.4)), -0.45, 0.95) * 0.6;
    const headYaw = spring(this.headYawS, look, 10, dt);
    this.lookUp += (up - this.lookUp) * damp(9, dt);
    const head = rig.get('head'), neck = rig.get('neck');
    head.A.copy(qy(headYaw, _q1)).multiply(qx(pitch * 0.1 - this.lookUp, _q2));
    neck.A.copy(chest.A).slerp(head.A, 0.5);
    rig.fk('neck');
    rig.fk('head');
    rig.follow('clavicle_L');
    rig.follow('clavicle_R');
    const shoulder = { L: rig.fk('upperarm_L'), R: rig.fk('upperarm_R') };

    // --- arms: where each wrist wants to be, eased so a change of mind never pops
    const sw = this.swipe;
    if (st === 'shot' && this.handUp < 0.3) this.cHand = bl.x >= 0 ? 1 : -1;
    if (this.hasBall) {
      // bring it down from where it was caught and chin it
      this.ballLocal.lerp(_e.set(0, 1.3 + this.hipRestY - 1 - drop + 0.1, 0.3), damp(9, dt));
    }
    for (const [key, s] of SIDES) {
      const hd = this.hand[key], S = shoulder[key];
      const t = _a, pole = _b;
      let rate = 16, qT = null;
      const ballSide = bl.x * s >= 0;
      if (this.hasBall) {
        // one hand on each side of it
        t.set(this.ballLocal.x + s * (BALL_R + 0.02), this.ballLocal.y - 0.02, this.ballLocal.z - 0.06);
        pole.set(s * 0.8, -0.5, -0.3);
        qT = basisQuat(_f.set(0, 0.35, 0.94), _n.set(-s, 0, 0), _q1).multiply(this.invHand[key]);
        rate = 30;
      } else if (st === 'rest') {
        t.set(s * 0.07, -0.53, 0.07).add(S);
        pole.set(s * 0.3, -0.3, -0.9);
      } else if (runW > 0.55 && st !== 'shot' && !(st === 'board' && inAir)) {
        // pumping
        const a = -Math.cos(TAU * g) * s;
        t.set(s * 0.05, lerp(-0.34, -0.3 + 0.07 * a, tv), lerp(0.2, 0.1 + 0.26 * a, tv)).add(S);
        pole.set(s * 0.22, -0.8, -0.55);
      } else if (st === 'shot') {
        if (s === this.cHand) {
          // the near hand goes up after the ball
          // into the path the ball will take to the rim, not onto the ball itself
          const aim = this.shotSee ? this.shotSee.aim : _e.set(0, 0, 0);
          const hp = HOOPS[this.hoop];
          this._toLocal(hp.cx, 0, hp.cz, _f);
          _f.sub(_e.set(bl.x, 0, bl.z)); _f.y = 0;
          const fl = _f.length() || 1;
          const lead = Math.min(0.36, fl * 0.5) / fl;
          _c.set(bl.x + _f.x * lead + aim.x, bl.y + 0.12 + aim.y, bl.z + _f.z * lead + aim.z).sub(S);
          const len = _c.length();
          const k = smoothstep(0.75, 1.7, len);
          _c.normalize().lerp(_e.set(s * 0.06, 0.93, 0.36), k).normalize();
          t.copy(S).addScaledVector(_c, lerp(Math.min(len - 0.09, this.armLen * 0.97), this.armLen * 0.96, k));
          pole.set(s * 0.5, -0.2, -0.85);
          qT = basisQuat(_f.set(0, 0.96, 0.28), _n.set(0, -0.28, 0.96), _q1).multiply(this.invHand[key]);
          rate = 22;
        } else {
          t.set(s * 0.3, -0.38, 0.3).add(S);
          pole.set(s * 0.7, -0.5, -0.5);
        }
      } else if (st === 'board') {
        if (inAir || (j && !inAir)) {
          // both hands to the ball
          _c.set(bl.x + s * 0.11, bl.y, bl.z).sub(S);
          const len = _c.length();
          const k = smoothstep(0.7, 1.5, len);
          _c.normalize().lerp(_e.set(s * 0.1, 0.95, 0.28), k).normalize();
          t.copy(S).addScaledVector(_c, lerp(Math.min(len - 0.08, this.armLen * 0.97), this.armLen * 0.95, k));
          pole.set(s * 0.6, -0.2, -0.8);
          qT = basisQuat(_f.set(0, 0.96, 0.28), _n.set(-s * 0.5, -0.2, 0.84), _q1).multiply(this.invHand[key]);
          rate = 24;
        } else {
          t.set(s * 0.2, 0.02, 0.33).add(S);
          pole.set(s * 0.8, -0.6, -0.3);
        }
      } else if (st === 'off') {
        // off the ball: arms out wide, in the way of a pass
        const wig = 0.02 * Math.sin(this.time * 5.2 + (s > 0 ? 0 : 2.1));
        t.set(s * 0.6, 1.16 - drop * 0.4 + wig, 0.2);
        pole.set(s * 0.5, -0.85, -0.3);
        qT = basisQuat(_f.set(s * 0.55, 0.6, 0.58), _n.set(0, -0.4, 0.92), _q1).multiply(this.invHand[key]);
      } else {
        // the stance: one hand low on the ball, the other out in the lane
        const wig = 0.025 * Math.sin(this.time * 6.5 + (s > 0 ? 0 : 2.1));
        if (ballSide) {
          t.set(s * 0.3 + clamp(bl.x - s * 0.3, -0.12, 0.12), 0.96 - drop * 0.5 + wig, 0.5);
          pole.set(s * 0.8, -0.5, -0.5);
          qT = basisQuat(_f.set(0, -0.2, 0.98), _n.set(0, -0.98, -0.2), _q1).multiply(this.invHand[key]);
        } else {
          t.set(s * 0.56, 1.28 - drop * 0.4 - wig, 0.2);
          pole.set(s * 0.5, -0.85, -0.3);
          qT = basisQuat(_f.set(s * 0.5, 0.75, 0.43), _n.set(0, -0.3, 0.95), _q1).multiply(this.invHand[key]);
        }
      }
      if (sw && sw.key === key) {
        // the swipe: out at the ball and straight back
        const k = Math.sin(Math.PI * saturate(sw.t / 0.34));
        _c.set(bl.x, Math.max(bl.y, 0.55), bl.z).sub(S);
        const len = _c.length();
        _c.multiplyScalar(Math.min(len, this.armLen * 0.98) / Math.max(len, 1e-3)).add(S);
        t.lerp(_c, k);
        rate = 44;
      }
      if (this.reachW > 0.01 && ballSide && !this.hasBall) {
        // a pass within reach: that hand goes out to it
        _c.set(bl.x, bl.y, bl.z).sub(S);
        const len = _c.length();
        _c.multiplyScalar(Math.min(len, this.armLen * 0.98) / Math.max(len, 1e-3)).add(S);
        t.lerp(_c, this.reachW);
        rate = 38;
      }
      if (!hd.set) { hd.t.copy(t); hd.p.copy(pole); hd.set = true; }
      hd.t.lerp(t, damp(rate, dt));
      hd.p.lerp(pole, damp(12, dt));
      this.armOver[key] = rig.solveLimb(`arm${key}`, hd.t, hd.p);
      const fore = rig.get(`forearm_${key}`), hb = rig.get(`hand_${key}`);
      _q2.copy(fore.A).multiply(qx(-0.2, _q3));
      if (qT) _q2.slerp(qT, 0.8);
      hd.q.slerp(_q2, damp(18, dt));
      hb.A.copy(hd.q);
      // palm, in the world, for everything that asks whether he got a hand on it
      _c.subVectors(hb.pos, fore.pos).normalize().multiplyScalar(0.09).add(hb.pos);
      this._toWorld(_c, this.palmW[key]);
    }

    // --- legs
    const vl = this.velLocal;
    if (sp > 0.25) {
      const k = damp(14, dt);
      this.stepDir.x += (vl.x / sp - this.stepDir.x) * k;
      this.stepDir.z += (vl.z / sp - this.stepDir.z) * k;
      const n = Math.hypot(this.stepDir.x, this.stepDir.z) || 1;
      this.stepDir.x /= n; this.stepDir.z /= n;
    }
    const stride = sp * duty / Math.max(cadence, 0.4);
    const liftH = lerp(0.045 + 0.018 * sp, 0.05 + 0.12 * rb, runW) * mb;
    const heelLift = (0.55 + 0.5 * rb) * tv * runW;
    const strike = 0.2 * (1 - 0.75 * rb) * tv * runW;
    const widthMove = lerp(clamp(0.2 + 0.035 * sp, 0.2, 0.34), lerp(0.115, 0.07, rb), runW);
    const base = st === 'rest' || st === 'hold' ? 0.16 : st === 'shot' ? 0.2 : 0.28;
    const load = j && !inAir ? 1 : 0;
    for (const [side, sgn, off] of [['L', 1, 0], ['R', -1, 0.5]]) {
      const ph = frac(g + off);
      let along, lift = 0, fpitch;
      if (ph < duty) {
        const t = ph / duty;
        along = stride * (0.5 - t);
        fpitch = -strike * (1 - smoothstep(0, 0.22, t)) + heelLift * smoothstep(0.55, 1, t);
      } else {
        const t = (ph - duty) / (1 - duty);
        const ease = t * t * t * (t * (t * 6 - 15) + 10);
        along = stride * (-0.5 + ease);
        lift = liftH * Math.pow(Math.sin(Math.PI * Math.pow(t, 0.8)), 1.2);
        fpitch = lerp(heelLift, -strike, smoothstep(0.15, 0.9, t));
      }
      const ix = sgn * base, iz = guardish ? 0.04 + sgn * 0.05 : 0.05;
      let fyaw = sgn * (guardish ? 0.3 : 0.16) * (1 - mb * runW);
      const mx = sgn * widthMove + this.stepDir.x * along;
      const mz = this.stepDir.z * along + lerp(0.03, 0.1, runW);
      let fx = lerp(ix, mx, mb), fz = lerp(iz, mz, mb);
      if (load) { fx = lerp(fx, sgn * 0.19, 0.6); lift = 0; fpitch = 0; }
      if (airW > 0.001) {
        // off the floor: legs long, toes down
        fx = lerp(fx, sgn * 0.14, airW); fz = lerp(fz, -0.03 + sgn * 0.03, airW);
        lift = lerp(lift, 0.03, airW); fpitch = lerp(fpitch, 0.7, airW); fyaw = lerp(fyaw, sgn * 0.1, airW);
      }
      const fy = this.ballRestY + lift + Math.max(0, -fpitch) * 0.12;
      const footQ = _q1.copy(qy(fyaw, _q2)).multiply(qx(fpitch, _q3));
      const ankle = _b.copy(this.ankleFromBall).applyQuaternion(footQ);
      ankle.x += fx; ankle.y += fy; ankle.z += fz;
      this.legOver[side] = rig.solveLimb(`leg${side}`, ankle, _c.set(sgn * (guardish ? 0.3 : 0.14) + this.stepDir.x * 0.25 * mb, 0, 1));
      rig.get(`foot_${side}`).A.copy(footQ);
      rig.get(`toe_${side}`).A.copy(footQ).multiply(qx(-Math.max(fpitch, 0) * 0.85, _q2));
      rig.fk(`toe_${side}`);
    }
    rig.apply();
  }
}
