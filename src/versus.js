import { HOOPS } from './ballphys.js';

const HALF_L = 14.3256, HALF_W = 7.62;      // baseline and sideline
const R3 = 6.75, CORNER3 = 6.6;             // the arc, and where it runs straight into the corners
const CHECK = 8.3;                          // the ball is checked this far from the rim
const WING = [5.6, 5.4];                    // where the second Orbiter starts: out from the rim, across the floor
const TARGET = 11;

/**
 * One on one or two on two, half court at one basket. The Orbiters have the ball and the
 * user plays whichever of them has it; the defenders are the AI. Inside the arc is 1, outside
 * is 2. A possession ends with a basket, or with a defender coming up with the ball: a steal,
 * a pass picked off, a block they recover, a defensive rebound, or the ball going out of bounds.
 *
 * kind 'to11': the game is over when the Orbiters have 11. kind 'free': it never ends.
 */
export class Versus {
  /** offense: [the user's player, his teammate]. defense: [the man on the ball, his partner]. */
  constructor(offense, defense, hoop = 0) {
    this.offense = offense;
    this.defense = defense;
    this.O = [offense[0]];                  // who is on the floor for this game
    this.D = [defense[0]];
    this.two = false;
    this.hoop = hoop;
    this.active = false;
    this.kind = 'to11';
    this.phase = 'live';                    // 'live' | 'dead' | 'over'
    this.events = [];
    this.stats = this._blank();
    this.dead = null;
    this.wipe = 0;                          // 0..1: the cut between possessions
    this.loose = null;                      // why the ball is out of their hands: 'miss' | 'block' | 'poke' | 'pass' | 'tip'
    this.shot = null;
    this.fed = null;                        // the last pass caught: who threw it, who has it, how long ago
    this.looseT = 0;
    this._bumpCd = 0;
  }

  _blank() {
    return { pts: 0, poss: 0, stops: 0, fgm: 0, fga: 0, twos: 0, ast: 0, blocks: 0, steals: 0, dreb: 0, oreb: 0, outs: 0 };
  }

  get target() { return this.kind === 'to11' ? TARGET : 0; }

  /** The Orbiter the ball belongs to: in his hands, or out of them on a shot or a pass of his. */
  get bh() { return this.O.find((o) => o.mode !== 'off') || this.O[0]; }

  start(kind, two = false) {
    this.end();
    this.kind = kind;
    this.two = two;
    this.active = true;
    this.stats = this._blank();
    const n = two ? 2 : 1;
    this.O = this.offense.slice(0, n);
    this.D = this.defense.slice(0, n);
    this.D.forEach((d, i) => {
      d.hoop = this.hoop;
      d.id = i;
      d.group.visible = true;
      d.man = two ? this.O[i] : null;
      d.partner = two ? this.D[1 - i] : null;
    });
    for (const o of this.O) {
      o.hoopLock = this.hoop;
      o.feed = false;
      o.blockers = this.D;
    }
    this.wipe = 0;
    this._check(true);
  }

  /** Back to a gym with nobody guarding anybody. */
  end() {
    this.active = false;
    this.phase = 'live';
    this.dead = null;
    this.wipe = 0;
    for (const d of this.defense) {
      d.group.visible = false;
      d.hasBall = false;
      d.man = d.partner = null;
    }
    for (const o of this.offense) {
      o.hoopLock = null;
      o.feed = true;
      o.contest = 0;
      o.blockers = [];
    }
  }

  /** Ball at the top, its defender a step off it; the other two on a wing. */
  _check(fresh) {
    const h = HOOPS[this.hoop], [pl, mt] = this.O, [df, d2] = this.D;
    const face = h.sg > 0 ? Math.PI / 2 : -Math.PI / 2;
    for (const d of this.D) d.hasBall = false;
    if (fresh) this.stats.poss++;
    const bx = h.cx - h.sg * CHECK;
    pl.reset(bx, 0, face);
    df.reset(h.cx - h.sg * (CHECK - 1.7), 0, -face);
    if (mt) {
      // the wing changes sides every possession
      const side = this.stats.poss % 2 ? 1 : -1;
      const mx = h.cx - h.sg * WING[0], mz = h.cz + WING[1] * side;
      mt.reset(mx, mz, Math.atan2(bx - mx, -mz), true);
      // his man: off him toward the rim and the ball
      const rx = h.cx - mx, rz = h.cz - mz, dr = Math.hypot(rx, rz), ux = bx - mx, uz = -mz, du = Math.hypot(ux, uz);
      const a = Math.min(0.34 * dr, 2.5), b = Math.min(0.2 * du, 1.6);
      const x = mx + rx / dr * a + ux / du * b, z = mz + rz / dr * a + uz / du * b;
      d2.reset(x, z, Math.atan2((mx + bx) / 2 - x, mz / 2 - z));
    }
    for (const d of this.D) { d.calm = 1.0; d.update(0, pl, true); }
    this.phase = 'live';
    this.dead = null;
    this.loose = null;
    this.shot = null;
    this.fed = null;
    this.looseT = 0;
    this.events.push({ type: 'check', fresh });
  }

