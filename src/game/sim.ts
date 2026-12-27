import {
  ARMOR, BEAM, BURN, CASCADE, CONDUIT, ECHO, FAULT, IDLE, LOCK, OVERCHARGE, PUNCH, RALLY_SECONDS, RAMP, SWARM, THERMAL, WEAKPOINT,
  clampFinite, clusterInterval, detonation, speedFactor,
} from '../config/balance';
import type { NodeId } from '../config/skillTree';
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

/** A fracture zone: hits inside its radius count for more until it wears out. */
export interface Fault {
  id: number;
  dir: Vec3;
  /** Damage multiplier for fists here, before Fault Harmonics. Beams and swarm get `FAULT.other`. */
  mult: number;
  age: number;
  /** 0..1, closes at 1. */
  wear: number;
}

/** What the views need to know about one blow. */
interface Show {
  crit: boolean;
  weak: boolean;
  speed: number;
  hand: Hand | null;
}

/** All directions are unit vectors in the core's own (rotating) space. */
export interface SimEvents {
  hit: { source: DamageSource; dir: Vec3; amount: number; crit: boolean; weak: boolean; speed: number; hand: Hand | null };
  plateBreak: { index: number; layer: number; dir: Vec3; value: number; flight: number; clean: boolean };
  reactorChip: { dir: Vec3; value: number; flight: number };
  layerBreak: { layer: number; atReactor: boolean };
  /** A punch spent this much Core Heat (0 to 1.5) in one blast. */
  detonate: { dir: Vec3; heat: number; amount: number };
  coreHot: void;
  /** Fists cracked the core open. */
  exposed: { seconds: number };
  faultOpen: Fault;
  /** A fracture zone wore out. */
  faultShatter: { dir: Vec3; source: DamageSource };
  echo: { dir: Vec3 };
  overcharge: { dir: Vec3 };
  cascade: void;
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
  /** Core Heat: 1 is full, Thermal Shatter raises the limit. Beams add it, a punch spends all of it. */
  coreHeat = 0;
  /** 0..1 growth of Core Overheat's burn while the core stays full. */
  burn = 0;
  /** Seconds left of the clean, vented core after a detonation. */
  vent = 0;
  /** Seconds left of a core cracked open by fists. */
  exposed = 0;
  /** 0..1 progress of the beams' Thermal Ramp. */
  ramp = 0;
  /** Overcharge Fist, 0..1. */
  charge = 0;
  /** 0..1 of the armor that beams and saws can melt. */
  melt = 0;
  /** Seconds left of Kinetic Rally. */
  rally = 0;
  faults: Fault[] = [];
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

  private echoes: Array<{ t: number; dir: Vec3; amount: number }> = [];
  private faultTimer = 0;
  private faultId = 0;
  private heatHold = 0;
  private conduitTimer = 0;
  private cascadeIn = 0;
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

  get coreFull() {
    return this.coreHeat >= this.state.derived.heatCap - 1e-6;
  }

  /** Share of damage the armor stops right now. */
  get armor() {
    const { beamMelt, sawMelt } = this.state.derived;
    return this.core.def.armor * (1 - this.melt * Math.min(ARMOR.maxMelt, beamMelt + sawMelt));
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
    this.resetCombat();
    this.shatterTime = -1;
    this.core = CoreModel.restore(data.tier, data.core);
    this.resetChip();
    this.resetRhythm();
    this.state.refresh();
    this.emit('coreReady', { tier: data.tier });
  }

