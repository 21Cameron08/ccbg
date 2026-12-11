/** Tiny synthesized sound set: ball bounce, sneaker squeak, footfalls, room tone. */
export class GameAudio {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.room = { sec: 1.6, wet: 0.22 };
  }

  /** The room you are in: a big arena rings long and thin, a brick gym short and close. */
  setRoom(room) {
    this.room = room;
    if (!this.ctx) return;
    this.verb.buffer = this._impulse(room.sec);
    this.wet.gain.value = room.wet;
  }

  /** Must be called from a user gesture. */
  start() {
    if (this.ctx) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.muted ? 0 : 0.9;
      // a touch of gym reverb
      this.verb = this.ctx.createConvolver();
      this.verb.buffer = this._impulse(this.room.sec);
      const wet = this.wet = this.ctx.createGain();
      wet.gain.value = this.room.wet;
      this.master.connect(this.ctx.destination);
      this.master.connect(this.verb);
      this.verb.connect(wet);
      wet.connect(this.ctx.destination);
      this.noise = this._noiseBuffer(1.0);
      this._roomTone();
    } catch (e) {
      this.ctx = null;
    }
  }

  /** A context made outside a user gesture starts suspended: wake it on the next one. */
  resume() {
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
  }

  setMuted(m) {
    this.muted = m;
    if (this.master) this.master.gain.value = m ? 0 : 0.9;
  }

  _noiseBuffer(sec) {
    const n = Math.floor(this.ctx.sampleRate * sec);
    const b = this.ctx.createBuffer(1, n, this.ctx.sampleRate);
    const d = b.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
    return b;
  }

  _impulse(sec) {
    const n = Math.floor(this.ctx.sampleRate * sec);
    const b = this.ctx.createBuffer(2, n, this.ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = b.getChannelData(c);
      for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 2.6);
    }
    return b;
  }

  _roomTone() {
    const src = this.ctx.createBufferSource();
    src.buffer = this._noiseBuffer(3);
    src.loop = true;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 220;
    const g = this.ctx.createGain();
    g.gain.value = 0.035;
    src.connect(lp).connect(g).connect(this.master);
    src.start();
  }

  bounce(strength = 0.6) {
    const c = this.ctx;
    if (!c) return;
    const t = c.currentTime;
    // body: pitched thump of an inflated ball on hardwood
    const o = c.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(190 + 40 * strength, t);
    o.frequency.exponentialRampToValueAtTime(72, t + 0.11);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.5 + 0.45 * strength, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + 0.22);
    // slap: short band of noise
    const n = c.createBufferSource();
    n.buffer = this.noise;
    const bp = c.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 900 + 500 * strength;
    bp.Q.value = 0.8;
    const ng = c.createGain();
    ng.gain.setValueAtTime(0.22 + 0.2 * strength, t);
    ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
    n.connect(bp).connect(ng).connect(this.master);
    n.start(t, Math.random() * 0.5, 0.07);
  }

  step(strength = 0.5) {
    const c = this.ctx;
    if (!c) return;
    const t = c.currentTime;
    const n = c.createBufferSource();
    n.buffer = this.noise;
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 420;
    const g = c.createGain();
    g.gain.setValueAtTime(0.10 * strength, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.07);
    n.connect(lp).connect(g).connect(this.master);
    n.start(t, Math.random() * 0.5, 0.09);
  }

  squeak(strength = 0.5) {
    const c = this.ctx;
    if (!c) return;
    const t = c.currentTime;
    const dur = 0.07 + 0.09 * Math.random();
    const f0 = 2300 + Math.random() * 900;
    const o = c.createOscillator();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(f0, t);
    o.frequency.linearRampToValueAtTime(f0 * (1.12 + 0.2 * Math.random()), t + dur);
    const bp = c.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = f0 * 1.1;
    bp.Q.value = 9;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.05 + 0.06 * strength, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(bp).connect(g).connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  /** Ball on iron: a short clank over the dull ring of the rim. */
  rim(strength = 0.6) {
    const c = this.ctx;
    if (!c) return;
    const t = c.currentTime;
    const dur = 0.16 + 0.3 * strength;
    for (const [f, a] of [[168, 0.5], [437, 0.34], [1130, 0.2], [1790, 0.12], [2890, 0.07]]) {
      const o = c.createOscillator();
      o.type = 'sine';
      o.frequency.value = f * (0.985 + Math.random() * 0.03);
      const g = c.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(a * (0.25 + 0.75 * strength), t + 0.003);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur * (f < 500 ? 1 : 0.55));
      o.connect(g).connect(this.master);
      o.start(t);
      o.stop(t + dur + 0.05);
    }
    this._burst(t, 1500 + 900 * strength, 1.2, 0.16 * strength + 0.05, 0.035);
  }

  /** Ball on glass: a hollow knock with a little rattle from the frame. */
  board(strength = 0.6) {
    const c = this.ctx;
    if (!c) return;
    const t = c.currentTime;
    const o = c.createOscillator();
    o.type = 'triangle';
    o.frequency.setValueAtTime(150, t);
    o.frequency.exponentialRampToValueAtTime(82, t + 0.12);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.35 + 0.5 * strength, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + 0.25);
    this._burst(t, 620, 2.5, 0.2 + 0.25 * strength, 0.07);
    this._burst(t + 0.03, 2400, 3, 0.05 * strength, 0.09);
  }

  /** Nothing but net. */
  swish(strength = 0.7) {
    const c = this.ctx;
    if (!c) return;
    const t = c.currentTime;
    const n = c.createBufferSource();
    n.buffer = this.noise;
    const bp = c.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 0.9;
    bp.frequency.setValueAtTime(5200, t);
    bp.frequency.exponentialRampToValueAtTime(1500, t + 0.26);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.3 + 0.3 * strength, t + 0.035);
    g.gain.exponentialRampToValueAtTime(0.06, t + 0.2);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.38);
    n.connect(bp).connect(g).connect(this.master);
    n.start(t, Math.random() * 0.4, 0.42);
  }

  /** Soft thud for padding. */
  pad(strength = 0.5) {
    if (!this.ctx) return;
    this._burst(this.ctx.currentTime, 260, 0.8, 0.25 * strength + 0.05, 0.09);
  }

  _burst(t, freq, q, gain, dur) {
    const c = this.ctx;
    const n = c.createBufferSource();
    n.buffer = this.noise;
    const bp = c.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = freq;
    bp.Q.value = q;
    const g = c.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    n.connect(bp).connect(g).connect(this.master);
    n.start(t, Math.random() * 0.5, dur + 0.02);
  }
}
