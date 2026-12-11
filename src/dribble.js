import { clamp } from './util.js';

export const BALL_R = 0.1193;
const G = 9.81;
const RESTITUTION = 0.8;

/**
 * Vertical motion of a controlled dribble as a function of phase.
 *
 * One cycle (phase 0..1): the hand rides the ball for `contact` of the cycle
 * (catch -> cushion up -> push down), then the ball is in free flight under
 * gravity: down to the floor, bounce, and back up to the hand. The push
 * speed is solved so the flight takes exactly the remaining time, which keeps
 * the bounce physically plausible at any tempo.
 */
export class DribbleCurve {
  constructor() {
    this.set(0.68, 0.8, 0.36);
  }

  set(period, handHeight, contact) {
    if (period === this.T && handHeight === this.h && contact === this.c) return;
    this.T = period; this.h = handHeight; this.c = contact;
    const drop = handHeight - BALL_R;
    const flight = period * (1 - contact);
    const e = RESTITUTION;
    // slowest push that still lets the ball climb back to the hand
    const vMin = Math.sqrt(2 * G * drop * (1 - e * e)) / e;
    const times = (vd) => {
      const td = (-vd + Math.sqrt(vd * vd + 2 * G * drop)) / G;
      const vi = vd + G * td;
      const vu = e * vi;
      const disc = Math.max(vu * vu - 2 * G * drop, 0);
      const tu = (vu - Math.sqrt(disc)) / G;
      return { td, tu, vu, vi, vc: Math.sqrt(disc) };
    };
    let lo = vMin * 1.0005, hi = 30;
    let r = times(lo);
    if (r.td + r.tu > flight) {
      for (let i = 0; i < 28; i++) {
        const mid = (lo + hi) / 2;
        r = times(mid);
        if (r.td + r.tu > flight) lo = mid; else hi = mid;
      }
      this.vd = (lo + hi) / 2;
      r = times(this.vd);
    } else {
      this.vd = lo;     // tempo too slow for a real bounce: use the floatiest one
    }
    this.td = r.td; this.tu = r.tu; this.vu = r.vu; this.vi = r.vi; this.vc = r.vc;
    this.tc = Math.max(period - r.td - r.tu, 0.08);
    this.Treal = this.tc + r.td + r.tu;
    this.pRelease = this.tc / this.Treal;
    this.pBounce = (this.tc + this.td) / this.Treal;
  }

  /** Ball centre height and vertical velocity at phase p (0..1). */
  sample(p, out) {
    const t = p * this.Treal;
    const { tc, td, h, vd, vu, vc } = this;
    if (t < tc) {
      // hand contact: cubic hermite from (h, +vc) to (h, -vd)
      const s = t / tc;
      const m0 = vc * tc, m1 = -vd * tc;
      out.y = h + m0 * (s - 2 * s * s + s * s * s) + m1 * (-s * s + s * s * s);
      out.vy = (m0 * (1 - 4 * s + 3 * s * s) + m1 * (-2 * s + 3 * s * s)) / tc;
      out.contact = 1;
    } else if (t < tc + td) {
      const u = t - tc;
      out.y = h - vd * u - 0.5 * G * u * u;
      out.vy = -vd - G * u;
      out.contact = 0;
    } else {
      const u = t - tc - td;
      out.y = BALL_R + vu * u - 0.5 * G * u * u;
      out.vy = vu - G * u;
      out.contact = 0;
    }
    out.y = Math.max(out.y, BALL_R);
    return out;
  }

  /** 0..1 progress through the free-flight part of the cycle (0 while in hand). */
  flightProgress(p) {
    return clamp((p - this.pRelease) / (1 - this.pRelease), 0, 1);
  }
}
