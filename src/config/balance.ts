/**
 * Every tunable number in the game. Pure data and pure functions only: this
 * file must never import Three.js or touch the DOM, so Vitest can simulate the
 * whole economy headlessly.
 */
import { NO_BONUS, type Bonus } from './milestones';
import type { Levels } from './skillTree';
import { themeFor, type PlateStyle, type ReactorStyle, type TierMechanics, type TierPalette } from './tiers';

export type { TierPalette } from './tiers';

/** For example "x1.60". */
export const formatMult = (x: number) => `x${x < 100 ? x.toFixed(2) : formatNumber(x)}`;

export const POWER_PER_LEVEL = 1.24;

/** Ceiling for any stored quantity, far below Number.MAX_VALUE so products stay finite. */
export const HUGE = 1e150;
export const clampFinite = (n: number) => (Number.isFinite(n) ? Math.min(HUGE, Math.max(0, n)) : n === Infinity ? HUGE : 0);

// ---------------------------------------------------------------- kinetic

export const PUNCH = {
  baseDamage: 7,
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
export const shockFraction = (l: number) => (l === 0 ? 0 : 0.2 + 0.06 * l);
export const comboPerStack = (l: number) => (l === 0 ? 0 : 0.012 + 0.0015 * l);
export const comboMaxStacks = (l: number) => (l === 0 ? 0 : 10 + 3 * l);
/** Weakpoint damage of fists relative to the shared multiplier. Above 1 from the start: cracking is what punches are for. */
export const punchWeak = (l: number) => 1.2 + 0.08 * l;
export const shieldBreaker = (l: number) => 1 + 0.35 * l;
export const punchSiphon = (l: number) => 0.08 * l;
/** Share of armor a crit ignores. */
export const pierceShare = (l: number) => 0.4 + 0.1 * l;

export const OVERCHARGE = {
  mult: 2.2,
  /** Seconds of waiting for a full charge, and the share each landed punch adds. */
  seconds: 3,
  perPunch: 0.08,
} as const;
export const overchargeMult = (l: number) => (l === 0 ? 1 : OVERCHARGE.mult);

export const ECHO = { delay: 0.3, base: 0.3, perLevel: 0.05 } as const;
export const echoFraction = (l: number, resonance: number) => (l === 0 ? 0 : ECHO.base + ECHO.perLevel * resonance);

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

export const sweetMult = (l: number) => 1.6 + 0.18 * l;
export const sweetStart = (l: number) => BEAM.sweetStart - 0.015 * l;
/** Vent burst damage, in seconds of full dual-beam DPS. */
export const burstSeconds = (l: number) => 2 + 0.3 * l;
export const splitFraction = (l: number) => (l === 0 ? 0 : 0.2 + 0.1 * l);
export const magnetBonus = (l: number) => 0.1 * l;
export const magnetAngle = (l: number) => 0.45 + 0.12 * l;
/** Seconds on the core for the full Thermal Ramp. Letting go to punch only costs part of it. */
export const RAMP = { seconds: 5, decay: 2 } as const;
export const rampMax = (l: number) => 0.15 * l;
export const armorMelt = (l: number) => 0.1 * l;
export const LOCK = { focus: 1.6, angle: 1.1 } as const;
export const arrayShare = (l: number) => (l === 0 ? 0 : 0.8);

// ---------------------------------------------------------------- core heat

/**
 * The loop between the two weapons. Beams heat the core; the next punch spends all of the heat at once.
 * Not to be confused with `BEAM.heat*`, the laser's own temperature.
 */
export const THERMAL = {
  /** Heat per second and beam on the core. Two beams fill it in about 7 s of carving. */
  perBeamSecond: 0.07,
  /** Seconds without a beam before heat drains, and how fast. */
  hold: 4,
  drain: 0.05,
  /** A punch at heat h does 1 + gain * h^curve times its damage... */
  gain: 5,
  curve: 1.8,
  /** ...plus this many seconds of both beams, also times h^curve, so a carver's rare punch is worth throwing. */
  storedSeconds: 4,
  /** Below this a punch still spends the heat, but there is no detonation to show. */
  minBlast: 0.25,
  /** Extra detonation damage on a fracture. */
  fault: 1.4,
  /** A full core sheds part of the beam; a detonation vents it and leaves beams stronger for a moment. */
  saturated: 0.88,
  ventSeconds: 3,
  ventBeam: 1.2,
} as const;
export const THERMAL_SHATTER = { cap: 1.5, rate: 1.3, splash: 0.4 } as const;
/** Punch multiplier at a heat of 0 to 1.5. */
export const detonation = (heat: number) => 1 + THERMAL.gain * heat ** THERMAL.curve;
export const detonationMult = (l: number) => 1 + 0.06 * l;
export const heatRate = (l: number) => 1 + 0.12 * l;
export const emberHeat = (l: number) => 0.008 * l;
/** Burn of a full core, as a share of both beams. It grows while the heat is held: the carver's answer to spending it. */
export const burnShare = (l: number, meltdown: number) => (l === 0 ? 0 : 1 + 0.3 * meltdown);
export const BURN = {
  growth: 12,
  seconds: 20,
  /** A detonation throws out this many seconds of the burn at once and keeps part of its growth, so a carver's odd punch gains more than it costs. */
  release: 9,
  keep: 0.4,
} as const;

// ---------------------------------------------------------------- synergies

/** A core cracked open by fists: beams and swarm do more for a few seconds. */
export const EXPOSE = { mult: 1.25, seconds: 4 } as const;
export const exposeBonus = (l: number) => EXPOSE.mult - 1 + 0.05 * l;
export const exposeSeconds = (l: number) => EXPOSE.seconds + 0.4 * l;
export const RALLY_SECONDS = 3;
export const rallyBonus = (l: number) => 0.08 * l;
/** Drones that can stand in one beam's way. */
export const CONDUIT = { drones: 12, tick: 0.3 } as const;
export const conduitShare = (l: number, drones: number) => 0.012 * l * Math.min(CONDUIT.drones, drones);
export const unityPerLevel = (l: number) => 0.0025 * l;
export const salvagePerRank = (l: number) => 0.0008 * l;
export const faultBonus = (l: number) => 0.08 * l;
/** Seconds of every weapon released by one pulse, and the shortest gap between two. */
export const CASCADE = { seconds: 1, gap: 1 } as const;

// ---------------------------------------------------------------- swarm

export const SWARM = {
  droneDps: 8,
  droneTick: 0.25,
  sawDps: 30,
  sawTick: 0.2,
  pylonDamage: 75,
  pylonInterval: 2.2,
  /** Weapon levels each drone, saw or pylon level stands in for when no weapon tree is ahead. */
  sync: 0.6,
  /** Share of the strongest tree's exponent the swarm inherits. */
  inherit: 0.42,
  /** Vacuum flight time in seconds, before Auto-Siphon. */
  flightTime: 1.5,
} as const;

/** Swarm levels are also multiplied by a share of both weapon trees, so it never falls behind. */
export const droneDps = (l: number) => (l === 0 ? 0 : SWARM.droneDps * l * 1.07 ** (l - 1));
export const sawDps = (l: number) => (l === 0 ? 0 : SWARM.sawDps * l * 1.15 ** (l - 1));
export const pylonDamage = (l: number) => (l === 0 ? 0 : SWARM.pylonDamage * 1.22 ** (l - 1));
export const pylonChain = (l: number) => (l === 0 ? 0 : Math.min(10, 2 + l));
export const CARRIER = { every: 4, damage: 0.25 } as const;
export const HANGAR = 0.06;
export const STORM = { interval: 1.5 } as const;
export const swarmOverdrive = (l: number) => 1 + 0.08 * l;
export const sapperDamage = (l: number) => 1 + 0.3 * l;
export const sapperRegen = (l: number) => 1 - 0.15 * l;
export const sawShred = (l: number) => 0.08 * l;
export const scavenge = (l: number) => 0.05 * l;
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
  /** Shield HP recovered per second as a fraction of its maximum, once the pressure lets up. */
  shieldRegen: number;
  /** Fracture zones open at any time. */
  faults: number;
  /** Share of damage hardened plates and the reactor shrug off. */
  armor: number;
  darkMatter: number;
}