  buy(id: NodeId): BuyStatus {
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
    let crit = speed >= PUNCH.critSpeed || this.rng() < s.critChance;
    if (crit) amount *= s.critMult;

    if (s.comboMax > 0) {
      this.combo = Math.min(s.comboMax, this.combo + 1);
      this.comboTimer = PUNCH.comboWindow;
      this.state.data.stats.bestCombo = Math.max(this.state.data.stats.bestCombo, this.combo);
    }
    if (s.rally > 0) this.rally = RALLY_SECONDS;
    // The echo repeats the bare blow, not what it sets off.
    if (s.echo > 0) this.echoes.push({ t: ECHO.delay, dir, amount: amount * s.echo });
    // Charge, heat and weakpoint add up instead of multiplying. Together they would dwarf everything else a player owns.
    let mult = 1, stored = 0;
    if (s.overcharge > 1) {
      if (this.charge >= 1) {
        this.charge = 0;
        mult += s.overcharge - 1;
        this.emit('overcharge', { dir });
      } else this.charge = Math.min(1, this.charge + OVERCHARGE.perPunch);
    }

    const wp = this.findWeakpoint(dir, PUNCH.weakpointReach);
    const at = wp ? wp.dir : dir;
    const heat = this.coreHeat;
    if (heat > 0) {
      const k = heat ** THERMAL.curve;
      const boost = s.detonation * (this.faultAt(at) ? THERMAL.fault : 1);
      mult += (detonation(heat) - 1) * boost;
      stored = s.beamDps * 2 * THERMAL.storedSeconds * k * boost;
      stored += this.burnNow() * BURN.release * Math.min(1, heat) ** THERMAL.curve * boost;
      this.burn *= BURN.keep;
      this.coreHeat = 0;
      this.vent = Math.max(this.vent, THERMAL.ventSeconds * Math.min(1, heat));
    }
    const blast = heat >= THERMAL.minBlast;
    if (blast) crit = true;
    if (wp) {
      mult += this.weakMult * s.punchWeak - 1;
      this.breakWeakpoint(wp, 'punch');
    }
    amount = amount * mult + stored;
    // The better of the three, never a sum: nothing should make armor irrelevant on its own.
    const pierce = Math.max(crit ? s.pierce : 0, wp ? ARMOR.weakPierce : 0, blast ? ARMOR.blastPierce * Math.min(1, heat) : 0);

    const splash = (wp ? s.shockFraction : 0) + (blast ? s.detonationSplash : 0);
    const targets = splash > 0 && !this.core.atReactor
      ? this.core.platesNear(at, PUNCH.shockAngle).map((i) => this.core.faces[i]!.dir) : [];
    if (targets.length) this.emit('shockwave', { dir: at });
    if (blast) this.emit('detonate', { dir: at, heat, amount });
    this.strike(at, amount, 'punch', { crit, weak: !!wp, speed, hand }, pierce);
    // Share the blast so its total does not depend on how many plates are left.
    for (const t of targets) this.strike(t, (amount * splash) / targets.length, 'punch', null, pierce);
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
    this.core.update(dt, this.state.derived.shieldRegen);
    this.updateRhythm(dt);
    this.updateWeakpoints(dt);
    this.updateFaults(dt);
    this.updateEchoes(dt);
    this.updateBeams(dt);
    if (!this.shattering) this.updateHeat(dt);
    if (!this.shattering) this.updateSwarm(dt);
  }

  private resetCombat() {
    this.coreHeat = this.burn = this.vent = this.exposed = this.ramp = this.charge = this.melt = this.rally = 0;
    this.faults = [];
    this.faultTimer = this.heatHold = this.cascadeIn = 0;
    this.echoes = [];
  }

  /** Timers of the state both weapons share. The beams themselves add heat in `updateBeams`. */
  private updateHeat(dt: number) {
    const s = this.state.derived;
    this.vent = Math.max(0, this.vent - dt);
    this.exposed = Math.max(0, this.exposed - dt);
    this.rally = Math.max(0, this.rally - dt);
    this.cascadeIn = Math.max(0, this.cascadeIn - dt);
    this.melt = Math.max(0, this.melt - dt / ARMOR.setSeconds);
    if (s.overcharge > 1) this.charge = Math.min(1, this.charge + dt / OVERCHARGE.seconds);
    const carving = this.overheated <= 0 && (this.beams[0] || this.beams[1]);
    this.ramp = Math.min(1, Math.max(0, this.ramp + (carving ? dt / RAMP.seconds : -dt / RAMP.decay)));
    if (carving) this.heatHold = THERMAL.hold;
    else if ((this.heatHold -= dt) <= 0) this.coreHeat = Math.max(0, this.coreHeat - THERMAL.drain * dt);
    // Without lasers there is nothing to keep warm.
    if (s.ember > 0 && s.lasers) this.addHeat(s.ember * dt);
  }

