/**
 * The skill tree: which nodes exist, what leads to what, what they cost and where they sit. Pure data plus the few
 * rules every view and the simulation share. What a rank does lives in balance.ts, next to the other formulas.
 */
import {
  CARRIER, CASCADE, HANGAR, LOCK, META_CRIT, META_POWER, META_YIELD, OVERCLOCK, POWER_PER_LEVEL, STORM, SURGE_META,
  THERMAL_SHATTER, abyssPower, armorMelt, arrayShare, autonomy, burnShare, clampFinite, comboMaxStacks, comboPerStack,
  conduitShare, critChance, critMult, detonationMult, echoFraction, emberHeat, exposeBonus, faultBonus, formatMult,
  heatRate, legacyStrength, magnetBonus, memoryKeep, offlineHours, overchargeMult, pierceShare, punchSiphon, punchWeak,
  pylonChain, rallyBonus, rampMax, salvagePerRank, sapperDamage, sapperRegen, sawShred, scavenge, shieldBreaker, shockFraction,
  siphonYield, splitFraction, swarmOverdrive, sweetMult, unityPerLevel, weakpointMult, headStart,
} from './balance';

export const BRANCHES = ['kinetic', 'beam', 'swarm', 'synergy', 'darkMatter'] as const;
export type Branch = (typeof BRANCHES)[number];

export type NodeId =
  | 'k_velocity' | 'k_crit' | 'k_combo' | 'k_shock' | 'k_weak' | 'k_breaker' | 'k_over' | 'k_echo' | 'k_resonance' | 'k_pierce' | 'k_siphon'
  | 'b_unlock' | 'b_output' | 'b_surge' | 'b_magnet' | 'b_split' | 'b_ramp' | 'b_heat' | 'b_melt' | 'b_lock' | 'b_array' | 'b_overheat' | 'b_burn'
  | 's_drone' | 's_siphon' | 's_saw' | 's_pylon' | 's_sapper' | 's_carrier' | 's_scav' | 's_hangar' | 's_shred' | 's_storm' | 's_over'
  | 'y_unity' | 'y_fault' | 'y_thermal' | 'y_wound' | 'y_rally' | 'y_conduit' | 'y_ember' | 'y_salvage' | 'y_fission' | 'y_cascade'
  | 'm_power' | 'm_yield' | 'm_memory' | 'm_sight' | 'm_echo' | 'm_crit' | 'm_overclock' | 'm_idle' | 'm_legacy' | 'm_abyss';

/** Ranks owned per node. */
export type Levels = Record<NodeId, number>;

export interface SkillNode {
  id: NodeId;
  branch: Branch;
  name: string;
  /** One short line for the console. */
  description: string;
  /** Prerequisites: every one needs at least one rank. Empty for a root. */
  parentIds: readonly NodeId[];
  maxRank: number;
  /** In shards, or in Dark Matter for the `darkMatter` branch. */
  baseCost: number;
  /** Cost multiplier per rank owned. */
  costGrowth: number;
  /** Changes how a build plays instead of adding to it. */
  isKeystone: boolean;
  /**
   * Place in the branch's own layout, in grid units: y counts steps away from the roots, x runs sideways.
   * No two nodes of a branch share a place, and a child always sits further out than its parents in the same branch.
   */
  x: number;
  y: number;
  /** Human-readable effect at a rank, shown as "now > next". */
  effect: (rank: number) => string;
}

const pct = (v: number) => `${Math.round(v * 100)}%`;
const pct1 = (v: number) => `${(v * 100).toFixed(1)}%`;
const switched = (on: string) => (l: number) => (l === 0 ? 'off' : on);

type Extra = { max?: number; keystone?: true; parents?: readonly NodeId[] };

function node(
  id: NodeId, branch: Branch, name: string, description: string, [x, y]: [number, number], [baseCost, costGrowth]: [number, number],
  effect: SkillNode['effect'], { max = 1, keystone, parents = [] }: Extra,
): SkillNode {
  return { id, branch, name, description, parentIds: parents, maxRank: max, baseCost, costGrowth, isKeystone: keystone === true, x, y, effect };
}