export const TIER_SCALING = {
  /**
   * HP of every armor layer and, last, the reactor. Fitted with the simulated hybrid so that each layer of a core takes
   * a little longer than the one before. The steep rise inside a core matches the shards: the first plates of a deep
   * core already pay for dozens of ranks. Tiers 3, 5, 7 and 8 are walls, the tiers between them breathers.
   */
  hp: [
    [2400, 10000, 36000, 36000],
    [9800, 25000, 80000, 3.8e5],
    [38000, 1.25e5, 4.6e5, 1.9e6, 5.8e6],
    [68000, 3.1e5, 1.35e6, 6.9e6, 3.1e7],
    [5.9e5, 4.3e6, 3e7, 2.6e8, 1.23e9],
    [2.8e6, 2.5e7, 1.9e8, 1.7e9, 6.8e9],
    [2.4e7, 8.1e8, 1.2e10, 4.8e10, 1.3e11],
    [3.5e8, 5.2e10, 3.5e11, 1.05e12, 3e12],
  ],
  /** Growth per tier after that, by depth: first while the capped nodes fill up, then from `lateTier` on for good. */
  hpGrowth: [7.3, 11, 10, 9.7, 9],
  lateTier: 12,
  hpGrowthLate: [3.6, 6.2, 6.2, 6.2, 6.2],
  layerYield: [420, 1500, 5200, 15000],
  reactorYield: 12000,
  yieldGrowth: 1.35,
  darkBase: 12,
  darkGrowth: 2.9,
} as const;

