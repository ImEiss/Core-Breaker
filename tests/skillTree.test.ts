import { describe, expect, it } from 'vitest';
import {
  ARMOR, BURN, EXPOSE, FAULT, SHIELD, THERMAL, THERMAL_SHATTER, computeStats, detonation, headStart, tierDef, treeRanks,
} from '../src/config/balance';
import {
  BRANCHES, BRANCH_NODES, NODE_BY_ID, SKILL_NODES, emptyLevels, missingParents, unlocked, visibility, type NodeId,
} from '../src/config/skillTree';
import { CoreModel } from '../src/game/coreModel';
import { levelsAfterShatter } from '../src/game/prestige';
import { GameSim } from '../src/game/sim';
import { GameState, SAVE_VERSION, newSave, sanitizeSave, type SaveData } from '../src/game/state';
import { ARCHETYPES, simulate } from '../src/sim/economySim';
import { checkFinite, mulberry } from './bot';

const front = { x: 0, y: 0, z: 1 };

function simWith(tier: number, levels: Partial<Record<NodeId, number>> = {}, rng: () => number = () => 0.99) {
  const save = newSave();
  save.tier = tier;
  Object.assign(save.levels, levels);
  const sim = new GameSim(new GameState(save), rng);
  sim.core.shield = 0;
  sim.core.shieldPhasesLeft = 0;
  return sim;
}

/** Amount of the last reported hit. */
function watch(sim: GameSim) {
  const seen = { amount: 0, crit: false };
  sim.on('hit', (h) => Object.assign(seen, { amount: h.amount, crit: h.crit }));
  return seen;
}

describe('skill tree shape', () => {
  it('has 48 to 55 nodes with the agreed branch depths', () => {
    expect(SKILL_NODES.length).toBeGreaterThanOrEqual(48);
    expect(SKILL_NODES.length).toBeLessThanOrEqual(55);
    for (const b of ['kinetic', 'beam', 'swarm'] as const) expect(BRANCH_NODES[b].length, b).toBeGreaterThanOrEqual(10);
    for (const b of ['synergy', 'darkMatter'] as const) expect(BRANCH_NODES[b].length, b).toBeGreaterThanOrEqual(8);
    expect(new Set(SKILL_NODES.map((n) => n.id)).size).toBe(SKILL_NODES.length);
    for (const b of BRANCHES) expect(BRANCH_NODES[b].some((n) => n.isKeystone), b).toBe(true);
  });

  it('is a graph without cycles in which every node can be reached', () => {
    const done = new Set<NodeId>();
    for (let grew = true; grew;) {
      grew = false;
      for (const n of SKILL_NODES) {
        if (done.has(n.id) || !n.parentIds.every((p) => done.has(p))) continue;
        done.add(n.id);
        grew = true;
      }
    }
    expect(done.size).toBe(SKILL_NODES.length);
  });

  it('lays every branch out without overlaps, children further out than their parents', () => {
    for (const b of BRANCHES) {
      expect(new Set(BRANCH_NODES[b].map((n) => `${n.x},${n.y}`)).size, b).toBe(BRANCH_NODES[b].length);
      for (const n of BRANCH_NODES[b]) {
        for (const p of n.parentIds.map((id) => NODE_BY_ID[id])) if (p.branch === b) expect(n.y, n.id).toBeGreaterThan(p.y);
      }
    }
  });

  it('synergies join two trees, and Dark Matter never depends on something a shatter takes away', () => {
    for (const n of BRANCH_NODES.synergy) {
      const from = new Set(n.parentIds.map((p) => NODE_BY_ID[p].branch));
      if (n.id !== 'y_salvage') expect(from.size === 2 || from.has('synergy'), n.id).toBe(true);
    }
    for (const n of BRANCH_NODES.darkMatter) for (const p of n.parentIds) expect(NODE_BY_ID[p].branch).toBe('darkMatter');
  });
});

