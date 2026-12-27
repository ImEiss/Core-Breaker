import { describe, expect, it } from 'vitest';
import { HUGE, IDLE, WEAKPOINT, computeStats, formatNumber, offlineHours, speedFactor, tierDef } from '../src/config/balance';
import { SKILL_NODES, NODE_IDS, emptyLevels, nodeCost, type Branch, type NodeId } from '../src/config/skillTree';
import { MILESTONES, milestoneBonus, milestoneEffect, type MilestoneId } from '../src/config/milestones';
import { AUTHORED_TIERS } from '../src/config/tiers';
import { CoreModel } from '../src/game/coreModel';
import { SHATTER } from '../src/game/prestige';
import { GameSim } from '../src/game/sim';
import { GameState, SAVE_KEY, SAVE_VERSION, decodeSave, encodeSave, loadFrom, newSave, sanitizeSave, saveTo, type PlayMode } from '../src/game/state';
import { REFERENCE, checkFinite, mulberry, play, type Player } from './bot';

const MIN = 60;

function memoryStore() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

describe('pacing: first session', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    it(`reference player hits every milestone on time (seed ${seed})`, () => {
      const log = play(REFERENCE, { shatters: 1, maxSeconds: 30 * MIN, seed });
      expect(log.laser).toBeGreaterThanOrEqual(58);
      expect(log.laser).toBeLessThanOrEqual(90);
      expect(log.drone).toBeGreaterThanOrEqual(2 * MIN);
      expect(log.drone).toBeLessThanOrEqual(3 * MIN);
      expect(log.shatters[0]).toBeGreaterThanOrEqual(6 * MIN);
      expect(log.shatters[0]).toBeLessThanOrEqual(10 * MIN);
    });
  }

  it('melee and lasers finish the first core within a factor of 1.5 of each other', () => {
    const brawler = play({ ...REFERENCE, style: 'brawler' }, { shatters: 1, maxSeconds: 30 * MIN }).shatters[0]!;
    const carver = play({ ...REFERENCE, style: 'carver' }, { shatters: 1, maxSeconds: 30 * MIN }).shatters[0]!;
    expect(Math.max(brawler, carver) / Math.min(brawler, carver)).toBeLessThan(1.5);
  });
});

describe('long run: no soft-locks, NaN or Infinity', () => {
  const players: Record<string, Player> = {
    hybrid: REFERENCE,
    brawler: { ...REFERENCE, style: 'brawler' },
    carver: { ...REFERENCE, style: 'carver' },
    'laser user who always overheats': { ...REFERENCE, style: 'carver', ventSkill: 0 },
    'very gentle player': { ...REFERENCE, punchesPerSecond: 0.9, speed: 1.6, reaction: 3 },
  };
  for (const [name, p] of Object.entries(players)) {
    it(`${name} clears 15 tiers, none longer than 35 minutes`, () => {
      const log = play(p, { shatters: 15, maxSeconds: 15 * 35 * MIN });
      expect(log.shatters).toHaveLength(15);
      log.shatters.forEach((t, i) => expect(t - (log.shatters[i - 1] ?? 0)).toBeLessThan(35 * MIN));
    });
  }

  // Growth that is slightly too steep only shows this deep: it once reached hours per core by tier 25.
  it('deep tiers stay bounded: 25 cores, none longer than 40 minutes', () => {
    const { shatters } = play(REFERENCE, { shatters: 25, maxSeconds: 25 * 40 * MIN });
    expect(shatters).toHaveLength(25);
    shatters.forEach((t, i) => expect(t - (shatters[i - 1] ?? 0), `tier ${i + 1}`).toBeLessThan(40 * MIN));
  }, 20000);

  it('a player who never buys anything still breaks through', () => {
    const sim = new GameSim(new GameState(), mulberry(9));
    let shattered = 0;
    sim.on('shatter', () => shattered++);
    for (let i = 0; i < 40000 && !shattered; i++) {
      sim.punch({ x: 0, y: 0, z: 1 }, 2, (i % 2) as 0 | 1);
      sim.update(0.1);
    }
    expect(shattered).toBe(1);
  });

  it('keeps every number finite at absurd tiers and levels', () => {
    for (const tier of [1, 2, 5, 50, 500, 5000, 99999]) {
      const d = tierDef(tier);
      for (const n of [...d.layerHp, ...d.layerYield, d.reactorHp, d.reactorYield, d.darkMatter]) {
        expect(Number.isFinite(n) && n > 0 && n <= HUGE).toBe(true);
      }
    }
    const maxed = emptyLevels();
    for (const u of SKILL_NODES) maxed[u.id] = u.maxRank;
    for (const v of Object.values(computeStats(maxed))) expect(Number.isFinite(Number(v))).toBe(true);
    const save = newSave();
    save.levels = maxed;
    save.tier = 5000;
    save.shards = save.dark = HUGE;
    const sim = new GameSim(new GameState(save), mulberry(1));
    for (let i = 0; i < 3000; i++) {
      sim.punch({ x: 0, y: 0, z: 1 }, 5, (i % 2) as 0 | 1);
      sim.setBeam(0, true, { x: 0, y: 0, z: 1 });
      sim.update(0.05);
      checkFinite(sim);
    }
  });

  it('survives hostile input', () => {
    const sim = new GameSim(new GameState(), mulberry(1));
    sim.update(NaN);
    sim.update(-1);
    sim.update(1e9);
    sim.punch({ x: 0, y: 0, z: 0 }, NaN, 0);
    sim.punch({ x: 0, y: 0, z: 0 }, Infinity, 0);
    checkFinite(sim);
  });
});