/** HP of each layer from the outside in; the last entry is the reactor. */
function hpRow(tier: number): number[] {
  const s = TIER_SCALING, authored = s.hp.length;
  if (tier <= authored) return [...s.hp[tier - 1]!];
  const late = Math.max(0, tier - s.lateTier), early = tier - authored - late;
  return s.hp[authored - 1]!.map((hp, i) => clampFinite(hp * clampFinite(s.hpGrowth[i]! ** early) * clampFinite(s.hpGrowthLate[i]! ** late)));
}

export function tierDef(tier: number): TierDef {
  const t = Math.max(1, Math.floor(tier));
  const theme = themeFor(t);
  const s = TIER_SCALING;
  const yld = clampFinite(s.yieldGrowth ** (t - 1));
  const hp = hpRow(t), layers = hp.length - 1;
  return {
    tier: t,
    name: theme.name,
    palette: theme.palette,
    layerFrequency: Array.from({ length: layers }, (_, i) => (t >= 3 && i < 2 ? 3 : 2)),
    layerHp: hp.slice(0, layers),
    layerYield: s.layerYield.slice(0, layers).map((v) => clampFinite(v * yld)),
    reactorHp: hp[layers]!,
    reactorYield: clampFinite(s.reactorYield * yld),
    shieldFraction: t === 1 ? 0 : Math.min(0.3, 0.1 + 0.04 * (t - 2)),
    shieldPhases: t >= 4 ? 2 : t >= 2 ? 1 : 0,
    roughness: theme.roughness,
    plateStyle: theme.plateStyle,
    reactor: theme.reactor,
    mechanics: theme.mechanics,
    shieldRegen: t >= SHIELD.regenTier ? SHIELD.regenPerSecond : 0,
    faults: t < FAULT.tier ? 0 : t < FAULT.pairTier ? 1 : 2,
    armor: t < ARMOR.tier ? 0 : Math.min(ARMOR.max, ARMOR.base + ARMOR.perTier * (t - ARMOR.tier)),
    darkMatter: darkMatterFor(t),
  };
}

export const SHIELD = {
  /** Damage multiplier against shields per source. Punches and weakpoints are the answer. */
  punch: 2,
  beam: 0.8,
  swarm: 0.6,
  /** Strength on the outermost layer, where a fresh core has no shards to spend yet. At full strength it was most of the core. */
  opening: 0.12,
  /** From this tier on, shields recover. */
  regenTier: 3,
  regenPerSecond: 0.05,
  /** Grace before a fresh shield may recover. */
  regenDelay: 4,
  /** Seconds a hit keeps the shield from recovering. Steady sources suppress longer than single blows. */
  suppress: { punch: 1.2, beam: 2, swarm: 1.5 },
  /** Most one shield can recover, as a share of its maximum. A limit is what makes a stall impossible. */
  regenBudget: 1,
} as const;

/** Fracture zones: patches of the core where hits count for more. Worn out by hits, they close and open elsewhere. */
export const FAULT = {
  tier: 4,
  pairTier: 6,
  /** Angular radius in radians. */
  radius: 0.42,
  punch: 1.8,
  other: 1.35,
  /** Wear a zone takes before it closes, and wear per hit. Beams tick twenty times a second. */
  wear: 10,
  wearBy: { punch: 1, beam: 0.06, swarm: 0.1 },
  /** Seconds until the next one opens. */
  reopen: 2.5,
} as const;

