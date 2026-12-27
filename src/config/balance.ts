/**
 * Every tunable number in the game. Pure data and pure functions only: this
 * file must never import Three.js or touch the DOM, so Vitest can simulate the
 * whole economy headlessly.
 */
import { NO_BONUS, type Bonus } from './milestones';
import { themeFor, type PlateStyle, type ReactorStyle, type TierMechanics, type TierPalette } from './tiers';

export type { TierPalette } from './tiers';

// ---------------------------------------------------------------- upgrades

export type Branch = 'kinetic' | 'beam' | 'swarm' | 'meta';

export type UpgradeId =
  | 'k_velocity' | 'k_shock' | 'k_combo' | 'k_crit'
  | 'b_unlock' | 'b_output' | 'b_split' | 'b_surge' | 'b_magnet'
  | 's_drone' | 's_saw' | 's_pylon' | 's_siphon'
  | 'm_power' | 'm_yield' | 'm_memory' | 'm_sight' | 'm_echo'
  | 'm_respawn' | 'm_crit' | 'm_overclock' | 'm_idle' | 'm_warp' | 'm_surge' | 'm_legacy';

export type Levels = Record<UpgradeId, number>;

export interface UpgradeDef {
  id: UpgradeId;
  branch: Branch;
  name: string;
  /** One short line for the console. */
  desc: string;
  baseCost: number;
  /** Cost multiplier per level owned. */
  growth: number;
  max: number;
  requires?: UpgradeId;
  /** Human-readable effect at a level, shown as "now > next". */
  effect: (level: number) => string;
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
/** For example "x1.60". */
export const formatMult = (x: number) => `x${x < 100 ? x.toFixed(2) : formatNumber(x)}`;

export const POWER_PER_LEVEL = 1.24;

export const UPGRADES: readonly UpgradeDef[] = [
  // Kinetic / Brawler
  {
    id: 'k_velocity', branch: 'kinetic', name: 'Velocity Multiplier',
    desc: 'Every punch hits harder', baseCost: 22, growth: 1.44, max: 400,
    effect: (l) => formatMult(POWER_PER_LEVEL ** l),
  },
  {
    id: 'k_shock', branch: 'kinetic', name: 'Shockwave Fist',
    desc: 'Weakpoint punches blast nearby plates', baseCost: 180, growth: 2.6, max: 8,
    effect: (l) => (l === 0 ? 'off' : `${pct(shockFraction(l))} splash`),
  },
  {
    id: 'k_combo', branch: 'kinetic', name: 'Combo Momentum',
    desc: 'Chained punches build a damage streak', baseCost: 120, growth: 2.1, max: 10,
    effect: (l) => (l === 0 ? 'off' : `+${pct(comboPerStack(l) * comboMaxStacks(l))} max`),
  },
  {
    id: 'k_crit', branch: 'kinetic', name: 'Heavy Impact',
    desc: 'Crit chance, crit damage, deeper haptics', baseCost: 90, growth: 1.9, max: 12,
    effect: (l) => `${pct(critChance(l))} / x${critMult(l).toFixed(1)}`,
  },
  // Beam / Precision
  {
    id: 'b_unlock', branch: 'beam', name: 'Dual Focus Lasers',
    desc: 'Hold trigger to carve with both hands', baseCost: 320, growth: 1, max: 1,
    effect: (l) => (l === 0 ? 'locked' : 'online'),
  },
  {
    id: 'b_output', branch: 'beam', name: 'Beam Output',
    desc: 'More damage on every beam tick', baseCost: 45, growth: 1.44, max: 400,
    requires: 'b_unlock', effect: (l) => formatMult(POWER_PER_LEVEL ** l),
  },
  {
    id: 'b_split', branch: 'beam', name: 'Dual-Split Refraction',
    desc: 'Beams fork to weakpoints by themselves', baseCost: 260, growth: 2.5, max: 8,
    requires: 'b_unlock', effect: (l) => (l === 0 ? 'off' : `${pct(splitFraction(l))} fork`),
  },
  {
    id: 'b_surge', branch: 'beam', name: 'Thermal Surge',
    desc: 'Wider sweet spot, bigger vent burst', baseCost: 140, growth: 2.0, max: 10,
    requires: 'b_unlock', effect: (l) => `x${sweetMult(l).toFixed(2)} hot`,
  },
  {
    id: 'b_magnet', branch: 'beam', name: 'Magnetic Pull',
    desc: 'Bonus shards from plates near a beam', baseCost: 110, growth: 1.8, max: 10,
    requires: 'b_unlock', effect: (l) => `+${pct(magnetBonus(l))} shards`,
  },
  // Swarm / Automation
  {
    id: 's_drone', branch: 'swarm', name: 'Mining Drones',
    desc: 'Orbiting drones that never stop firing', baseCost: 320, growth: 1.34, max: 64,
    effect: (l) => `${l} drones`,
  },
  {
    id: 's_saw', branch: 'swarm', name: 'Plasma Ring Saws',
    desc: 'Orbital rings grind the armor', baseCost: 1100, growth: 1.75, max: 24,
    requires: 's_drone', effect: (l) => (l === 0 ? 'off' : `${Math.min(4, l)} rings, power ${l}`),
  },
  {
    id: 's_pylon', branch: 'swarm', name: 'Chain Pylons',
    desc: 'Lightning leaps between plates', baseCost: 2400, growth: 1.85, max: 24,
    requires: 's_drone', effect: (l) => (l === 0 ? 'off' : `${pylonChain(l)} plate chain`),
  },
  {
    id: 's_siphon', branch: 'swarm', name: 'Auto-Siphon',
    desc: 'Faster vacuum, richer shards', baseCost: 200, growth: 1.75, max: 20,
    effect: (l) => `+${pct(siphonYield(l) - 1)} shards`,
  },
  // Dark Matter (survives Core Shatter)
  {
    id: 'm_power', branch: 'meta', name: 'Singularity Might',
    desc: 'All damage, forever', baseCost: 6, growth: 1.62, max: 400,
    effect: (l) => formatMult(META_POWER ** l),
  },
  {
    id: 'm_yield', branch: 'meta', name: 'Dark Refinery',
    desc: 'All shard income, forever', baseCost: 5, growth: 1.62, max: 400,
    effect: (l) => formatMult(META_YIELD ** l),
  },
  {
    id: 'm_memory', branch: 'meta', name: 'Core Memory',
    desc: 'Keep part of your upgrades on shatter', baseCost: 8, growth: 3, max: 8,
    effect: (l) => `keep ${pct(memoryKeep(l))}`,
  },
  {
    id: 'm_sight', branch: 'meta', name: 'Fracture Sight',
    desc: 'More frequent, richer weakpoints', baseCost: 6, growth: 2.2, max: 8,
    effect: (l) => `x${weakpointMult(l).toFixed(1)} crit`,
  },
  {
    id: 'm_echo', branch: 'meta', name: 'Echo Swarm',
    desc: 'Begin every core with drones', baseCost: 4, growth: 1.6, max: 8,
    effect: (l) => `${l} drones`,
  },
  {
    id: 'm_respawn', branch: 'meta', name: 'Fault Cadence',
    desc: 'Weakpoints return sooner', baseCost: 8, growth: 2.8, max: 8,
    effect: (l) => `${pct(respawnRate(l) - 1)} faster`,
  },
  {
    id: 'm_crit', branch: 'meta', name: 'Kinetic Crit Surge',
    desc: 'Permanent crit chance and damage', baseCost: 9, growth: 2.8, max: 8,
    effect: (l) => `+${pct(META_CRIT.chance * l)} / +x${(META_CRIT.mult * l).toFixed(2)}`,
  },
  {
    id: 'm_overclock', branch: 'meta', name: 'Thermal Overclock',
    desc: 'Hotter, wider sweet spot for lasers', baseCost: 9, growth: 2.8, max: 8,
    effect: (l) => `+x${(OVERCLOCK.mult * l).toFixed(2)} hot`,
  },
  {
    id: 'm_idle', branch: 'meta', name: 'Idle Siphon',
    desc: 'Swarm surges when you rest, mines while away', baseCost: 10, growth: 2.6, max: 8,
    effect: (l) => (l === 0 ? 'off' : `x${autonomy(l).toFixed(1)} resting / ${offlineHours(l)}h away`),
  },
  {
    id: 'm_warp', branch: 'meta', name: 'Warp Start',
    desc: 'Begin every core with weapon levels', baseCost: 12, growth: 3.4, max: 4,
    effect: (l) => `+${l} Velocity, +${l} Beam`,
  },
  {
    id: 'm_surge', branch: 'meta', name: 'Surge Resonance',
    desc: 'Longer, richer Fracture Surges (tier 3+)', baseCost: 30, growth: 2.8, max: 8,
    effect: (l) => `+${pct(SURGE_META.yield * l)} shards, +${(SURGE_META.seconds * l).toFixed(1)}s`,
  },
  {
    id: 'm_legacy', branch: 'meta', name: 'Stellar Legacy',
    desc: 'Every milestone bonus counts for more', baseCost: 40, growth: 3, max: 6,
    effect: (l) => formatMult(legacyStrength(l)),
  },
];

export const UPGRADE_BY_ID = Object.fromEntries(UPGRADES.map((u) => [u.id, u])) as Record<UpgradeId, UpgradeDef>;
export const UPGRADE_IDS = UPGRADES.map((u) => u.id);

export function emptyLevels(): Levels {
  return Object.fromEntries(UPGRADE_IDS.map((id) => [id, 0])) as Levels;
}

/** Ceiling for any stored quantity, far below Number.MAX_VALUE so products stay finite. */
export const HUGE = 1e150;
export const clampFinite = (n: number) => (Number.isFinite(n) ? Math.min(HUGE, Math.max(0, n)) : n === Infinity ? HUGE : 0);

/** Cost of the next level, or Infinity when maxed. */
export function upgradeCost(id: UpgradeId, level: number): number {
  const def = UPGRADE_BY_ID[id];
  if (level >= def.max) return Infinity;
  return Math.ceil(clampFinite(def.baseCost * def.growth ** level));
}

// ---------------------------------------------------------------- kinetic

export const PUNCH = {
  baseDamage: 9,
  /** Speed (m/s) at which a punch does exactly base damage. */
  refSpeed: 2,
  /** Below this a touch is not a punch. */
  minSpeed: 0.7,
  /** Speeds above this add nothing, so nobody is rewarded for unsafe swings. */
  maxSpeed: 5,
  exponent: 1.25,
  /** Swings at or above this always land a Kinetic Crit. */
  critSpeed: 3.6,
  /** Minimum seconds between two hits from the same hand. */
  cooldown: 0.16,
  comboWindow: 1.8,
  /** Angular reach (radians) for a punch to count as striking a weakpoint. */
  weakpointReach: 0.42,
  shockAngle: 0.75,
} as const;

export function speedFactor(speed: number): number {
  const v = Math.min(PUNCH.maxSpeed, Math.max(0, speed));
  return (v / PUNCH.refSpeed) ** PUNCH.exponent;
}
export const critChance = (l: number) => 0.05 + 0.03 * l;
export const critMult = (l: number) => 2 + 0.12 * l;
export const shockFraction = (l: number) => (l === 0 ? 0 : 0.25 + 0.15 * l);
export const comboPerStack = (l: number) => (l === 0 ? 0 : 0.015 + 0.0025 * l);
export const comboMaxStacks = (l: number) => (l === 0 ? 0 : 10 + 3 * l);

// ---------------------------------------------------------------- beam

export const BEAM = {
  /** DPS of a single beam. Two hands give twice this. */
  baseDps: 13,
  tick: 0.1,
  heatPerSecond: 0.26,
  coolPerSecond: 0.45,
  sweetStart: 0.6,
  sweetEnd: 0.88,
  /** Seconds of lockout after hitting 100% heat. */
  overheatLock: 1.6,
  /** Seconds a beam must rest on a weakpoint to crack it. */
  focusTime: 0.55,
  /** Damage of a cracked weakpoint in seconds of one beam, before heat, Refraction and the weakpoint bonus. */
  crackSeconds: 1.2,
  weakpointReach: 0.3,
} as const;

export const sweetMult = (l: number) => 1.6 + 0.12 * l;
export const sweetStart = (l: number) => BEAM.sweetStart - 0.015 * l;
/** Vent burst damage, in seconds of full dual-beam DPS. */
export const burstSeconds = (l: number) => 2 + 0.3 * l;
export const splitFraction = (l: number) => (l === 0 ? 0 : 0.2 + 0.1 * l);
export const magnetBonus = (l: number) => 0.08 * l;
export const magnetAngle = (l: number) => 0.45 + 0.12 * l;

// ---------------------------------------------------------------- swarm

export const SWARM = {
  droneDps: 8,
  droneTick: 0.25,
  sawDps: 30,
  sawTick: 0.2,
  pylonDamage: 75,
  pylonInterval: 2.2,
  /** Weapon levels each drone, saw or pylon level stands in for when no weapon tree is ahead. */
  sync: 0.39,
  /** Share of the strongest tree's exponent the swarm inherits. */
  inherit: 0.65,
  /** Vacuum flight time in seconds, before Auto-Siphon. */
  flightTime: 1.5,
} as const;

/** Swarm levels are also multiplied by a share of both weapon trees, so it never falls behind. */
export const droneDps = (l: number) => (l === 0 ? 0 : SWARM.droneDps * l * 1.07 ** (l - 1));
export const sawDps = (l: number) => (l === 0 ? 0 : SWARM.sawDps * l * 1.2 ** (l - 1));
export const pylonDamage = (l: number) => (l === 0 ? 0 : SWARM.pylonDamage * 1.32 ** (l - 1));
export const pylonChain = (l: number) => (l === 0 ? 0 : Math.min(10, 2 + l));
export const swarmSync = (l: Levels) => SWARM.sync * (l.s_drone + l.s_saw + l.s_pylon);
export const siphonYield = (l: number) => 1 + 0.12 * l;
export const siphonFlight = (l: number) => SWARM.flightTime / (1 + 0.12 * l);

// ---------------------------------------------------------------- weakpoints

export const WEAKPOINT = {
  interval: 5.5,
  lifetime: 9,
  max: 4,
  baseMult: 5,
} as const;
/** Clusters open less often than single weakpoints, so three at once is not three times the income. */
export const clusterInterval = (size: number) => 1 + 0.5 * (size - 1);
export const weakpointMult = (l: number) => WEAKPOINT.baseMult + 0.8 * l;
export const weakpointInterval = (l: number) => WEAKPOINT.interval / (1 + 0.12 * l);

// ---------------------------------------------------------------- core tiers

export interface TierDef {
  tier: number;
  name: string;
  palette: TierPalette;
  /** Icosahedron subdivision frequency per armor layer: 20 * f^2 plates. */
  layerFrequency: number[];
  /** Total HP of each armor layer. */
  layerHp: number[];
  /** Total shards paid out by each armor layer. */
  layerYield: number[];
  reactorHp: number;
  reactorYield: number;
  /** Shield HP as a fraction of layer HP. 0 means no shield. */
  shieldFraction: number;
  /** How many times the shield comes up per layer. */
  shieldPhases: number;
  /** Plate height jitter: rough rock to machined armor. */
  roughness: number;
  plateStyle: PlateStyle;
  reactor: ReactorStyle;
  mechanics: TierMechanics;
  darkMatter: number;
}

export const TIER_SCALING = {
  layerHp: [2400, 10000, 36000, 110000],
  layerYield: [420, 1500, 5200, 15000],
  reactorHp: 36000,
  reactorYield: 5000,
  /**
   * HP of tiers 2 to 8, each relative to the tier before. Uneven on purpose: Dark Matter grows evenly, but the core
   * rules do not (weakpoint clusters on 4, 7 and 8 speed players up, the belt on 6 slows them down).
   */
  hpSteps: [2, 2.2, 4.6, 6.2, 7, 12.5, 13],
  /** Growth per tier from there to `lateTier`, while the capped Dark Matter upgrades fill up, then for good. */
  hpGrowth: 7,
  lateTier: 12,
  hpGrowthLate: 3.8,
  /** Extra HP growth per layer of depth. Shards make a player snowball inside a core, so the deep layers have to grow faster. */
  deepen: 1.13,
  yieldGrowth: 1.35,
  darkBase: 12,
  darkGrowth: 2.9,
} as const;

/** HP multiplier of a layer at a tier. `depth` counts from the outermost layer; the reactor is the deepest. */
function hpScale(tier: number, depth: number): number {
  const s = TIER_SCALING;
  const authored = s.hpSteps.length + 1;
  const base = s.hpSteps.slice(0, tier - 1).reduce((a, b) => a * b, 1)
    * s.hpGrowth ** Math.max(0, Math.min(tier, s.lateTier) - authored)
    * s.hpGrowthLate ** Math.max(0, tier - s.lateTier);
  return clampFinite(base * s.deepen ** (depth * (tier - 1)));
}

export function tierDef(tier: number): TierDef {
  const t = Math.max(1, Math.floor(tier));
  const theme = themeFor(t);
  const s = TIER_SCALING;
  const yld = clampFinite(s.yieldGrowth ** (t - 1));
  const layers = t >= 3 ? 4 : 3;
  return {
    tier: t,
    name: theme.name,
    palette: theme.palette,
    layerFrequency: Array.from({ length: layers }, (_, i) => (t >= 3 && i < 2 ? 3 : 2)),
    layerHp: s.layerHp.slice(0, layers).map((v, i) => clampFinite(v * hpScale(t, i))),
    layerYield: s.layerYield.slice(0, layers).map((v) => clampFinite(v * yld)),
    reactorHp: clampFinite(s.reactorHp * hpScale(t, s.layerHp.length) * (layers === 4 ? 2 : 1)),
    reactorYield: clampFinite(s.reactorYield * yld),
    shieldFraction: t === 1 ? 0 : Math.min(0.3, 0.1 + 0.04 * (t - 2)),
    shieldPhases: t >= 4 ? 2 : t >= 2 ? 1 : 0,
    roughness: theme.roughness,
    plateStyle: theme.plateStyle,
    reactor: theme.reactor,
    mechanics: theme.mechanics,
    darkMatter: darkMatterFor(t),
  };
}

export const SHIELD = {
  /** Damage multiplier against shields per source. Punches and weakpoints are the answer. */
  punch: 1.5,
  beam: 0.8,
  swarm: 0.6,
  /** Strength on the outermost layer, where a fresh core has no shards to spend yet. At full strength it was most of the core. */
  opening: 0.12,
  /** Idle seconds before a damaged shield starts to recover. */
  regenDelay: 4,
  regenPerSecond: 0.04,
} as const;

// ---------------------------------------------------------------- prestige

export const META_POWER = 1.6;
export const META_YIELD = 1.5;
export const memoryKeep = (l: number) => 0.05 * l;
export const respawnRate = (l: number) => 1 + 0.1 * l;
/** Per level. Crit and Overclock are priced alike and worth about the same, so neither weapon pulls ahead. */
export const META_CRIT = { chance: 0.03, mult: 0.15 } as const;
export const OVERCLOCK = { mult: 0.2, start: 0.012, burst: 0.4 } as const;
export const SURGE_META = { yield: 0.25, seconds: 0.5 } as const;
export const legacyStrength = (l: number) => 1 + 0.25 * l;

export const IDLE = {
  /** Seconds without a punch or a beam before the swarm takes over, then seconds to full strength. */
  restDelay: 6,
  restRamp: 6,
  /** Swarm damage multiplier at full strength, before and per Idle Siphon level. */
  autonomy: 2,
  autonomyPerLevel: 0.5,
  /** Share of live swarm income earned while away, per level. */
  efficiency: 0.05,
  /** Most a single absence can pay, per level, as a share of everything the current core holds. */
  cap: 0.03,
  /** Shorter gaps are reloads, not absences. */
  minSeconds: 60,
} as const;
export const autonomy = (l: number) => IDLE.autonomy + IDLE.autonomyPerLevel * l;
export const offlineHours = (l: number) => (l === 0 ? 0 : 1 + l);

/** Shards the swarm mined while the game was closed. Capped, so a long weekend is a head start and not a skip. */
export function offlineShards(levels: Levels, stats: Stats, tier: number, seconds: number): number {
  const l = levels.m_idle;
  if (l <= 0 || !(seconds >= IDLE.minSeconds)) return 0;
  const def = tierDef(tier);
  const dps = stats.droneDps + stats.sawDps + (stats.pylonDamage * stats.pylonChain) / SWARM.pylonInterval;
  const perDamage = def.layerYield[0]! / def.layerHp[0]!;
  const earned = dps * perDamage * Math.min(seconds, offlineHours(l) * 3600) * IDLE.efficiency * l;
  const held = def.layerYield.reduce((a, b) => a + b, def.reactorYield);
  return Math.floor(clampFinite(Math.min(earned, held * IDLE.cap * l) * stats.yieldMult));
}

export function darkMatterFor(tier: number): number {
  return Math.floor(clampFinite(TIER_SCALING.darkBase * TIER_SCALING.darkGrowth ** (tier - 1)));
}

/**
 * Core Shatter resets shards and the three trees; Dark Matter and its upgrades
 * persist. Set to false to make the trees permanent (you will need to retune
 * hpGrowth, tests/economy.test.ts will tell you).
 */
export const SHATTER_RESETS_TREES = true;

// ---------------------------------------------------------------- derived stats

export interface Stats {
  punchDamage: number;
  critChance: number;
  critMult: number;
  comboPerStack: number;
  comboMax: number;
  shockFraction: number;
  lasers: boolean;
  /** Per beam. */
  beamDps: number;
  sweetMult: number;
  sweetStart: number;
  burstSeconds: number;
  splitFraction: number;
  magnetBonus: number;
  magnetAngle: number;
  drones: number;
  droneDps: number;
  saws: number;
  sawDps: number;
  pylons: number;
  pylonDamage: number;
  pylonChain: number;
  yieldMult: number;
  flightTime: number;
  weakMult: number;
  weakInterval: number;
  /** Swarm damage multiplier while the player rests. */
  autonomy: number;
  /** Added to a Fracture Surge's shard multiplier and length. */
  surgeYield: number;
  surgeSeconds: number;
}

/** `bonus` is what milestones add; without it you get the upgrades alone. */
export function computeStats(l: Levels, bonus: Readonly<Bonus> = NO_BONUS): Stats {
  const power = META_POWER ** l.m_power * bonus.power;
  const swarm = power * bonus.swarm;
  // The swarm inherits part of the strongest tree. Its own size counts too, so a hands-off player is slower, not stuck.
  const inherit = (POWER_PER_LEVEL ** Math.max(l.k_velocity, l.b_output, swarmSync(l))) ** SWARM.inherit;
  const f = clampFinite;
  return {
    punchDamage: f(PUNCH.baseDamage * POWER_PER_LEVEL ** l.k_velocity * power * bonus.punch),
    critChance: critChance(l.k_crit) + META_CRIT.chance * l.m_crit,
    critMult: critMult(l.k_crit) + META_CRIT.mult * l.m_crit,
    comboPerStack: comboPerStack(l.k_combo),
    comboMax: comboMaxStacks(l.k_combo),
    shockFraction: shockFraction(l.k_shock),
    lasers: l.b_unlock > 0,
    beamDps: f(BEAM.baseDps * POWER_PER_LEVEL ** l.b_output * power * bonus.beam),
    sweetMult: sweetMult(l.b_surge) + OVERCLOCK.mult * l.m_overclock,
    sweetStart: sweetStart(l.b_surge) - OVERCLOCK.start * l.m_overclock,
    burstSeconds: burstSeconds(l.b_surge) + OVERCLOCK.burst * l.m_overclock,
    splitFraction: splitFraction(l.b_split),
    magnetBonus: magnetBonus(l.b_magnet),
    magnetAngle: magnetAngle(l.b_magnet),
    drones: l.s_drone,
    droneDps: f(droneDps(l.s_drone) * swarm * inherit),
    saws: Math.min(4, l.s_saw),
    sawDps: f(sawDps(l.s_saw) * swarm * inherit),
    pylons: l.s_pylon === 0 ? 0 : Math.min(4, 1 + Math.floor(l.s_pylon / 2)),
    pylonDamage: f(pylonDamage(l.s_pylon) * swarm * inherit),
    pylonChain: pylonChain(l.s_pylon),
    yieldMult: f(siphonYield(l.s_siphon) * META_YIELD ** l.m_yield * bonus.yield),
    flightTime: siphonFlight(l.s_siphon),
    weakMult: weakpointMult(l.m_sight),
    weakInterval: weakpointInterval(l.m_sight) / respawnRate(l.m_respawn),
    autonomy: autonomy(l.m_idle),
    surgeYield: SURGE_META.yield * l.m_surge,
    surgeSeconds: SURGE_META.seconds * l.m_surge,
  };
}

// ---------------------------------------------------------------- formatting

const SUFFIX = ['', 'K', 'M', 'B', 'T'];

export function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return 'MAX';
  if (n < 1000) return n < 10 && n % 1 !== 0 ? n.toFixed(1) : String(Math.floor(n));
  const e = Math.floor(Math.log10(n) / 3);
  if (e >= SUFFIX.length) return n.toExponential(1).replace('+', '');
  const v = n / 1000 ** e;
  return `${v < 10 ? v.toFixed(2) : v < 100 ? v.toFixed(1) : Math.floor(v)}${SUFFIX[e]}`;
}