export const SKILL_NODES: readonly SkillNode[] = [
  // ---------------------------------------------------------------- Kinetic: the breaker
  node('k_velocity', 'kinetic', 'Velocity Multiplier', 'Every punch hits harder', [0, 0], [22, 1.44],
    (l) => formatMult(POWER_PER_LEVEL ** l), { max: 400 }),
  node('k_crit', 'kinetic', 'Heavy Impact', 'Crit chance, crit damage, deeper haptics', [-1, 1], [90, 1.9],
    (l) => `${pct(critChance(l))} / x${critMult(l).toFixed(1)}`, { max: 12, parents: ['k_velocity'] }),
  node('k_combo', 'kinetic', 'Combo Momentum', 'Chained punches build a damage streak', [1, 1], [120, 2.1],
    (l) => (l === 0 ? 'off' : `+${pct(comboPerStack(l) * comboMaxStacks(l))} max`), { max: 10, parents: ['k_velocity'] }),
  node('k_weak', 'kinetic', 'Fault Striker', 'Punches on weakpoints hit even harder', [-2, 2], [300, 2.2],
    (l) => formatMult(punchWeak(l)), { max: 8, parents: ['k_crit'] }),
  node('k_shock', 'kinetic', 'Shockwave Fist', 'Weakpoint punches blast nearby plates', [-1, 2], [180, 2.6],
    (l) => (l === 0 ? 'off' : `${pct(shockFraction(l))} splash`), { max: 8, parents: ['k_crit'] }),
  node('k_over', 'kinetic', 'Overcharge Fist', 'Charge builds as you wait or punch, then one blow lands it all', [0, 2], [4500, 1],
    switched(`x${overchargeMult(1)} blow`), { keystone: true, parents: ['k_crit'] }),
  node('k_breaker', 'kinetic', 'Shield Breaker', 'Fists tear through shields', [1, 2], [240, 2.1],
    (l) => `${formatMult(shieldBreaker(l))} to shields`, { max: 8, parents: ['k_combo'] }),
  node('k_echo', 'kinetic', 'Echo Fist', 'Every punch lands a second time', [2, 2], [9000, 1],
    switched(`${pct(echoFraction(1, 0))} echo`), { keystone: true, parents: ['k_combo'] }),
  node('k_siphon', 'kinetic', 'Shatter Siphon', 'Plates broken by fists pay more', [-1, 3], [420, 2],
    (l) => `+${pct(punchSiphon(l))} shards`, { max: 10, parents: ['k_shock'] }),
  node('k_pierce', 'kinetic', 'Titan Knuckles', 'Crits punch deeper through hardened armor', [0, 3], [6000, 2.4],
    (l) => `${pct(pierceShare(l))} ignored`, { max: 6, parents: ['k_over'] }),
  node('k_resonance', 'kinetic', 'Resonant Echo', 'Echoes keep more of the blow', [2, 3], [7000, 2.3],
    (l) => `${pct(echoFraction(1, l))} echo`, { max: 8, parents: ['k_echo'] }),

  // ---------------------------------------------------------------- Beam: the primer
  node('b_unlock', 'beam', 'Dual Focus Lasers', 'Hold trigger to carve and heat the core', [0, 0], [320, 1],
    (l) => (l === 0 ? 'locked' : 'online'), { keystone: true }),
  node('b_surge', 'beam', 'Thermal Surge', 'Wider sweet spot, bigger vent burst', [-1, 1], [140, 2],
    (l) => `x${sweetMult(l).toFixed(2)} hot`, { max: 10, parents: ['b_unlock'] }),
  node('b_output', 'beam', 'Beam Output', 'More damage on every beam tick', [0, 1], [45, 1.44],
    (l) => formatMult(POWER_PER_LEVEL ** l), { max: 400, parents: ['b_unlock'] }),
  node('b_magnet', 'beam', 'Magnetic Pull', 'Bonus shards from plates near a beam', [1, 1], [110, 1.8],
    (l) => `+${pct(magnetBonus(l))} shards`, { max: 10, parents: ['b_unlock'] }),
  node('b_heat', 'beam', 'Thermal Coupling', 'Beams heat the core faster', [-1, 2], [260, 2],
    (l) => `${formatMult(heatRate(l))} heat`, { max: 6, parents: ['b_surge'] }),
  node('b_ramp', 'beam', 'Thermal Ramp', 'Damage climbs while you hold on the core', [0, 2], [300, 2.2],
    (l) => `+${pct(rampMax(l))} at full ramp`, { max: 8, parents: ['b_output'] }),
  node('b_split', 'beam', 'Prism Split', 'Beams fork to weakpoints by themselves', [1, 2], [260, 2.5],
    (l) => (l === 0 ? 'off' : `${pct(splitFraction(l))} fork`), { max: 8, parents: ['b_output'] }),
  node('b_overheat', 'beam', 'Core Overheat', 'A full core burns ever hotter; one punch hurls the burn out', [-1, 3], [6000, 1],
    switched(`${pct(burnShare(1, 0))} beam burn`), { keystone: true, parents: ['b_heat'] }),
  node('b_melt', 'beam', 'Armor Melt', 'Beams shred hardened armor', [0, 3], [2500, 2.1],
    (l) => `${pct(armorMelt(l))} melted`, { max: 8, parents: ['b_ramp'] }),
  node('b_array', 'beam', 'Prism Array', 'A third beam splits off onto nearby plates', [1, 3], [30000, 1],
    switched(`+${pct(arrayShare(1))} beam`), { keystone: true, parents: ['b_split'] }),
  node('b_lock', 'beam', 'Weakpoint Lock', 'Beams bend onto fractures and crack weakpoints faster', [2, 3], [12000, 1],
    switched(`x${LOCK.focus} focus`), { keystone: true, parents: ['b_split'] }),
  node('b_burn', 'beam', 'Meltdown', 'An overheated core burns hotter', [-1, 4], [5000, 2.3],
    (l) => `${pct(burnShare(1, l))} beam burn`, { max: 8, parents: ['b_overheat'] }),

  // ---------------------------------------------------------------- Swarm: the pressure
  node('s_drone', 'swarm', 'Mining Drones', 'Orbiting drones that never stop firing', [0, 0], [320, 1.34],
    (l) => `${l} drones`, { max: 64 }),
  node('s_siphon', 'swarm', 'Auto-Siphon', 'Faster vacuum, richer shards', [2, 0], [200, 1.75],
    (l) => `+${pct(siphonYield(l) - 1)} shards`, { max: 20 }),
  node('s_sapper', 'swarm', 'Shield-Sapper Drones', 'Swarm drains shields and slows their recovery', [-2, 1], [700, 2.1],
    (l) => `${formatMult(sapperDamage(l))}, ${pct(1 - sapperRegen(l))} less regen`, { max: 6, parents: ['s_drone'] }),
  node('s_saw', 'swarm', 'Plasma Saw Rings', 'Orbital rings grind the armor', [-1, 1], [1100, 1.75],
    (l) => (l === 0 ? 'off' : `${Math.min(4, l)} rings, power ${l}`), { max: 24, parents: ['s_drone'] }),
  node('s_carrier', 'swarm', 'Carrier Hubs', 'Every fourth drone launches a mini-drone', [0, 1], [8000, 1],
    switched(`+${pct(CARRIER.damage)} drone damage`), { keystone: true, parents: ['s_drone'] }),
  node('s_pylon', 'swarm', 'Orbit Pylons', 'Lightning leaps between plates', [1, 1], [2400, 1.85],
    (l) => (l === 0 ? 'off' : `${pylonChain(l)} plate chain`), { max: 24, parents: ['s_drone'] }),
  node('s_scav', 'swarm', 'Salvage Scavengers', 'Drones pick extra shards from every broken plate', [2, 1], [600, 2],
    (l) => `+${pct(scavenge(l))} shards`, { max: 10, parents: ['s_siphon', 's_drone'] }),
  node('s_shred', 'swarm', 'Diamond Teeth', 'Saws wear hardened armor down', [-1, 2], [5000, 2.2],
    (l) => `${pct(sawShred(l))} shredded`, { max: 6, parents: ['s_saw'] }),
  node('s_hangar', 'swarm', 'Hangar Bays', 'Carriers launch more, stronger mini-drones', [0, 2], [6000, 2.2],
    (l) => `+${pct(CARRIER.damage + HANGAR * l)} drone damage`, { max: 8, parents: ['s_carrier'] }),
  node('s_storm', 'swarm', 'Storm Coil', 'Pylons fire faster and seek out fractures', [1, 2], [40000, 1],
    switched(`every ${STORM.interval} s`), { keystone: true, parents: ['s_pylon'] }),
  node('s_over', 'swarm', 'Swarm Overdrive', 'The whole swarm hits harder', [0, 3], [12000, 2.4],
    (l) => formatMult(swarmOverdrive(l)), { max: 10, parents: ['s_hangar'] }),

  // ---------------------------------------------------------------- Synergies: two trees at once
  node('y_unity', 'synergy', 'Unified Field', 'All damage grows with the lower of Velocity and Beam Output', [-4, 0], [5000, 2.8],
    (l) => `+${pct1(unityPerLevel(l))} per rank`, { max: 5, parents: ['k_velocity', 'b_output'] }),
  node('y_fault', 'synergy', 'Fault Harmonics', 'Fractures multiply every hit further', [-3, 0], [2600, 2.3],
    (l) => `+${pct(faultBonus(l))} in fractures`, { max: 6, parents: ['k_weak', 'b_ramp'] }),
  node('y_thermal', 'synergy', 'Thermal Shatter', 'Core Heat rises faster and past 100%; detonations splash', [-2, 0], [3000, 1],
    switched(`${pct(THERMAL_SHATTER.cap)} heat, ${pct(THERMAL_SHATTER.splash)} splash`), { keystone: true, parents: ['k_crit', 'b_output'] }),
  node('y_wound', 'synergy', 'Open Wound', 'Cores your fists crack open take more, for longer', [-1, 0], [1500, 2.2],
    (l) => `+${pct(exposeBonus(l))} while exposed`, { max: 6, parents: ['k_breaker', 'b_output'] }),
  node('y_rally', 'synergy', 'Kinetic Rally', 'Punches send the swarm into a short frenzy', [0, 0], [1500, 2.2],
    (l) => `+${pct(rallyBonus(l))} swarm`, { max: 6, parents: ['k_combo', 's_drone'] }),
  node('y_conduit', 'synergy', 'Prism Conduit', 'Lasers arc through nearby drones', [2, 0], [2500, 2.3],
    (l) => `+${pct1(conduitShare(l, 1))} beam per drone`, { max: 6, parents: ['b_split', 's_drone'] }),
  node('y_ember', 'synergy', 'Ember Drones', 'Drones keep warming the core while you punch', [3, 0], [3500, 2.4],
    (l) => `+${pct1(emberHeat(l))} heat a second`, { max: 5, parents: ['b_heat', 's_drone'] }),
  node('y_salvage', 'synergy', 'Compound Salvage', 'Shards grow with every rank you own in the trees', [4, 0], [2500, 3],
    (l) => `+${pct1(salvagePerRank(l))} per rank`, { max: 5, parents: ['s_siphon'] }),
  node('y_fission', 'synergy', 'Fission Yield', 'Detonations hit harder', [-2, 1], [2500, 2.3],
    (l) => formatMult(detonationMult(l)), { max: 8, parents: ['y_thermal'] }),
  node('y_cascade', 'synergy', 'Resonance Cascade', 'Breaking a shield or weakpoint fires every weapon at once', [1, 1], [60000, 1],
    switched(`${CASCADE.seconds} s of all weapons`), { keystone: true, parents: ['y_rally', 'y_conduit'] }),

  // ---------------------------------------------------------------- Dark Matter: survives Core Shatter
  node('m_power', 'darkMatter', 'Singularity Might', 'All damage, forever', [-1, 0], [6, 1.62],
    (l) => formatMult(META_POWER ** l), { max: 400 }),
  node('m_yield', 'darkMatter', 'Dark Refinery', 'All shard income, forever', [1, 0], [5, 1.62],
    (l) => formatMult(META_YIELD ** l), { max: 400 }),
  node('m_crit', 'darkMatter', 'Kinetic Crit Surge', 'Permanent crits, and streaks that build faster', [-2, 1], [9, 2.8],
    (l) => `+${pct(META_CRIT.chance * l)} / +x${(META_CRIT.mult * l).toFixed(2)}, +${pct(META_CRIT.streak * l)} streak`, { max: 8, parents: ['m_power'] }),
  node('m_overclock', 'darkMatter', 'Thermal Overclock', 'Hotter, wider sweet spot for lasers', [-1, 1], [9, 2.8],
    (l) => `+x${(OVERCLOCK.mult * l).toFixed(2)} hot`, { max: 8, parents: ['m_power'] }),
  node('m_sight', 'darkMatter', 'Fracture Sight', 'Faster, richer weakpoints and longer Fracture Surges', [0, 1], [7, 2.6],
    (l) => `x${weakpointMult(l).toFixed(1)} crit, +${pct(SURGE_META.yield * l)} surge`, { max: 8, parents: ['m_power'] }),
  node('m_memory', 'darkMatter', 'Core Memory', 'Keep keystones, synergies and part of all other ranks', [1, 1], [8, 3],
    (l) => (l === 0 ? 'off' : `${pct(memoryKeep(l))} of other ranks`), { max: 8, parents: ['m_yield'] }),
  node('m_echo', 'darkMatter', 'Vanguard Echo', 'Begin every core with drones and weapon ranks', [2, 1], [12, 1.8],
    (l) => `${l} drones, +${headStart(l)} Velocity and Beam`, { max: 8, parents: ['m_yield'] }),
  node('m_abyss', 'darkMatter', 'Abyssal Drive', 'All damage grows with every tier you have broken', [0, 2], [60, 2.6],
    (l) => `+${pct(abyssPower(l, 2) - 1)} per tier`, { max: 10, keystone: true, parents: ['m_sight'] }),
  node('m_legacy', 'darkMatter', 'Stellar Legacy', 'Every milestone bonus counts for more', [1, 2], [40, 3],
    (l) => formatMult(legacyStrength(l)), { max: 6, parents: ['m_memory'] }),
  node('m_idle', 'darkMatter', 'Idle Siphon', 'Swarm surges when you rest, mines while away', [2, 2], [10, 2.6],
    (l) => (l === 0 ? 'off' : `x${autonomy(l).toFixed(1)} resting / ${offlineHours(l)}h away`), { max: 8, parents: ['m_echo'] }),
];