  /** Is a shot from here worth two? Both feet have to be behind the line. */
  isTwo(x, z) {
    const h = HOOPS[this.hoop];
    return Math.abs(z - h.cz) > CORNER3 + 0.12 || Math.hypot(x - h.cx, z - h.cz) > R3 + 0.12;
  }

  _call(text, tone = '') { this.events.push({ type: 'call', text, tone }); }

  _kill(then, fresh = true, hold = 1.45) {
    this.phase = 'dead';
    this.dead = { t: 0, w: 0, then, fresh, hold };
  }

  _stop(text) {
    this.stats.stops++;
    this._call(text, 'bad');
    this._kill('check');
  }

  update(dt) {
    this.events.length = 0;
    if (!this.active) return;
    const pl = this.bh, st = this.stats, O = this.O, D = this.D;
    const live = this.phase === 'live';
    let contest = 0;
    for (const d of D) {
      d.update(dt, pl, live);
      contest = Math.max(contest, d.contest);
    }
    for (const o of O) o.contest = live && o === pl ? contest : 0;
    this._bumpCd -= dt;
    for (const o of O) for (const d of D) this._collide(o, d, dt);
    if (D.length > 1) this._apart(D[0], D[1]);
    for (const d of D) {
      for (const ev of d.events) {
        if (ev.type === 'step' || ev.type === 'squeak') this.events.push({ type: 'sound', name: ev.type, strength: ev.strength });
      }
    }
    if (!live) {
      const d = this.dead;
      if (this.phase === 'dead') {
        d.t += dt;
        // wait for him to come down (or let go of the rim), then cut to the next check
        if (d.t >= d.hold && !O.some((o) => o.lay || o.shot)) {
          // the game-winner needs no cut: the final screen comes up over the floor as it stands
          if (d.then === 'over') { this.phase = 'over'; this.events.push({ type: 'over' }); return; }
          d.w += dt / 0.16;
        }
        this.wipe = Math.min(d.w, 1);
        if (d.w >= 1) this._check(d.fresh);
      }
      return;
    }
    this.wipe = Math.max(0, this.wipe - dt / 0.24);
    if (this.fed) this.fed.t += dt;

    for (const o of O) {
      for (const ev of o.events) {
        if (ev.type === 'shotStart') {
          // a basket soon after a pass is the passer's too
          const fed = this.fed && this.fed.to === o && this.fed.t < 3.5;
          this.shot = { two: this.isTwo(o.pos.x, o.pos.z), dunk: !!ev.dunk, layup: !!ev.layup, fed };
        } else if (ev.type === 'release') {
          st.fga++;
        } else if (ev.type === 'throw') {
          this.loose = 'pass';
        } else if (ev.type === 'strip' || ev.type === 'tipped' || ev.type === 'blocked') {
          this.fed = null;
        } else if (ev.type === 'result') {
          if (ev.made) {
            const two = !!(this.shot && this.shot.two), fed = !!(this.shot && this.shot.fed);
            st.pts += two ? 2 : 1; st.fgm++; if (two) st.twos++;
            if (fed) st.ast++;
            this._call(two ? '+2' : '+1', 'good');
            this.events.push({ type: 'scored', two, assist: fed });
            const won = this.target && st.pts >= this.target;
            this._kill(won ? 'over' : 'check', true, won ? 1.9 : 1.45);
          } else if (!this.loose) this.loose = 'miss';
        } else if (ev.type === 'catch') {
          if (this.loose === 'miss') { st.oreb++; this._call('OFFENSIVE REBOUND'); }
          this.fed = ev.pass ? { to: o, t: 0 } : null;
          this.loose = null;
          this.looseT = 0;
        }
      }
    }
    if (this.phase !== 'live') return;

    for (const d of D) {
      for (const ev of d.events) {
        if (ev.type === 'block') {
          st.blocks++; this.loose = 'block';
          this._call(ev.stuff ? 'STUFFED' : 'BLOCKED', 'bad');
          this.events.push({ type: 'sound', name: 'slap', strength: 1 });
        } else if (ev.type === 'poke') {
          this.loose = 'poke';
          this._call('KNOCKED LOOSE', 'bad');
          this.events.push({ type: 'sound', name: 'slap', strength: 0.7 });
        } else if (ev.type === 'tip') {
          this.loose = 'tip';
          this._call('TIPPED', 'bad');
          this.events.push({ type: 'sound', name: 'slap', strength: 0.7 });
        } else if (ev.type === 'secure') {
          if (ev.pick) { st.steals++; this._stop('PICKED OFF'); }
          else if (this.loose === 'poke' || this.loose === 'tip' || this.loose === 'pass') { st.steals++; this._stop('STEAL'); }
          else if (this.loose === 'block') this._stop('BLOCK AND RECOVER');
          else { st.dreb++; this._stop('DEFENSIVE REBOUND'); }
          this.events.push({ type: 'sound', name: 'slap', strength: 0.5 });
          return;
        }
      }
    }

    // --- lines
    const p = pl.pos, f = pl.free;
    const outX = HALF_L + 0.08, outZ = HALF_W + 0.08;
    if (pl.mode !== 'free' && !pl.airborne && !pl.lay && (Math.abs(p.z) > outZ || Math.abs(p.x) > outX)) {
      st.outs++;
      this._stop('OUT OF BOUNDS');
      return;
    }
    if (pl.mode === 'free' && f && !f.away && !(f.shot && !f.resolved)) {
      this.looseT += dt;
      const b = pl.ballPos;
      const over = Math.max(Math.abs(b.z) - HALF_W, Math.abs(b.x) - HALF_L);
      const out = (over > 0.2 && b.y < 0.7) || over > 1.3 || this.looseT > 7;
      if (out) {
        if (this.loose === 'block' || this.loose === 'poke' || this.loose === 'tip') {
          // off the defense: the same possession starts again
          this._call('OUT ON THE DEFENSE', 'good');
          this._kill('check', false, 1.1);
        } else { st.outs++; this._stop('OUT OF BOUNDS'); }
      }
    } else this.looseT = 0;
  }

