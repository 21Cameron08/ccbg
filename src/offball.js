import { HOOPS } from './ballphys.js';
import { clamp } from './util.js';

// places to stand, measured from the rim: [out toward mid-court, across the floor], in metres
const SPOT = { corner: [0.75, 6.7], wing: [5.2, 5.2], slot: [7.1, 2.7] };
const RIM = [1.3, 1.0];                // where a cut ends: just in front of the rim, on the cutter's side
const RUN = 4.7;                       // his speed with the stick all the way over, not sprinting

/**
 * What the Orbiter without the ball does. Each step it turns the floor into a stick push
 * (`wish`, `sprint`) for him and says where he is headed (`dest`), so a pass can lead him there.
 *
 * He spaces the floor away from the ball, slides to a corner or lifts when the ball is driven,
 * cuts to the rim after giving the ball up, when the man guarding him turns his head to the
 * ball, or when nothing has happened for a while, and comes to meet a pass that is in the air
 * for him.
 */
export class OffBall {
  constructor() {
    this.wish = { x: 0, z: 0 };
    this.sprint = false;
    this.dest = { x: 0, z: 0 };
    this.enabled = true;
    this.reset(null);
  }

  /** me: who it is driving from now on. gave: he has just passed the ball to his teammate. */
  reset(me, gave = false) {
    this.me = me;
    this.hoop = null;
    this.mode = 'spot';              // 'spot' | 'cut' | 'clear'
    this.side = 0;                   // which side of the floor he works: +1 / -1 across; 0: not chosen yet
    this.sideH = 0;                  // the ball's side, with some give so it does not flicker
    this.spot = 'wing';
    this.dwell = 0;                  // how long the current spot has been his
    this.idle = 0;                   // how long the ball has sat on the perimeter with him settled
    this.nextCut = 6 + Math.random() * 3;
    this.drive = 0;                  // counts down after the last sign of a drive
    this.t = 0;
    this.give = gave ? 0.3 : -1;    // give and go: counts down to the cut
    this.crowded = false;            // the ball is standing on his spot
    this.lostT = 0;                  // how long the man guarding him has had his eyes on the ball
    this.cutCd = 0;                  // no two cuts back to back
    this.wish.x = this.wish.z = 0;
    this.sprint = false;
  }

