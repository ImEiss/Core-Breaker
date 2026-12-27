import { BEAM, IDLE, PUNCH, SWARM, WEAKPOINT, clampFinite, clusterInterval, speedFactor, type UpgradeId } from '../config/balance';
import { CoreModel, type DamageReport, type DamageSource } from './coreModel';
import { Emitter } from './events';
import { SHATTER, applyShatter } from './prestige';
import { GameState, type BuyStatus, type SaveData } from './state';
import { dot, normalize, randomDir, type Vec3 } from './vec';

export type Hand = 0 | 1;

export interface Weakpoint {
  id: number;
  dir: Vec3;
  age: number;
  /** 0..1 progress of a beam cracking it. */
  focus: number;
}

/** All directions are unit vectors in the core's own (rotating) space. */
export interface SimEvents {
  hit: { source: DamageSource; dir: Vec3; amount: number; crit: boolean; weak: boolean; speed: number; hand: Hand | null };
  plateBreak: { index: number; layer: number; dir: Vec3; value: number; flight: number; clean: boolean };
  reactorChip: { dir: Vec3; value: number; flight: number };
  layerBreak: { layer: number; atReactor: boolean };
  shieldHit: { dir: Vec3 };
  shieldBreak: void;
  shieldUp: void;
  weakSpawn: Weakpoint;
  weakShatter: { dir: Vec3; source: DamageSource };
  shockwave: { dir: Vec3 };
  /** An armored belt slab took the hit. */
  beltBlock: { dir: Vec3 };
  surgeStart: { seconds: number };
  surgeEnd: void;
  sweetSpot: void;
  burst: { dir: Vec3; amount: number };
  overheat: void;
  droneFire: { dir: Vec3 };
  sawBite: { dir: Vec3 };
  lightning: { dirs: Vec3[] };
  collect: { value: number };
  shatter: { tier: number; dark: number };
  coreReady: { tier: number };
}

/** Reactor pays shards each time it loses this fraction of HP. */
const REACTOR_CHIP = 0.04;
const MAX_IN_FLIGHT = 128;

/**
 * The whole game without graphics. The renderer, the audio and the tests all
 * drive or listen to this one class, so what the tests prove is what ships.
 */
export class GameSim extends Emitter<SimEvents> {
  core: CoreModel;
  weakpoints: Weakpoint[] = [];
  combo = 0;
  heat = 0;
  overheated = 0;
  /** Seconds into the Core Shatter, or -1 while playing. */
  shatterTime = -1;
  /** Rotation of the armored belt about the core's axis, in radians. */
  beltAngle = 0;
  /** Seconds left in the current Fracture Surge, 0 outside one. */
  surge = 0;
  /** Seconds since the player last punched or fired. */
  resting = 0;
  /** Direction from the core to the player; seated weakpoints stay on this side. */
  playerDir: Vec3 = { x: 0, y: 0, z: 1 };
  /** Aim of each hand while its beam is on the core. */
  readonly beams: [Vec3 | null, Vec3 | null] = [null, null];
  /** Triggers held, even when the ray misses the core. */
  readonly firing: [boolean, boolean] = [false, false];

  private comboTimer = 0;
  private handCooldown: [number, number] = [0, 0];
  private beamTimer = 0;
  private droneTimer = 0;
  private sawTimer = 0;
  private sawAngle = 0;
  private pylonTimer = 0;
  private weakTimer = 2.5;
  private weakId = 0;
  private surgeTimer = 0;
  private wasFiring = false;
  private lastAim: Vec3 = { x: 0, y: 0, z: 1 };
  private wasSweet = false;
  private chipAt = 1;
  private inFlight: Array<{ t: number; value: number }> = [];

  constructor(readonly state: GameState, private rng: () => number = Math.random) {
    super();
    this.core = CoreModel.restore(state.data.tier, state.data.core);
    this.resetChip();
    this.resetRhythm();
  }

  get shattering() {
    return this.shatterTime >= 0;
  }
  get inSweetSpot() {
    return this.overheated <= 0 && this.heat >= this.state.derived.sweetStart && this.heat <= BEAM.sweetEnd;
  }
  /** Damage bonus from the current streak, e.g. 0.4 for +40%. */
  get comboBonus() {
    return this.combo * this.state.derived.comboPerStack;
  }

  /** Weakpoint damage multiplier right now, Fracture Surge included. */
  get weakMult() {
    const surge = this.core.def.mechanics.surge;
    return this.state.derived.weakMult * (this.surge > 0 && surge ? surge.weakMult : 1);
  }