export const NODE_BY_ID = Object.fromEntries(SKILL_NODES.map((n) => [n.id, n])) as Record<NodeId, SkillNode>;
export const NODE_IDS = SKILL_NODES.map((n) => n.id);
export const BRANCH_NODES = Object.fromEntries(
  BRANCHES.map((b) => [b, SKILL_NODES.filter((n) => n.branch === b)]),
) as Record<Branch, SkillNode[]>;

export function emptyLevels(): Levels {
  return Object.fromEntries(NODE_IDS.map((id) => [id, 0])) as Levels;
}

/** Cost of the next rank, or Infinity when maxed. */
export function nodeCost(id: NodeId, rank: number): number {
  const n = NODE_BY_ID[id];
  if (rank >= n.maxRank) return Infinity;
  return Math.ceil(clampFinite(n.baseCost * n.costGrowth ** rank));
}

/**
 * Whether the next rank may be bought. A node already owned never locks again: Core Memory and old saves can keep
 * a node whose parent was lost.
 */
export function unlocked(levels: Levels, id: NodeId): boolean {
  return levels[id] > 0 || NODE_BY_ID[id].parentIds.every((p) => levels[p] > 0);
}

/**
 * - `hidden`: more than one step past anything owned.
 * - `revealed`: a root, or at least one parent is owned. With several parents it shows as a silhouette until all are.
 * - `purchased`: owned, with ranks left. `maxed`: nothing left to buy.
 */
