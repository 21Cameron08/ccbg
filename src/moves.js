import { BALL_R } from './dribble.js';

const G = 9.81;

/**
 * Hand-switching dribble moves: one hard bounce from the ball hand to the other.
 * Points are in the player's own frame for a ball in the LEFT hand
 * (x: left+, y: up, z: forward+); mirror x for the right hand.
 *  carry:  seconds the hand takes to bring the ball to the release point p0
 *  down:   seconds from release to the floor (the push speed is solved from it)
 *  p1:     where the other hand meets the ball
 *  f / rf: finger direction of the pushing / receiving hand
 *  ctrl:   the carry bends around this point (so the ball goes round the hip, not through it)
 *  fwd:    how far the whole move slides forward at a run / sprint
 *  ahead:  how far the ball is pushed out in front of the feet at a run / sprint
 *  gait:   stride phase (0 = left foot strike) wanted at the bounce for a left-hand ball,
 *          so the legs are out of the ball's way; the player stutter-steps to hit it
 *  cap:    top speed while the move is on
 */
export const MOVE = {
  cross: {
    // low and out in front of the knees
    carry: 0.10, down: 0.105, fwd: [0.06, 0.10], ahead0: 0.10, ahead: [0.24, -0.16], gait: null, cap: null,
    p0: [0.28, 0.64, 0.50], p1: [-0.37, 0.70, 0.50], f: [-0.1, -0.25, 1], rf: [0.24, -0.1, 1],
    crouch: 0.09, pitch: 0.10, yaw: -0.10, roll: -0.07, sway: -0.045,
  },
  legs: {
    // in front of the back knee, behind the front shin, out under the front thigh
    carry: 0.13, down: 0.10, fwd: [0, 0], ahead0: 0, ahead: [0, 0], gait: 0.39, cap: 3.0,
    p0: [0.27, 0.60, 0.28], p1: [-0.36, 0.68, -0.12],
    // on the move the body all but runs over the ball
    p0r: [0.27, 0.60, 0.54], p1r: [-0.36, 0.68, -0.16],
    f: [-0.25, -0.3, 1], rf: [0.1, -0.75, -0.6],
    crouch: 0.12, pitch: -0.05, yaw: -0.16, roll: 0.0, sway: 0,
  },
  back: {
    carry: 0.18, down: 0.11, fwd: [0, 0], ahead0: 0, ahead: [0, 0], gait: 0.58, cap: 5.2,
    p0: [0.25, 0.76, -0.30], p1: [-0.40, 0.74, -0.12], ctrl: [0.52, 0.78, 0.0],
    // on the run it wraps right around the hips and is pushed ahead to the far hand
    p0r: [-0.02, 0.84, -0.31], p1r: [-0.45, 0.78, 0.28], ctrlr: [0.75, 0.8, -0.30],
    f: [-0.4, -0.3, -0.85], rf: [0.15, -0.65, -0.7],
    crouch: 0.07, pitch: -0.13, yaw: 0.30, roll: 0.0, sway: -0.03,
  },
};

/** One push-bounce-rise: from height y0 to the floor in `down` seconds, then up to y1. */
export function solveBounce(y0, y1, down, e = 0.8) {
  const vd = Math.max((y0 - BALL_R - 0.5 * G * down * down) / down, 0);
  const vi = vd + G * down;
  const vu = e * vi;
  const rise = Math.max(y1 - BALL_R, 0);
  const disc = vu * vu - 2 * G * rise;
  const up = disc > 0 ? (vu - Math.sqrt(disc)) / G : vu / G;
  return { vd, vi, vu, up, T: down + up, vEnd: vu - G * up };
}

/** Height of the ball `t` seconds after the push. */
export function bounceY(fl, y0, down, t) {
  if (t < down) return y0 - fl.vd * t - 0.5 * G * t * t;
  const u = t - down;
  return Math.max(BALL_R + fl.vu * u - 0.5 * G * u * u, BALL_R);
}

/** Hops (side step, step back): explosive push, glide, hard stop. u = 0..1. */
const A = 0.2, D = 0.4, K = 1 / (1 - A / 2 - D / 2);
/** Fraction of the hop's distance covered at u. */
export function hopS(u) {
  if (u <= 0) return 0;
  if (u < A) return K * u * u / (2 * A);
  if (u < 1 - D) return K * (u - A / 2);
  if (u >= 1) return 1;
  const w = u - (1 - D);
  return K * (1 - D - A / 2 + w - w * w / (2 * D));
}
export const HOP = {
  side: { T: 0.48, D: 1.2 },
  back: { T: 0.48, D: 1.15 },
  lead: [0.10, 0.62],     // lead foot: leaves the floor, lands
  trail: [0.30, 0.90],    // push foot: leaves the floor, gathers back under the body
};