export const ARMOR = {
  tier: 6,
  base: 0.4,
  perTier: 0.05,
  max: 0.6,
  /** Seconds of both beams, or of saws, to melt as much as the nodes allow, and seconds to set again. */
  meltSeconds: 4,
  setSeconds: 12,
  /** Armor never melts away entirely. */
  maxMelt: 0.9,
  /** Share of armor ignored by weakpoint hits and by a detonation at full heat. */
  weakPierce: 0.5,
  blastPierce: 0.7,
} as const;

// ---------------------------------------------------------------- prestige

export const META_POWER = 1.6;
export const META_YIELD = 1.5;
export const memoryKeep = (l: number) => 0.05 * l;
export const respawnRate = (l: number) => 1 + 0.1 * l;
/** Per level. Crit and Overclock are priced alike and worth about the same, so neither weapon pulls ahead. */
export const META_CRIT = { chance: 0.03, mult: 0.15, streak: 0.15 } as const;
export const OVERCLOCK = { mult: 0.2, start: 0.012, burst: 0.4 } as const;
export const SURGE_META = { yield: 0.25, seconds: 0.5 } as const;
/** Weapon ranks Vanguard Echo starts a core with. */
export const headStart = (l: number) => 2 * l;
export const abyssPower = (l: number, tier: number) => 1 + 0.02 * l * Math.max(0, tier - 1);
export const legacyStrength = (l: number) => 1 + 0.25 * l;

export const IDLE = {
  /** Seconds without a punch or a beam before the swarm takes over, then seconds to full strength. */
  restDelay: 6,
  restRamp: 6,
  /** Swarm damage multiplier at full strength, before and per Idle Siphon level. */
  autonomy: 4,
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
  const dps = stats.droneDps + stats.sawDps + (stats.pylonDamage * stats.pylonChain) / stats.pylonInterval;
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

const f = clampFinite;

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
  /** Damage multipliers of fists against weakpoints and shields. */
  punchWeak: number;
  shieldBreaker: number;
  /** Extra shards from plates broken by fists, and from every plate. */
  punchSiphon: number;
  scavenge: number;
  pierce: number;
  /** Multiplier of an overcharged punch, 1 without the keystone. */
  overcharge: number;
  echo: number;
  rampMax: number;
  /** Share of armor beams and saws can take away. */
  beamMelt: number;
  sawMelt: number;
  lock: boolean;
  /** Third beam, as a share of both beams. */
  array: number;
  /** Damage per second of a fully heated core. */
  burnDps: number;
  heatCap: number;
  heatRate: number;
  /** Heat per second from drones. */
  ember: number;
  detonation: number;
  detonationSplash: number;
  shieldSap: number;
  shieldRegen: number;
  pylonInterval: number;
  storm: boolean;
  rally: number;
  /** Arcs through drones, as a share of a beam. */
  conduit: number;
  cascade: boolean;
  /** Damage multiplier for beams and swarm on an exposed core, and how long it stays open. */
  expose: number;
  exposeSeconds: number;
  /** Added to the fracture zone multipliers. */
  fault: number;
}

/** Ranks owned in the four shard trees. */
export function treeRanks(l: Levels): number {
  let sum = 0;
  for (const id in l) if (!id.startsWith('m_')) sum += l[id as keyof Levels];
  return sum;
}