describe('costs and formatting', () => {
  it('costs rise strictly and end at the cap', () => {
    for (const u of SKILL_NODES) {
      for (let l = 1; l < Math.min(u.maxRank, 60); l++) expect(nodeCost(u.id, l)).toBeGreaterThan(nodeCost(u.id, l - 1));
      expect(nodeCost(u.id, u.maxRank)).toBe(Infinity);
      expect(u.effect(0)).not.toMatch(/NaN|undefined/);
      expect(u.effect(u.maxRank)).not.toMatch(/NaN|undefined/);
    }
  });
  it('faster punches do more, up to the safety cap', () => {
    expect(speedFactor(2)).toBeCloseTo(1);
    expect(speedFactor(4)).toBeGreaterThan(speedFactor(2) * 2);
    expect(speedFactor(12)).toBe(speedFactor(5));
  });
  it('formats short numbers', () => {
    expect([0, 999, 1234, 56789, 2.5e6, 1e18].map(formatNumber)).toEqual(['0', '999', '1.23K', '56.8K', '2.50M', '1.0e18']);
  });
});

describe('combat rules', () => {
  const front = { x: 0, y: 0, z: 1 };

  it('ignores slow touches and same-hand spam', () => {
    const sim = new GameSim(new GameState(), () => 0.99);
    expect(sim.punch(front, 0.3, 0)).toBe(false);
    expect(sim.punch(front, 2, 0)).toBe(true);
    expect(sim.punch(front, 2, 0)).toBe(false);
    expect(sim.punch(front, 2, 1)).toBe(true);
  });

  it('beams do nothing until unlocked', () => {
    const sim = new GameSim(new GameState(), () => 0.99);
    sim.setBeam(0, true, front);
    for (let i = 0; i < 60; i++) sim.update(1 / 60);
    expect(sim.core.layerFraction).toBe(1);
    expect(sim.heat).toBe(0);
  });

  it('vents a burst on release in the sweet spot, and locks out on overheat', () => {
    const save = newSave();
    save.levels.b_unlock = 1;
    const sim = new GameSim(new GameState(save), () => 0.99);
    let bursts = 0, overheats = 0;
    sim.on('burst', () => bursts++);
    sim.on('overheat', () => overheats++);
    const hold = (seconds: number) => {
      for (let t = 0; t < seconds; t += 1 / 72) {
        sim.setBeam(0, true, front);
        sim.update(1 / 72);
      }
      sim.setBeam(0, false, null);
      sim.update(1 / 72);
    };
    hold(1);
    expect(bursts).toBe(0);
    for (let i = 0; i < 200; i++) sim.update(1 / 72);
    hold(2.8);
    expect(bursts).toBe(1);
    expect(sim.heat).toBe(0);
    hold(4.2);
    expect(overheats).toBe(1);
    expect(sim.overheated).toBeGreaterThan(0);
  });

  it('shields absorb, break, and never outheal a stopped attack forever', () => {
    const core = new CoreModel(2);
    expect(core.shield).toBeGreaterThan(0);
    const r = core.damage(front, core.shieldMax * 10, 'punch');
    expect(r.shieldBroke).toBe(true);
    core.update(100);
    expect(core.shield).toBe(0);
  });

  it('seated weakpoints always spawn within reach', () => {
    const sim = new GameSim(new GameState(), mulberry(3));
    let n = 0;
    sim.on('weakSpawn', (w) => {
      n++;
      expect(w.dir.z).toBeGreaterThan(0.5);
    });
    for (let i = 0; i < 20000; i++) sim.update(1 / 30);
    expect(n).toBeGreaterThan(50);
  });
});

