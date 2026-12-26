/**
 * Every tunable number in the game. Pure data and pure functions only: this
 * file must never import Three.js or touch the DOM, so Vitest can simulate the
 * whole economy headlessly.
 */

// ---------------------------------------------------------------- upgrades

export type Branch = 'kinetic' | 'beam' | 'swarm' | 'meta';

export type UpgradeId =
  | 'k_velocity' | 'k_shock' | 'k_combo' | 'k_crit'
  | 'b_unlock' | 'b_output' | 'b_split' | 'b_surge' | 'b_magnet'
  | 's_drone' | 's_saw' | 's_pylon' | 's_siphon'
  | 'm_power' | 'm_yield' | 'm_memory' | 'm_sight' | 'm_echo';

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
const mult = (x: number) => `x${x < 100 ? x.toFixed(2) : formatNumber(x)}`;

export const POWER_PER_LEVEL = 1.24;

export const UPGRADES: readonly UpgradeDef[] = [
  // Kinetic / Brawler
  {
    id: 'k_velocity', branch: 'kinetic', name: 'Velocity Multiplier',
    desc: 'Every punch hits harder', baseCost: 22, growth: 1.44, max: 400,
    effect: (l) => mult(POWER_PER_LEVEL ** l),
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
    requires: 'b_unlock', effect: (l) => mult(POWER_PER_LEVEL ** l),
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
    effect: (l) => mult(META_POWER ** l),
  },
  {
    id: 'm_yield', branch: 'meta', name: 'Dark Refinery',
    desc: 'All shard income, forever', baseCost: 5, growth: 1.62, max: 400,
    effect: (l) => mult(META_YIELD ** l),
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
    desc: 'Begin every core with drones', baseCost: 7, growth: 2.0, max: 8,
    effect: (l) => `${l} drones`,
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
  droneDps: 3.2,
  droneTick: 0.25,
  sawDps: 14,
  sawTick: 0.2,
  pylonDamage: 60,
  pylonInterval: 2.2,
  /** Vacuum flight time in seconds, before Auto-Siphon. */
  flightTime: 1.5,
} as const;

/** Swarm levels are also multiplied by a share of both weapon trees, so it never falls behind. */
export const droneDps = (l: number) => (l === 0 ? 0 : SWARM.droneDps * l * 1.07 ** (l - 1));
export const sawDps = (l: number) => (l === 0 ? 0 : SWARM.sawDps * l * 1.2 ** (l - 1));
export const pylonDamage = (l: number) => (l === 0 ? 0 : SWARM.pylonDamage * 1.32 ** (l - 1));
export const pylonChain = (l: number) => (l === 0 ? 0 : Math.min(10, 2 + l));
export const siphonYield = (l: number) => 1 + 0.12 * l;
export const siphonFlight = (l: number) => SWARM.flightTime / (1 + 0.12 * l);

// ---------------------------------------------------------------- weakpoints

export const WEAKPOINT = {
  interval: 5.5,
  lifetime: 9,
  max: 4,
  baseMult: 5,
} as const;
export const weakpointMult = (l: number) => WEAKPOINT.baseMult + 0.8 * l;
export const weakpointInterval = (l: number) => WEAKPOINT.interval / (1 + 0.12 * l);

// ---------------------------------------------------------------- core tiers

export interface TierPalette {
  plate: number;
  plateAlt: number;
  hot: number;
  reactor: number;
  accent: number;
  sky: number;
}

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
  darkMatter: number;
}

interface TierTheme {
  name: string;
  palette: TierPalette;
  roughness: number;
}

const THEMES: TierTheme[] = [
  {
    name: 'Basalt Geode', roughness: 1,
    palette: { plate: 0x4a4458, plateAlt: 0x6b5a72, hot: 0xff6a2b, reactor: 0xff9a4d, accent: 0xffb27a, sky: 0x2a1530 },
  },
  {
    name: 'Cobalt Bastion', roughness: 0.25,
    palette: { plate: 0x1e4a9e, plateAlt: 0x3b7be0, hot: 0x5df0ff, reactor: 0x8ae9ff, accent: 0x6fd0ff, sky: 0x0b2350 },
  },
  {
    name: 'Solar Relic', roughness: 0.55,
    palette: { plate: 0x8a5a14, plateAlt: 0xd79a2b, hot: 0xfff0a0, reactor: 0xffe27a, accent: 0xffd34d, sky: 0x3a2208 },
  },
  {
    name: 'Void Singularity', roughness: 0.8,
    palette: { plate: 0x241038, plateAlt: 0x4c1f7a, hot: 0xff4df0, reactor: 0xc77dff, accent: 0xd98bff, sky: 0x1c0634 },
  },
];

const DEEP_PREFIX = ['Emerald', 'Crimson', 'Glacial', 'Abyssal', 'Prismatic', 'Obsidian'];
const DEEP_NOUN = ['Monolith', 'Leviathan', 'Crucible', 'Paradox', 'Reliquary'];
const DEEP_HUE = [0.42, 0.98, 0.54, 0.66, 0.86, 0.08];