  /** Whether an armored belt slab covers this direction. The reactor has no belt. */
  beltCovers(dir: Vec3): boolean {
    const belt = this.core.def.mechanics.belt;
    if (!belt || this.core.atReactor || Math.abs(dir.y) > belt.halfHeight) return false;
    const turns = ((Math.atan2(dir.x, dir.z) - this.beltAngle) / (2 * Math.PI)) * belt.slabs;
    // Slabs are centered on whole numbers.
    return Math.abs(turns - Math.round(turns)) < belt.cover / 2;
  }

  /** Swarm damage multiplier: 1 beside an active player, rising to `derived.autonomy` while they rest. */
  get autonomy() {
    const k = Math.min(1, Math.max(0, (this.resting - IDLE.restDelay) / IDLE.restRamp));
    return 1 + (this.state.derived.autonomy - 1) * k;
  }

  save(): SaveData {
    return this.state.snapshot(this.shattering ? null : this.core.serialize());
  }

  /** Swap in another save (import or reset) without rebuilding listeners. */
  loadSave(data: SaveData) {
    this.state.data = data;
    this.state.pending = 0;
    this.inFlight = [];
    this.weakpoints = [];
    this.combo = this.heat = this.overheated = 0;
    this.shatterTime = -1;
    this.core = CoreModel.restore(data.tier, data.core);
    this.resetChip();
    this.resetRhythm();
    this.state.refresh();
    this.emit('coreReady', { tier: data.tier });
  }

  buy(id: UpgradeId): BuyStatus {
    return this.state.buy(id);
  }

  // ------------------------------------------------------------ player input

  /** One gauntlet strike. Returns false when it was too slow or too soon to count. */
  punch(rawDir: Vec3, speed: number, hand: Hand): boolean {
    if (this.shattering || speed < PUNCH.minSpeed || this.handCooldown[hand] > 0) return false;
    this.handCooldown[hand] = PUNCH.cooldown;
    const s = this.state.derived;
    const dir = normalize(rawDir);
    this.state.data.stats.punches++;
    this.resting = 0;

    let amount = s.punchDamage * speedFactor(speed) * (1 + this.comboBonus);
    const crit = speed >= PUNCH.critSpeed || this.rng() < s.critChance;
    if (crit) amount *= s.critMult;

    if (s.comboMax > 0) {
      this.combo = Math.min(s.comboMax, this.combo + 1);
      this.comboTimer = PUNCH.comboWindow;
      this.state.data.stats.bestCombo = Math.max(this.state.data.stats.bestCombo, this.combo);
    }

    const wp = this.findWeakpoint(dir, PUNCH.weakpointReach);
    if (wp) {
      amount *= this.weakMult;
      this.breakWeakpoint(wp, 'punch');
      if (s.shockFraction > 0 && !this.core.atReactor) {
        this.emit('shockwave', { dir: wp.dir });
        const targets = this.core.platesNear(wp.dir, PUNCH.shockAngle).map((i) => this.core.faces[i]!.dir);
        // Share the blast so its total does not depend on how many plates are left.
        const each = (amount * s.shockFraction) / Math.max(1, targets.length);
        this.strike(wp.dir, amount, 'punch', { crit, weak: true, speed, hand });
        for (const t of targets) this.strike(t, each, 'punch', null);
        return true;
      }
    }
    this.strike(wp ? wp.dir : dir, amount, 'punch', { crit, weak: !!wp, speed, hand });
    return true;
  }

  /** Call every frame per hand. `dir` is null when the beam misses the core. */
  setBeam(hand: Hand, firing: boolean, dir: Vec3 | null) {
    const on = firing && this.state.derived.lasers && !this.shattering;
    this.firing[hand] = on;
    this.beams[hand] = on && dir ? normalize(dir) : null;
  }

  // ------------------------------------------------------------ simulation