describe('core shatter', () => {
  function shatterNow(prepare: (s: ReturnType<typeof newSave>) => void) {
    const save = newSave();
    prepare(save);
    const sim = new GameSim(new GameState(save), mulberry(1));
    sim.state.derived.punchDamage = 1e12;
    let ready = 0;
    sim.on('coreReady', () => ready++);
    for (let i = 0; i < 400 && !sim.shattering; i++) {
      sim.punch({ x: 0, y: 0, z: 1 }, 5, (i % 2) as 0 | 1);
      sim.update(0.1);
    }
    return { sim, ready: () => ready };
  }

  it('awards Dark Matter, resets the trees, keeps lasers and meta upgrades', () => {
    const { sim, ready } = shatterNow((s) => {
      s.levels.b_unlock = 1;
      s.levels.k_velocity = 10;
      s.levels.m_power = 2;
      s.levels.m_echo = 3;
    });
    const d = sim.state.data;
    expect(d).toMatchObject({ tier: 2, shards: 0, dark: 12 });
    expect(d.levels).toMatchObject({ b_unlock: 1, k_velocity: 6, m_power: 2, m_echo: 3, s_drone: 3 });
    // Quitting mid-animation resumes on the new core with the reward banked.
    const resumed = decodeSave(encodeSave(sim.save()))!;
    expect(resumed).toMatchObject({ tier: 2, dark: 12, core: null });
    for (let t = 0; t < SHATTER.total + 0.2; t += 0.1) sim.update(0.1);
    expect(ready()).toBe(1);
    expect(sim.shattering).toBe(false);
    expect(sim.core.layerFraction).toBe(1);
  });
});

describe('save and load', () => {
  it('round-trips a mid-game save including core damage and in-flight shards', () => {
    const { sim } = play(REFERENCE, { shatters: 1, maxSeconds: 200 });
    const store = memoryStore();
    const before = sim.save();
    expect(saveTo(store, before)).toBe(true);
    const loaded = loadFrom(store)!;
    expect(loaded).toEqual(before);
    expect(loaded.shards).toBeCloseTo(sim.state.data.shards + sim.state.pending);
    const again = new GameSim(new GameState(loaded));
    expect(again.core.layer).toBe(sim.core.layer);
    expect(again.core.alive).toBe(sim.core.alive);
    expect(again.core.layerFraction).toBeCloseTo(sim.core.layerFraction, 2);
  });

  it('export text imports back, garbage is refused', () => {
    const s = newSave();
    s.shards = 1234;
    expect(decodeSave(encodeSave(s))).toEqual(s);
    for (const bad of ['', 'hello', btoa('{'), btoa('null'), btoa('{"v":99}')]) expect(decodeSave(bad)).toBeNull();
  });

  it('repairs corrupted fields instead of loading NaN', () => {
    const store = memoryStore();
    store.setItem(SAVE_KEY, JSON.stringify({
      v: 1, shards: 'lots', dark: -5, tier: 0, levels: { k_velocity: 1e9, s_drone: null, bogus: 3 },
      settings: { mode: 'flying' }, core: { tier: 1, layer: 1, plates: [1, 'x'], shield: null },
    }));
    const s = loadFrom(store)!;
    expect(s).toMatchObject({ shards: 0, dark: 0, tier: 1, settings: { mode: 'seated' } });
    expect(s.levels.k_velocity).toBe(400);
    expect(Object.keys(s.levels).sort()).toEqual([...NODE_IDS].sort());
    const sim = new GameSim(new GameState(s));
    checkFinite(sim);
    expect(sim.core.layerFraction).toBe(1);
  });

  it('never restores an unbeatable or already-dead core', () => {
    const dead = new CoreModel(1);
    const cleared = CoreModel.restore(1, { ...dead.serialize(), plates: dead.serialize().plates.map(() => 0) });
    expect(cleared.layer).toBe(1);
    const reactor = CoreModel.restore(1, { ...dead.serialize(), layer: 3, plates: [], reactor: 0 });
    expect(reactor.destroyed).toBe(false);
    expect(reactor.damage({ x: 0, y: 0, z: 1 }, 1e9, 'punch').destroyed).toBe(true);
  });

  it('spends exactly the listed price and refuses otherwise', () => {
    const st = new GameState();
    st.addShards(22);
    expect(st.buy('b_output')).toBe('locked');
    expect(st.buy('k_velocity')).toBe('ok');
    expect(st.data.shards).toBe(0);
    expect(st.buy('k_velocity')).toBe('poor');
  });
});

