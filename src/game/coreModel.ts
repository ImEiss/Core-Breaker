import { SHIELD, tierDef, type TierDef } from '../config/balance';
import { icosphereFaces, type PlateFace } from './icosphere';
import { dot, type Vec3 } from './vec';

export type DamageSource = 'punch' | 'beam' | 'swarm';

export interface CoreSave {
  tier: number;
  layer: number;
  /** Fraction of HP left per plate, rounded for a compact save. */
  plates: number[];
  shield: number;
  shieldPhasesLeft: number;
  reactor: number;
}

export interface DamageReport {
  dealt: number;
  /** Plates broken by this hit. */
  broken: number[];
  shieldHit: boolean;
  shieldBroke: boolean;
  shieldRaised: boolean;
  layerCleared: boolean;
  destroyed: boolean;
}

/**
 * HP state of one Cosmic Core: armor layers of plates, optional shield, inner
 * reactor. Damage always finds the nearest living plate, so no swing is wasted.
 */
export class CoreModel {
  readonly def: TierDef;
  layer = 0;
  faces: PlateFace[] = [];
  hp: Float64Array = new Float64Array(0);
  plateMaxHp = 1;
  alive = 0;
  shield = 0;
  shieldMax = 0;
  shieldPhasesLeft = 0;
  reactorHp: number;
  /** True while any plate is knitting back together. */
  regrowing = false;
  /** Seconds the last hit still keeps the shield from recovering, and shield HP this one has recovered. */
  private pressure = 0;
  private recovered = 0;
  /** Per plate: seconds since the last hit, and HP regrown so far. */
  private rested: Float64Array = new Float64Array(0);
  private regrown: Float64Array = new Float64Array(0);

  constructor(tier: number) {
    this.def = tierDef(tier);
    this.reactorHp = this.def.reactorHp;
    this.enterLayer(0);
  }

  get layerCount() {
    return this.def.layerHp.length;
  }
  get atReactor() {
    return this.layer >= this.layerCount;
  }
  get destroyed() {
    return this.atReactor && this.reactorHp <= 0;
  }
  /** 0..1 HP left in the current layer or reactor. */
  get layerFraction() {
    if (this.atReactor) return Math.max(0, this.reactorHp / this.def.reactorHp);
    let sum = 0;
    for (let i = 0; i < this.hp.length; i++) sum += this.hp[i]! / this.plateMaxHp;
    return sum / this.hp.length;
  }
  /** 0..1 share of the whole core's HP already gone, shields aside. */
  get brokenFraction() {
    const { layerHp, reactorHp } = this.def;
    const total = layerHp.reduce((a, b) => a + b, reactorHp);
    const gone = layerHp.slice(0, this.layer).reduce((a, b) => a + b, 0);
    return Math.min(1, Math.max(0, (gone + (1 - this.layerFraction) * (this.atReactor ? reactorHp : layerHp[this.layer]!)) / total));
  }
  /** Shards paid out by one plate of the current layer. */
  get plateYield() {
    return this.atReactor ? 0 : this.def.layerYield[this.layer]! / this.hp.length;
  }

  private enterLayer(layer: number) {
    this.layer = layer;
    if (this.atReactor) {
      this.faces = [];
      this.hp = new Float64Array(0);
      this.alive = 0;
      this.regrowing = false;
      this.shield = this.shieldMax = this.shieldPhasesLeft = 0;
      return;
    }
    this.faces = icosphereFaces(this.def.layerFrequency[layer]!);
    this.plateMaxHp = this.def.layerHp[layer]! / this.faces.length;
    this.hp = new Float64Array(this.faces.length).fill(this.plateMaxHp);
    this.alive = this.faces.length;
    this.rested = new Float64Array(this.faces.length);
    this.regrown = new Float64Array(this.faces.length);
    this.regrowing = false;
    this.shieldMax = this.def.layerHp[layer]! * this.def.shieldFraction * (layer === 0 ? SHIELD.opening : 1);
    this.shieldPhasesLeft = this.def.shieldPhases;
    this.shield = 0;
    this.raiseShield();
  }

  private raiseShield(): boolean {
    if (this.shieldPhasesLeft <= 0 || this.shieldMax <= 0) return false;
    this.shieldPhasesLeft--;
    this.shield = this.shieldMax;
    this.pressure = SHIELD.regenDelay;
    this.recovered = 0;
    return true;
  }

  /** Index of the living plate closest to a direction, or -1. */
  nearestPlate(dir: Vec3): number {
    let best = -1, bestDot = -2;
    for (let i = 0; i < this.hp.length; i++) {
      if (this.hp[i]! <= 0) continue;
      const d = dot(this.faces[i]!.dir, dir);
      if (d > bestDot) {
        bestDot = d;
        best = i;
      }
    }
    return best;
  }

  /** Living plates within an angle, for area effects. */
  platesNear(dir: Vec3, angle: number): number[] {
    const min = Math.cos(angle);
    const out: number[] = [];
    for (let i = 0; i < this.hp.length; i++) {
      if (this.hp[i]! > 0 && dot(this.faces[i]!.dir, dir) >= min) out.push(i);
    }
    return out;
  }

  /** True when a plate never got the chance to regrow: finished in one go. */
  brokeClean(index: number): boolean {
    return this.def.mechanics.crust !== null && this.regrown[index] === 0;
  }