  update(dt: number) {
    if (!(dt > 0)) return;
    dt = Math.min(dt, 0.1);
    this.state.data.stats.playTime += dt;
    this.updateInFlight(dt);
    this.handCooldown[0] = Math.max(0, this.handCooldown[0] - dt);
    this.handCooldown[1] = Math.max(0, this.handCooldown[1] - dt);

    if (this.shattering) {
      this.shatterTime += dt;
      this.heat = Math.max(0, this.heat - BEAM.coolPerSecond * dt);
      if (this.shatterTime >= SHATTER.total) {
        this.shatterTime = -1;
        this.weakTimer = 2;
        this.emit('coreReady', { tier: this.core.def.tier });
      }
      return;
    }

    if (this.combo > 0 && (this.comboTimer -= dt) <= 0) this.combo = 0;
    this.core.update(dt);
    this.updateRhythm(dt);
    this.updateWeakpoints(dt);
    this.updateBeams(dt);
    if (!this.shattering) this.updateSwarm(dt);
  }

  private updateInFlight(dt: number) {
    let landed = 0;
    for (let i = this.inFlight.length - 1; i >= 0; i--) {
      const f = this.inFlight[i]!;
      if ((f.t -= dt) > 0) continue;
      landed += f.value;
      this.inFlight[i] = this.inFlight[this.inFlight.length - 1]!;
      this.inFlight.pop();
    }
    if (landed <= 0) return;
    this.state.pending = this.inFlight.length === 0 ? 0 : Math.max(0, this.state.pending - landed);
    this.state.addShards(landed);
    this.emit('collect', { value: landed });
  }

  private updateRhythm(dt: number) {
    const { belt, surge } = this.core.def.mechanics;
    if (belt) this.beltAngle = (this.beltAngle + belt.spin * dt) % (2 * Math.PI);
    if (!surge) return;
    if (this.surge > 0) {
      this.surge = Math.max(0, this.surge - dt);
      if (this.surge === 0) this.emit('surgeEnd', undefined);
    } else if ((this.surgeTimer -= dt) <= 0) {
      this.surgeTimer = surge.every;
      this.surge = surge.duration + this.state.derived.surgeSeconds;
      // A surge with nothing to strike would be a letdown.
      this.weakTimer = 0;
      this.emit('surgeStart', { seconds: this.surge });
    }
  }

  private resetRhythm() {
    this.surge = 0;
    this.surgeTimer = this.core.def.mechanics.surge?.every ?? 0;
  }

  private updateWeakpoints(dt: number) {
    for (let i = this.weakpoints.length - 1; i >= 0; i--) {
      const w = this.weakpoints[i]!;
      w.age += dt;
      w.focus = Math.max(0, w.focus - dt * 0.4);
      if (w.age > WEAKPOINT.lifetime) this.weakpoints.splice(i, 1);
    }
    if ((this.weakTimer -= dt) > 0) return;
    const { cluster } = this.core.def.mechanics;
    this.weakTimer = this.state.derived.weakInterval * clusterInterval(cluster) * (0.8 + 0.4 * this.rng());
    // Clusters pack closer together, otherwise they would not fit in the arc a seated player can reach.
    const spacing = cluster > 1 ? 0.87 : 0.7;
    for (let i = 0; i < cluster && this.weakpoints.length < WEAKPOINT.max; i++) this.spawnWeakpoint(spacing);
  }

  private spawnWeakpoint(spacing: number) {
    const seated = this.state.data.settings.mode === 'seated';
    let dir = randomDir(this.rng);
    for (let tries = 0; tries < 24; tries++) {
      // Seated players only get fractures they can reach without leaning. Standing gets the full sphere,
      // minus the very bottom.
      const reachable = seated ? dot(dir, this.playerDir) > 0.55 : dir.y > -0.6;
      if (reachable && this.weakpoints.every((w) => dot(w.dir, dir) < spacing)) break;
      dir = randomDir(this.rng);
      if (tries === 23) dir = { ...this.playerDir };
    }
    const w: Weakpoint = { id: ++this.weakId, dir, age: 0, focus: 0 };
    this.weakpoints.push(w);
    this.emit('weakSpawn', w);
  }

  private findWeakpoint(dir: Vec3, reach: number): Weakpoint | null {
    let best: Weakpoint | null = null;
    let bestDot = Math.cos(reach);
    for (const w of this.weakpoints) {
      const d = dot(w.dir, dir);
      if (d >= bestDot) {
        bestDot = d;
        best = w;
      }
    }
    return best;
  }

  private breakWeakpoint(w: Weakpoint, source: DamageSource) {
    const i = this.weakpoints.indexOf(w);
    if (i >= 0) this.weakpoints.splice(i, 1);
    this.state.data.stats.weakpoints++;
    this.emit('weakShatter', { dir: w.dir, source });
  }

