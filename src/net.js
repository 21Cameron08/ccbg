import * as THREE from 'three';
import { BALL_R } from './dribble.js';
import { RIM_Y, RIM_IN } from './ballphys.js';
import { curve } from './util.js';

const N = 16, M = 8;
const DEPTH = 0.43;
const H = 1 / 120;

/**
 * A hanging net: a small rope-and-knot cloth pinned to the rim. It only reacts
 * to the ball (it never pushes back; the ball feels the net as drag in the
 * physics step), so it can sleep whenever the ball is away.
 */
export class Net {
  constructor(cx, cz, source) {
    this.cx = cx; this.cz = cz;
    const n = N * M;
    this.p = new Float32Array(n * 3);
    this.q = new Float32Array(n * 3);      // previous positions
    this.rest = new Float32Array(n * 3);
    for (let i = 0; i < M; i++) {
      const d = 0.012 + (DEPTH - 0.012) * i / (M - 1);
      const r = curve([[0.012, RIM_IN], [0.15, 0.175], [0.30, 0.135], [0.43, 0.125]], d);
      for (let j = 0; j < N; j++) {
        const a = (j + (i % 2) * 0.5) / N * Math.PI * 2;
        const k = (i * N + j) * 3;
        this.rest[k] = cx + Math.cos(a) * r;
        this.rest[k + 1] = RIM_Y - d;
        this.rest[k + 2] = cz + Math.sin(a) * r;
      }
    }
    this.p.set(this.rest);
    this.q.set(this.rest);
    this.lenV = new Float32Array(M);
    this.lenH = new Float32Array(M);
    for (let i = 0; i < M; i++) {
      const a = i * N * 3, b = a + 3, c = a + N * 3;
      this.lenH[i] = Math.hypot(this.rest[a] - this.rest[b], this.rest[a + 2] - this.rest[b + 2]);
      if (i < M - 1) this.lenV[i] = Math.hypot(this.rest[a] - this.rest[c], this.rest[a + 1] - this.rest[c + 1], this.rest[a + 2] - this.rest[c + 2]);
    }
    this.acc = 0;
    this.awake = 0;

    // render mesh: a wrapped grid that reuses the exported net material
    let vTop = 0, vBot = 1;
    if (source) {
      const pos = source.geometry.attributes.position, uv = source.geometry.attributes.uv;
      let hi = -1e9, lo = 1e9;
      for (let i = 0; i < pos.count; i++) {
        const y = pos.getY(i);
        if (y > hi) { hi = y; vTop = uv.getY(i); }
        if (y < lo) { lo = y; vBot = uv.getY(i); }
      }
    }
    const verts = (N + 1) * M;
    this.vpos = new Float32Array(verts * 3);
    const uvs = new Float32Array(verts * 2);
    const idx = [];
    for (let i = 0; i < M; i++) {
      for (let j = 0; j <= N; j++) {
        const k = i * (N + 1) + j;
        uvs[k * 2] = (j + (i % 2) * 0.5) / N;
        uvs[k * 2 + 1] = vTop + (vBot - vTop) * i / (M - 1);
        if (i < M - 1 && j < N) idx.push(k, k + N + 1, k + 1, k + 1, k + N + 1, k + N + 2);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.vpos, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    g.setIndex(idx);
    this.geometry = g;
    const mat = source ? source.material : new THREE.MeshStandardMaterial({ color: 0xffffff, wireframe: true });
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this._write();
  }

  _write() {
    const p = this.p, v = this.vpos;
    for (let i = 0; i < M; i++) {
      for (let j = 0; j <= N; j++) {
        const s = (i * N + (j % N)) * 3, d = (i * (N + 1) + j) * 3;
        v[d] = p[s]; v[d + 1] = p[s + 1]; v[d + 2] = p[s + 2];
      }
    }
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.computeVertexNormals();
  }

  _link(a, b, len, slack) {
    const p = this.p;
    const dx = p[b] - p[a], dy = p[b + 1] - p[a + 1], dz = p[b + 2] - p[a + 2];
    const d = Math.hypot(dx, dy, dz);
    if (d <= len * slack || d < 1e-7) return;
    const k = (d - len * slack) / d * 0.5;
    const pinned = a < N * 3;
    const ka = pinned ? 0 : k, kb = pinned ? k * 2 : k;
    p[a] += dx * ka; p[a + 1] += dy * ka; p[a + 2] += dz * ka;
    p[b] -= dx * kb; p[b + 1] -= dy * kb; p[b + 2] -= dz * kb;
  }

  /** ball: {x,y,z} or null; vel: its velocity. */
  update(dt, ball, vel) {
    if (ball) {
      const dx = ball.x - this.cx, dz = ball.z - this.cz, dy = ball.y - (RIM_Y - 0.25);
      if (dx * dx + dy * dy + dz * dz < 0.55 * 0.55) this.awake = 2.5;
    }
    if (this.awake <= 0) return;
    this.awake -= dt;
    this.acc = Math.min(this.acc + dt, 0.05);
    const p = this.p, q = this.q, rest = this.rest;
    const rr = BALL_R + 0.014;
    while (this.acc >= H) {
      this.acc -= H;
      for (let k = N * 3; k < p.length; k += 3) {
        const vx = (p[k] - q[k]) * 0.972, vy = (p[k + 1] - q[k + 1]) * 0.972, vz = (p[k + 2] - q[k + 2]) * 0.972;
        q[k] = p[k]; q[k + 1] = p[k + 1]; q[k + 2] = p[k + 2];
        // light pull back to the hanging shape stands in for knot stiffness and gravity
        p[k] += vx + (rest[k] - p[k]) * 0.022;
        p[k + 1] += vy + (rest[k + 1] - p[k + 1]) * 0.022 - 9.81 * H * H * 0.5;
        p[k + 2] += vz + (rest[k + 2] - p[k + 2]) * 0.022;
        if (ball) {
          const ex = p[k] - ball.x, ey = p[k + 1] - ball.y, ez = p[k + 2] - ball.z;
          const d = Math.hypot(ex, ey, ez);
          if (d < rr && d > 1e-6) {
            const s = rr / d;
            p[k] = ball.x + ex * s; p[k + 1] = ball.y + ey * s; p[k + 2] = ball.z + ez * s;
            // the cords get dragged along with the ball
            p[k] += vel.x * H * 0.3; p[k + 1] += vel.y * H * 0.3; p[k + 2] += vel.z * H * 0.3;
          }
        }
      }
      for (let it = 0; it < 3; it++) {
        for (let i = 0; i < M; i++) {
          for (let j = 0; j < N; j++) {
            const a = (i * N + j) * 3;
            if (i < M - 1) {
              // diamond mesh: each knot hangs from the two above it
              const below = ((i + 1) * N + j) * 3;
              this._link(a, below, this.lenV[i], 1.0);
              const side = (i % 2) ? (j + N - 1) % N : (j + 1) % N;
              this._link((i * N + side) * 3, below, this.lenV[i], 1.0);
            }
            if (i > 0) this._link(a, (i * N + (j + 1) % N) * 3, this.lenH[i], 1.45);
          }
        }
      }
    }
    this._write();
  }
}