// ---------------------------------------------------------------- playstyles

/** A player who commits to one way of playing and buys nothing else. */
interface Archetype {
  mode: PlayMode;
  weapon: 'laser' | 'fists' | 'swarm' | 'both';
  /** Trees they invest in, besides Auto-Siphon and Dark Matter. */
  branches: Branch[];
  /** Dark Matter upgrades that do nothing for this style. */
  skip: NodeId[];
  punchesPerSecond: number;
  speed: number;
  reaction: number;
}

const BASE = { punchesPerSecond: 1.6, speed: 2.3, reaction: 1.6 };
const ARCHETYPES = {
  'seated laser': { ...BASE, mode: 'seated', weapon: 'laser', branches: ['beam', 'synergy'], skip: ['m_crit', 'm_idle', 'm_echo'] },
  // Walking round to a weakpoint takes a standing player longer.
  'standing brawler': { ...BASE, mode: 'standing', weapon: 'fists', branches: ['kinetic', 'synergy'], skip: ['m_overclock', 'm_idle', 'm_echo'], reaction: 2 },
  // Punches only until the first drone of each core, then never touches the core again.
  'swarm idler': { ...BASE, mode: 'seated', weapon: 'swarm', branches: ['swarm', 'synergy'], skip: ['m_sight', 'm_crit', 'm_overclock'] },
  'balanced hybrid': { ...BASE, mode: 'seated', weapon: 'both', branches: ['kinetic', 'beam', 'swarm', 'synergy'], skip: [] },
} satisfies Record<string, Archetype>;

interface StyleRun {
  /** Seconds spent on each core. */
  cores: number[];
  /** Longest wait between two purchases. */
  longestWait: number;
  sim: GameSim;
}