  /** Two bodies can't share a spot. Running into a set defender costs the runner his speed. */
  _collide(pl, df, dt) {
    if (pl.lay && pl.lay.hang) return;
    const dx = pl.pos.x - df.pos.x, dz = pl.pos.z - df.pos.z;
    const d = Math.hypot(dx, dz), R = 0.6;
    if (d >= R || d < 1e-4) return;
    const nx = dx / d, nz = dz / d, pen = R - d;
    const air = pl.airborne;
    // who gives ground: a man in the air keeps his line, a post player moves his man, a dribbler
    // who runs into his man mostly bounces off, and one who is standing there holds his spot
    const vn = pl.vel.x * nx + pl.vel.z * nz;
    const wp = air ? 0 : pl.posting ? 0.4 : 0.25 + 0.37 * Math.min(1, Math.max(0, -vn / 2.5));
    pl.pos.x += nx * pen * wp; pl.pos.z += nz * pen * wp;
    df.pos.x -= nx * pen * (1 - wp); df.pos.z -= nz * pen * (1 - wp);
    if (vn < 0 && !air) {
      pl.vel.x -= nx * vn * 0.85; pl.vel.z -= nz * vn * 0.85;
      // a chest in the way is not something to slide around at full speed
      const drag = Math.exp(-7 * dt * Math.min(1, -vn / 2));
      pl.vel.x *= drag; pl.vel.z *= drag;
    }
    const vd = df.vel.x * nx + df.vel.z * nz;
    if (vd > 0) { df.vel.x -= nx * vd; df.vel.z -= nz * vd; }
    if (vn < -1.5) {
      df.vel.x += nx * vn * 0.3; df.vel.z += nz * vn * 0.3;
      if (this._bumpCd <= 0) {
        this._bumpCd = 0.5;
        this.events.push({ type: 'sound', name: 'bump', strength: Math.min(1, -vn / 6) });
      }
    }
    if (!(pl.lay && pl.lay.hang)) { pl.group.position.x = pl.pos.x; pl.group.position.z = pl.pos.z; }
    df.group.position.x = df.pos.x; df.group.position.z = df.pos.z;
  }

  /** Two defenders after the same thing end up shoulder to shoulder, not in the same spot. */
  _apart(a, b) {
    const dx = a.pos.x - b.pos.x, dz = a.pos.z - b.pos.z, d = Math.hypot(dx, dz), R = 0.62;
    if (d >= R || d < 1e-4) return;
    const k = (R - d) / 2 / d;
    a.pos.x += dx * k; a.pos.z += dz * k;
    b.pos.x -= dx * k; b.pos.z -= dz * k;
    a.group.position.x = a.pos.x; a.group.position.z = a.pos.z;
    b.group.position.x = b.pos.x; b.group.position.z = b.pos.z;
  }
}