function hslHex(h: number, s: number, l: number): number {
  const f = (n: number) => {
    const k = (n + h * 12) % 12;
    return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return (f(0) << 16) | (f(8) << 8) | f(4);
}

function themeFor(tier: number): TierTheme {
  if (tier <= THEMES.length) return THEMES[tier - 1]!;
  const n = tier - THEMES.length - 1;
  const h = (DEEP_HUE[n % DEEP_HUE.length]! + 0.03 * Math.floor(n / DEEP_HUE.length)) % 1;
  return {
    name: `${DEEP_PREFIX[n % DEEP_PREFIX.length]} ${DEEP_NOUN[n % DEEP_NOUN.length]} ${tier}`,
    roughness: 0.3 + 0.6 * ((n * 0.37) % 1),
    palette: {
      plate: hslHex(h, 0.55, 0.22), plateAlt: hslHex(h, 0.6, 0.42), hot: hslHex((h + 0.12) % 1, 1, 0.72),
      reactor: hslHex((h + 0.06) % 1, 1, 0.75), accent: hslHex(h, 0.9, 0.7), sky: hslHex(h, 0.7, 0.11),
    },
  };
}

export const TIER_SCALING = {
  layerHp: [2400, 10000, 36000, 110000],
  layerYield: [420, 1500, 5200, 15000],
  reactorHp: 36000,
  reactorYield: 5000,
  /** Growth per tier up to `lateTier`, then a gentler slope Dark Matter can keep pace with forever. */
  hpGrowth: 5.6,
  yieldGrowth: 4.4,
  lateTier: 10,
  hpGrowthLate: 3.8,
  yieldGrowthLate: 3.8,
  darkBase: 12,
  darkGrowth: 2.9,
} as const;

function tierScale(tier: number, early: number, late: number): number {
  const steps = tier - 1;
  const first = Math.min(steps, TIER_SCALING.lateTier - 1);
  return clampFinite(early ** first * late ** (steps - first));
}

export function tierDef(tier: number): TierDef {
  const t = Math.max(1, Math.floor(tier));
  const theme = themeFor(t);
  const s = TIER_SCALING;
  const hp = tierScale(t, s.hpGrowth, s.hpGrowthLate);
  const yld = tierScale(t, s.yieldGrowth, s.yieldGrowthLate);
  const layers = t >= 3 ? 4 : 3;
  return {
    tier: t,
    name: theme.name,
    palette: theme.palette,
    layerFrequency: Array.from({ length: layers }, (_, i) => (t >= 3 && i < 2 ? 3 : 2)),
    layerHp: s.layerHp.slice(0, layers).map((v) => clampFinite(v * hp)),
    layerYield: s.layerYield.slice(0, layers).map((v) => clampFinite(v * yld)),
    reactorHp: clampFinite(s.reactorHp * hp * (layers === 4 ? 2 : 1)),
    reactorYield: clampFinite(s.reactorYield * yld),
    shieldFraction: t === 1 ? 0 : Math.min(0.3, 0.1 + 0.04 * (t - 2)),
    shieldPhases: t >= 4 ? 2 : t >= 2 ? 1 : 0,
    roughness: theme.roughness,
    darkMatter: darkMatterFor(t),
  };
}

export const SHIELD = {
  /** Damage multiplier against shields per source. Punches and weakpoints are the answer. */
  punch: 1.5,
  beam: 0.8,
  swarm: 0.6,
  /** Idle seconds before a damaged shield starts to recover. */
  regenDelay: 4,
  regenPerSecond: 0.04,
} as const;

// ---------------------------------------------------------------- prestige

export const META_POWER = 1.6;
export const META_YIELD = 1.5;
export const memoryKeep = (l: number) => 0.03 * l;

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
}

export function computeStats(l: Levels): Stats {
  const power = META_POWER ** l.m_power;
  // The swarm inherits part of whichever weapon tree is stronger.
  const inherit = (POWER_PER_LEVEL ** Math.max(l.k_velocity, l.b_output)) ** 0.6;
  const f = clampFinite;
  return {
    punchDamage: f(PUNCH.baseDamage * POWER_PER_LEVEL ** l.k_velocity * power),
    critChance: critChance(l.k_crit),
    critMult: critMult(l.k_crit),
    comboPerStack: comboPerStack(l.k_combo),
    comboMax: comboMaxStacks(l.k_combo),
    shockFraction: shockFraction(l.k_shock),
    lasers: l.b_unlock > 0,
    beamDps: f(BEAM.baseDps * POWER_PER_LEVEL ** l.b_output * power),
    sweetMult: sweetMult(l.b_surge),
    sweetStart: sweetStart(l.b_surge),
    burstSeconds: burstSeconds(l.b_surge),
    splitFraction: splitFraction(l.b_split),
    magnetBonus: magnetBonus(l.b_magnet),
    magnetAngle: magnetAngle(l.b_magnet),
    drones: l.s_drone,
    droneDps: f(droneDps(l.s_drone) * power * inherit),
    saws: Math.min(4, l.s_saw),
    sawDps: f(sawDps(l.s_saw) * power * inherit),
    pylons: l.s_pylon === 0 ? 0 : Math.min(4, 1 + Math.floor(l.s_pylon / 2)),
    pylonDamage: f(pylonDamage(l.s_pylon) * power * inherit),
    pylonChain: pylonChain(l.s_pylon),
    yieldMult: f(siphonYield(l.s_siphon) * META_YIELD ** l.m_yield),
    flightTime: siphonFlight(l.s_siphon),
    weakMult: weakpointMult(l.m_sight),
    weakInterval: weakpointInterval(l.m_sight),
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
