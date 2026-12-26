import { describe, expect, it } from 'vitest';
import {
  HUGE, UPGRADES, UPGRADE_IDS, computeStats, emptyLevels, formatNumber, speedFactor, tierDef, upgradeCost,
} from '../src/config/balance';
import { CoreModel } from '../src/game/coreModel';
import { SHATTER } from '../src/game/prestige';
import { GameSim } from '../src/game/sim';
import { GameState, SAVE_KEY, decodeSave, encodeSave, loadFrom, newSave, saveTo } from '../src/game/state';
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
    for (const u of UPGRADES) maxed[u.id] = u.max;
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
    for (const u of UPGRADES) {
      for (let l = 1; l < Math.min(u.max, 60); l++) expect(upgradeCost(u.id, l)).toBeGreaterThan(upgradeCost(u.id, l - 1));
      expect(upgradeCost(u.id, u.max)).toBe(Infinity);
      expect(u.effect(0)).not.toMatch(/NaN|undefined/);
      expect(u.effect(u.max)).not.toMatch(/NaN|undefined/);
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
    expect(d.levels).toMatchObject({ b_unlock: 1, k_velocity: 0, m_power: 2, m_echo: 3, s_drone: 3 });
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
    expect(Object.keys(s.levels).sort()).toEqual([...UPGRADE_IDS].sort());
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
