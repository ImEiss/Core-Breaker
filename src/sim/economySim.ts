/**
 * Headless playthroughs of the real GameSim. Nothing in the game imports this: it exists for
 * `npm run sim` and tests/economySim.test.ts. No Three.js, no DOM, and the same seed gives the same run.
 */
import { UPGRADES, upgradeCost, type Branch, type UpgradeId } from '../config/balance';
import { SHATTER } from '../game/prestige';
import { GameSim } from '../game/sim';
import { GameState, newSave, type PlayMode, type SaveData } from '../game/state';
import type { Vec3 } from '../game/vec';

/** Deterministic RNG so timings are reproducible. */
export function mulberry(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Archetype {
  name: string;
  mode: PlayMode;
  /** Share of the time on the lasers once they are unlocked; the rest is punching. */
  beamShare: number;
  /** Trees they invest in, besides Auto-Siphon. */
  branches: readonly Branch[];
  /** Dark Matter upgrades that do nothing for this style. */
  skip: readonly UpgradeId[];
  punchesPerSecond: number;
  /** Mean swing speed, m/s. */
  speed: number;
  /** Seconds to notice and strike a weakpoint. */
  reaction: number;
  /** Chance to vent in the sweet spot rather than overheat. */
  ventSkill: number;
}

export const ARCHETYPES = {
  laser: {
    name: 'Seated laser + swarm', mode: 'seated', beamShare: 1, branches: ['beam', 'swarm'], skip: ['m_crit', 'm_idle'],
    punchesPerSecond: 1.2, speed: 2, reaction: 1.6, ventSkill: 0.7,
  },
  brawler: {
    name: 'Kinetic brawler', mode: 'standing', beamShare: 0, branches: ['kinetic'], skip: ['m_overclock', 'm_idle', 'm_echo'],
    punchesPerSecond: 2, speed: 2.5, reaction: 1.6, ventSkill: 0,
  },
  hybrid: {
    name: 'Balanced hybrid', mode: 'seated', beamShare: 0.5, branches: ['kinetic', 'beam', 'swarm'], skip: ['m_idle'],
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
}

export interface RunOptions {
  /** Stop after this many cores. */
  cores: number;
  seed?: number;
  save?: SaveData;
  /** Upgrades this player refuses to buy, for measuring what one is worth. */
  ban?: readonly UpgradeId[];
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
/** Length of one beam-then-punch cycle for mixed players. */
const SWAP_CYCLE = 40;

/** The cheapest next upgrade a player cares about, affordable or not. */
function cheapest(state: GameState, ids: readonly UpgradeId[]): UpgradeId | null {
  let best: UpgradeId | null = null, bestCost = Infinity;
  for (const id of ids) {
    const status = state.buyStatus(id);
    if (status === 'maxed' || status === 'locked') continue;
    // Power and yield never run out and always help, so players favor them.
    const cost = upgradeCost(id, state.data.levels[id]) * (id === 'm_power' || id === 'm_yield' ? 0.5 : 1);
    if (cost < bestCost) [best, bestCost] = [id, cost];
  }
  return best;
}

function makeShopper(a: Archetype, state: GameState, ban: readonly UpgradeId[]) {
  const allowed = (id: UpgradeId) => !ban.includes(id);
  const meta = UPGRADES.filter((u) => u.branch === 'meta' && !a.skip.includes(u.id)).map((u) => u.id).filter(allowed);
  const trees = UPGRADES.filter((u) => a.branches.includes(u.branch) || u.id === 's_siphon').map((u) => u.id).filter(allowed);
  const nextTree = () => {
    if (a.beamShare > 0 && !state.derived.lasers) return state.data.levels.k_velocity < 2 ? 'k_velocity' : 'b_unlock';
    return cheapest(state, trees);
  };
  const buyAll = (next: () => UpgradeId | null) => {
    for (let id = next(); id && state.buy(id) === 'ok'; id = next());
  };
  return () => {
    buyAll(() => cheapest(state, meta));
    buyAll(nextTree);
  };
}

export function simulate(a: Archetype, opts: RunOptions): Run {
  const rng = mulberry(opts.seed ?? 1);
  // Copied, because the simulation writes to the save it is given.
  const state = new GameState(opts.save ? structuredClone(opts.save) : newSave());
  state.data.settings.mode = a.mode;
  const sim = new GameSim(state, rng);
  const cores: CoreResult[] = [], saves: SaveData[] = [];
  let t = 0, coreStart = 0, lastBuy = 0, longestWait = 0;
  sim.on('shatter', ({ tier, dark }) => {
    cores.push({ tier, prestige: state.data.stats.shatters - 1, seconds: t - coreStart, dark, longestWait: Math.max(longestWait, t - lastBuy) });
    saves.push(structuredClone(state.data));
    // The shatter animation belongs to neither core.
    coreStart = lastBuy = t + SHATTER.total;
    longestWait = 0;
  });
  state.on('purchase', () => {
    longestWait = Math.max(longestWait, t - lastBuy);
    lastBuy = Math.max(lastBuy, t);
  });
  const shop = makeShopper(a, state, opts.ban ?? []);

  const ahead: Vec3 = { x: 0, y: 0, z: 1 };
  const overBelt: Vec3 = { x: 0, y: 0.35, z: 0.94 };
  const maxSeconds = opts.maxSeconds ?? opts.cores * 2 * 3600;
  let hand: 0 | 1 = 0, punchIn = 0, shopIn = SHOP_EVERY, ventAt = 0.75, rest = 0;
  // Spend what the save brought along before the first swing, as a player would.
  shop();
  while (t < maxSeconds && cores.length < opts.cores) {
    t += DT;
    const lasing = state.derived.lasers && (t % SWAP_CYCLE) / SWAP_CYCLE < a.beamShare;
    const weak = sim.weakpoints.find((w) => w.age > a.reaction)?.dir;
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
        sim.punch(weak ?? { x: rng() - 0.5, y: rng() - 0.5, z: 1 }, a.speed * (0.75 + 0.5 * rng()), hand);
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