  get shieldRecovering() {
    return this.def.shieldRegen > 0 && this.shield > 0 && this.shield < this.shieldMax && this.pressure <= 0
      && this.recovered < this.shieldMax * SHIELD.regenBudget;
  }

  /** Shield and crust upkeep. Each recovers only where nothing is hitting it. `regen` scales the shield's recovery. */
  update(dt: number, regen = 1) {
    this.pressure = Math.max(0, this.pressure - dt);
    if (this.shieldRecovering) {
      const gain = Math.min(
        this.shieldMax * this.def.shieldRegen * regen * dt, this.shieldMax - this.shield,
        this.shieldMax * SHIELD.regenBudget - this.recovered,
      );
      this.shield += gain;
      this.recovered += gain;
    }
    this.regrow(dt);
  }

  private regrow(dt: number) {
    const crust = this.def.mechanics.crust;
    this.regrowing = false;
    if (!crust) return;
    const max = this.plateMaxHp;
    for (let i = 0; i < this.hp.length; i++) {
      const hp = this.hp[i]!;
      if (hp <= 0 || hp >= max || (this.rested[i]! += dt) < crust.delay) continue;
      const heal = Math.min(max * crust.perSecond * dt, max - hp, max * crust.budget - this.regrown[i]!);
      if (heal <= 0) continue;
      this.hp[i] = hp + heal;
      this.regrown[i]! += heal;
      this.regrowing = true;
    }
  }

  /** `shieldMult` scales the hit against a shield; `pass` is the share that gets through armor to plates and reactor. */
  damage(dir: Vec3, amount: number, source: DamageSource, shieldMult = 1, pass = 1): DamageReport {
    const r: DamageReport = {
      dealt: 0, broken: [], shieldHit: false, shieldBroke: false, shieldRaised: false, layerCleared: false, destroyed: false,
    };
    if (!(amount > 0) || this.destroyed) return r;
    this.pressure = Math.max(this.pressure, SHIELD.suppress[source]);
    let left = amount;

    if (this.shield > 0) {
      const factor = SHIELD[source] * shieldMult;
      const effective = left * factor;
      r.shieldHit = true;
      if (effective < this.shield) {
        this.shield -= effective;
        r.dealt = effective;
        return r;
      }
      r.dealt += this.shield;
      left -= this.shield / factor;
      this.shield = 0;
      r.shieldBroke = true;
    }

    left *= pass;
    if (this.atReactor) {
      const d = Math.min(left, this.reactorHp);
      this.reactorHp -= d;
      r.dealt += d;
      r.destroyed = this.reactorHp <= 0;
      return r;
    }

    while (left > 0 && this.alive > 0) {
      const i = this.nearestPlate(dir);
      if (i < 0) break;
      const d = Math.min(left, this.hp[i]!);
      this.hp[i] = this.hp[i]! - d;
      this.rested[i] = 0;
      left -= d;
      r.dealt += d;
      // Treat rounding dust as broken, so a plate can never linger at 1e-12 HP.
      if (this.hp[i]! <= this.plateMaxHp * 1e-9) {
        this.hp[i] = 0;
        this.alive--;
        r.broken.push(i);
      }
    }

    if (this.alive === 0) r.layerCleared = true;
    else if (this.shield <= 0 && this.shieldPhasesLeft > 0 && this.alive <= this.hp.length / 2) {
      r.shieldRaised = this.raiseShield();
    }
    return r;
  }

  /** Move on after a cleared layer. Separate from damage() so callers can still read the old plates. */
  advanceLayer() {
    if (!this.atReactor && this.alive === 0) this.enterLayer(this.layer + 1);
  }

  serialize(): CoreSave {
    return {
      tier: this.def.tier,
      layer: this.layer,
      plates: Array.from(this.hp, (h) => Math.ceil((h / this.plateMaxHp) * 1000) / 1000),
      shield: this.shieldMax > 0 ? this.shield / this.shieldMax : 0,
      shieldPhasesLeft: this.shieldPhasesLeft,
      reactor: this.reactorHp / this.def.reactorHp,
    };
  }

  /** Rebuild from a save. Anything malformed falls back to a fresh core of that tier. */
  static restore(tier: number, save: CoreSave | null | undefined): CoreModel {
    const core = new CoreModel(tier);
    if (!save || save.tier !== core.def.tier) return core;
    const frac = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : null);
    const layer = Number.isInteger(save.layer) ? Math.min(core.layerCount, Math.max(0, save.layer)) : 0;
    core.enterLayer(layer);
    if (core.atReactor) {
      // Never restore a dead reactor: nothing would be left to trigger the shatter.
      core.reactorHp = Math.max(0.001, frac(save.reactor) ?? 1) * core.def.reactorHp;
      return core;
    }
    if (!Array.isArray(save.plates) || save.plates.length !== core.hp.length) return core;
    let alive = 0;
    for (let i = 0; i < core.hp.length; i++) {
      core.hp[i] = (frac(save.plates[i]) ?? 1) * core.plateMaxHp;
      if (core.hp[i]! > 0) alive++;
    }
    core.alive = alive;
    core.shield = (frac(save.shield) ?? 0) * core.shieldMax;
    core.shieldPhasesLeft = Math.min(core.def.shieldPhases, Math.max(0, Math.floor(save.shieldPhasesLeft) || 0));
    if (alive === 0) core.advanceLayer();
    return core;
  }
}