describe('unlocking', () => {
  it('needs every parent, and shows a silhouette once one is owned', () => {
    const st = new GameState();
    const l = st.data.levels;
    expect(visibility(l, 'k_velocity')).toBe('revealed');
    expect(visibility(l, 'k_crit')).toBe('hidden');
    expect(visibility(l, 'y_thermal')).toBe('hidden');
    st.addShards(1e9);
    expect(st.buy('k_crit')).toBe('locked');
    expect(st.buy('k_velocity')).toBe('ok');
    expect(visibility(l, 'k_velocity')).toBe('purchased');
    expect(visibility(l, 'k_crit')).toBe('revealed');
    expect(st.buy('k_crit')).toBe('ok');
    // Thermal Shatter also wants Beam Output: visible, not for sale.
    expect(visibility(l, 'y_thermal')).toBe('revealed');
    expect(missingParents(l, 'y_thermal').map((n) => n.id)).toEqual(['b_output']);
    expect(st.buy('y_thermal')).toBe('locked');
    st.buy('b_unlock');
    st.buy('b_output');
    expect(st.buy('y_thermal')).toBe('ok');
    expect(visibility(l, 'y_thermal')).toBe('maxed');
    expect(st.buy('y_thermal')).toBe('maxed');
  });

  it('never locks a node that is already owned, even without its parents', () => {
    const l = emptyLevels();
    l.k_pierce = 2;
    expect(unlocked(l, 'k_pierce')).toBe(true);
    expect(visibility(l, 'k_pierce')).toBe('purchased');
  });

  it('charges Dark Matter for the constellation and shards for everything else', () => {
    const st = new GameState();
    st.data.dark = 6;
    st.data.shards = 22;
    expect(st.buy('m_power')).toBe('ok');
    expect(st.buy('k_velocity')).toBe('ok');
    expect(st.data).toMatchObject({ dark: 0, shards: 0 });
  });
});

describe('saves from the flat upgrade list', () => {
  /** What the live version 2 game writes, with every old id in use. */
  const old = {
    v: 2, shards: 1234, dark: 77, tier: 5,
    levels: {
      k_velocity: 30, k_shock: 4, k_combo: 6, k_crit: 7, b_unlock: 1, b_output: 28, b_split: 3, b_surge: 5, b_magnet: 4,
      s_drone: 22, s_saw: 6, s_pylon: 5, s_siphon: 9, m_power: 6, m_yield: 5, m_memory: 2, m_sight: 2, m_echo: 3,
      m_respawn: 2, m_crit: 1, m_overclock: 1, m_idle: 1, m_warp: 2, m_surge: 1, m_legacy: 1,
    },
    stats: { shatters: 4, punches: 900, weakpoints: 200, bestCombo: 30, playTime: 5000, coreStart: 4000, fastestCore: 280 },
    milestones: ['first_shatter', 'weak_100', 'tier_4'], savedAt: 1e12, settings: { mode: 'standing', muted: true },
    core: { ...new CoreModel(5).serialize(), layer: 1, plates: new CoreModel(5).serialize().plates.map((_, i) => (i < 60 ? 0 : 0.5)) },
  };

  it('keeps every rank that still exists and pays back the retired ones', () => {
    const s = sanitizeSave(structuredClone(old))!;
    expect(s.v).toBe(SAVE_VERSION);
    const { m_respawn: _a, m_warp: _b, m_surge: _c, ...kept } = old.levels;
    expect(s.levels).toEqual({ ...emptyLevels(), ...kept });
    // Fault Cadence 8 + 23, Warp Start 12 + 41, Surge Resonance 30.
    expect(s.dark).toBe(77 + 31 + 53 + 30);
    expect(s).toMatchObject({ shards: 1234, tier: 5, milestones: old.milestones, stats: old.stats, settings: old.settings });
  });

  it('refunds only once', () => {
    const once = sanitizeSave(structuredClone(old))!;
    expect(sanitizeSave(JSON.parse(JSON.stringify(once)))).toEqual(once);
  });

  it('plays on from there without a bad number', () => {
    const sim = new GameSim(new GameState(sanitizeSave(structuredClone(old))!), mulberry(2));
    expect(sim.core.layer).toBe(1);
    for (let i = 0; i < 2000; i++) {
      sim.punch(front, 3, (i % 2) as 0 | 1);
      sim.setBeam(0, i % 100 < 70, front);
      sim.update(0.05);
      if (i % 50 === 0) for (const n of SKILL_NODES) sim.buy(n.id);
    }
    checkFinite(sim);
  });

  it('refuses hostile ranks', () => {
    const s = sanitizeSave({ v: 2, levels: { m_warp: 1e99, m_surge: NaN, m_respawn: -4, y_thermal: 50, k_crit: 'x' } }) as SaveData;
    expect(s.levels).toMatchObject({ y_thermal: 1, k_crit: 0 });
    expect(Number.isFinite(s.dark)).toBe(true);
    expect(s.dark).toBeLessThan(1000);
  });
});