function runStyle(a: Archetype, shatters: number, seed: number, maxSeconds = 20 * 60 * MIN): StyleRun {
  const rng = mulberry(seed);
  const state = new GameState();
  const sim = new GameSim(state, rng);
  state.data.settings.mode = a.mode;
  const cores: number[] = [];
  let t = 0, coreStart = 0, lastBuy = 0, longestWait = 0;
  sim.on('shatter', () => {
    cores.push(t - coreStart);
    coreStart = t;
  });
  state.on('purchase', () => {
    longestWait = Math.max(longestWait, t - lastBuy);
    lastBuy = t;
  });
  const meta = SKILL_NODES.filter((u) => u.branch === 'darkMatter' && !a.skip.includes(u.id)).map((u) => u.id);
  const trees = SKILL_NODES.filter((u) => a.branches.includes(u.branch) || u.id === 's_siphon').map((u) => u.id);
  const cheapest = (ids: NodeId[]) => {
    let best: NodeId | null = null, bestCost = Infinity;
    for (const id of ids) {
      const status = state.buyStatus(id);
      if (status === 'maxed' || status === 'locked') continue;
      // Power and yield never run out and always help, so players favor them.
      const cost = nodeCost(id, state.data.levels[id]) * (id === 'm_power' || id === 'm_yield' ? 0.5 : 1);
      if (cost < bestCost) [best, bestCost] = [id, cost];
    }
    return best;
  };
  const nextTree = () => {
    const opener: NodeId | null = a.weapon === 'swarm' ? 's_drone' : a.weapon === 'fists' ? null : 'b_unlock';
    if (opener && state.data.levels[opener] === 0) return state.data.levels.k_velocity < 2 ? 'k_velocity' : opener;
    return cheapest(trees);
  };
  const buyAll = (next: () => NodeId | null) => {
    for (let id = next(); id && state.buy(id) === 'ok'; id = next());
  };

  const dt = 1 / 30;
  let hand: 0 | 1 = 0, punchIn = 0, shopIn = 4, ventAt = 0.75, rest = 0;
  while (t < maxSeconds && cores.length < shatters) {
    t += dt;
    const lasing = state.derived.lasers && (a.weapon === 'laser' || (a.weapon === 'both' && Math.floor(t / 20) % 2 === 0));
    const weak = sim.weakpoints.find((w) => w.age > a.reaction)?.dir;
    if (lasing) {
      rest -= dt;
      if (sim.heat >= ventAt || sim.overheated > 0) {
        rest = 0.4;
        ventAt = rng() < 0.7 ? 0.72 + rng() * 0.12 : 2;
      }
      const ahead = { x: 0, y: 0, z: 1 };
      // Anyone can see the belt and aim over it.
      const aim = sim.beltCovers(ahead) ? { x: 0, y: 0.35, z: 0.94 } : ahead;
      sim.setBeam(0, rest <= 0, weak ?? aim);
      sim.setBeam(1, rest <= 0, aim);
    } else {
      sim.setBeam(0, false, null);
      sim.setBeam(1, false, null);
      const handsOff = a.weapon === 'swarm' && state.data.levels.s_drone > 0;
      if (!handsOff && (punchIn -= dt) <= 0) {
        punchIn = (0.8 + 0.4 * rng()) / a.punchesPerSecond;
        sim.punch(weak ?? { x: rng() - 0.5, y: rng() - 0.5, z: 1 }, a.speed * (0.75 + 0.5 * rng()), hand);
        hand = hand ? 0 : 1;
      }
    }
    sim.update(dt);
    if ((shopIn -= dt) <= 0) {
      shopIn = 4;
      buyAll(() => cheapest(meta));
      buyAll(nextTree);
      checkFinite(sim);
    }
  }
  return { cores, longestWait, sim };
}

describe('playstyles: minute 0 to the end of tier 8', () => {
  /** Longest acceptable minutes on one core, and between two purchases. */
  const LIMITS: Record<keyof typeof ARCHETYPES, { core: number; wait: number }> = {
    'seated laser': { core: 30, wait: 25 },
    'standing brawler': { core: 30, wait: 25 },
    'swarm idler': { core: 60, wait: 60 },
    'balanced hybrid': { core: 40, wait: 25 },
  };
  const SEEDS = [1, 2, 3];
  const runs = new Map<string, StyleRun[]>();
  const all = (name: keyof typeof ARCHETYPES) => {
    let r = runs.get(name);
    if (!r) runs.set(name, (r = SEEDS.map((seed) => runStyle(ARCHETYPES[name], 8, seed))));
    return r;
  };

  for (const name of Object.keys(ARCHETYPES) as Array<keyof typeof ARCHETYPES>) {
    it(`${name}: no walls, no instant cores, no bad numbers`, () => {
      for (const { cores, longestWait, sim } of all(name)) {
        expect(cores).toHaveLength(8);
        for (const c of cores) {
          expect(c).toBeLessThan(LIMITS[name].core * MIN);
          expect(c).toBeGreaterThan(MIN);
        }
        expect(longestWait).toBeLessThan(LIMITS[name].wait * MIN);
        checkFinite(sim);
        expect(sim.state.data.tier).toBe(9);
      }
    });
  }

  it('active players finish the first core in 4 to 12 minutes', () => {
    for (const name of ['seated laser', 'standing brawler', 'balanced hybrid'] as const) {
      for (const { cores } of all(name)) {
        expect(cores[0]).toBeGreaterThan(4 * MIN);
        expect(cores[0]).toBeLessThan(12 * MIN);
      }
    }
  });

  it('melee stays within a factor of 1.6 of lasers at every tier, averaged over seeds', () => {
    const elapsed = (name: keyof typeof ARCHETYPES, cores: number) =>
      all(name).reduce((sum, r) => sum + r.cores.slice(0, cores).reduce((a, b) => a + b, 0), 0);
    for (let n = 1; n <= 8; n++) {
      const ratio = elapsed('standing brawler', n) / elapsed('seated laser', n);
      expect(ratio, `after tier ${n}`).toBeGreaterThan(1 / 1.6);
      expect(ratio, `after tier ${n}`).toBeLessThan(1.6);
    }
  });

  it('the idler really is hands-off, and playing is always faster than waiting', () => {
    for (const { cores, sim } of all('swarm idler')) {
      const { stats } = sim.state.data;
      expect(stats.punches).toBeLessThan(stats.playTime * 0.1);
      const active = all('balanced hybrid')[0]!.cores;
      const total = (c: number[]) => c.reduce((a, b) => a + b, 0);
      expect(total(cores)).toBeGreaterThan(total(active));
    }
  });

  it('hybrid play stays finite and unblocked deep into generated tiers', () => {
    const { cores, sim } = runStyle(ARCHETYPES['balanced hybrid'], 16, 4);
    expect(cores).toHaveLength(16);
    for (const c of cores) expect(c).toBeLessThan(60 * MIN);
    checkFinite(sim);
  });
});