export type NodeVisibility = 'hidden' | 'revealed' | 'purchased' | 'maxed';

export function visibility(levels: Levels, id: NodeId): NodeVisibility {
  const n = NODE_BY_ID[id], rank = levels[id];
  if (rank >= n.maxRank) return 'maxed';
  if (rank > 0) return 'purchased';
  return n.parentIds.length === 0 || n.parentIds.some((p) => levels[p] > 0) ? 'revealed' : 'hidden';
}

/** Parents still missing, for "Needs ..." labels. */
export function missingParents(levels: Levels, id: NodeId): SkillNode[] {
  return unlocked(levels, id) ? [] : NODE_BY_ID[id].parentIds.filter((p) => levels[p] === 0).map((p) => NODE_BY_ID[p]);
}

/**
 * Dark Matter nodes of save versions 1 and 2 that were folded into others: Fault Cadence and Surge Resonance into
 * Fracture Sight, Warp Start into Vanguard Echo. Their price, so an old save gets back exactly what it paid.
 */
const RETIRED = {
  m_respawn: { baseCost: 8, costGrowth: 2.8, maxRank: 8 },
  m_warp: { baseCost: 12, costGrowth: 3.4, maxRank: 4 },
  m_surge: { baseCost: 30, costGrowth: 2.8, maxRank: 8 },
} as const;

export function retiredRefund(oldLevels: Record<string, unknown>): number {
  let dark = 0;
  for (const [id, { baseCost, costGrowth, maxRank }] of Object.entries(RETIRED)) {
    const v = oldLevels[id];
    const rank = typeof v === 'number' && v > 0 ? Math.min(maxRank, Math.floor(v)) : 0;
    for (let l = 0; l < rank; l++) dark += Math.ceil(baseCost * costGrowth ** l);
  }
  return dark;
}