describe('core heat and detonation', () => {
  const carve = (sim: GameSim, seconds: number) => {
    // Short pulses keep the laser itself from overheating.
    for (let t = 0; t < seconds; t += 0.05) {
      const on = t % 2.4 < 2;
      sim.setBeam(0, on, front);
      sim.setBeam(1, on, front);
      sim.update(0.05);
    }
    sim.setBeam(0, false, null);
    sim.setBeam(1, false, null);
  };

  it('needs only the lasers: carving fills it, one punch spends all of it', () => {
    const sim = simWith(1, { b_unlock: 1 }), hit = watch(sim);
    const blasts: number[] = [];
    sim.on('detonate', (d) => blasts.push(d.heat));
    carve(sim, 12);
    expect(sim.coreHeat).toBe(1);
    expect(sim.coreFull).toBe(true);
    sim.weakpoints = [];
    sim.punch(front, 2, 0);
    const s = sim.state.derived;
    expect(blasts).toEqual([1]);
    expect(hit.crit).toBe(true);
    expect(hit.amount).toBeCloseTo(s.punchDamage * detonation(1) + s.beamDps * 2 * THERMAL.storedSeconds);
    expect(sim.coreHeat).toBe(0);
    expect(sim.vent).toBeGreaterThan(0);
    sim.punch(front, 2, 1);
    expect(hit.amount).toBeCloseTo(s.punchDamage);
  });

  it('is worth 4 to 8 times a punch at full heat, and little when rushed', () => {
    expect(detonation(1)).toBeGreaterThanOrEqual(4);
    expect(detonation(1)).toBeLessThanOrEqual(8);
    expect(detonation(0)).toBe(1);
    // Two half charges are worth much less than a full one.
    expect(2 * (detonation(0.5) - 1)).toBeLessThan(0.7 * (detonation(1) - 1));
  });

  it('Thermal Shatter raises the cap, heats faster and splashes', () => {
    const plain = simWith(1, { b_unlock: 1 }), node = simWith(1, { b_unlock: 1, y_thermal: 1 });
    carve(plain, 4);
    carve(node, 4);
    expect(node.coreHeat / plain.coreHeat).toBeCloseTo(THERMAL_SHATTER.rate);
    carve(node, 16);
    expect(node.coreHeat).toBe(THERMAL_SHATTER.cap);
    const fresh = simWith(1, { b_unlock: 1, y_thermal: 1 });
    let waves = 0;
    fresh.on('shockwave', () => waves++);
    fresh.weakpoints = [];
    fresh.coreHeat = 1;
    fresh.punch(front, 2, 0);
    expect(waves).toBe(1);
  });

  it('a hot core sheds some beam, a vented one takes more, and Core Overheat burns instead', () => {
    const tick = (prepare: (s: GameSim) => void, levels = {}) => {
      const sim = simWith(1, { b_unlock: 1, ...levels }), hit = watch(sim);
      prepare(sim);
      sim.setBeam(0, true, front);
      sim.update(0.1);
      sim.update(0.01);
      return hit.amount;
    };
    const base = tick(() => {});
    expect(tick((s) => (s.coreHeat = 1)) / base).toBeCloseTo(THERMAL.saturated);
    expect(tick((s) => (s.vent = 2)) / base).toBeCloseTo(THERMAL.ventBeam);
    expect(tick((s) => (s.coreHeat = 1), { b_overheat: 1 }) / base).toBeCloseTo(1);
  });

  it('a detonation throws out part of the burn of Core Overheat, which then grows back', () => {
    const blast = (burn: number) => {
      const sim = simWith(1, { b_unlock: 1, b_overheat: 1 }), hit = watch(sim);
      sim.weakpoints = [];
      sim.coreHeat = 1;
      sim.burn = burn;
      sim.punch(front, 2, 0);
      return { amount: hit.amount, burn: sim.burn, dps: sim.state.derived.burnDps };
    };
    const cold = blast(0), hot = blast(1);
    expect(hot.amount - cold.amount).toBeCloseTo(hot.dps * BURN.growth * BURN.release);
    expect(hot.burn).toBeCloseTo(BURN.keep);
  });

  it('pays a laser player for one punch now and then, without a single kinetic rank', () => {
    const time = (oddPunch?: number) => [1, 2].reduce((sum, seed) => sum
      + simulate({ ...ARCHETYPES.laser, oddPunch }, { cores: 8, seed }).cores.reduce((s, c) => s + c.seconds, 0), 0);
    const pure = time();
    expect(time(15) / pure).toBeLessThan(0.93);
    expect(time(30) / pure).toBeLessThan(0.93);
  }, 20000);
});

