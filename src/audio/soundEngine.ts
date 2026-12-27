import { semitones, pentatonic, tierShift } from './scale';
import { VoiceGate, punchShape, type SfxKind } from './sfxRules';
import { dpsLevel, soundscape } from './soundscape';
import { Soundtrack } from './soundtrack';

/** Weakpoints appear up to 6.6 s apart before upgrades. This leaves time to reach each one and keep the streak. */
const CHIME_WINDOW = 8;
/** The streak climbs three octaves, then keeps cycling through the top one. */
const CHIME_TOP = 14;
/** Partials of a struck glass bar. Inharmonic, which is what makes the crack read as crystal. */
const GLASS = [1, 2.76, 5.4];

/** Overtones of the laser hum. They fall away quickly, which keeps it a hum and not a buzz. */
const HUM = [0, 1, 0.45, 0.22, 0.1, 0.05];
/** Master gain at full volume. */
const HEADROOM = 0.8;

function shaperCurve(fn: (x: number) => number): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(1025);
  for (let i = 0; i < curve.length; i++) curve[i] = fn(i / 512 - 1);
  return curve;
}

interface Shape {
  /** Seconds from now. */
  at?: number;
  attack?: number;
  /** Also feed the echo, for sounds that should ring out into the bay. */
  wet?: boolean;
}

