import { CROSSFADE, LAYERS, layerLevel, musicStage, type Layer, type MusicStage } from './musicStages';
import { semitones, tierShift } from './scale';

/** Seconds per sixteenth note: 84 beats a minute, a resting pulse that a punching rhythm can sit on. */
const STEP = 60 / 84 / 4;
/** Notes are queued this far ahead, so an uneven frame rate never bends the rhythm. */
const LOOKAHEAD = 0.25;
/** Sixteenths per chord: four bars. */
const CHORD_STEPS = 64;
/**
 * Semitones above the key. Only pentatonic notes, over a drone that never moves, so chimes and level-up
 * notes fit whenever they land. The first note is the bass.
 */
const CHORDS = [
  [-3, 4, 7, 12],
  [0, 7, 12, 16],
  [-5, 2, 9, 14],
  [2, 9, 14, 19],
] as const;
/** Index into the chord, or -1 to rest. */
const GROOVE = [0, -1, -1, 2, -1, -1, 1, -1, 3, -1, -1, 2, -1, -1, 1, -1];
const ARP = [0, 2, 1, 3, 2, -1, 3, 1, 0, 3, 2, -1, 1, 3, 2, 1];
/** How hard each sixteenth is hit; 0 rests. */
const BASS = [1, 0, 0.55, 0, 0.8, 0, 0.55, 0.35, 0.9, 0, 0.55, 0, 0.8, 0, 0.6, 0.45];

interface Strand {
  fade: GainNode;
  /** Where the layer plugs in: the mix, and for some also the echo. */
  outs: AudioNode[];
  target: number;
  connected: boolean;
  /** When the last change of level is over. */
  settled: number;
}

interface Voice {
  oscs: OscillatorNode[];
  /** Pitch of each oscillator relative to the note. */
  ratios: number[];
  amp: GainNode;
}

/**
 * The adaptive soundtrack. Every oscillator is built once and lives forever:
 * notes only schedule pitch and loudness on it, so playing costs no new nodes.
 * A layer that has faded out is unplugged, and the browser then skips its
 * whole branch, so early stages cost a fraction of the last one.
 */
export class Soundtrack {
  stage: MusicStage = 1;
  private strands = {} as Record<Layer, Strand>;
  private mix: GainNode;
  private echo: DelayNode;
  private drone: OscillatorNode[] = [];
  private droneFilter!: BiquadFilterNode;
  private air!: GainNode;
  private pad!: Voice;
  private tension: OscillatorNode[] = [];
  private shimmer!: Voice;
  private groove!: Voice;
  private bass!: Voice;
  private arp: Voice[] = [];
  private shift = 0;
  private audible = true;
  private step = 0;
  private nextAt = 0;
  private lastSwell = -1;

  constructor(private ctx: BaseAudioContext, noise: AudioBuffer, out: AudioNode) {
    this.mix = ctx.createGain();
    // Leave room for the effects: nothing under the punch's thud, and a dip where its crack sits.
    const floor = this.filter('highpass', 38, 0.7);
    const dip = this.filter('peaking', 2600, 0.8);
    dip.gain.value = -5;
    this.mix.connect(floor).connect(dip).connect(out);

    this.echo = ctx.createDelay(1);
    this.echo.delayTime.value = STEP * 3;
    const damp = this.filter('lowpass', 2400, 0.5);
    const feedback = ctx.createGain();
    feedback.gain.value = 0.42;
    this.echo.connect(damp).connect(feedback).connect(this.echo);
    damp.connect(this.mix);

    for (const layer of LAYERS) {
      const fade = ctx.createGain();
      fade.gain.value = 0;
      this.strands[layer] = { fade, outs: [this.mix], target: 0, connected: false, settled: 0 };
    }
    this.buildDrone(noise);
    this.buildIndustry(noise);
    this.buildNotes();
    this.buildPad();
    this.buildTension();
    this.nextAt = ctx.currentTime + 0.1;
    this.tune(0);
    this.balance();
  }

  /** Crossfades to the arrangement and the key of a tier. */
  setTier(tier: number) {
    const stage = musicStage(tier);
    const shift = tierShift(tier);
    if (stage === this.stage && shift === this.shift) return;
    // Going back to the start is a fresh start, not a rewind into the middle of a phrase.
    if (stage < this.stage) this.step = 0;
    this.stage = stage;
    this.shift = shift;
    this.tune(0.8);
    this.balance();
  }

  /** Muted music stops costing anything once it has faded. */
  setAudible(on: boolean) {
    if (on === this.audible) return;
    this.audible = on;
    this.balance();
  }