  private updateBeams(dt: number) {
    const s = this.state.derived;
    const firing = this.firing[0] || this.firing[1];
    const aim = this.beams[0] ?? this.beams[1];
    if (aim) this.lastAim = aim;

    if (this.overheated > 0) {
      this.overheated -= dt;
      this.heat = Math.max(0, this.overheated / BEAM.overheatLock);
      this.wasFiring = false;
      this.wasSweet = false;
      return;
    }

    // Letting go inside the sweet spot vents everything as one burst.
    if (!firing) {
      if (this.wasFiring && this.inSweetSpot) {
        const amount = s.beamDps * 2 * s.burstSeconds;
        this.heat = 0;
        this.emit('burst', { dir: this.lastAim, amount });
        this.strike(this.lastAim, amount, 'beam', { crit: true, weak: false, speed: 0, hand: null });
      }
      this.wasFiring = false;
      this.wasSweet = false;
      this.beamTimer = 0;
      this.heat = Math.max(0, this.heat - BEAM.coolPerSecond * dt);
      return;
    }

    this.wasFiring = true;
    this.heat += BEAM.heatPerSecond * dt;
    const sweet = this.inSweetSpot;
    if (sweet && !this.wasSweet) this.emit('sweetSpot', undefined);
    this.wasSweet = sweet;
    if (this.heat >= 1) {
      this.heat = 1;
      this.overheated = BEAM.overheatLock;
      this.emit('overheat', undefined);
      return;
    }

    this.beamTimer += dt;
    while (this.beamTimer >= BEAM.tick && !this.shattering) {
      this.beamTimer -= BEAM.tick;
      const tickDamage = s.beamDps * BEAM.tick * (sweet ? s.sweetMult : 1);
      for (let h = 0 as Hand; h < 2 && !this.shattering; h++) {
        const dir = this.beams[h];
        if (!dir) continue;
        this.strike(dir, tickDamage, 'beam', { crit: sweet, weak: false, speed: 0, hand: h as Hand });
        this.focusWeakpoint(this.findWeakpoint(dir, BEAM.weakpointReach), BEAM.tick);
        if (s.splitFraction > 0 && !this.shattering) {
          const target = this.weakpoints[h] ?? this.weakpoints[0];
          if (target) {
            this.strike(target.dir, tickDamage * s.splitFraction, 'beam', null);
            this.focusWeakpoint(target, BEAM.tick * (0.5 + s.splitFraction));
          }
        }
      }
    }
  }

  private focusWeakpoint(w: Weakpoint | null, seconds: number) {
    if (!w || this.shattering || !this.weakpoints.includes(w)) return;
    w.focus += seconds / BEAM.focusTime;
    if (w.focus < 1) return;
    const s = this.state.derived;
    this.breakWeakpoint(w, 'beam');
    // Heat and Refraction count here too, as crits and the shockwave do for a punch. Without them fists pull far ahead.
    const crack = BEAM.crackSeconds * (this.inSweetSpot ? s.sweetMult : 1) * (1 + s.splitFraction);
    this.strike(w.dir, s.beamDps * crack * this.weakMult, 'beam', { crit: true, weak: true, speed: 0, hand: null });
  }

  private updateSwarm(dt: number) {
    const s = this.state.derived;
    this.resting = this.firing[0] || this.firing[1] ? 0 : this.resting + dt;
    const auto = this.autonomy;
    if (s.drones > 0 && (this.droneTimer += dt) >= SWARM.droneTick) {
      const volleys = Math.min(3, s.drones);
      const each = (s.droneDps * auto * this.droneTimer) / volleys;
      this.droneTimer = 0;
      for (let i = 0; i < volleys && !this.shattering; i++) {
        const dir = randomDir(this.rng);
        this.emit('droneFire', { dir });
        this.strike(dir, each, 'swarm', null);
      }
    }
    if (s.saws > 0 && !this.shattering) {
      this.sawAngle += dt * 1.7;
      if ((this.sawTimer += dt) >= SWARM.sawTick) {
        const dir = { x: Math.cos(this.sawAngle), y: 0.25 * Math.sin(this.sawAngle * 0.37), z: Math.sin(this.sawAngle) };
        this.emit('sawBite', { dir });
        this.strike(normalize(dir), s.sawDps * auto * this.sawTimer, 'swarm', null);
        this.sawTimer = 0;
      }
    }
    if (s.pylons > 0 && !this.shattering && (this.pylonTimer += dt) >= SWARM.pylonInterval) {
      this.pylonTimer = 0;
      const start = randomDir(this.rng);
      const dirs = [start];
      const near = this.core.platesNear(start, 1.2);
      for (let i = 1; i < s.pylonChain; i++) {
        const pick = near.length ? near.splice(Math.floor(this.rng() * near.length), 1)[0]! : -1;
        dirs.push(pick >= 0 ? this.core.faces[pick]!.dir : randomDir(this.rng));
      }
      this.emit('lightning', { dirs });
      for (const d of dirs) this.strike(d, s.pylonDamage * auto, 'swarm', null);
    }
  }