// ---------------------------------------------------------------- tier rules

describe('core tiers', () => {
  const simAt = (tier: number, prepare?: (s: ReturnType<typeof newSave>) => void) => {
    const save = newSave();
    save.tier = tier;
    prepare?.(save);
    return new GameSim(new GameState(save), mulberry(5));
  };
  const front = { x: 0, y: 0, z: 1 };

  it('the eight authored tiers all look and play differently', () => {
    const defs = Array.from({ length: AUTHORED_TIERS }, (_, i) => tierDef(i + 1));
    expect(AUTHORED_TIERS).toBe(8);
    expect(new Set(defs.map((d) => d.name)).size).toBe(8);
    expect(new Set(defs.map((d) => JSON.stringify(d.palette))).size).toBe(8);
    expect(new Set(defs.map((d) => JSON.stringify(d.reactor))).size).toBe(8);
    expect(new Set(defs.map((d) => JSON.stringify([d.mechanics, d.shieldPhases, d.layerHp.length]))).size).toBe(8);
  });

  it('HP, shards and Dark Matter rise with every tier, forever', () => {
    for (let t = 1; t < 60; t++) {
      const a = tierDef(t), b = tierDef(t + 1);
      expect(b.layerHp[0]).toBeGreaterThan(a.layerHp[0]!);
      expect(b.layerYield[0]).toBeGreaterThan(a.layerYield[0]!);
      expect(b.darkMatter).toBeGreaterThan(a.darkMatter);
    }
  });

  it('belt slabs blunt hits, their gaps and weakpoints do not, and the belt turns', () => {
    const sim = simAt(6);
    expect(sim.beltCovers(front)).toBe(true);
    expect(sim.beltCovers({ x: 0, y: 0.6, z: 0.8 })).toBe(false);
    const hits: number[] = [];
    let blocks = 0;
    sim.on('hit', (h) => hits.push(h.amount));
    sim.on('beltBlock', () => blocks++);
    sim.state.derived.critChance = 0;
    sim.punch(front, 2, 0);
    sim.punch({ x: 0, y: 0.6, z: 0.8 }, 2, 1);
    expect(blocks).toBe(1);
    expect(hits[0]).toBeCloseTo(hits[1]! * sim.core.def.mechanics.belt!.pass);
    let open = false;
    for (let i = 0; i < 100; i++) {
      sim.update(0.05);
      open ||= !sim.beltCovers(front);
    }
    expect(open).toBe(true);
    sim.weakpoints = [{ id: 99, dir: front, age: 1, focus: 0 }];
    sim.beltAngle = 0;
    sim.punch(front, 2, 0);
    expect(blocks).toBe(1);
  });

  it('crust regrows when left alone, only so far, and rewards finishing a plate in one go', () => {
    const { crust } = tierDef(5).mechanics;
    const core = new CoreModel(5);
    core.shield = 0;
    core.shieldPhasesLeft = 0;
    const i = core.nearestPlate(front), max = core.plateMaxHp;
    core.damage(front, max * 0.9, 'punch');
    core.update(crust!.delay * 0.9);
    expect(core.hp[i]).toBeCloseTo(max * 0.1);
    for (let k = 0; k < 1000; k++) core.update(0.1);
    expect(core.hp[i]).toBeCloseTo(max * (0.1 + crust!.budget));
    expect(core.damage(front, max, 'punch').broken).toContain(i);
    expect(core.brokeClean(i)).toBe(false);
    const j = core.nearestPlate(front);
    core.damage(front, core.hp[j]!, 'punch');
    expect(core.brokeClean(j)).toBe(true);
    for (let k = 0; k < 1000; k++) core.update(0.1);
    expect(core.hp[i]).toBe(0);
  });

  it('clusters open several weakpoints at once, all within seated reach', () => {
    const sim = simAt(4);
    let most = 0;
    sim.on('weakSpawn', (w) => expect(w.dir.z).toBeGreaterThan(0.5));
    for (let i = 0; i < 3000; i++) {
      const before = sim.weakpoints.length;
      sim.update(1 / 30);
      most = Math.max(most, sim.weakpoints.length - before);
      expect(sim.weakpoints.length).toBeLessThanOrEqual(WEAKPOINT.max);
    }
    expect(most).toBe(3);
  });

  it('Fracture Surges start and end on time and pay more', () => {
    const sim = simAt(3, (s) => (s.levels.m_sight = 2));
    const surge = sim.core.def.mechanics.surge!;
    const base = sim.weakMult;
    let starts = 0, ends = 0, length = 0;
    sim.on('surgeStart', () => starts++);
    sim.on('surgeEnd', () => ends++);
    for (let i = 0; i < (surge.every + surge.duration + 3) * 30; i++) {
      sim.update(1 / 30);
      if (sim.surge > 0) {
        length += 1 / 30;
        expect(sim.weakMult).toBeCloseTo(base * surge.weakMult);
      }
    }
    expect([starts, ends]).toEqual([1, 1]);
    expect(length).toBeCloseTo(surge.duration + sim.state.derived.surgeSeconds, 0);
    expect(sim.weakMult).toBe(base);
  });

  it('the swarm takes over while the player rests and yields the moment they act', () => {
    const sim = simAt(1, (s) => (s.levels.s_drone = 1));
    expect(sim.autonomy).toBe(1);
    for (let i = 0; i < 20 * 30; i++) sim.update(1 / 30);
    expect(sim.autonomy).toBeCloseTo(IDLE.autonomy);
    sim.punch(front, 2, 0);
    expect(sim.autonomy).toBe(1);
  });
});

