/** Milestone achievements: earned once, kept forever, each a small permanent bonus. */

export type MilestoneId =
  | 'first_shatter' | 'weak_100' | 'weak_1000' | 'punch_1000' | 'combo_25' | 'beam_20'
  | 'swarm_trio' | 'drones_50' | 'speed_300' | 'speed_90' | 'tier_4' | 'tier_8';

/** Multipliers, all 1 with nothing earned. */
export interface Bonus {
  /** All damage. */
  power: number;
  punch: number;
  beam: number;
  swarm: number;
  /** Shard income. */
  yield: number;
  /** Dark Matter from a Core Shatter. */
  dark: number;
}

export const NO_BONUS: Readonly<Bonus> = { power: 1, punch: 1, beam: 1, swarm: 1, yield: 1, dark: 1 };

/** Everything a milestone may look at. */
export interface Progress {
  shatters: number;
  weakpoints: number;
  punches: number;
  bestCombo: number;
  /** Shortest time to break a whole core in seconds, 0 before the first. */
  fastestCore: number;
  tier: number;
  drones: number;
  saws: number;
  pylons: number;
  beamOutput: number;
}

export interface MilestoneDef {
  id: MilestoneId;
  name: string;
  desc: string;
  bonus: keyof Bonus;
  /** Added to the multiplier, e.g. 0.05 for +5%. */
  amount: number;
  done: (p: Progress) => boolean;
}

const fasterThan = (p: Progress, seconds: number) => p.fastestCore > 0 && p.fastestCore < seconds;

export const MILESTONES: readonly MilestoneDef[] = [
  { id: 'first_shatter', name: 'First Shatter', desc: 'Break your first core', bonus: 'power', amount: 0.05, done: (p) => p.shatters >= 1 },
  { id: 'weak_100', name: 'Fault Finder', desc: 'Crack 100 weakpoints', bonus: 'yield', amount: 0.05, done: (p) => p.weakpoints >= 100 },
  { id: 'weak_1000', name: 'Fracture Master', desc: 'Crack 1,000 weakpoints', bonus: 'power', amount: 0.1, done: (p) => p.weakpoints >= 1000 },
  { id: 'punch_1000', name: 'Iron Knuckles', desc: 'Land 1,000 punches', bonus: 'punch', amount: 0.05, done: (p) => p.punches >= 1000 },
  { id: 'combo_25', name: 'Unbroken Rhythm', desc: 'Reach a 25 hit streak', bonus: 'punch', amount: 0.05, done: (p) => p.bestCombo >= 25 },
  { id: 'beam_20', name: 'Focused Light', desc: 'Raise Beam Output to 20', bonus: 'beam', amount: 0.1, done: (p) => p.beamOutput >= 20 },
  {
    id: 'swarm_trio', name: 'Full Orbit', desc: 'Run drones, saws and pylons together', bonus: 'swarm', amount: 0.05,
    done: (p) => p.drones > 0 && p.saws > 0 && p.pylons > 0,
  },
  { id: 'drones_50', name: 'Hive Mind', desc: 'Command 50 active drones', bonus: 'swarm', amount: 0.15, done: (p) => p.drones >= 50 },
  { id: 'speed_300', name: 'Quick Work', desc: 'Shatter a core in under 5 minutes', bonus: 'yield', amount: 0.05, done: (p) => fasterThan(p, 300) },
  { id: 'speed_90', name: 'Speed Shatter', desc: 'Shatter a core in under 90 seconds', bonus: 'power', amount: 0.1, done: (p) => fasterThan(p, 90) },
  { id: 'tier_4', name: 'Into the Void', desc: 'Reach tier 4', bonus: 'dark', amount: 0.05, done: (p) => p.tier >= 4 },
  { id: 'tier_8', name: 'Omega Protocol', desc: 'Reach tier 8', bonus: 'dark', amount: 0.1, done: (p) => p.tier >= 8 },
];

const BONUS_NAME: Record<keyof Bonus, string> = {
  power: 'all damage', punch: 'punch damage', beam: 'laser damage', swarm: 'swarm damage', yield: 'shards', dark: 'Dark Matter',
};

/** For example "+5% shards". `strength` as in milestoneBonus. */
export function milestoneEffect(m: MilestoneDef, strength = 1): string {
  return `+${Math.round(m.amount * strength * 100)}% ${BONUS_NAME[m.bonus]}`;
}

/** Bonuses from everything earned. `strength` scales them all (Stellar Legacy). */
export function milestoneBonus(earned: readonly MilestoneId[], strength = 1): Bonus {
  const b: Bonus = { ...NO_BONUS };
  for (const m of MILESTONES) if (earned.includes(m.id)) b[m.bonus] += m.amount * strength;
  return b;
}