  /** The one place damage enters the core and turns into shards, layers and shatters. */
  private strike(
    dir: Vec3, amount: number, source: DamageSource,
    show: { crit: boolean; weak: boolean; speed: number; hand: Hand | null } | null,
  ) {
    if (this.shattering) return;
    if (!show?.weak && this.beltCovers(dir)) {
      amount *= this.core.def.mechanics.belt!.pass;
      this.emit('beltBlock', { dir });
    }
    const layer = this.core.layer;
    const crust = this.core.def.mechanics.crust;
    const plateYield = this.core.plateYield;
    const report: DamageReport = this.core.damage(dir, clampFinite(amount), source);
    if (show) this.emit('hit', { source, dir, amount: clampFinite(amount), ...show });
    if (report.shieldBroke) this.emit('shieldBreak', undefined);
    else if (report.shieldHit) this.emit('shieldHit', { dir });

    for (const index of report.broken) {
      const plate = this.core.faces[index]!.dir;
      const clean = this.core.brokeClean(index);
      const earned = this.earn(clean && crust ? plateYield * (1 + crust.burstBonus) : plateYield, plate);
      this.emit('plateBreak', { index, layer, dir: plate, clean, ...earned });
    }
    if (report.shieldRaised) this.emit('shieldUp', undefined);

    if (report.layerCleared) {
      this.core.advanceLayer();
      this.weakpoints = [];
      this.weakTimer = Math.min(this.weakTimer, 1.5);
      this.emit('layerBreak', { layer, atReactor: this.core.atReactor });
      if (this.core.shield > 0) this.emit('shieldUp', undefined);
    } else if (this.core.atReactor) {
      const left = this.core.layerFraction;
      let chips = 0;
      while (this.chipAt - REACTOR_CHIP >= left - 1e-9 && this.chipAt > 1e-6) {
        this.chipAt -= REACTOR_CHIP;
        chips++;
      }
      if (chips > 0) {
        this.emit('reactorChip', { dir, ...this.earn(this.core.def.reactorYield * REACTOR_CHIP * chips, dir) });
      }
    }
    if (report.destroyed) this.beginShatter();
  }

  private earn(base: number, dir: Vec3): { value: number; flight: number } {
    const s = this.state.derived;
    const surge = this.core.def.mechanics.surge;
    let value = base * s.yieldMult * (this.surge > 0 && surge ? surge.yieldMult + s.surgeYield : 1);
    let flight = s.flightTime * (0.85 + 0.3 * this.rng());
    const reach = Math.cos(s.magnetAngle);
    if (s.magnetBonus > 0 && this.beams.some((b) => b && dot(b, dir) >= reach)) {
      value *= 1 + s.magnetBonus;
      flight *= 0.6;
    }
    value = clampFinite(value);
    this.state.pending = clampFinite(this.state.pending + value);
    if (this.inFlight.length >= MAX_IN_FLIGHT) this.inFlight[this.inFlight.length - 1]!.value += value;
    else this.inFlight.push({ t: flight, value });
    return { value, flight };
  }

  private beginShatter() {
    const tier = this.state.data.tier;
    this.shatterTime = 0;
    this.weakpoints = [];
    this.inFlight = [];
    this.state.pending = 0;
    this.combo = 0;
    this.overheated = 0;
    this.beams[0] = this.beams[1] = null;
    this.firing[0] = this.firing[1] = false;
    this.wasFiring = false;
    const dark = applyShatter(this.state.data);
    this.core = new CoreModel(this.state.data.tier);
    this.resetChip();
    this.resetRhythm();
    this.state.refresh();
    this.emit('shatter', { tier, dark });
  }

  private resetChip() {
    this.chipAt = 1;
    while (this.chipAt - REACTOR_CHIP >= this.core.layerFraction && this.core.atReactor) this.chipAt -= REACTOR_CHIP;
  }
}
