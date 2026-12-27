/**
 * What each Cosmic Core looks like and which rules it plays by. Pure data:
 * HP, shards and Dark Matter scaling stay in balance.ts.
 */

export interface TierPalette {
  plate: number;
  plateAlt: number;
  hot: number;
  reactor: number;
  accent: number;
  sky: number;
}

/** Cross-section of one armor plate. The renderer has one prebuilt geometry per style. */
export const PLATE_STYLES = ['geode', 'panel', 'facet', 'spike', 'scale', 'crown'] as const;
export type PlateStyle = (typeof PLATE_STYLES)[number];

export interface ReactorStyle {
  /** Superellipsoid exponent: 1 is an octahedron, 2 a sphere, 8 nearly a cube. */
  shape: number;
  /** Height of the travelling spikes, as a fraction of the radius. */
  spikes: number;
  /** Twist around the vertical axis, in radians from pole to pole. */
  twist: number;
  /** Bright horizontal bands. 0 is a plain veined surface. */
  bands: number;
}

/** Armored slabs that circle the equator and blunt whatever lands on them. Strike between, above or below. */
export interface BeltDef {
  slabs: number;
  /** Fraction of the equator the slabs cover. */
  cover: number;
  /** Half height of the band, as the y of a unit direction. */
  halfHeight: number;
  /** Radians per second. */
  spin: number;
  /** Share of damage that gets through a slab. */
  pass: number;
}

/** Cracked plates knit back together when left alone, so finishing one beats spreading damage. */
export interface CrustDef {
  /** Seconds a plate must go unhit before it regrows. */
  delay: number;
  /** Fraction of plate HP regrown per second. */
  perSecond: number;
  /** Lifetime regrowth per plate, as a fraction of its HP. A limit is what makes a stall impossible. */
  budget: number;
  /** Extra shards from a plate that goes from healthy to broken without regrowing. */
  burstBonus: number;
}

/** Timed windows in which weakpoints hit harder and every shard is worth more. */
export interface SurgeDef {
  every: number;
  duration: number;
  yieldMult: number;
  weakMult: number;
}

export interface TierMechanics {
  belt: BeltDef | null;
  crust: CrustDef | null;
  /** Weakpoints that open together. 1 is the ordinary trickle. */
  cluster: number;
  surge: SurgeDef | null;
}

export interface TierTheme {
  name: string;
  palette: TierPalette;
  /** Plate height jitter: rough rock to machined armor. */
  roughness: number;
  plateStyle: PlateStyle;
  reactor: ReactorStyle;
  mechanics: TierMechanics;
}

const SURGE: SurgeDef = { every: 32, duration: 8, yieldMult: 1.6, weakMult: 1.4 };
const CRUST: CrustDef = { delay: 2.5, perSecond: 0.12, budget: 0.35, burstBonus: 0.4 };
const BELT: BeltDef = { slabs: 7, cover: 0.55, halfHeight: 0.24, spin: 0.5, pass: 0.45 };

const NONE: TierMechanics = { belt: null, crust: null, cluster: 1, surge: null };

