import * as THREE from 'three';
import { Rig, basisQuat, qx, qy, qz } from './rig.js';
import { DribbleCurve, BALL_R } from './dribble.js';
import { TAU, clamp, lerp, saturate, smoothstep, frac, angleDelta, damp, curve, spring } from './util.js';

export const SPEED = { walk: 1.6, run: 4.7, sprint: 7.1 };

// playable floor (hardwood incl. aprons) and things you can't run through
const BOUNDS = { x: 16.45, zNear: 8.75, zFar: -8.55 };
const OBSTACLES = [
  { x0: 15.45, x1: 18.0, z0: -0.72, z1: 0.72 },      // east stanchion base
  { x0: -18.0, x1: -15.45, z0: -0.72, z1: 0.72 },    // west stanchion base
];
const BODY_R = 0.34;

const V = () => new THREE.Vector3();
const Q = () => new THREE.Quaternion();
const _a = V(), _b = V(), _c = V(), _d = V(), _e = V();
const _q1 = Q(), _q2 = Q(), _q3 = Q(), _q4 = Q();
const UP = new THREE.Vector3(0, 1, 0);
const DOWN = new THREE.Vector3(0, -1, 0);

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
  }

  /** wish: desired move direction in world XZ scaled by stick deflection (|wish| <= 1). */
  update(dt, wish, sprint) {
    this.time += dt;
    this.events.length = 0;
    this._move(dt, wish, sprint);
    this._gaitAndDribble(dt);
    this._ball(dt);
    this._pose(dt, wish);
    this.group.position.copy(this.pos);
    this.group.rotation.y = this.heading;
  }

  // ------------------------------------------------------------ movement ---
  _move(dt, wish, sprint) {
    const mag = Math.min(1, Math.hypot(wish.x, wish.z));
    const top = sprint ? SPEED.sprint : SPEED.run;
    const target = _a.set(0, 0, 0);
    if (mag > 0.06) {
      const sp = top * Math.pow(mag, 1.4);
      target.set(wish.x / mag * sp, 0, wish.z / mag * sp);
    }
    const vel = this.vel;
    const prev = _b.copy(vel);
    const sp0 = vel.length();
    const dv = _c.subVectors(target, vel);
    // explosive first step that tapers toward top speed; hard brakes; sharp but not instant cuts
    const accel = lerp(17, 6.5, saturate(sp0 / SPEED.sprint));
    const brake = mag > 0.06 ? 18 : 15;
    const cut = lerp(15, 12.5, saturate(sp0 / SPEED.sprint));
    if (sp0 < 0.35) {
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
    if (mag <= 0.06 && vel.lengthSq() < 0.0025) vel.set(0, 0, 0);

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
    if (mag > 0.1) targetHeading = Math.atan2(wish.x, wish.z);
    else if (this.speed > 1.2) targetHeading = Math.atan2(vel.x, vel.z);
    const hs = this.headingS;
    const omega = lerp(15, 9.5, saturate(this.speed / SPEED.sprint));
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
    if (vEff > 0.06) this.gait = frac(this.gait + this.cadence * dt);
    if (this.travel > 0.25) {
      if (this.gait < prevGait) this.events.push({ type: 'step', strength: 0.4 + 0.6 * this.runBlend });
      else if (prevGait < 0.5 && this.gait >= 0.5) this.events.push({ type: 'step', strength: 0.4 + 0.6 * this.runBlend });
    }

    // dribble tempo: its own rhythm when standing, one bounce per stride when moving
    const sync = smoothstep(1.3, 3.0, sp);
    const period = clamp(lerp(0.66, 1 / this.cadence, sync), 0.47, 0.74);
    const hand = 0.80 + 0.05 * this.runBlend + 0.10 * this.sprintBlend;
    const contact = 0.38 - 0.05 * this.sprintBlend;
    const cv = this.curve;
    cv.set(Math.round(period * 400) / 400, Math.round(hand * 200) / 200, Math.round(contact * 200) / 200);
    const prev = this.dribble;
    // soft phase lock: ball meets the floor as the left (off-hand side) foot lands
    const want = this.gait + cv.pBounce;
    const pull = Math.sin(TAU * (want - this.dribble)) * 1.3 * sync;
    this.dribble = frac(this.dribble + (1 / cv.Treal + pull) * dt);
    cv.sample(this.dribble, this.sample);
    const crossed = (prev < cv.pBounce && this.dribble >= cv.pBounce) ||
      (prev > this.dribble && (prev < cv.pBounce || this.dribble >= cv.pBounce));
    if (crossed) {
      this.events.push({ type: 'bounce', strength: saturate(cv.vi / 9), pos: this.ballPos });
      this.lastBounce = this.time;
    }
  }

  // ------------------------------------------------------------- the ball ---
  _ball(dt) {
    const rb = this.runBlend, sb = this.sprintBlend;
    // where the dribble lives relative to the body (x: left+, z: forward+)
    let ax = lerp(-0.30, -0.31, rb) + 0.04 * sb;
    let az = 0.30 + 0.17 * rb + 0.17 * sb;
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
    const squash = 0.14 * Math.exp(-(dph * dph) / (0.02 * 0.02)) * saturate(cv.vi / 7);

    this.ballPrev.copy(this.ballPos);
    this.ballPos.set(this.pos.x + r * Math.sin(a), this.sample.y - BALL_R * squash, this.pos.z + r * Math.cos(a));
    if (dt > 0) this.ballVel.subVectors(this.ballPos, this.ballPrev).multiplyScalar(1 / dt);
    const ball = this.ball;
    ball.position.copy(this.ballPos);
    ball.scale.set(1 + squash * 0.5, 1 - squash, 1 + squash * 0.5);
    // roll with travel plus a little working spin off the fingers
    const hv = _a.set(this.ballVel.x, 0, this.ballVel.z);
    const hs = hv.length();
    if (hs > 0.05) {
      _b.crossVectors(UP, hv).normalize();
      ball.rotateOnWorldAxis(_b, hs * dt / BALL_R * 0.55);
    }
    _b.set(Math.cos(this.heading), 0, -Math.sin(this.heading));
    ball.rotateOnWorldAxis(_b, -2.2 * dt);
  }

  // ----------------------------------------------------------------- pose ---
  _pose(dt, wish) {
    const rig = this.rig;
    const g = this.gait, rb = this.runBlend, sb = this.sprintBlend, tv = this.travel, mb = this.moveBlend;
    const sp = this.speed;
    const cv = this.curve;

    // --- lean: into acceleration, banked into turns
    const basePitch = 0.30 - 0.05 * rb + 0.10 * sb;
    const pitch = spring(this.pitchS, basePitch + clamp(this.accLocal.z * 0.016, -0.24, 0.26), 11, dt);
    const roll = spring(this.rollS, clamp(-this.accLocal.x * 0.02, -0.34, 0.34), 11, dt);

    // --- pelvis
    const bobAmp = lerp(0.013, 0.036, rb);
    const bobShift = lerp(0, this.duty * 0.5 + 0.03, rb);
    const idleBob = -0.012 * Math.cos(TAU * (this.dribble - cv.pBounce)) * (1 - tv);
    const hipY = this.hipRestY - lerp(0.115, 0.128, rb) + 0.012 * sb
      - bobAmp * Math.cos(2 * TAU * (g - bobShift)) * tv + idleBob - Math.abs(roll) * 0.05;
    const gaitYaw = -lerp(0.07, 0.15, rb) * Math.cos(TAU * g) * tv;
    const gaitRoll = lerp(0.035, 0.05, rb) * Math.sin(TAU * g) * tv;
    const sway = 0.02 * Math.sin(TAU * g) * tv * (1 - 0.6 * rb);
    const pelvis = rig.get('pelvis');
    pelvis.pos.set(sway - roll * 0.10, hipY, -Math.sin(pitch) * 0.30);
    pelvis.A.copy(qz(roll * 0.45 + gaitRoll, _q1)).multiply(qx(pitch * 0.34, _q2)).multiply(qy(gaitYaw, _q3));

    // --- spine: counter-rotate the shoulders against the hips
    const dribTwist = -0.05 * Math.sin(TAU * (this.dribble - cv.pRelease * 0.5)) * (1 - 0.5 * rb);
    rig.setRel('spine', _q4.copy(qx(pitch * 0.36, _q1)).multiply(qy(-gaitYaw * 1.1 + dribTwist * 0.5, _q2)).multiply(qz(roll * 0.25 - gaitRoll * 0.8, _q3)));
    rig.setRel('chest', _q4.copy(qx(pitch * 0.30, _q1)).multiply(qy(-gaitYaw * 1.15 + dribTwist * 0.5, _q2)).multiply(qz(roll * 0.22 - gaitRoll * 0.5, _q3)));
    const chest = rig.get('chest');

    // --- head stays level and looks into the turn
    let look = 0;
    if (Math.hypot(wish.x, wish.z) > 0.1) look = clamp(angleDelta(this.heading, Math.atan2(wish.x, wish.z)), -0.9, 0.9) * 0.55;
    const headYaw = spring(this.headYawS, look, 9, dt);
    const head = rig.get('head'), neck = rig.get('neck');
    head.A.copy(qy(headYaw, _q1)).multiply(qx(pitch * 0.12 - 0.02, _q2)).multiply(qz(roll * 0.3, _q3));
    neck.A.copy(chest.A).slerp(head.A, 0.5);
    rig.fk('neck');
    rig.fk('head');

    // --- right arm: hand rides the ball
    rig.follow('clavicle_L');
    rig.follow('clavicle_R');
    const sh = Math.sin(this.heading), ch = Math.cos(this.heading);
    const dx = this.ballPos.x - this.pos.x, dz = this.ballPos.z - this.pos.z;
    const bx = dx * ch - dz * sh, bz = dx * sh + dz * ch;       // ball in model space
    const ballTop = this.ballPos.y + BALL_R;
    const fp = cv.flightProgress(this.dribble);
    const hover = cv.h + BALL_R - (0.10 + 0.05 * rb) * Math.sin(Math.PI * Math.pow(fp, 0.75));
    const palmYTarget = Math.max(ballTop, hover) + 0.014;
    // the palm sits exactly on the ball; only the wrist angle is smoothed
    const px = bx, pz = bz - 0.035 * rb, py = palmYTarget;
    if (dt > 0) {
      this.palmVy += ((py - this.palmPrevY) / dt - this.palmVy) * damp(26, dt);
      this.palmPrevY = py;
    }
    // wrist lags the stroke: fingers cock up on the catch, snap down on the push
    const alpha = clamp(0.12 - this.palmVy * 0.13, -0.35, 0.75);
    const handDir = _a.set(0.24, -Math.sin(alpha), Math.cos(alpha)).normalize();
    const wrist = _b.set(px, py + 0.016, pz).addScaledVector(handDir, -0.088);
    rig.solveLimb('armR', wrist, _c.set(-0.38, -0.30, -0.87));
    rig.get('hand_R').A.copy(basisQuat(handDir, DOWN, _q1)).multiply(this.invHand.R);

    // --- left arm: guard at rest, pumps opposite the legs on the move
    const s = -Math.cos(TAU * g);
    const shoulderL = rig.fk('upperarm_L');
    const ox = lerp(0.0, lerp(0.07, 0.03 - 0.07 * s, rb), tv);
    const oy = lerp(-0.37, lerp(-0.50, -0.31 + 0.08 * s, rb), tv);
    const oz = lerp(0.27, lerp(0.05 + 0.17 * s, 0.10 + 0.27 * s + 0.05 * sb * s, rb), tv);
    const tl = _b.set(ox, oy, oz).applyQuaternion(pelvis.A).add(shoulderL);
    rig.solveLimb('armL', tl, _c.set(lerp(0.34, 0.22, tv), lerp(-0.42, -0.8, tv), lerp(-0.84, -0.55, tv)));
    rig.get('hand_L').A.copy(rig.get('forearm_L').A).multiply(qx(-0.25, _q1));

    // --- legs: planted feet stay planted
    const vl = this.velLocal;
    if (sp > 0.25) {
      const k = damp(14, dt);
      this.stepDir.x += (vl.x / sp - this.stepDir.x) * k;
      this.stepDir.z += (vl.z / sp - this.stepDir.z) * k;
      const n = Math.hypot(this.stepDir.x, this.stepDir.z) || 1;
      this.stepDir.x /= n; this.stepDir.z /= n;
    }
    const stride = sp * this.duty / this.cadence;        // ground covered during one stance
    const liftH = (0.05 + 0.12 * rb + 0.09 * sb) * mb + 0.03 * (mb - tv);
    const strike = 0.22 * (1 - 0.75 * rb) * tv;
    const heelLift = (0.55 + 0.5 * rb) * tv;
    const width = lerp(0.115, 0.07, rb);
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
      // idle stance: athletic base, off-hand foot slightly forward
      const ix = sgn * 0.17, iz = sgn > 0 ? 0.20 : 0.06;
      const mx = sgn * width + this.stepDir.x * along;
      const mz = this.stepDir.z * along + 0.10;
      const fx = lerp(ix, mx, mb), fz = lerp(iz, mz, mb);
      const fyaw = sgn * 0.2 * (1 - mb);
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
