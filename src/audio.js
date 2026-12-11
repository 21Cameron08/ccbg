/** Tiny synthesized sound set: ball bounce, sneaker squeak, footfalls, room tone. */
export class GameAudio {
  constructor() {
    this.ctx = null;
    this.muted = false;
  }

  /** Must be called from a user gesture. */
  start() {
    if (this.ctx) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.9;
      // a touch of gym reverb
      this.verb = this.ctx.createConvolver();
      this.verb.buffer = this._impulse(1.6);
      const wet = this.ctx.createGain();
      wet.gain.value = 0.22;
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
}