  /** Burn per second of a full core. Zero until it has burned at all, so a punch at first heat releases none. */
  private burnNow() {
    return this.burn > 0 ? this.state.derived.burnDps * (1 + (BURN.growth - 1) * this.burn) : 0;
  }

  private addHeat(amount: number) {
    const { heatCap } = this.state.derived;
    if (this.coreHeat >= heatCap) return;
    const before = this.coreHeat;
    this.coreHeat = Math.min(heatCap, before + amount);
    if (before < 1 && this.coreHeat >= 1) this.emit('coreHot', undefined);
  }

  private updateEchoes(dt: number) {
    // In order of age, so the first is always the next to land.
    for (const e of this.echoes) e.t -= dt;
    while (this.echoes.length && this.echoes[0]!.t <= 0) {
      const { dir, amount } = this.echoes.shift()!;
      this.emit('echo', { dir });
      this.strike(dir, amount, 'punch', null);
    }
  }

  // ------------------------------------------------------------ fracture zones

  private updateFaults(dt: number) {
    for (const f of this.faults) f.age += dt;
    if (this.faults.length >= this.core.def.faults || (this.faultTimer -= dt) > 0) return;
    this.faultTimer = FAULT.reopen;
    const f: Fault = { id: ++this.faultId, dir: this.reachableDir(this.faults, 0.5), mult: FAULT.punch, age: 0, wear: 0 };
    this.faults.push(f);
    this.emit('faultOpen', f);
  }

  /** The fracture zone that covers a direction, if any. */
  faultAt(dir: Vec3): Fault | null {
    const reach = Math.cos(FAULT.radius);
    for (const f of this.faults) if (dot(f.dir, dir) >= reach) return f;
    return null;
  }

  private wearFault(f: Fault, source: DamageSource) {
    f.wear += FAULT.wearBy[source] / FAULT.wear;
    if (f.wear < 1) return;
    this.faults.splice(this.faults.indexOf(f), 1);
    this.faultTimer = FAULT.reopen;
    this.emit('faultShatter', { dir: f.dir, source });
    if (source === 'punch') this.expose();
    this.cascade();
  }

  /** Fists crack the core open: beams and swarm do more until it closes. */
  private expose() {
    const { exposeSeconds } = this.state.derived;
    if (this.exposed <= 0) this.emit('exposed', { seconds: exposeSeconds });
    this.exposed = exposeSeconds;
  }