describe('shields, fractures and armor', () => {
  it('fists do the most to shields, and Shield Breaker adds to it', () => {
    expect(SHIELD.punch).toBeGreaterThan(SHIELD.beam);
    expect(SHIELD.punch).toBeGreaterThan(SHIELD.swarm);
    const core = new CoreModel(3), before = core.shield;
    core.damage(front, 1, 'punch', 2);
    expect(before - core.shield).toBeCloseTo(SHIELD.punch * 2);
  });

  it('shields recover from tier 3 on, only after a gap, less with sappers, and never without end', () => {
    const low = new CoreModel(2);
    low.damage(front, low.shield / 4, 'punch');
    const held = low.shield;
    for (let i = 0; i < 100; i++) low.update(0.1);
    expect(low.shield).toBe(held);

    const gain = (regen: number, pressed: boolean) => {
      const core = new CoreModel(3);
      for (let i = 0; i < 50; i++) core.update(0.1);
      core.damage(front, core.shieldMax * 0.4, 'punch');
      const from = core.shield;
      for (let i = 0; i < 30; i++) {
        if (pressed) core.damage(front, 1e-9, 'beam');
        core.update(0.1, regen);
      }
      return (core.shield - from) / core.shieldMax;
    };
    expect(gain(1, false)).toBeCloseTo(SHIELD.regenPerSecond * (3 - SHIELD.suppress.punch), 1);
    expect(gain(1, true)).toBeCloseTo(0);
    const { shieldRegen } = computeStats({ ...emptyLevels(), s_sapper: 6 });
    expect(gain(shieldRegen, false)).toBeLessThan(0.2 * gain(1, false));

    const worn = new CoreModel(3);
    let healed = 0;
    for (let i = 0; i < 60; i++) {
      worn.damage(front, (worn.shield * 0.5) / SHIELD.punch, 'punch');
      const from = worn.shield;
      for (let k = 0; k < 100; k++) worn.update(0.1);
      healed += worn.shield - from;
    }
    expect(healed).toBeLessThanOrEqual(worn.shieldMax * SHIELD.regenBudget * 1.0001);
  });

  it('a shield broken by a fist exposes the core to beams and swarm; one broken by a beam does not', () => {
    const open = (byFist: boolean) => {
      const sim = simWith(3, { b_unlock: 1 });
      sim.core.shield = 1e-6;
      if (byFist) sim.punch(front, 2, 0);
      sim.setBeam(0, !byFist, front);
      sim.update(0.1);
      sim.update(0.01);
      return sim;
    };
    expect(open(true).exposed).toBeGreaterThan(0);
    const beam = open(false);
    expect(beam.core.shield).toBe(0);
    expect(beam.exposed).toBe(0);
    expect(beam.state.derived.expose).toBeCloseTo(EXPOSE.mult);
  });

  it('fractures open from tier 4, two from tier 6, multiply hits and wear out', () => {
    expect([3, 4, 5, 6, 8, 20].map((t) => tierDef(t).faults)).toEqual([0, 1, 1, 2, 2, 2]);
    const sim = simWith(4), hit = watch(sim);
    sim.update(0.01);
    expect(sim.faults).toHaveLength(1);
    const { dir } = sim.faults[0]!;
    let closed = 0;
    sim.on('faultShatter', () => closed++);
    sim.weakpoints = [];
    sim.punch(dir, 2, 0);
    // The event reports the blow as it lands on the plates, before armor.
    expect(hit.amount).toBeCloseTo(sim.state.derived.punchDamage * FAULT.punch);
    for (let i = 0; i < FAULT.wear && !closed; i++) {
      sim.update(0.1);
      sim.update(0.1);
      sim.weakpoints = [];
      sim.punch(dir, 2, 0);
    }
    expect(closed).toBe(1);
    expect(sim.exposed).toBeGreaterThan(0);
    expect(sim.faults).toHaveLength(0);
    for (let i = 0; i < 40; i++) sim.update(0.1);
    expect(sim.faults).toHaveLength(1);
  });

  it('armor starts at tier 6, blunts plain hits, and gives way to crits, melting and saws', () => {
    expect([5, 6, 8, 50].map((t) => tierDef(t).armor)).toEqual([0, ARMOR.base, ARMOR.base + 2 * ARMOR.perTier, ARMOR.max]);
    const dealt = (sim: GameSim, crit: boolean) => {
      sim.faults = [];
      sim.weakpoints = [];
      sim.state.derived.critChance = crit ? 1 : 0;
      const at = { x: 0, y: 0.7, z: 0.7 };
      const before = sim.core.hp.reduce((a, b) => a + b, 0);
      sim.punch(at, 2, 0);
      return (before - sim.core.hp.reduce((a, b) => a + b, 0)) / (sim.state.derived.punchDamage * (crit ? sim.state.derived.critMult : 1));
    };
    const sim = simWith(6);
    expect(sim.armor).toBeCloseTo(ARMOR.base);
    expect(dealt(sim, false)).toBeCloseTo(1 - ARMOR.base);
    const heavy = simWith(6);
    expect(dealt(heavy, true)).toBeCloseTo(1 - ARMOR.base * (1 - heavy.state.derived.pierce));

    const beam = simWith(6, { b_unlock: 1, b_melt: 8 });
    for (let i = 0; i < 100; i++) {
      beam.heat = 0;
      beam.setBeam(0, true, front);
      beam.setBeam(1, true, front);
      beam.update(0.05);
    }
    expect(beam.armor).toBeLessThan(0.4 * ARMOR.base);
    const saws = simWith(6, { s_drone: 1, s_saw: 1, s_shred: 6 });
    for (let i = 0; i < 300; i++) saws.update(0.05);
    expect(saws.armor).toBeCloseTo(ARMOR.base * (1 - saws.state.derived.sawMelt));
  });
});