  /** Call every frame. `energy` is 0..1: how much damage is being dealt. */
  update(energy: number) {
    const t = this.ctx.currentTime;
    if (this.lastSwell < 0 || t - this.lastSwell > 0.25) {
      this.lastSwell = t;
      // Slow enough that nobody notices it happen.
      this.mix.gain.setTargetAtTime(0.85 + 0.3 * energy, t, 1.5);
      this.droneFilter.frequency.setTargetAtTime(200 + 420 * energy, t, 1.5);
      this.air.gain.setTargetAtTime(0.012 + 0.03 * energy * energy, t, 1.5);
      for (const s of Object.values(this.strands)) {
        if (s.connected && s.target === 0 && t > s.settled) {
          s.fade.disconnect();
          s.connected = false;
        }
      }
    }
    // After a stall, drop what was missed instead of playing it all at once.
    if (this.nextAt < t) {
      const missed = Math.ceil((t - this.nextAt) / STEP);
      this.step += missed;
      this.nextAt += missed * STEP;
    }
    while (this.nextAt < t + LOOKAHEAD) {
      this.play(this.step, this.nextAt);
      this.step++;
      this.nextAt += STEP;
    }
  }

  // ------------------------------------------------------------ arrangement

  private balance() {
    const t = this.ctx.currentTime;
    for (const layer of LAYERS) {
      const s = this.strands[layer];
      const target = this.audible ? layerLevel(layer, this.stage) : 0;
      if (target === s.target) continue;
      s.target = target;
      s.settled = t + CROSSFADE * 2.5;
      if (!s.connected) {
        for (const out of s.outs) s.fade.connect(out);
        s.connected = true;
        // Do not wait up to eleven seconds for the next chord to open the pad.
        if (layer === 'pad') this.pad.amp.gain.setTargetAtTime(1, t, 1);
      }
      // Three time constants reach 95%.
      s.fade.gain.cancelScheduledValues(t);
      s.fade.gain.setTargetAtTime(target, t, CROSSFADE / 3);
    }
  }

  private hz(semis: number, octave: number) {
    return 55 * 2 ** octave * semitones(this.shift + semis);
  }

  /** Retune the held voices. Notes pick up the new key by themselves. */
  private tune(glide: number) {
    const t = this.ctx.currentTime;
    const set = (o: OscillatorNode, f: number) => {
      if (glide) o.frequency.setTargetAtTime(f, t, glide);
      else o.frequency.value = f;
    };
    const root = this.hz(0, 0);
    [1, 1.5, 2.007, 1.005].forEach((r, i) => set(this.drone[i]!, root * r));
    // Root against the ninth: unresolved, but still in the scale.
    [1, 1.004, 2.245].forEach((r, i) => set(this.tension[i]!, root * r));
    this.voicePad(t, glide || 0.01);
  }

  private get chord() {
    return CHORDS[Math.floor(this.step / CHORD_STEPS) % CHORDS.length]!;
  }

  private voicePad(t: number, glide: number) {
    this.pad.oscs.forEach((o, i) => o.frequency.setTargetAtTime(this.hz(this.chord[i]!, i ? 1 : 2), t, glide));
  }

  /** Layers that are unplugged get no events: nothing would ever consume them. */
  private live(layer: Layer) {
    return this.strands[layer].connected;
  }

  private play(step: number, t: number) {
    const chord = this.chord;
    const at = step % 16;
    const inChord = step % CHORD_STEPS;

    if (this.live('pad')) {
      // Breathe out before each change of chord, so the notes move while it is quiet.
      if (inChord === CHORD_STEPS - 6) this.pad.amp.gain.setTargetAtTime(0.2, t, 0.35);
      if (inChord === 0) {
        this.voicePad(t, 0.04);
        this.pad.amp.gain.setTargetAtTime(1, t, 1.7);
      }
    }
    // Sparse on purpose: about one soft bell every four seconds.
    if (this.live('shimmer') && step % 8 === 0 && Math.random() < 0.36) {
      const note = this.hz(chord[Math.floor(Math.random() * 4)]!, 3);
      this.pitch(this.shimmer, t, note);
      this.shimmer.amp.gain.setTargetAtTime(0.5 + 0.5 * Math.random(), t, 0.25);
      this.shimmer.amp.gain.setTargetAtTime(0, t + 0.8, 0.7);
    }
    const g = GROOVE[at]!;
    if (g >= 0 && this.live('groove')) this.pluck(this.groove, t, this.hz(chord[g]!, 1), at % 8 === 0 ? 1 : 0.7, 0.09);
    const b = BASS[at]!;
    if (b > 0 && this.live('bass')) this.pluck(this.bass, t, this.hz(chord[0], 0), b, 0.1);
    const a = ARP[at]!;
    if (a >= 0 && this.live('arp')) {
      // Every other bar climbs an octave for the last half.
      const octave = step % 32 >= 24 ? 5 : 4;
      this.pluck(this.arp[step % 2]!, t, this.hz(chord[a]!, octave), at % 4 === 0 ? 1 : 0.65, 0.12);
    }
  }

  private pitch(v: Voice, t: number, f: number) {
    v.oscs.forEach((o, i) => o.frequency.setValueAtTime(f * v.ratios[i]!, t));
  }

  private pluck(v: Voice, t: number, f: number, peak: number, decay: number) {
    this.pitch(v, t, f);
    v.amp.gain.setTargetAtTime(peak, t, 0.006);
    v.amp.gain.setTargetAtTime(0, t + 0.03, decay);
  }