/** `bonus` is what milestones add; without it you get the upgrades alone. */
export function computeStats(l: Levels, bonus: Readonly<Bonus> = NO_BONUS, tier = 1): Stats {
  const power = META_POWER ** l.m_power * bonus.power * abyssPower(l.m_abyss, tier)
    * (1 + unityPerLevel(l.y_unity) * Math.min(l.k_velocity, l.b_output));
  const swarm = power * bonus.swarm * swarmOverdrive(l.s_over);
  const beam = f(BEAM.baseDps * POWER_PER_LEVEL ** l.b_output * power * bonus.beam);
  const minis = l.s_carrier > 0 ? Math.floor(l.s_drone / CARRIER.every) : 0;
  const carrier = minis > 0 ? 1 + CARRIER.damage + HANGAR * l.s_hangar : 1;
  // The swarm inherits part of the strongest tree. Its own size counts too, so a hands-off player is slower, not stuck.
  const inherit = (POWER_PER_LEVEL ** Math.max(l.k_velocity, l.b_output, swarmSync(l))) ** SWARM.inherit;
  return {
    punchDamage: f(PUNCH.baseDamage * POWER_PER_LEVEL ** l.k_velocity * power * bonus.punch),
    critChance: critChance(l.k_crit) + META_CRIT.chance * l.m_crit,
    critMult: critMult(l.k_crit) + META_CRIT.mult * l.m_crit,
    comboPerStack: comboPerStack(l.k_combo) * (1 + META_CRIT.streak * l.m_crit),
    comboMax: comboMaxStacks(l.k_combo),
    shockFraction: shockFraction(l.k_shock),
    lasers: l.b_unlock > 0,
    beamDps: beam,
    sweetMult: sweetMult(l.b_surge) + OVERCLOCK.mult * l.m_overclock,
    sweetStart: sweetStart(l.b_surge) - OVERCLOCK.start * l.m_overclock,
    burstSeconds: burstSeconds(l.b_surge) + OVERCLOCK.burst * l.m_overclock,
    splitFraction: splitFraction(l.b_split),
    magnetBonus: magnetBonus(l.b_magnet),
    magnetAngle: magnetAngle(l.b_magnet),
    drones: l.s_drone + minis,
    droneDps: f(droneDps(l.s_drone) * carrier * swarm * inherit),
    saws: Math.min(4, l.s_saw),
    sawDps: f(sawDps(l.s_saw) * swarm * inherit),
    pylons: l.s_pylon === 0 ? 0 : Math.min(4, 1 + Math.floor(l.s_pylon / 2)),
    pylonDamage: f(pylonDamage(l.s_pylon) * swarm * inherit),
    pylonChain: pylonChain(l.s_pylon),
    yieldMult: f(siphonYield(l.s_siphon) * META_YIELD ** l.m_yield * bonus.yield
      * (l.y_salvage > 0 ? 1 + salvagePerRank(l.y_salvage) * treeRanks(l) : 1)),
    flightTime: siphonFlight(l.s_siphon),
    weakMult: weakpointMult(l.m_sight),
    weakInterval: weakpointInterval(l.m_sight) / respawnRate(l.m_sight),
    autonomy: autonomy(l.m_idle),
    surgeYield: SURGE_META.yield * l.m_sight,
    surgeSeconds: SURGE_META.seconds * l.m_sight,
    punchWeak: punchWeak(l.k_weak),
    shieldBreaker: shieldBreaker(l.k_breaker),
    punchSiphon: punchSiphon(l.k_siphon),
    scavenge: l.s_drone > 0 ? scavenge(l.s_scav) : 0,
    pierce: pierceShare(l.k_pierce),
    overcharge: overchargeMult(l.k_over),
    echo: echoFraction(l.k_echo, l.k_resonance),
    rampMax: rampMax(l.b_ramp),
    beamMelt: armorMelt(l.b_melt),
    sawMelt: l.s_saw > 0 ? sawShred(l.s_shred) : 0,
    lock: l.b_lock > 0,
    array: arrayShare(l.b_array),
    burnDps: f(beam * 2 * burnShare(l.b_overheat, l.b_burn)),
    heatCap: l.y_thermal > 0 ? THERMAL_SHATTER.cap : 1,
    heatRate: heatRate(l.b_heat) * (l.y_thermal > 0 ? THERMAL_SHATTER.rate : 1),
    ember: l.s_drone > 0 ? emberHeat(l.y_ember) : 0,
    detonation: detonationMult(l.y_fission),
    detonationSplash: l.y_thermal > 0 ? THERMAL_SHATTER.splash : 0,
    shieldSap: sapperDamage(l.s_sapper),
    shieldRegen: sapperRegen(l.s_sapper),
    pylonInterval: l.s_storm > 0 ? STORM.interval : SWARM.pylonInterval,
    storm: l.s_storm > 0,
    rally: rallyBonus(l.y_rally),
    conduit: conduitShare(l.y_conduit, l.s_drone + minis),
    cascade: l.y_cascade > 0,
    expose: 1 + exposeBonus(l.y_wound),
    exposeSeconds: exposeSeconds(l.y_wound),
    fault: faultBonus(l.y_fault),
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