  /** guard: the defender whose man he is, if anyone is guarding him. */
  update(dt, me, bh, guard = null) {
    if (me !== this.me) this.reset(me);
    this.cutCd = Math.max(0, this.cutCd - dt);
    const w = this.wish;
    w.x = w.z = 0;
    this.sprint = false;
    me.dest = null;
    if (!this.enabled || !bh) return;

    // the basket in play is the ball's; it changes ends only once the ball is well over half court
    const hi = bh._hoopIdx();
    if (this.hoop === null || (hi !== this.hoop && (bh.hoopLock !== null || Math.abs(bh.pos.x) > 1.5))) this.hoop = hi;
    const h = HOOPS[this.hoop];
    const world = (d, l, out) => { out.x = h.cx - h.sg * d; out.z = h.cz + l; return out; };
    const depth = (p) => (h.cx - p.x) * h.sg, lat = (p) => p.z - h.cz;
    const f = bh.mode === 'free' ? bh.free : null;
    const dBall = Math.hypot(bh.ballPos.x - me.pos.x, bh.ballPos.z - me.pos.z);

    // --- a pass in the air for him: be where it is going when it gets there
    if (f && f.pass && f.to === me && !f.catchable) {
      const at = f.at || me.pos, left = Math.max(f.T - f.t, 0.04);
      const dx = at.x - me.pos.x, dz = at.z - me.pos.z, d = Math.hypot(dx, dz);
      if (d > 0.12) {
        const need = d / left, mag = clamp(Math.pow(need / RUN, 1 / 1.4), 0.25, 1);
        w.x = dx / d * mag; w.z = dz / d * mag;
        this.sprint = need > RUN * 1.08;
      }
      this.idle = 0; this.give = -1; this.mode = 'spot'; this.dwell = 0;
      return;
    }
    // --- a ball rolling around near him is his to go and get
    if (f && f.catchable && !f.away && !f.pass && bh.ballPos.y < 1.6 && dBall < 3.6
      && dBall < Math.hypot(bh.ballPos.x - bh.pos.x, bh.ballPos.z - bh.pos.z)
      && (f.floor >= 1 || bh.ballVel.length() < 4)) {
      this._go(me, bh, bh.ballPos.x, bh.ballPos.z, 1, false);
      return;
    }

    // --- read the ball handler
    const hd = depth(bh.pos), hl = lat(bh.pos), hr = Math.hypot(h.cx - bh.pos.x, h.cz - bh.pos.z);
    const md = depth(me.pos), ml = lat(me.pos), mr = Math.hypot(h.cx - me.pos.x, h.cz - me.pos.z);
    if (Math.abs(hl) > 2.3) this.sideH = Math.sign(hl); else if (Math.abs(hl) < 1.2) this.sideH = 0;
    if (!this.side) this.side = Math.abs(ml) > 0.4 ? Math.sign(ml) : this.sideH ? -this.sideH : -1;
    const toRim = hr > 0.1 ? (bh.vel.x * (h.cx - bh.pos.x) + bh.vel.z * (h.cz - bh.pos.z)) / hr : 0;
    const shotUp = !!bh.shot || (!!f && f.shot && !f.resolved);
    const driving = !!bh.lay || (bh.mode === 'dribble' && ((toRim > 2.5 && hr < 8.5) || hr < 4.3));
    this.drive = driving ? 0.6 : Math.max(0, this.drive - dt);
    const drv = this.drive > 0;

    // --- cutting to the rim
    if (this.give >= 0 && this.mode === 'spot') {
      this.give -= dt;
      if (this.give < 0 && mr > 4.5 && !drv && !shotUp && bh.mode !== 'free') this._cut(ml);
    }
    if (this.mode === 'cut' || this.mode === 'clear') {
      this.t += dt;
      // the lane belongs to a drive or a shot: get out of it
      if (this.mode === 'cut' && (drv || shotUp)) { this.mode = 'clear'; this.t = 0; }
      const p = this.dest;
      if (this.mode === 'cut') {
        world(RIM[0], RIM[1] * this.side, p);
        const d = Math.hypot(p.x - me.pos.x, p.z - me.pos.z);
        this._go(me, bh, p.x, p.z, 1, false, 0.7);       // a hard run, not a sprint: there has to be time to hit him
        if (d < 0.75 || this.t > 3.2) {
          // nothing came: carry on through and out to the side away from the ball
          this.mode = 'clear'; this.t = 0;
          if (this.sideH) this.side = -this.sideH;
        }
        return;
      }
      world(SPOT.corner[0], SPOT.corner[1] * this.side, p);
      const d = Math.hypot(p.x - me.pos.x, p.z - me.pos.z);
      this._go(me, bh, p.x, p.z, 1, false);
      if (d < 1.4 || this.t > 4) { this.mode = 'spot'; this.spot = 'corner'; this.dwell = 0; this.idle = 0; this.nextCut = 6 + Math.random() * 3; }
      return;
    }

    // --- holding a spot: away from the ball, and out of the way of a drive
    let want = this.spot, side = this.side;
    if (drv) {
      // slide to the corner for the kick-out; if the drive is coming along his own baseline, lift behind it
      want = hl * side > 2.5 && hd < 3.6 ? 'wing' : 'corner';
    } else {
      if (this.sideH) side = -this.sideH;                  // the ball has picked a side: take the other one
      want = !this.sideH ? 'wing' : hd < 2.6 ? 'slot' : 'wing';
    }
    this.dwell += dt;
    if ((want !== this.spot || side !== this.side) && (this.dwell > 0.5 || drv)) { this.spot = want; this.side = side; this.dwell = 0; }
    const p = world(SPOT[this.spot][0], SPOT[this.spot][1] * this.side, this.dest);
    // never on top of the ball: if it has been dribbled over to him, give ground along the arc
    // (and stay there until the ball has properly gone away again)
    const near = Math.hypot(p.x - bh.pos.x, p.z - bh.pos.z);
    if (near < 3.6) this.crowded = true; else if (near > 4.8) this.crowded = false;
    if (this.crowded) {
      const alt = this.spot === 'corner' ? 'wing' : 'corner';
      world(SPOT[alt][0], SPOT[alt][1] * this.side, p);
      if (Math.hypot(p.x - bh.pos.x, p.z - bh.pos.z) < 3.6) world(SPOT.wing[0], -SPOT.wing[1] * this.side, p);
    }
    const d = Math.hypot(p.x - me.pos.x, p.z - me.pos.z);
    this._go(me, bh, p.x, p.z, d > 4 ? 1 : 0.72, d > 10);

    // his man has stopped watching him: go backdoor, now
    this.lostT = guard && guard.lost ? this.lostT + dt : 0;
    if (this.lostT > 0.22 && this.cutCd <= 0 && d < 2.5 && bh.mode === 'dribble' && !drv && !shotUp && hr > 4.6 && mr > 4.5) {
      this._cut(ml);
      return;
    }
    // a ball that just sits out top gets a backdoor cut sooner or later
    if (d < 0.6 && bh.mode === 'dribble' && !drv && !shotUp && hr > 5 && hr < 10.5 && mr > 4.5) {
      this.idle += dt;
      if (this.idle > this.nextCut) this._cut(ml);
    } else if (bh.mode !== 'dribble' || drv) this.idle = 0;
  }

  _cut(ml) {
    this.mode = 'cut';
    this.t = 0;
    this.idle = 0;
    this.give = -1;
    this.lostT = 0;
    this.cutCd = 3.5;
    if (Math.abs(ml) > 0.4) this.side = Math.sign(ml);
  }

  /** Stick push toward a point: eased in on arrival (never below `floor`), and bent around the ball handler. */
  _go(me, bh, x, z, mag, sprint, floor = 0) {
    me.dest = this.dest;
    this.dest.x = x; this.dest.z = z;
    const dx = x - me.pos.x, dz = z - me.pos.z, d = Math.hypot(dx, dz);
    const w = this.wish;
    if (d < 0.18) return;
    const m = mag * Math.max(clamp(d / 1.3, 0.22, 1), floor);
    w.x = dx / d * m; w.z = dz / d * m;
    const bx = me.pos.x - bh.pos.x, bz = me.pos.z - bh.pos.z, bd = Math.hypot(bx, bz);
    if (bd < 1.7 && bd > 0.01 && d > 0.6) {
      const k = (1 - bd / 1.7) * 1.4;
      w.x += bx / bd * k; w.z += bz / bd * k;
      const n = Math.hypot(w.x, w.z);
      if (n > 1) { w.x /= n; w.z /= n; }
    }
    this.sprint = sprint;
  }
}