  /** Resonance Cascade: one pulse of everything the player owns. */
  private cascade() {
    const s = this.state.derived;
    if (!s.cascade || this.cascadeIn > 0 || this.shattering) return;
    this.cascadeIn = CASCADE.gap;
    const swarm = s.droneDps + s.sawDps + (s.pylonDamage * s.pylonChain) / s.pylonInterval;
    const pulse = (s.punchDamage * 2 + s.beamDps * 2 + swarm) * CASCADE.seconds;
    this.emit('cascade', undefined);
    const spots = 6;
    for (let i = 0; i < spots; i++) this.strike(randomDir(this.rng), pulse / spots, 'swarm', null, ARMOR.weakPierce);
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

  /** A direction the player can strike, clear of the given spots. `spacing` is the largest allowed cosine between two. */
  private reachableDir(taken: ReadonlyArray<{ dir: Vec3 }>, spacing: number): Vec3 {
    const seated = this.state.data.settings.mode === 'seated';
    let dir = randomDir(this.rng);
    for (let tries = 0; tries < 24; tries++) {
      // Seated players only get fractures they can reach without leaning. Standing gets the full sphere,
      // minus the very bottom.
      const reachable = seated ? dot(dir, this.playerDir) > 0.55 : dir.y > -0.6;
      if (reachable && taken.every((w) => dot(w.dir, dir) < spacing)) break;
      dir = tries === 23 ? { ...this.playerDir } : randomDir(this.rng);
    }
    return dir;
  }

  private spawnWeakpoint(spacing: number) {
    const dir = this.reachableDir(this.weakpoints, spacing);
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
    if (source === 'punch') this.expose();
    this.cascade();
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
      const flow = (this.vent > 0 ? THERMAL.ventBeam : this.coreFull && s.burnDps === 0 ? THERMAL.saturated : 1)
        * (1 + s.rampMax * this.ramp);
      const tickDamage = s.beamDps * BEAM.tick * (sweet ? s.sweetMult : 1) * flow;
      let carving = 0;
      for (let h = 0 as Hand; h < 2 && !this.shattering; h++) {
        const aimed = this.beams[h];
        if (!aimed) continue;
        carving++;
        const dir = s.lock ? this.lockOn(aimed) : aimed;
        this.strike(dir, tickDamage, 'beam', { crit: sweet, weak: false, speed: 0, hand: h as Hand });
        this.focusWeakpoint(this.findWeakpoint(dir, BEAM.weakpointReach), BEAM.tick);
        if (s.splitFraction > 0 && !this.shattering) {
          const target = this.weakpoints[h] ?? this.weakpoints[0];
          if (target) {
            this.strike(target.dir, tickDamage * s.splitFraction, 'beam', null);
            this.focusWeakpoint(target, BEAM.tick * (0.5 + s.splitFraction));
          }
        }
        if (s.array > 0) this.strike(this.besides(dir), tickDamage * s.array, 'beam', null);
      }
      if (carving === 0 || this.shattering) continue;
      // Both beams together melt at full speed, one at half.
      if (s.beamMelt > 0) this.melt = Math.min(1, this.melt + ((carving / 2) * BEAM.tick) / ARMOR.meltSeconds);
      this.addHeat(THERMAL.perBeamSecond * carving * BEAM.tick * s.heatRate);
      if (this.coreFull && s.burnDps > 0) {
        this.burn = Math.min(1, this.burn + BEAM.tick / BURN.seconds);
        const dps = this.burnNow();
        this.strike(randomDir(this.rng), dps * BEAM.tick, 'beam', null, ARMOR.weakPierce);
      }
      if (s.conduit > 0 && (this.conduitTimer += BEAM.tick) >= CONDUIT.tick) {
        const dir = this.besides(this.lastAim);
        this.emit('droneFire', { dir });
        this.strike(dir, s.beamDps * carving * flow * s.conduit * this.conduitTimer, 'beam', null);
        this.conduitTimer = 0;
      }
    }
  }

  /** Weakpoint Lock: bend a beam to the nearest weakpoint, or else fracture, within reach of the aim. */
  private lockOn(aim: Vec3): Vec3 {
    let best = aim, bestDot = Math.cos(LOCK.angle);
    for (const list of [this.weakpoints, this.faults]) {
      for (const { dir } of list) {
        const d = dot(dir, aim);
        if (d > bestDot) [best, bestDot] = [dir, d];
      }
      if (best !== aim) return best;
    }
    return best;
  }

  /** A spot a little way off, for beams that branch. */
  private besides(dir: Vec3): Vec3 {
    const off = randomDir(this.rng);
    return normalize({ x: dir.x + off.x * 0.6, y: dir.y + off.y * 0.6, z: dir.z + off.z * 0.6 });
  }