describe('nodes that change how a build plays', () => {
  it('Kinetic Rally: a punch speeds the swarm up for a moment', () => {
    const swarm = (punch: boolean) => {
      const sim = simWith(1, { s_drone: 10, y_rally: 6 }, mulberry(4));
      let total = 0;
      const { damage } = sim.core;
      sim.core.damage = function (d, a, s, ...rest) {
        if (s === 'swarm') total += a;
        return damage.call(this, d, a, s, ...rest);
      };
      if (punch) sim.punch(front, 2, 0);
      for (let i = 0; i < 40; i++) sim.update(0.05);
      return total;
    };
    expect(swarm(true) / swarm(false)).toBeCloseTo(1 + computeStats({ ...emptyLevels(), y_rally: 6 }).rally, 1);
  });

  it('Prism Conduit grows with the drones in the way, up to a limit', () => {
    const share = (s_drone: number) => computeStats({ ...emptyLevels(), y_conduit: 3, s_drone }).conduit;
    expect(share(0)).toBe(0);
    expect(share(8)).toBeCloseTo(2 * share(4));
    expect(share(60)).toBe(share(20));
  });

  it('Compound Salvage and Unified Field count ranks', () => {
    const l = { ...emptyLevels(), k_velocity: 20, b_output: 10, s_drone: 5, m_power: 9 };
    expect(treeRanks(l)).toBe(35);
    const salvage = computeStats({ ...l, y_salvage: 5 });
    expect(salvage.yieldMult).toBeGreaterThan(computeStats(l).yieldMult);
    const unity = (k: number, b: number) =>
      computeStats({ ...l, k_velocity: k, b_output: b, y_unity: 5 }).punchDamage / computeStats({ ...l, k_velocity: k, b_output: b }).punchDamage;
    expect(unity(20, 0)).toBeCloseTo(1);
    expect(unity(20, 20)).toBeGreaterThan(unity(30, 10));
  });

  it('Resonance Cascade pulses once per break and cannot feed itself', () => {
    const sim = simWith(4, { b_unlock: 1, y_cascade: 1, s_drone: 5 }, mulberry(3));
    let pulses = 0;
    sim.on('cascade', () => pulses++);
    sim.weakpoints = [{ id: 1, dir: front, age: 1, focus: 0 }];
    sim.punch(front, 2, 0);
    expect(pulses).toBe(1);
  });

  it('Echo Fist lands again, Overcharge Fist saves up for one blow', () => {
    const sim = simWith(1, { k_echo: 1, k_over: 1 }), hit = watch(sim);
    let echoes = 0, heavy = 0;
    sim.on('echo', () => echoes++);
    sim.on('overcharge', () => heavy++);
    sim.punch(front, 2, 0);
    const plain = hit.amount;
    for (let i = 0; i < 40; i++) sim.update(0.1);
    expect(echoes).toBe(1);
    expect(heavy).toBe(0);
    sim.weakpoints = [];
    sim.punch(front, 2, 0);
    expect(heavy).toBe(1);
    expect(hit.amount / plain).toBeCloseTo(sim.state.derived.overcharge);
  });

  it('Vanguard Echo starts cores with weapon ranks, Abyssal Drive grows with the tier', () => {
    expect(headStart(3)).toBeGreaterThan(headStart(2));
    const at = (tier: number) => computeStats({ ...emptyLevels(), m_abyss: 5 }, undefined, tier).punchDamage;
    expect(at(1)).toBe(computeStats(emptyLevels()).punchDamage);
    expect(at(12)).toBeGreaterThan(at(8));
  });
});