// ---------------------------------------------------------------- dark matter and milestones

describe('dark matter upgrades', () => {
  const meta = SKILL_NODES.filter((u) => u.branch === 'darkMatter');

  it('offers ten, and every one changes something', () => {
    expect(meta).toHaveLength(10);
    const base = JSON.stringify(computeStats(emptyLevels()));
    // These act on the shatter or on milestones rather than on combat stats.
    const elsewhere: NodeId[] = ['m_memory', 'm_echo', 'm_legacy', 'm_abyss'];
    for (const u of meta) {
      if (!elsewhere.includes(u.id)) expect(JSON.stringify(computeStats({ ...emptyLevels(), [u.id]: 1 })), u.id).not.toBe(base);
    }
  });

  it('Vanguard Echo pays at once and again on every new core', () => {
    const st = new GameState();
    st.data.dark = 1000;
    st.data.levels.m_yield = 1;
    for (let i = 0; i < 4; i++) st.buy('m_echo');
    expect(st.data.levels).toMatchObject({ k_velocity: 8, b_output: 8, s_drone: 4 });
    const sim = new GameSim(st, mulberry(1));
    st.derived.punchDamage = 1e12;
    for (let i = 0; i < 400 && !sim.shattering; i++) {
      sim.punch({ x: 0, y: 0, z: 1 }, 5, (i % 2) as 0 | 1);
      sim.update(0.1);
    }
    expect(st.data).toMatchObject({ tier: 2, shards: 0 });
    expect(st.data.levels).toMatchObject({ k_velocity: 8, b_output: 8, s_drone: 4 });
  });

  it('Idle Siphon pays for time away, up to a cap, and never for a clock set back', () => {
    const save = newSave();
    save.levels.s_drone = 10;
    save.levels.m_idle = 3;
    save.savedAt = 1e12;
    const store = memoryStore();
    saveTo(store, save);
    const after = (seconds: number) => loadFrom(store, save.savedAt + seconds * 1000)!.shards;
    expect(after(-5000)).toBe(0);
    expect(after(30)).toBe(0);
    expect(after(600)).toBeGreaterThan(0);
    expect(after(3600)).toBeGreaterThanOrEqual(after(600));
    expect(after(1e9)).toBe(after(offlineHours(3) * 3600));
    const def = tierDef(1);
    const held = def.layerYield.reduce((a, b) => a + b, def.reactorYield);
    expect(after(1e9)).toBeLessThanOrEqual(held * IDLE.cap * 3);
    save.levels.m_idle = 0;
    saveTo(store, save);
    expect(after(1e6)).toBe(0);
  });
});