  private focusWeakpoint(w: Weakpoint | null, seconds: number) {
    if (!w || this.shattering || !this.weakpoints.includes(w)) return;
    const s = this.state.derived;
    w.focus += (seconds / BEAM.focusTime) * (s.lock ? LOCK.focus : 1);
    if (w.focus < 1) return;
    this.breakWeakpoint(w, 'beam');
    // Heat and Refraction count here too, as crits and the shockwave do for a punch. Without them fists pull far ahead.
    const crack = BEAM.crackSeconds * (this.inSweetSpot ? s.sweetMult : 1) * (1 + s.splitFraction);
    this.strike(w.dir, s.beamDps * crack * this.weakMult, 'beam', { crit: true, weak: true, speed: 0, hand: null }, ARMOR.weakPierce);
  }

  private updateSwarm(dt: number) {
    const s = this.state.derived;
    this.resting = this.firing[0] || this.firing[1] ? 0 : this.resting + dt;
    const auto = this.autonomy * (this.rally > 0 ? 1 + s.rally : 1);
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
      if (s.sawMelt > 0) this.melt = Math.min(1, this.melt + dt / ARMOR.meltSeconds);
      if ((this.sawTimer += dt) >= SWARM.sawTick) {
        const dir = { x: Math.cos(this.sawAngle), y: 0.25 * Math.sin(this.sawAngle * 0.37), z: Math.sin(this.sawAngle) };
        this.emit('sawBite', { dir });
        this.strike(normalize(dir), s.sawDps * auto * this.sawTimer, 'swarm', null);
        this.sawTimer = 0;
      }
    }
    if (s.pylons > 0 && !this.shattering && (this.pylonTimer += dt) >= s.pylonInterval) {
      this.pylonTimer = 0;
      const start = (s.storm && this.faults[0]?.dir) || randomDir(this.rng);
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
  private strike(dir: Vec3, amount: number, source: DamageSource, show: Show | null, pierce = 0) {
    if (this.shattering) return;
    if (!show?.weak && this.beltCovers(dir)) {
      amount *= this.core.def.mechanics.belt!.pass;
      this.emit('beltBlock', { dir });
    }
    const s = this.state.derived;
    const fault = this.faultAt(dir);
    if (fault) amount *= (source === 'punch' ? fault.mult : FAULT.other) + s.fault;
    if (source !== 'punch' && this.exposed > 0) amount *= s.expose;
    const shieldMult = source === 'punch' ? s.shieldBreaker : source === 'swarm' ? s.shieldSap : 1;
    const pass = 1 - this.armor * (1 - pierce);
    const layer = this.core.layer;
    const crust = this.core.def.mechanics.crust;
    const plateYield = this.core.plateYield;
    const report: DamageReport = this.core.damage(dir, clampFinite(amount), source, shieldMult, pass);
    if (show) this.emit('hit', { source, dir, amount: clampFinite(amount), ...show });
    if (report.shieldBroke) {
      this.emit('shieldBreak', undefined);
      if (source === 'punch') this.expose();
    }
    else if (report.shieldHit) this.emit('shieldHit', { dir });

    for (const index of report.broken) {
      const plate = this.core.faces[index]!.dir;
      const clean = this.core.brokeClean(index);
      const extra = (clean && crust ? 1 + crust.burstBonus : 1) * (1 + s.scavenge) * (source === 'punch' ? 1 + s.punchSiphon : 1);
      const earned = this.earn(plateYield * extra, plate);
      this.emit('plateBreak', { index, layer, dir: plate, clean, ...earned });
    }
    if (report.shieldRaised) this.emit('shieldUp', undefined);

    if (report.layerCleared) {
      this.core.advanceLayer();
      this.weakpoints = [];
      this.faults = [];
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
    // Last, because these strike again.
    if (report.destroyed) return this.beginShatter();
    if (fault && this.faults.includes(fault)) this.wearFault(fault, source);
    if (report.shieldBroke) this.cascade();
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
    this.resetCombat();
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