/**
 * Every sound in the game, synthesized live with the Web Audio API. No samples.
 * One-shots build a tiny node graph that the browser frees when it ends; the
 * laser and the soundtrack are permanent voices whose parameters glide.
 *
 * Effects and music each have a bus with its own volume. Both meet in one
 * compressor and limiter, so whatever happens at once, nothing clips.
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  /** Everything but the music plays into this. */
  private bus!: GainNode;
  private sfxVolume!: GainNode;
  private musicVolume!: GainNode;
  private musicDuck!: GainNode;
  private duckedUntil = 0;
  private duckDepth = 1;
  private soundtrack: Soundtrack | null = null;
  private gate = new VoiceGate();
  private volumes = { master: 1, music: 0.64, sfx: 1 };
  private tier = 1;
  private echo!: GainNode;
  /** Bass goes through soft clipping: the overtones carry it on small headset speakers. */
  private drive!: WaveShaperNode;
  private noise!: AudioBuffer;
  private laser!: { gain: GainNode; oscs: OscillatorNode[]; sizzle: GainNode; filter: BiquadFilterNode };
  private muted = false;
  private voices = 0;
  private lastCollect = 0;
  private collectStep = 0;
  private laserOn = false;
  private laserHeat = 0;
  private lastVent = -1;
  private lastPing = -1;
  /** A Core Shatter is under way, so the next core is a new tier rather than a loaded save. */
  private shattering = false;
  private lastPitch = 0;
  private chimeStep = -1;
  private lastChime = -CHIME_WINDOW;
  private shift = 0;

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
    if (this.ctx.state !== 'running') void this.ctx.resume().catch(() => {});
  }

  setMuted(m: boolean) {
    this.muted = m;
    this.applyVolumes();
  }

  /** Gains from 0 to 1. */
  setVolumes(master: number, music: number, sfx: number) {
    this.volumes = { master, music, sfx };
    this.applyVolumes();
  }

  private applyVolumes() {
    if (!this.ctx) return;
    const { master, music, sfx } = this.volumes;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(this.muted ? 0 : HEADROOM * master, t, 0.05);
    this.sfxVolume.gain.setTargetAtTime(sfx, t, 0.05);
    this.musicVolume.gain.setTargetAtTime(music, t, 0.05);
    this.soundtrack!.setAudible(!this.muted && master > 0 && music > 0);
  }

  /** Silence while the headset menu is open or the tab is hidden. */
  setPaused(paused: boolean) {
    if (!this.ctx) return;
    void (paused ? this.ctx.suspend() : this.ctx.resume());
  }

  private build(ctx: AudioContext) {
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    const squash = ctx.createDynamicsCompressor();
    squash.threshold.value = -16;
    squash.ratio.value = 5;
    squash.attack.value = 0.002;
    squash.release.value = 0.16;
    this.bus = ctx.createGain();
    this.sfxVolume = ctx.createGain();
    this.musicVolume = ctx.createGain();
    this.musicVolume.gain.value = 0;
    this.musicDuck = ctx.createGain();
    this.musicDuck.connect(this.musicVolume).connect(squash);
    // The compressor lets the first instants of a big hit through. Rounding those off here means nothing
    // can clip: linear up to 0.7, never above 1. The input is halved because a shaper only reads -1..1.
    const half = ctx.createGain();
    half.gain.value = 0.5;
    const limit = ctx.createWaveShaper();
    limit.curve = shaperCurve((x) => {
      const over = Math.max(0, Math.abs(x) * 2 - 0.7);
      return Math.sign(x) * (Math.min(0.7, Math.abs(x) * 2) + 0.3 * Math.tanh(over / 0.3));
    });
    this.bus.connect(this.sfxVolume).connect(squash).connect(half).connect(limit).connect(this.master).connect(ctx.destination);

    this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;

    this.drive = ctx.createWaveShaper();
    this.drive.curve = shaperCurve((x) => Math.tanh(x * 2.2) / Math.tanh(2.2));
    this.drive.connect(this.bus);

    this.buildEcho(ctx);
    this.buildLaser(ctx);
    this.soundtrack = new Soundtrack(ctx, this.noise, this.musicDuck);
    this.soundtrack.setTier(this.tier);
    this.applyVolumes();
  }

  /** Two cross-fed delays panned apart. A fraction of the cost of a convolution reverb. */
  private buildEcho(ctx: AudioContext) {
    this.echo = ctx.createGain();
    this.echo.gain.value = 0.38;
    const sides = [0.19, 0.271].map((seconds, i) => {
      const delay = ctx.createDelay(0.5);
      delay.delayTime.value = seconds;
      const damp = ctx.createBiquadFilter();
      damp.type = 'lowpass';
      damp.frequency.value = 5200;
      const feedback = ctx.createGain();
      feedback.gain.value = 0.58;
      const pan = ctx.createStereoPanner();
      pan.pan.value = i ? 0.7 : -0.7;
      delay.connect(damp).connect(feedback);
      damp.connect(pan).connect(this.bus);
      return { delay, feedback };
    });
    this.echo.connect(sides[0]!.delay);
    sides[0]!.feedback.connect(sides[1]!.delay);
    sides[1]!.feedback.connect(sides[0]!.delay);
  }

  /** Two detuned hums over a sine an octave down, with a breath of band-passed noise. */
  private buildLaser(ctx: AudioContext) {
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 520;
    filter.Q.value = 1;
    filter.connect(gain);
    const hum = ctx.createPeriodicWave(new Float32Array(HUM.length), new Float32Array(HUM));
    const oscs = [0, 1, 2].map((i) => {
      const o = ctx.createOscillator();
      if (i < 2) o.setPeriodicWave(hum);
      o.frequency.value = [82, 83, 41][i]!;
      const level = ctx.createGain();
      level.gain.value = [0.5, 0.5, 0.8][i]!;
      o.connect(level).connect(i === 2 ? gain : filter);
      o.start();
      return o;
    });
    // A slow drift of a few cents keeps a long burn from sounding like a test tone.
    this.lfo(ctx, 0.7, 7, oscs[0]!.detune);
    this.lfo(ctx, 1.1, 9, oscs[1]!.detune);
    const band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = 5200;
    band.Q.value = 0.8;
    const sizzle = ctx.createGain();
    sizzle.gain.value = 0.05;
    this.noiseLoop(ctx).connect(band).connect(sizzle).connect(gain);
    gain.connect(this.bus);
    this.laser = { gain, oscs, sizzle, filter };
  }

  private lfo(ctx: AudioContext, hz: number, depth: number, target: AudioParam) {
    const o = ctx.createOscillator();
    o.frequency.value = hz;
    const g = ctx.createGain();
    g.gain.value = depth;
    o.connect(g).connect(target);
    o.start();
  }

  private noiseLoop(ctx: AudioContext): AudioBufferSourceNode {
    const s = ctx.createBufferSource();
    s.buffer = this.noise;
    s.loop = true;
    s.start();
    return s;
  }

  // ------------------------------------------------------------ building blocks

  /** False when there is no context yet or too much is already playing. */
  private ready(limit = 28): boolean {
    const { master, sfx } = this.volumes;
    return !!this.ctx && !this.muted && master > 0 && sfx > 0 && this.ctx.state === 'running' && this.voices < limit;
  }

  /** `ready`, and within the limits for this kind of sound. Counts the sound when it says yes. */
  private may(kind: SfxKind, limit = 28): boolean {
    return this.ready(limit) && this.gate.allow(kind, this.ctx!.currentTime);
  }

  private track(node: AudioScheduledSourceNode) {
    this.voices++;
    node.onended = () => this.voices--;
  }

  private envelope(peak: number, decay: number, { at = 0, attack = 0.003, wet = false }: Shape, out: AudioNode): GainNode {
    const t = this.ctx!.currentTime + at;
    const g = this.ctx!.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
    g.connect(out);
    if (wet) g.connect(this.echo);
    return g;
  }

  private tone(type: OscillatorType, from: number, to: number, peak: number, decay: number, shape: Shape = {}, out: AudioNode = this.bus) {
    const { at = 0, attack = 0.003 } = shape;
    const t = this.ctx!.currentTime + at;
    const o = this.ctx!.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(from, t);
    if (to !== from) o.frequency.exponentialRampToValueAtTime(to, t + attack + decay);
    o.connect(this.envelope(peak, decay, shape, out));
    o.start(t);
    o.stop(t + attack + decay + 0.03);
    this.track(o);
  }

  /** A falling sine through the drive. Drops fast, then settles, like a struck drum. */
  private bass(from: number, to: number, peak: number, decay: number, at = 0, drop = 0.35) {
    const t = this.ctx!.currentTime + at;
    const o = this.ctx!.createOscillator();
    o.frequency.setValueAtTime(from, t);
    o.frequency.exponentialRampToValueAtTime(to, t + decay * drop);
    o.connect(this.envelope(peak, decay, { at }, this.drive));
    o.start(t);
    o.stop(t + decay + 0.04);
    this.track(o);
  }

  private hiss(type: BiquadFilterType, from: number, to: number, q: number, peak: number, decay: number, shape: Shape = {}) {
    const { at = 0, attack = 0.002 } = shape;
    const t = this.ctx!.currentTime + at;
    const s = this.ctx!.createBufferSource();
    s.buffer = this.noise;
    s.loop = true;
    const f = this.ctx!.createBiquadFilter();
    f.type = type;
    f.Q.value = q;
    f.frequency.setValueAtTime(from, t);
    f.frequency.exponentialRampToValueAtTime(to, t + attack + decay);
    s.connect(f).connect(this.envelope(peak, decay, { ...shape, attack }, this.bus));
    s.start(t, Math.random() * 1.9);
    s.stop(t + attack + decay + 0.03);
    this.track(s);
  }

  /** Random pitch in semitones that is always audibly different from the previous one. */
  private vary(range: number): number {
    let next = (Math.random() * 2 - 1) * range;
    if (Math.abs(next - this.lastPitch) < range * 0.25) next += next > 0 ? -range * 0.5 : range * 0.5;
    this.lastPitch = next;
    return next;
  }

  // ------------------------------------------------------------ one-shots

  /** Sub-bass thump, stone knock and crystalline crack. Swing speed sets weight, brightness and length; a streak sharpens the crack. */
  punch(speed: number, crit: boolean, streak = 0) {
    if (!this.may('punch')) return;
    const { force: k, gain, lift } = punchShape(speed, streak);
    this.duck(0.8 - 0.25 * k, 0.09, 0.14);
    const pitch = semitones(this.vary(1.6));
    this.bass((135 + 60 * k) * pitch, 40 * pitch, (0.4 + 0.45 * k) * gain, 0.17 + 0.17 * k);
    this.hiss('lowpass', (1100 + 2200 * k) * pitch, 170, 1, 0.2 + 0.22 * k, 0.08);
    // The crack: a click of noise, then glass partials that ring longer the harder the hit.
    const glass = (1250 + 550 * k) * pitch * semitones(lift);
    this.hiss('bandpass', glass * 2.6, glass * 1.7, 3.5, (0.2 + 0.45 * k) * gain, 0.035 + 0.045 * k);
    GLASS.forEach((r, i) => {
      const f = glass * r * (1 + (Math.random() - 0.5) * 0.03);
      this.tone('sine', f, f * 0.985, (0.05 + 0.1 * k) / (1 + i * 0.8), (0.07 + 0.16 * k) / (1 + i * 0.5), { at: i * 0.004 });
    });
    if (crit) {
      this.bass(88, 32, 0.6, 0.4, 0.012);
      this.tone('triangle', glass * 1.5, glass * 1.48, 0.09, 0.24, { at: 0.012, wet: true });
    }
  }

  /** Each weakpoint in a streak plays the next note up a pentatonic scale in the key of the tier. */
  weakpoint() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.chimeStep = now - this.lastChime > CHIME_WINDOW ? 0 : this.chimeStep + 1;
    this.lastChime = now;
    if (!this.may('weakpoint', 34)) return;
    const n = this.chimeStep;
    const step = n <= CHIME_TOP ? n : CHIME_TOP - 4 + ((n - CHIME_TOP - 1) % 5);
    const f = 440 * semitones(this.shift + pentatonic(step));
    this.tone('sine', f, f, 0.24, 0.75, { wet: true });
    this.tone('triangle', f * 2, f * 2, 0.07, 0.4, { wet: true });
    this.tone('sine', f * 2.76, f * 2.75, 0.05, 0.16);
    // A grace note one scale step up, so even a single hit sounds like a reward.
    const g = 440 * semitones(this.shift + pentatonic(step + 2));
    this.tone('sine', g, g, 0.13, 0.55, { at: 0.075, wet: true });
    this.hiss('highpass', 6000, 9000, 0.7, 0.14, 0.18);
  }

  plateBreak() {
    if (!this.may('plate', 20)) return;
    this.hiss('bandpass', 2600 + Math.random() * 1500, 700, 2.5, 0.24, 0.13);
    this.tone('triangle', 320 + Math.random() * 120, 120, 0.13, 0.11);
  }

  /** A drone's shot landing: a soft tick, barely pitched. Shares its limit with the saws. */
  droneZap() {
    if (!this.may('swarm', 14)) return;
    const f = 1500 + Math.random() * 900;
    this.tone('sine', f, f * 0.7, 0.012 + 0.01 * Math.random(), 0.04);
  }

  /** A saw tooth on stone: the same tick, made of grit. */
  sawBite() {
    if (this.may('swarm', 14)) this.hiss('bandpass', 1700 + Math.random() * 800, 900, 1.5, 0.03, 0.05);
  }

  lightning() {
    if (!this.may('lightning', 22)) return;
    this.hiss('highpass', 1800, 5200, 1.2, 0.2, 0.22);
    this.hiss('bandpass', 7200, 2400, 2, 0.16, 0.05, { at: 0.03 });
    this.tone('sawtooth', 210, 48, 0.1, 0.2);
  }

  /** Rising ticks as shards stream in, like filling a jar. */
  collect() {
    if (!this.may('collect', 16)) return;
    const now = this.ctx!.currentTime;
    this.collectStep = now - this.lastCollect > 0.8 ? 0 : Math.min(14, this.collectStep + 1);
    this.lastCollect = now;
    const f = 620 * 2 ** (this.collectStep / 12);
    this.tone('sine', f, f * 1.02, 0.035, 0.07);
  }

  hover() {
    if (this.ready(20)) this.tone('sine', 1250, 1300, 0.025, 0.03);
  }

  upgrade(level: number) {
    if (!this.may('ui', 34)) return;
    const f = 440 * 2 ** ((level % 8) / 12);
    this.hiss('highpass', 3000, 5000, 1, 0.1, 0.03);
    [1, 1.5, 2].forEach((r, i) => this.tone('triangle', f * r, f * r, 0.14, 0.2, { at: i * 0.05 }));
  }

  /** Any button. Silent right after a sound that already answered the press. */
  click() {
    if (this.may('ui')) this.tone('triangle', 900, 620, 0.12, 0.05);
  }

  deny() {
    if (this.may('ui')) this.tone('square', 170, 120, 0.06, 0.14);
  }

  sweetSpot() {
    if (this.ready()) this.tone('sine', 1320, 1760, 0.07, 0.16);
  }

  /** Letting go in the sweet spot: a valve snapping open, then the pressure rushing out. */
  burst() {
    if (!this.ready(34)) return;
    this.lastVent = this.ctx!.currentTime;
    this.duck(0.45, 0.25, 0.3);
    this.hiss('highpass', 4200, 7800, 0.8, 0.4, 0.06);
    this.hiss('bandpass', 7500, 1100, 0.9, 0.5, 0.6, { at: 0.02 });
    this.hiss('lowpass', 5000, 220, 1.2, 0.35, 0.4);
    this.bass(230, 36, 0.7, 0.5);
    this.tone('sawtooth', 880, 110, 0.1, 0.3, { wet: true });
  }

  /** The same valve forced open: longer, falling, with the hum choking underneath. */
  overheat() {
    if (!this.ready(34)) return;
    this.lastVent = this.ctx!.currentTime;
    this.hiss('highpass', 3600, 6800, 1, 0.45, 0.07);
    this.hiss('bandpass', 6400, 900, 0.8, 0.38, 1.25, { at: 0.03 });
    this.tone('sawtooth', 190, 46, 0.13, 0.55);
    this.tone('square', 95, 38, 0.08, 0.4, { at: 0.05 });
  }

  /** A struck bell of force field. Rings out when hit now and then, and only taps under steady fire. */
  shieldHit() {
    if (!this.may('shield', 20)) return;
    const now = this.ctx!.currentTime;
    const fresh = now - this.lastPing > 0.3 ? 1 : 0.3;
    this.lastPing = now;
    const f = 740 * semitones(this.vary(1));
    this.tone('sine', f, f * 0.97, 0.13 * fresh, 0.1 + 0.25 * fresh, { wet: fresh === 1 });
    this.tone('sine', f * 2.76, f * 2.7, 0.05 * fresh, 0.05 + 0.1 * fresh);
  }

  shieldBreak() {
    if (!this.ready(34)) return;
    [1900, 2500, 3300, 4100].forEach((f, i) => this.tone('triangle', f, f * 0.8, 0.09, 0.3, { at: i * 0.02, wet: true }));
    this.duck(0.6, 0.15, 0.25);
    this.hiss('highpass', 7000, 2400, 1, 0.3, 0.32);
    this.hiss('bandpass', 3800, 1500, 4, 0.4, 0.05);
  }

  shieldUp() {
    if (this.ready(34)) this.tone('sine', 180, 720, 0.16, 0.5, { attack: 0.1 });
  }

  layerBreak() {
    if (!this.ready(40)) return;
    this.duck(0.4, 0.35, 0.4);
    this.bass(120, 30, 0.9, 0.8);
    this.hiss('lowpass', 3500, 120, 1, 0.5, 0.7);
    [0, 2, 3, 5].forEach((step, i) => {
      const f = 440 * semitones(this.shift + pentatonic(step));
      this.tone('triangle', f, f, 0.12, 0.5, { at: 0.06 + i * 0.07, wet: true });
    });
  }

  /** Rising strain that lands exactly on the implosion. */
  shatterCharge(seconds: number) {
    this.shattering = true;
    if (!this.ready(48)) return;
    this.tone('sawtooth', 48, 620, 0.16, 0.05, { attack: seconds });
    this.tone('sine', 36, 150, 0.4, 0.05, { attack: seconds });
    this.hiss('bandpass', 260, 7000, 2, 0.32, 0.05, { attack: seconds });
  }

  /** Three bass drops, each lower and longer, a rolling rumble, then a shimmer that drifts away. */
  implosion() {
    if (!this.ready(60)) return;
    // The music gets out of the way of the drop and swells back under the shimmer.
    this.duck(0.1, 1.6, 0.9);

    // The pop: one round, falling knock on top of everything.
    this.tone('sine', 640, 70, 0.5, 0.1);
    this.hiss('highpass', 2500, 5500, 0.7, 0.55, 0.09);
    this.bass(210, 46, 1, 0.55);
    this.bass(130, 34, 1, 1, 0.3);
    this.bass(92, 25, 1, 2.3, 0.78, 0.6);
    this.hiss('lowpass', 9000, 70, 0.8, 0.7, 1.9);
    this.hiss('lowpass', 420, 60, 1, 0.6, 2.4, { at: 0.5, attack: 0.25 });

    const root = 880 * semitones(this.shift);
    for (let i = 0; i < 12; i++) {
      const f = root * semitones(pentatonic((i * 3) % 11));
      const at = 0.55 + i * 0.13;
      // Two voices a few cents apart beat against each other: that is the shimmer.
      this.tone('sine', f, f, 0.055, 1.3, { at, attack: 0.05, wet: true });
      if (i % 2) this.tone('sine', f * 1.004, f * 1.004, 0.045, 1.3, { at, attack: 0.05, wet: true });
    }
    this.hiss('highpass', 6500, 11000, 0.6, 0.07, 1.8, { at: 0.6, attack: 0.5, wet: true });
  }

  /** Four rising notes and a held top, in the key of the current tier. */
  private fanfare(steps: readonly number[], peak: number) {
    steps.forEach((step, i) => {
      const f = 440 * semitones(this.shift + pentatonic(step));
      const last = i === steps.length - 1;
      this.tone('sine', f, f, peak, last ? 1.1 : 0.4, { at: i * 0.085, attack: 0.008, wet: true });
      this.tone('triangle', f * 2, f * 2, peak * 0.25, last ? 0.6 : 0.2, { at: i * 0.085, attack: 0.008 });
    });
  }

  milestone() {
    if (this.may('fanfare', 40)) this.fanfare([3, 5, 6, 8], 0.13);
  }

  /** The next core is ready. After a Core Shatter that is the prestige moment; after loading a save it is silent. */
  coreReady(tier: number) {
    this.setTier(tier);
    if (!this.shattering) return;
    this.shattering = false;
    if (tier < 2 || !this.ready(40)) return;
    this.duck(0.55, 1.4, 0.8);
    // A fifth opens from nothing, as if the bay powered up again, and the chime lands on its crest.
    const root = 110 * semitones(this.shift);
    for (const r of [1, 1.5, 2, 2.01]) this.tone('triangle', root * r * 0.94, root * r, 0.13, 1.1, { attack: 0.8, wet: true });
    this.hiss('bandpass', 240, 2600, 2.5, 0.12, 0.7, { attack: 0.8, wet: true });
    this.bass(70, 41, 0.5, 0.8, 0.8);
    this.fanfare([0, 2, 5, 7, 10], 0.15);
  }

  // ------------------------------------------------------------ continuous

  /** Called every frame, so the soundtrack is driven from here too. `carving` is true while a beam is on the core. */
  updateLaser(on: boolean, carving: boolean, heat: number, sweet: boolean) {
    if (!this.ctx) return;
    this.soundtrack!.update(dpsLevel(soundscape.dps));
    if (!on && !this.laserOn) return;
    const t = this.ctx.currentTime;
    // Letting go of a warm beam outside the sweet spot still bleeds off a little steam.
    if (!on && this.laserHeat > 0.25 && t - this.lastVent > 0.15 && this.ready()) {
      this.hiss('bandpass', 5600, 1800, 0.9, 0.05 + 0.13 * this.laserHeat, 0.12 + 0.3 * this.laserHeat);
    }
    this.laserOn = on;
    this.laserHeat = on ? heat : 0;
    this.laser.gain.gain.setTargetAtTime(on ? (0.13 + 0.05 * heat) * (carving ? 1 : 0.3) : 0, t, on ? 0.07 : 0.09);
    if (!on) return;
    // About five semitones from cold to critical, steepest near the top.
    const f = 82 * semitones(2 * heat + 3 * heat * heat);
    const [low, high, sub] = this.laser.oscs;
    low!.frequency.setTargetAtTime(f, t, 0.08);
    high!.frequency.setTargetAtTime(f * (sweet ? 1.5 : 1.012), t, 0.05);
    sub!.frequency.setTargetAtTime(f / 2, t, 0.08);
    this.laser.filter.frequency.setTargetAtTime(420 + 1300 * heat * heat, t, 0.08);
    this.laser.sizzle.gain.setTargetAtTime(0.04 + 0.3 * heat * heat, t, 0.06);
  }

  // ------------------------------------------------------------ music

  /** Make room for a big sound: drop the music to `depth`, hold, then let it swell back. */
  private duck(depth: number, hold: number, release: number) {
    const t = this.ctx!.currentTime;
    // A punch must not lift the music back up in the middle of a Core Shatter.
    if (t < this.duckedUntil && depth > this.duckDepth) return;
    this.duckDepth = depth;
    this.duckedUntil = t + hold;
    const { gain } = this.musicDuck;
    gain.cancelScheduledValues(t);
    gain.setTargetAtTime(depth, t, 0.02);
    gain.setTargetAtTime(1, t + hold, release);
  }

  /** Moves the music to the arrangement and key of a tier. Going back to tier 1 brings back the first stage. */
  setTier(tier: number) {
    this.tier = tier;
    this.shift = tierShift(tier);
    this.soundtrack?.setTier(tier);
  }
}