  // ------------------------------------------------------------ instruments

  private filter(type: BiquadFilterType, hz: number, q: number) {
    const f = this.ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = hz;
    f.Q.value = q;
    // The slow sweeps need new coefficients once per block, not once per sample.
    f.frequency.automationRate = 'k-rate';
    return f;
  }

  private osc(type: OscillatorType, hz = 110, cents = 0) {
    const o = this.ctx.createOscillator();
    o.type = type;
    o.frequency.value = hz;
    o.detune.value = cents;
    o.start();
    return o;
  }

  private level(gain: number) {
    const g = this.ctx.createGain();
    g.gain.value = gain;
    return g;
  }

  private lfo(hz: number, depth: number, target: AudioParam) {
    this.osc('sine', hz).connect(this.level(depth)).connect(target);
  }

  private noise(buffer: AudioBuffer) {
    const s = this.ctx.createBufferSource();
    s.buffer = buffer;
    s.loop = true;
    s.start();
    return s;
  }

  /** Warm low chord that breathes, with a trace of air above it. */
  private buildDrone(noise: AudioBuffer) {
    const out = this.strands.drone.fade;
    this.droneFilter = this.filter('lowpass', 200, 0.7);
    this.drone = (['triangle', 'triangle', 'triangle', 'sawtooth'] as const).map((type) => {
      const o = this.osc(type);
      o.connect(this.droneFilter);
      return o;
    });
    this.lfo(0.07, 50, this.droneFilter.frequency);
    this.droneFilter.connect(this.level(0.04)).connect(out);
    const band = this.filter('bandpass', 900, 0.6);
    this.lfo(0.05, 350, band.frequency);
    this.air = this.level(0.012);
    this.noise(noise).connect(band).connect(this.air).connect(out);
  }

  /** Distant machinery: low filtered noise that throbs once a beat. */
  private buildIndustry(noise: AudioBuffer) {
    const band = this.filter('bandpass', 240, 1.4);
    const throb = this.level(0.26);
    this.lfo(1 / (STEP * 4), 0.11, throb.gain);
    this.lfo(0.09, 90, band.frequency);
    this.noise(noise).connect(band).connect(throb).connect(this.strands.industry.fade);
  }

  private buildNotes() {
    const voice = (types: OscillatorType[], ratios: number[], out: AudioNode): Voice => {
      const amp = this.level(0);
      const oscs = types.map((type) => {
        const o = this.osc(type);
        o.connect(amp);
        return o;
      });
      amp.connect(out);
      return { oscs, ratios, amp };
    };
    const { shimmer, groove, bass, arp } = this.strands;

    const bell = this.level(0.075);
    bell.connect(shimmer.fade);
    this.shimmer = voice(['sine', 'sine'], [1, 0.5], bell);

    const muted = this.filter('lowpass', 620, 2.5);
    this.lfo(0.06, 220, muted.frequency);
    muted.connect(this.level(0.14)).connect(groove.fade);
    this.groove = voice(['square'], [1], muted);

    const low = this.filter('lowpass', 420, 2);
    this.lfo(0.045, 140, low.frequency);
    low.connect(this.level(0.14)).connect(bass.fade);
    // The octave above the root carries the line on speakers too small for the root itself.
    this.bass = voice(['sawtooth', 'sine'], [1, 2], low);

    this.arp = [-0.45, 0.45].map((side) => {
      const pan = this.ctx.createStereoPanner();
      pan.pan.value = side;
      pan.connect(this.level(0.1)).connect(arp.fade);
      return voice(['triangle'], [1], pan);
    });

    for (const strand of [shimmer, arp]) {
      const send = this.level(0.48);
      send.connect(this.echo);
      strand.outs.push(send);
    }
  }

  /** Four soft saws, spread left and right. */
  private buildPad() {
    const warm = [-0.6, 0.6].map((side) => {
      const f = this.filter('lowpass', 750, 0.6);
      this.lfo(side < 0 ? 0.05 : 0.065, 260, f.frequency);
      const pan = this.ctx.createStereoPanner();
      pan.pan.value = side;
      f.connect(pan);
      return { f, pan };
    });
    const amp = this.level(0.2);
    const oscs = [-6, 5, -4, 7].map((cents, i) => {
      const o = this.osc('sawtooth', 220, cents);
      o.connect(warm[i % 2]!.f);
      return o;
    });
    for (const { pan } of warm) pan.connect(amp);
    amp.connect(this.level(0.058)).connect(this.strands.pad.fade);
    this.pad = { oscs, ratios: [1, 1, 1, 1], amp };
  }

  /** A resonance that slowly climbs and falls through a held low interval. */
  private buildTension() {
    const peak = this.filter('bandpass', 420, 5);
    this.lfo(0.04, 240, peak.frequency);
    this.tension = [0, 0, 0].map(() => {
      const o = this.osc('sawtooth');
      o.connect(peak);
      return o;
    });
    peak.connect(this.level(0.105)).connect(this.strands.tension.fade);
  }
}