describe('milestones', () => {
  it('are awarded once, apply at once, and survive a save', () => {
    const st = new GameState();
    const earned: MilestoneId[] = [];
    st.on('milestone', (m) => earned.push(m.id));
    const before = st.derived.punchDamage;
    st.data.stats.punches = 1000;
    st.touch();
    st.touch();
    expect(earned).toEqual(['punch_1000']);
    expect(st.derived.punchDamage).toBeCloseTo(before * 1.05);
    const store = memoryStore();
    saveTo(store, st.snapshot(null));
    const again = new GameState(loadFrom(store)!);
    expect(again.data.milestones).toEqual(['punch_1000']);
    expect(again.derived.punchDamage).toBeCloseTo(before * 1.05);
  });

  it('cover the first shatter, 100 weakpoints and 50 drones', () => {
    const st = new GameState();
    st.data.stats.shatters = 1;
    st.data.stats.weakpoints = 100;
    st.data.levels.s_drone = 50;
    st.touch();
    expect(st.data.milestones).toEqual(expect.arrayContaining(['first_shatter', 'weak_100', 'drones_50']));
  });

  it('Speed Shatter is reachable by a fast player, and only by a fast player', () => {
    const fast: Archetype = { ...ARCHETYPES['standing brawler'], punchesPerSecond: 3.5, speed: 4.2, reaction: 0.6 };
    const quick = runStyle(fast, 1, 1);
    expect(quick.cores[0]).toBeLessThan(90);
    expect(quick.sim.state.data.milestones).toEqual(expect.arrayContaining(['speed_300', 'speed_90']));
    const steady = runStyle(ARCHETYPES['standing brawler'], 1, 1).sim.state.data;
    expect(steady.milestones).toContain('first_shatter');
    expect(steady.milestones).not.toContain('speed_90');
  });

  it('stay small together, and Stellar Legacy scales them', () => {
    const every = MILESTONES.map((m) => m.id);
    for (const v of Object.values(milestoneBonus(every))) {
      expect(v).toBeGreaterThan(1);
      expect(v).toBeLessThanOrEqual(1.3);
    }
    expect(milestoneBonus(every, 2).power - 1).toBeCloseTo(2 * (milestoneBonus(every).power - 1));
  });

  it('describe their bonus, Stellar Legacy included', () => {
    const first = MILESTONES.find((m) => m.id === 'first_shatter')!;
    expect(milestoneEffect(first)).toBe('+5% all damage');
    expect(milestoneEffect(first, 2)).toBe('+10% all damage');
    for (const m of MILESTONES) expect(milestoneEffect(m, 1.25)).not.toMatch(/NaN|undefined/);
  });

  it('a version 1 save loads with its progress and no false speed record', () => {
    const old = {
      v: 1, shards: 50, dark: 9, tier: 3, levels: { k_velocity: 4, m_power: 2 },
      stats: { shatters: 2, punches: 1500, weakpoints: 120, bestCombo: 3, playTime: 2000 },
      settings: { mode: 'standing', muted: true }, core: null,
    };
    const s = sanitizeSave(old)!;
    expect(s).toMatchObject({ v: SAVE_VERSION, shards: 50, dark: 9, tier: 3, milestones: [], savedAt: 0 });
    expect(s.levels).toMatchObject({ k_velocity: 4, m_power: 2, m_echo: 0 });
    const st = new GameState(s);
    st.touch();
    expect(st.data.milestones.sort()).toEqual(['first_shatter', 'punch_1000', 'weak_100']);
    const messy = sanitizeSave({ ...old, milestones: ['weak_100', 'weak_100', 'nope', 7, null], savedAt: 'soon' })!;
    expect(messy.milestones).toEqual(['weak_100']);
    expect(messy.savedAt).toBe(0);
  });
});
