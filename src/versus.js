import { HOOPS } from './ballphys.js';

const HALF_L = 14.3256, HALF_W = 7.62;      // baseline and sideline
const R3 = 6.75, CORNER3 = 6.6;             // the arc, and where it runs straight into the corners
const CHECK = 8.3;                          // the ball is checked this far from the rim
const TARGET = 11;

/**
 * One on one, half court at one basket. The ball handler is the user; the defender is the AI.
 * Inside the arc is 1, outside is 2. A possession ends with a basket, or with the defender
 * coming up with the ball: a steal, a block he recovers, a defensive rebound, or the ball
 * handler stepping out of bounds.
 *
 * kind 'to11': the game is over when the ball handler has 11. kind 'free': it never ends.
 */
export class Versus {
  constructor(player, defender, hoop = 0) {
    this.player = player;
    this.defender = defender;
    this.hoop = hoop;
    this.active = false;
    this.kind = 'to11';
    this.phase = 'live';                    // 'live' | 'dead' | 'over'
    this.events = [];
    this.stats = this._blank();
    this.dead = null;
    this.wipe = 0;                          // 0..1: the cut between possessions
    this.loose = null;                      // why the ball is loose: 'miss' | 'block' | 'poke'
    this.shot = null;
    this.looseT = 0;
    this._bumpCd = 0;
  }

  _blank() {
    return { pts: 0, poss: 0, stops: 0, fgm: 0, fga: 0, twos: 0, blocks: 0, steals: 0, dreb: 0, oreb: 0, outs: 0 };
  }

  get target() { return this.kind === 'to11' ? TARGET : 0; }

  start(kind) {
    this.kind = kind;
    this.active = true;
    this.stats = this._blank();
    this.defender.hoop = this.hoop;
    this.defender.group.visible = true;
    this.player.hoopLock = this.hoop;
    this.player.feed = false;
    this.player.blockers = [this.defender];
    this.wipe = 0;
    this._check(true);
  }

  /** Back to a gym with nobody guarding anybody. */
  end() {
    this.active = false;
    this.phase = 'live';
    this.dead = null;
    this.wipe = 0;
    this.defender.group.visible = false;
    this.defender.hasBall = false;
    this.player.hoopLock = null;
    this.player.feed = true;
    this.player.contest = 0;
    this.player.blockers = [];
  }

  /** Ball at the top, defender a step off it. */
  _check(fresh) {
    const h = HOOPS[this.hoop], pl = this.player, df = this.defender;
    const face = h.sg > 0 ? Math.PI / 2 : -Math.PI / 2;
    df.hasBall = false;
    pl.reset(h.cx - h.sg * CHECK, 0, face);
    df.reset(h.cx - h.sg * (CHECK - 1.7), 0, -face);
    df.calm = 1.0;
    df.update(0, pl, true);
    this.phase = 'live';
    this.dead = null;
    this.loose = null;
    this.shot = null;
    this.looseT = 0;
    if (fresh) this.stats.poss++;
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
    const pl = this.player, df = this.defender, st = this.stats;
    const live = this.phase === 'live';
    df.update(dt, pl, live);
    pl.contest = live ? df.contest : 0;
    this._bumpCd -= dt;
    this._collide(dt);
    for (const ev of df.events) {
      if (ev.type === 'step' || ev.type === 'squeak') this.events.push({ type: 'sound', name: ev.type, strength: ev.strength });
    }
    if (!live) {
      const d = this.dead;
      if (this.phase === 'dead') {
        d.t += dt;
        // wait for him to come down (or let go of the rim), then cut to the next check
        if (d.t >= d.hold && !pl.lay && !pl.shot) {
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

    for (const ev of pl.events) {
      if (ev.type === 'shotStart') {
        this.shot = { two: this.isTwo(pl.pos.x, pl.pos.z), dunk: !!ev.dunk, layup: !!ev.layup };
      } else if (ev.type === 'release') {
        st.fga++;
      } else if (ev.type === 'result') {
        if (ev.made) {
          const two = !!(this.shot && this.shot.two);
          st.pts += two ? 2 : 1; st.fgm++; if (two) st.twos++;
          this._call(two ? '+2' : '+1', 'good');
          this.events.push({ type: 'scored', two });
          const won = this.target && st.pts >= this.target;
          this._kill(won ? 'over' : 'check', true, won ? 1.9 : 1.45);
        } else if (!this.loose) this.loose = 'miss';
      } else if (ev.type === 'catch') {
        if (this.loose === 'miss') { st.oreb++; this._call('OFFENSIVE REBOUND'); }
        this.loose = null;
        this.looseT = 0;
      }
    }
    if (this.phase !== 'live') return;

    for (const ev of df.events) {
      if (ev.type === 'block') {
        st.blocks++; this.loose = 'block';
        this._call(ev.stuff ? 'STUFFED' : 'BLOCKED', 'bad');
        this.events.push({ type: 'sound', name: 'slap', strength: 1 });
      } else if (ev.type === 'poke') {
        this.loose = 'poke';
        this._call('KNOCKED LOOSE', 'bad');
        this.events.push({ type: 'sound', name: 'slap', strength: 0.7 });
      } else if (ev.type === 'secure') {
        if (this.loose === 'poke') { st.steals++; this._stop('STEAL'); }
        else if (this.loose === 'block') this._stop('BLOCK AND RECOVER');
        else { st.dreb++; this._stop('DEFENSIVE REBOUND'); }
        this.events.push({ type: 'sound', name: 'slap', strength: 0.5 });
        return;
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
        if (this.loose === 'block' || this.loose === 'poke') {
          // off the defender: the same possession starts again
          this._call('OUT ON THE DEFENSE', 'good');
          this._kill('check', false, 1.1);
        } else { st.outs++; this._stop('OUT OF BOUNDS'); }
      }
    } else this.looseT = 0;
  }

  /** Two bodies can't share a spot. Running into a set defender costs the runner his speed. */
  _collide(dt) {
    const pl = this.player, df = this.defender;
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
}
