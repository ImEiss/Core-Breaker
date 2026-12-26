import { UPGRADES, upgradeCost, type UpgradeId } from '../src/config/balance';
import { GameSim } from '../src/game/sim';
import { GameState, type SaveData } from '../src/game/state';
import type { Vec3 } from '../src/game/vec';

/** Deterministic RNG so timings are reproducible. */
export function mulberry(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Player {
  /** Which weapon they use once lasers are unlocked. */
  style: 'brawler' | 'carver' | 'hybrid';
  punchesPerSecond: number;
  /** Mean swing speed, m/s. */
  speed: number;
  /** Seconds to notice and strike a weakpoint. */
  reaction: number;
  /** Chance to vent in the sweet spot rather than overheat. */
  ventSkill: number;
  /** Seconds between looks at the console. */
  shopInterval: number;
}

export const REFERENCE: Player = {
  style: 'hybrid', punchesPerSecond: 1.6, speed: 2.3, reaction: 1.6, ventSkill: 0.7, shopInterval: 4,
};

export interface RunLog {
  laser: number;
  drone: number;
  shatters: number[];
  sim: GameSim;
  bought: number;
}

export function checkFinite(sim: GameSim) {
  const s = sim.state;
  const nums = [
    s.data.shards, s.data.dark, s.pending, sim.heat, sim.combo, sim.core.layerFraction, sim.core.reactorHp,
    ...Object.values(s.derived).map(Number),
  ];
  for (const n of nums) if (!Number.isFinite(n) || n < 0) throw new Error(`bad number ${n} in ${JSON.stringify(nums)}`);
}

export function play(
  p: Player, opts: { shatters: number; maxSeconds: number; seed?: number; save?: SaveData },
): RunLog {
  const rng = mulberry(opts.seed ?? 1);
  const state = new GameState(opts.save);
  const sim = new GameSim(state, rng);
  const log: RunLog = { laser: NaN, drone: NaN, shatters: [], sim, bought: 0 };
  let t = 0;
  sim.on('shatter', () => log.shatters.push(t));
  state.on('purchase', ({ id }) => {
    log.bought++;
    if (id === 'b_unlock') log.laser = t;
    if (id === 's_drone' && Number.isNaN(log.drone)) log.drone = t;
  });
  const dt = 1 / 36;
  let punchIn = 0, shopIn = p.shopInterval, hand: 0 | 1 = 0, release = 0.95, rest = 0;
  const front: Vec3 = { x: 0, y: 0, z: 1 };
  while (t < opts.maxSeconds && log.shatters.length < opts.shatters) {
    t += dt;
    const beaming = state.derived.lasers && (p.style === 'carver' || (p.style === 'hybrid' && Math.floor(t / 20) % 2 === 0));
    const weak = sim.weakpoints.find((w) => w.age > p.reaction);
    if (beaming) {
      rest -= dt;
      if (sim.heat >= release || sim.overheated > 0) {
        rest = 0.4;
        // Skilled release lands inside the window; otherwise the beam runs into overheat.
        release = rng() < p.ventSkill ? 0.72 + rng() * 0.12 : 2;
      }
      const on = rest <= 0;
      sim.setBeam(0, on, weak?.dir ?? front);
      sim.setBeam(1, on, front);
    } else {
      sim.setBeam(0, false, null);
      sim.setBeam(1, false, null);
      if ((punchIn -= dt) <= 0) {
        punchIn = (1 / p.punchesPerSecond) * (0.8 + 0.4 * rng());
        const dir = weak?.dir ?? { x: rng() - 0.5, y: rng() - 0.5, z: 1 };
        sim.punch(dir, p.speed * (0.75 + 0.5 * rng()), hand);
        hand = hand ? 0 : 1;
      }
    }
    sim.update(dt);
    if ((shopIn -= dt) <= 0) {
      shopIn = p.shopInterval;
      while (shop(sim, p));
      checkFinite(sim);
    }
  }
  return log;
}

/** A sensible but not optimal shopper: a couple of punch levels, save for lasers, then cheapest first. */
function shop(sim: GameSim, p: Player): boolean {
  const s = sim.state;
  for (const id of ['m_power', 'm_yield', 'm_memory', 'm_sight', 'm_echo'] as UpgradeId[]) {
    if (s.buyStatus(id) === 'ok' && id !== cheapestMetaSkip(s)) return s.buy(id) === 'ok';
  }
  if (!s.derived.lasers) {
    if (s.data.levels.k_velocity < 2) return s.buy('k_velocity') === 'ok';
    return s.buy('b_unlock') === 'ok';
  }
  // Save for the first drone once the basics are in.
  if (s.data.levels.s_drone === 0 && s.data.levels.k_velocity + s.data.levels.b_output >= 5) return s.buy('s_drone') === 'ok';
  let best: UpgradeId | null = null;
  let bestCost = Infinity;
  for (const u of UPGRADES) {
    if (u.branch === 'meta') continue;
    if (u.branch === 'kinetic' && p.style === 'carver') continue;
    if (u.branch === 'beam' && p.style === 'brawler') continue;
    const status = s.buyStatus(u.id);
    if (status !== 'ok' && status !== 'poor') continue;
    const cost = upgradeCost(u.id, s.data.levels[u.id]);
    if (cost < bestCost) {
      bestCost = cost;
      best = u.id;
    }
  }
  return best !== null && s.buy(best) === 'ok';
}

/** Keep Dark Matter flowing into power and yield before luxuries. */
function cheapestMetaSkip(s: GameState): UpgradeId | null {
  const l = s.data.levels;
  return l.m_power > l.m_yield + 1 ? 'm_power' : null;
}
