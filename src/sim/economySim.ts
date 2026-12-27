/**
 * Headless playthroughs of the real GameSim. Nothing in the game imports this: it exists for
 * `npm run sim` and tests/economySim.test.ts. No Three.js, no DOM, and the same seed gives the same run.
 */
import { tierDef } from '../config/balance';
import { NODE_BY_ID, SKILL_NODES, nodeCost, type Branch, type NodeId, type SkillNode } from '../config/skillTree';
import { SHATTER } from '../game/prestige';
import { GameSim } from '../game/sim';
import { GameState, bonusOf, newSave, type PlayMode, type SaveData } from '../game/state';
import type { Vec3 } from '../game/vec';
import { FLURRY, bestBuy, type Habits } from './valuation';

/** Deterministic RNG so timings are reproducible. */
export function mulberry(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Archetype extends Habits {
  name: string;
  mode: PlayMode;
  /** Trees they invest in, besides Auto-Siphon and Dark Matter. */
  branches: readonly Branch[];
  /** Seconds to notice and strike a weakpoint. */
  reaction: number;
  /** Chance to vent in the sweet spot rather than overheat. */
  ventSkill: number;
  /** A laser player who throws a single punch into a full core, this many seconds apart at least. */
  oddPunch?: number | undefined;
}

/**
 * Pure styles never touch the other weapon once they have their own. The hybrid plays the loop the game is built
 * around: carve until the core is hot, detonate it with a short flurry, carve again. Fists also answer shields and weakpoints.
 */
export const ARCHETYPES = {
  laser: {
    name: 'Seated laser + swarm', mode: 'seated', weapon: 'laser', branches: ['beam', 'swarm', 'synergy'],
    punchesPerSecond: 1.2, speed: 2, reaction: 1.6, ventSkill: 0.7,
  },
  brawler: {
    name: 'Kinetic brawler', mode: 'standing', weapon: 'fists', branches: ['kinetic', 'synergy'],
    punchesPerSecond: 2, speed: 2.5, reaction: 1.6, ventSkill: 0,
  },
  hybrid: {
    name: 'Balanced hybrid', mode: 'seated', weapon: 'both', branches: ['kinetic', 'beam', 'swarm', 'synergy'],
    punchesPerSecond: 1.6, speed: 2.3, reaction: 1.6, ventSkill: 0.7,
  },
} as const satisfies Record<string, Archetype>;

export type ArchetypeId = keyof typeof ARCHETYPES;
export const ARCHETYPE_IDS = Object.keys(ARCHETYPES) as ArchetypeId[];

export interface CoreResult {
  tier: number;
  /** Core Shatters completed before this core. */
  prestige: number;
  seconds: number;
  /** Dark Matter paid by its shatter. */
  dark: number;
  /** Longest wait between two purchases on this core. */
  longestWait: number;
  /** Ranks bought on this core, and punches thrown at it. */
  bought: number;
  punches: number;
  /** Punches that detonated at least 25% Core Heat. */
  detonations: number;
  /** Keystones and synergies owned when it shattered. */
  owned: NodeId[];
  /** Seconds into the core at which each armor layer fell. */
  layers: number[];
}

export interface RunOptions {
  /** Stop after this many cores. */
  cores: number;
  seed?: number;
  save?: SaveData;
  /** Nodes this player refuses to buy, for measuring what one is worth. */
  ban?: readonly NodeId[];
  /** Buys whatever is cheapest instead of what is best: a player who never plans. */
  careless?: boolean;
  maxSeconds?: number;
}

export interface Run {
  cores: CoreResult[];
  /** The save right after each shatter, with that Dark Matter not yet spent. */
  saves: SaveData[];
  sim: GameSim;
}

const DT = 1 / 30;
/** Seconds between looks at the console. */
const SHOP_EVERY = 4;
/** Seconds a mixed player needs to switch from carving to punching. */
const SWITCH = 0.25;

/** The cheapest next rank among these, affordable or not. */
function cheapest(state: GameState, ids: readonly NodeId[]): NodeId | null {
  let best: NodeId | null = null, bestCost = Infinity;
  for (const id of ids) {
    const status = state.buyStatus(id);
    if (status === 'maxed' || status === 'locked') continue;
    // Power and yield never run out and always help, so everyone favors them.
    const cost = nodeCost(id, state.data.levels[id]) * (id === 'm_power' || id === 'm_yield' ? 0.5 : 1);
    if (cost < bestCost) [best, bestCost] = [id, cost];
  }
  return best;
}

function makeShopper(a: Archetype, state: GameState, ban: readonly NodeId[], careless: boolean) {
  const pick = (wanted: (n: SkillNode) => boolean) => SKILL_NODES.filter((n) => wanted(n) && !ban.includes(n.id)).map((n) => n.id);
  const branches: readonly Branch[] = a.branches;
  const darkIds = pick((n) => n.branch === 'darkMatter');
  const treeIds = pick((n) => branches.includes(n.branch) || n.id === 's_siphon'), treeSet = new Set(treeIds);
  const nextTree = () => {
    if (a.weapon !== 'fists' && !state.derived.lasers) return state.data.levels.k_velocity < 2 ? 'k_velocity' : 'b_unlock';
    if (careless) return cheapest(state, treeIds);
    return bestBuy(state.data.levels, bonusOf(state.data), tierDef(state.data.tier), a, treeSet);
  };
  const buyAll = (choose: () => NodeId | null) => {
    for (let id = choose(); id && state.buy(id) === 'ok'; id = choose());
  };
  // What a player saves up for changes only with their ranks, so the search runs once per purchase.
  let wish: NodeId | null = null, seen = '';
  return () => {
    // Dark Matter pays off over many cores, which an estimate for this one cannot see. Cheapest first does better.
    buyAll(() => cheapest(state, darkIds));
    const key = `${state.data.tier}|${state.data.stats.shatters}|${state.data.milestones.length}`;
    if (key !== seen) [wish, seen] = [null, key];
    for (;;) {
      wish ??= nextTree();
      if (!wish || state.buy(wish) !== 'ok') return;
      wish = null;
    }
  };
}

export function simulate(a: Readonly<Archetype>, opts: RunOptions): Run {
  const rng = mulberry(opts.seed ?? 1);
  // Copied, because the simulation writes to the save it is given.
  const state = new GameState(opts.save ? structuredClone(opts.save) : newSave());
  state.data.settings.mode = a.mode;
  const sim = new GameSim(state, rng);
  const cores: CoreResult[] = [], saves: SaveData[] = [];
  let t = 0, coreStart = 0, lastBuy = 0, longestWait = 0, bought = 0, punches = 0, detonations = 0;
  let owned: NodeId[] = [];
  sim.on('shatter', ({ tier, dark }) => {
    cores.push({
      tier, prestige: state.data.stats.shatters - 1, seconds: t - coreStart, dark,
      longestWait: Math.max(longestWait, t - lastBuy), bought, punches, detonations, owned, layers,
    });
    saves.push(structuredClone(state.data));
    // The shatter animation belongs to neither core.
    coreStart = lastBuy = t + SHATTER.total;
    longestWait = bought = punches = detonations = 0;
    layers = [];
  });
  let layers: number[] = [];
  sim.on('layerBreak', () => layers.push(t - coreStart));
  sim.on('detonate', () => detonations++);
  state.on('purchase', ({ id }) => {
    if (NODE_BY_ID[id].branch !== 'darkMatter') bought++;
    owned = SKILL_NODES.filter((n) => (n.isKeystone || n.branch === 'synergy') && state.data.levels[n.id] > 0).map((n) => n.id);
    longestWait = Math.max(longestWait, t - lastBuy);
    lastBuy = Math.max(lastBuy, t);
  });
  const shop = makeShopper(a, state, opts.ban ?? [], opts.careless ?? false);

  const ahead: Vec3 = { x: 0, y: 0, z: 1 };
  const overBelt: Vec3 = { x: 0, y: 0.35, z: 0.94 };
  const maxSeconds = opts.maxSeconds ?? opts.cores * 2 * 3600;
  let hand: 0 | 1 = 0, punchIn = 0, shopIn = SHOP_EVERY, ventAt = 0.75, rest = 0;
  /** Punches left in the hybrid's flurry; 0 while carving. */
  let flurry = 0;
  let oddIn = a.oddPunch ?? Infinity;
  // Spend what the save brought along before the first swing, as a player would.
  shop();
  while (t < maxSeconds && cores.length < opts.cores) {
    t += DT;
    const weak = sim.weakpoints.find((w) => w.age > a.reaction)?.dir;
    if (a.weapon === 'both' && state.derived.lasers && flurry === 0) {
      // Carve to full heat, then detonate. A shield or an open weakpoint is worth fists too, once there is some heat to spend.
      const target = weak || sim.core.shield > 0;
      if (sim.coreFull || (target && sim.coreHeat >= 0.6 * state.derived.heatCap)) {
        flurry = FLURRY;
        punchIn = SWITCH;
      }
    }
    if ((oddIn -= DT) <= 0 && sim.coreFull && flurry === 0) {
      oddIn = a.oddPunch ?? Infinity;
      flurry = 1;
      punchIn = SWITCH;
    }
    const lasing = state.derived.lasers && a.weapon !== 'fists' && flurry === 0;
    if (lasing) {
      rest -= DT;
      if (sim.heat >= ventAt || sim.overheated > 0) {
        rest = 0.4;
        ventAt = rng() < a.ventSkill ? 0.72 + rng() * 0.12 : 2;
      }
      // Anyone can see the belt and aim over it.
      const aim = sim.beltCovers(ahead) ? overBelt : ahead;
      sim.setBeam(0, rest <= 0, weak ?? aim);
      sim.setBeam(1, rest <= 0, aim);
    } else {
      sim.setBeam(0, false, null);
      sim.setBeam(1, false, null);
      if ((punchIn -= DT) <= 0) {
        punchIn = (0.8 + 0.4 * rng()) / a.punchesPerSecond;
        punches++;
        if (flurry > 0) flurry--;
        const loose = { x: rng() - 0.5, y: rng() - 0.5, z: 1 };
        sim.punch(weak ?? sim.faults.find((f) => f.age > a.reaction && f.dir.z > 0)?.dir ?? loose, a.speed * (0.75 + 0.5 * rng()), hand);
        hand = hand ? 0 : 1;
      }
    }
    sim.update(DT);
    if ((shopIn -= DT) <= 0) {
      shopIn = SHOP_EVERY;
      shop();
    }
  }
  return { cores, saves, sim };
}