describe('what a Core Shatter keeps', () => {
  const owned = {
    ...emptyLevels(), k_velocity: 40, k_over: 1, b_unlock: 1, b_output: 40, b_overheat: 1, s_drone: 20, s_carrier: 1,
    y_thermal: 1, y_rally: 5, y_salvage: 3, m_yield: 1,
  };

  it('nothing but lasers without Core Memory', () => {
    const next = levelsAfterShatter(owned);
    expect(next).toEqual({ ...emptyLevels(), b_unlock: 1, m_yield: 1 });
  });

  it('keystones and synergies at full rank from its first rank, and a growing share of the rest', () => {
    for (const m_memory of [1, 4]) {
      const next = levelsAfterShatter({ ...owned, m_memory });
      expect(next).toMatchObject({ k_over: 1, b_overheat: 1, s_carrier: 1, y_thermal: 1, y_rally: 5, y_salvage: 3 });
      expect(next.k_velocity).toBe(40 * 0.05 * m_memory);
      expect(next.s_drone).toBe(20 * 0.05 * m_memory);
    }
  });

  it('a kept keystone leaves its children for sale even while its own parents are gone', () => {
    const next = levelsAfterShatter({ ...owned, m_memory: 1 });
    expect(next.b_heat).toBe(0);
    expect(unlocked(next, 'b_burn')).toBe(true);
    expect(visibility(next, 'b_overheat')).toBe('maxed');
  });
});
