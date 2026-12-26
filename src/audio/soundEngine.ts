/**
 * Every sound in the game, synthesized live with the Web Audio API. No samples.
 * One-shots build a tiny node graph that the browser frees when it ends; the
 * laser and the ambience are permanent voices whose parameters glide.
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private bus!: GainNode;
  private noise!: AudioBuffer;
  private laser!: { gain: GainNode; osc: OscillatorNode; osc2: OscillatorNode; sizzle: GainNode; filter: BiquadFilterNode };
  private ambience!: { filter: BiquadFilterNode; oscs: OscillatorNode[] };
  private muted = false;
  private voices = 0;
  private lastZap = 0;
  private lastCollect = 0;
  private collectStep = 0;
  private laserOn = false;

  /** Must be called from a user gesture. Safe to call repeatedly. */
  unlock() {
    if (!this.ctx) {
      try {
        this.ctx = new AudioContext({ latencyHint: 'interactive' });
      } catch {
        return;
      }
      this.build(this.ctx);
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }

  setMuted(m: boolean) {
    this.muted = m;
    if (this.ctx) this.master.gain.setTargetAtTime(m ? 0 : 0.8, this.ctx.currentTime, 0.05);
  }

  /** Silence while the headset menu is open or the tab is hidden. */
  setPaused(paused: boolean) {
    if (!this.ctx) return;
    void (paused ? this.ctx.suspend() : this.ctx.resume());
  }

  private build(ctx: AudioContext) {
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.8;
    const squash = ctx.createDynamicsCompressor();
    squash.threshold.value = -16;
    squash.ratio.value = 5;
    squash.attack.value = 0.002;
    squash.release.value = 0.16;
    this.bus = ctx.createGain();
    this.bus.connect(squash).connect(this.master).connect(ctx.destination);

    this.noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;

    // Laser: two detuned saws through a low-pass, plus band-passed noise for sizzle.
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 700;
    filter.Q.value = 5;
    const osc = ctx.createOscillator(), osc2 = ctx.createOscillator();
    osc.type = osc2.type = 'sawtooth';
    osc.frequency.value = 92;
    osc2.frequency.value = 93.4;
    osc.connect(filter);
    osc2.connect(filter);
    filter.connect(gain);
    const hiss = ctx.createBufferSource();
    hiss.buffer = this.noise;
    hiss.loop = true;
    const band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = 5200;
    band.Q.value = 0.8;
    const sizzle = ctx.createGain();
    sizzle.gain.value = 0.2;
    hiss.connect(band).connect(sizzle).connect(gain);
    gain.connect(this.bus);
    osc.start();
    osc2.start();
    hiss.start();
    this.laser = { gain, osc, osc2, sizzle, filter };

    // Ambience: a slow low chord, retuned per tier.
    const pad = ctx.createGain();
    pad.gain.value = 0.045;
    const padFilter = ctx.createBiquadFilter();
    padFilter.type = 'lowpass';
    padFilter.frequency.value = 260;
    const oscs = [55, 82.5, 110.4].map((f) => {
      const o = ctx.createOscillator();
      o.type = 'triangle';
      o.frequency.value = f;
      o.connect(padFilter);
      o.start();
      return o;
    });
    padFilter.connect(pad).connect(this.bus);
    this.ambience = { filter: padFilter, oscs };
  }

  // ------------------------------------------------------------ building blocks

  /** False when there is no context yet or too much is already playing. */
  private ready(limit = 28): boolean {
    return !!this.ctx && !this.muted && this.ctx.state === 'running' && this.voices < limit;
  }

  private track(node: AudioScheduledSourceNode) {
    this.voices++;
    node.onended = () => this.voices--;
  }

  private envelope(peak: number, attack: number, decay: number, at = 0): GainNode {
    const t = this.ctx!.currentTime + at;
    const g = this.ctx!.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
    g.connect(this.bus);
    return g;
  }

  private tone(type: OscillatorType, from: number, to: number, peak: number, decay: number, at = 0, attack = 0.003) {
    const t = this.ctx!.currentTime + at;
    const o = this.ctx!.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(from, t);
    if (to !== from) o.frequency.exponentialRampToValueAtTime(to, t + attack + decay);
    o.connect(this.envelope(peak, attack, decay, at));
    o.start(t);
    o.stop(t + attack + decay + 0.03);
    this.track(o);
  }

  private hiss(type: BiquadFilterType, from: number, to: number, q: number, peak: number, decay: number, at = 0, attack = 0.002) {
    const t = this.ctx!.currentTime + at;
    const s = this.ctx!.createBufferSource();
    s.buffer = this.noise;
    s.loop = true;
    const f = this.ctx!.createBiquadFilter();
    f.type = type;
    f.Q.value = q;
    f.frequency.setValueAtTime(from, t);
    f.frequency.exponentialRampToValueAtTime(to, t + attack + decay);
    s.connect(f).connect(this.envelope(peak, attack, decay, at));
    s.start(t, Math.random() * 0.9);
    s.stop(t + attack + decay + 0.03);
    this.track(s);
  }

  // ------------------------------------------------------------ one-shots

  /** Bass thump plus crystalline crack, both scaled by swing speed. */
  punch(speed: number, crit: boolean) {
    if (!this.ready()) return;
    const k = Math.min(1, speed / 4.5);
    this.tone('sine', 150 + 70 * k, 38, 0.45 + 0.5 * k, 0.16 + 0.16 * k);
    this.hiss('lowpass', 1400 + 2400 * k, 180, 1, 0.22 + 0.25 * k, 0.09);
    this.hiss('bandpass', 3200 + 1600 * Math.random(), 2100, 5, 0.18 + 0.3 * k, 0.06 + 0.05 * k);
    const base = 1500 + Math.random() * 700;
    this.tone('triangle', base, base * 0.97, 0.05 + 0.07 * k, 0.12);
    if (crit) {
      this.tone('square', base * 1.5, base * 1.46, 0.07, 0.16, 0.01);
      this.tone('sine', 72, 30, 0.6, 0.34);
    }
  }

  weakpoint() {
    if (!this.ready(34)) return;
    const root = 880 * 2 ** (Math.floor(Math.random() * 3) / 6);
    [1, 1.26, 1.5, 2, 2.52].forEach((r, i) => this.tone('sine', root * r, root * r, 0.17, 0.5 - i * 0.04, i * 0.035));
    this.hiss('highpass', 6000, 9000, 0.7, 0.2, 0.22);
  }

  plateBreak() {
    if (!this.ready(20)) return;
    this.hiss('bandpass', 2600 + Math.random() * 1500, 700, 2.5, 0.24, 0.13);
    this.tone('triangle', 320 + Math.random() * 120, 120, 0.13, 0.11);
  }

  droneZap() {
    if (!this.ready(14)) return;
    const now = this.ctx!.currentTime;
    if (now - this.lastZap < 0.11) return;
    this.lastZap = now;
    this.tone('square', 2100 + Math.random() * 900, 900, 0.012, 0.045);
  }

  lightning() {
    if (!this.ready(22)) return;
    this.hiss('highpass', 1800, 5200, 1.2, 0.2, 0.22);
    this.tone('sawtooth', 210, 48, 0.1, 0.2);
  }

  /** Rising ticks as shards stream in, like filling a jar. */
  collect() {
    if (!this.ready(16)) return;
    const now = this.ctx!.currentTime;
    if (now - this.lastCollect < 0.05) return;
    this.collectStep = now - this.lastCollect > 0.8 ? 0 : Math.min(14, this.collectStep + 1);
    this.lastCollect = now;
    const f = 620 * 2 ** (this.collectStep / 12);
    this.tone('sine', f, f * 1.02, 0.035, 0.07);
  }

  hover() {
    if (this.ready(20)) this.tone('sine', 1250, 1300, 0.025, 0.03);
  }

  upgrade(level: number) {
    if (!this.ready(34)) return;
    const f = 440 * 2 ** ((level % 8) / 12);
    this.hiss('highpass', 3000, 5000, 1, 0.1, 0.03);
    [1, 1.5, 2].forEach((r, i) => this.tone('triangle', f * r, f * r, 0.14, 0.2, i * 0.05));
  }

  click() {
    if (this.ready()) this.tone('triangle', 900, 620, 0.12, 0.05);
  }

  deny() {
    if (this.ready()) this.tone('square', 170, 120, 0.06, 0.14);
  }

  sweetSpot() {
    if (this.ready()) this.tone('sine', 1320, 1760, 0.07, 0.16);
  }

  burst() {
    if (!this.ready(34)) return;
    this.hiss('lowpass', 7000, 240, 1.5, 0.5, 0.45);
    this.tone('sine', 240, 34, 0.7, 0.5);
    this.tone('sawtooth', 880, 110, 0.12, 0.3);
  }

  overheat() {
    if (!this.ready(34)) return;
    this.hiss('bandpass', 5200, 700, 1.2, 0.3, 0.9);
    this.tone('square', 210, 80, 0.1, 0.4);
  }

  shieldHit() {
    if (this.ready(14)) this.tone('sine', 520, 470, 0.05, 0.09);
  }

  shieldBreak() {
    if (!this.ready(34)) return;
    [1900, 2500, 3300, 4100].forEach((f, i) => this.tone('triangle', f, f * 0.8, 0.09, 0.3, i * 0.02));
    this.hiss('highpass', 7000, 2400, 1, 0.3, 0.32);
  }

  shieldUp() {
    if (this.ready(34)) this.tone('sine', 180, 720, 0.16, 0.5, 0, 0.1);
  }

  layerBreak() {
    if (!this.ready(40)) return;
    this.tone('sine', 120, 28, 0.9, 0.8);
    this.hiss('lowpass', 3500, 120, 1, 0.5, 0.7);
    [392, 523, 659, 784].forEach((f, i) => this.tone('triangle', f, f, 0.12, 0.5, 0.06 + i * 0.07));
  }

  /** Rising strain that lands exactly on the implosion. */
  shatterCharge(seconds: number) {
    if (!this.ready(48)) return;
    this.tone('sawtooth', 48, 620, 0.16, 0.05, 0, seconds);
    this.hiss('bandpass', 260, 7000, 2, 0.32, 0.05, 0, seconds);
  }

  implosion() {
    if (!this.ready(60)) return;
    this.tone('sine', 190, 22, 1, 2.4);
    this.tone('triangle', 96, 24, 0.6, 1.6);
    this.hiss('lowpass', 9000, 70, 0.8, 0.8, 1.9);
    [523, 659, 784, 1047, 1319].forEach((f, i) => this.tone('sine', f, f, 0.08, 1.3, 0.35 + i * 0.1));
  }

  // ------------------------------------------------------------ continuous

  updateLaser(on: boolean, heat: number, sweet: boolean) {
    if (!this.ctx || (!on && !this.laserOn)) return;
    this.laserOn = on;
    const t = this.ctx.currentTime;
    this.laser.gain.gain.setTargetAtTime(on ? 0.13 + 0.05 * heat : 0, t, on ? 0.03 : 0.05);
    if (!on) return;
    const f = 88 * (1 + heat * 0.9);
    this.laser.osc.frequency.setTargetAtTime(f, t, 0.05);
    this.laser.osc2.frequency.setTargetAtTime(f * (sweet ? 1.5 : 1.015), t, 0.04);
    this.laser.filter.frequency.setTargetAtTime(520 + 2600 * heat, t, 0.05);
    this.laser.sizzle.gain.setTargetAtTime(0.25 + 0.9 * heat, t, 0.05);
  }

  setTier(tier: number) {
    if (!this.ctx) return;
    const root = 55 * 2 ** ([0, 3, 5, -2, 2, -4][(tier - 1) % 6]! / 12);
    [1, 1.5, 2.007].forEach((r, i) =>
      this.ambience.oscs[i]!.frequency.setTargetAtTime(root * r, this.ctx!.currentTime, 0.8));
  }
}