/** One new idea per tier; tier 8 is the exam. Shields start at tier 2 (balance.ts), surges at tier 3, and both stay for good. */
const THEMES: readonly TierTheme[] = [
  {
    name: 'Basalt Geode', roughness: 1, plateStyle: 'geode',
    palette: { plate: 0x4a4458, plateAlt: 0x6b5a72, hot: 0xff6a2b, reactor: 0xff9a4d, accent: 0xffb27a, sky: 0x2a1530 },
    reactor: { shape: 2, spikes: 0, twist: 0, bands: 0 },
    mechanics: NONE,
  },
  {
    name: 'Cobalt Bastion', roughness: 0.2, plateStyle: 'panel',
    palette: { plate: 0x1e4a9e, plateAlt: 0x3b7be0, hot: 0x5df0ff, reactor: 0x8ae9ff, accent: 0x6fd0ff, sky: 0x0b2350 },
    reactor: { shape: 5, spikes: 0, twist: 0, bands: 0.4 },
    mechanics: NONE,
  },
  {
    name: 'Solar Relic', roughness: 0.5, plateStyle: 'facet',
    palette: { plate: 0x8a5a14, plateAlt: 0xd79a2b, hot: 0xfff0a0, reactor: 0xffe27a, accent: 0xffd34d, sky: 0x3a2208 },
    reactor: { shape: 2, spikes: 0.22, twist: 0, bands: 0 },
    mechanics: { ...NONE, surge: SURGE },
  },
  {
    name: 'Void Singularity', roughness: 0.75, plateStyle: 'crown',
    palette: { plate: 0x241038, plateAlt: 0x4c1f7a, hot: 0xff4df0, reactor: 0xc77dff, accent: 0xd98bff, sky: 0x1c0634 },
    reactor: { shape: 2.4, spikes: 0, twist: 2.6, bands: 1 },
    mechanics: { ...NONE, surge: SURGE, cluster: 3 },
  },
  {
    name: 'Verdant Hive', roughness: 0.6, plateStyle: 'scale',
    palette: { plate: 0x17502f, plateAlt: 0x3f9a4c, hot: 0xd6ff4a, reactor: 0x9dff6a, accent: 0x7dffa0, sky: 0x06301c },
    reactor: { shape: 1.35, spikes: 0.08, twist: 0, bands: 0.5 },
    mechanics: { ...NONE, surge: SURGE, crust: CRUST },
  },
  {
    name: 'Crimson Leviathan', roughness: 0.45, plateStyle: 'spike',
    palette: { plate: 0x4d0d18, plateAlt: 0xa81f2e, hot: 0xffa63d, reactor: 0xff5a48, accent: 0xff7a6b, sky: 0x36060e },
    reactor: { shape: 1.15, spikes: 0.3, twist: 0.8, bands: 0 },
    mechanics: { ...NONE, surge: SURGE, belt: BELT },
  },
  {
    name: 'Glacial Paradox', roughness: 0.9, plateStyle: 'facet',
    palette: { plate: 0x3f6d88, plateAlt: 0x86c4da, hot: 0x3aa0ff, reactor: 0xa8dcf5, accent: 0xa9ecff, sky: 0x12384c },
    reactor: { shape: 1, spikes: 0, twist: 1.6, bands: 0.7 },
    mechanics: { ...NONE, surge: SURGE, crust: { ...CRUST, perSecond: 0.15 }, cluster: 3 },
  },
  {
    name: 'Prismatic Omega', roughness: 0.35, plateStyle: 'crown',
    palette: { plate: 0x2b2f45, plateAlt: 0xd8dcff, hot: 0xff63b8, reactor: 0xb9b4f0, accent: 0x8dffe9, sky: 0x2a1c4a },
    reactor: { shape: 7, spikes: 0.12, twist: 2.2, bands: 1 },
    mechanics: { belt: { ...BELT, spin: 0.75, cover: 0.6 }, crust: CRUST, cluster: 4, surge: { ...SURGE, every: 26 } },
  },
];

export const AUTHORED_TIERS = THEMES.length;

const DEEP_PREFIX = ['Emerald', 'Scarlet', 'Boreal', 'Abyssal', 'Orchid', 'Obsidian', 'Amber'];
const DEEP_NOUN = ['Monolith', 'Colossus', 'Crucible', 'Oracle', 'Reliquary'];
const DEEP_HUE = [0.42, 0.98, 0.54, 0.66, 0.86, 0.08, 0.13];

function hslHex(h: number, s: number, l: number): number {
  const f = (n: number) => {
    const k = (n + h * 12) % 12;
    return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return (f(0) << 16) | (f(8) << 8) | f(4);
}

/** Deep cores rotate through the rules, and no two neighbours mix the same ones. */
function deepMechanics(n: number): TierMechanics {
  const pick = n % 6;
  return {
    belt: pick === 0 || pick === 2 || pick === 5 ? { ...BELT, slabs: 6 + (n % 4), spin: (n % 2 ? -1 : 1) * 0.65 } : null,
    crust: pick === 1 || pick === 2 || pick === 4 ? CRUST : null,
    cluster: pick === 0 || pick === 3 || pick === 4 ? 3 : 1,
    // Hastier surges where little else is going on.
    surge: pick === 1 || pick === 3 || pick === 5 ? { ...SURGE, every: 22 } : SURGE,
  };
}

export function themeFor(tier: number): TierTheme {
  if (tier <= AUTHORED_TIERS) return THEMES[tier - 1]!;
  const n = tier - AUTHORED_TIERS - 1;
  const h = (DEEP_HUE[n % DEEP_HUE.length]! + 0.03 * Math.floor(n / DEEP_HUE.length)) % 1;
  return {
    name: `${DEEP_PREFIX[n % DEEP_PREFIX.length]} ${DEEP_NOUN[n % DEEP_NOUN.length]} ${tier}`,
    roughness: 0.3 + 0.6 * ((n * 0.37) % 1),
    plateStyle: PLATE_STYLES[(n * 5 + 3) % PLATE_STYLES.length]!,
    reactor: { shape: [1, 6, 2, 1.4][n % 4]!, spikes: 0.1 * (n % 3), twist: 0.7 * (n % 5), bands: 0.5 * (n % 3) },
    palette: {
      plate: hslHex(h, 0.55, 0.22), plateAlt: hslHex(h, 0.6, 0.42), hot: hslHex((h + 0.12) % 1, 1, 0.72),
      reactor: hslHex((h + 0.06) % 1, 1, 0.75), accent: hslHex(h, 0.9, 0.7), sky: hslHex(h, 0.7, 0.11),
    },
    mechanics: deepMechanics(n),
  };
}
