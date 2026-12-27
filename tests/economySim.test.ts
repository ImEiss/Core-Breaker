import { describe, expect, it } from 'vitest';
import { META_POWER, tierDef } from '../src/config/balance';
import { SKILL_NODES, nodeCost } from '../src/config/skillTree';
import { CoreModel } from '../src/game/coreModel';
import { applyShatter, shatterReward } from '../src/game/prestige';
import { prestigePreview } from '../src/game/prestigePreview';
import { newSave } from '../src/game/state';
import { ARCHETYPES, ARCHETYPE_IDS, simulate, type ArchetypeId, type Run } from '../src/sim/economySim';
import { checkFinite } from './bot';

const MIN = 60;
const SEEDS = [1, 2, 3];
const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;

const cache = new Map<ArchetypeId, Run[]>();
function runs(id: ArchetypeId): Run[] {
  let r = cache.get(id);
  if (!r) cache.set(id, (r = SEEDS.map((seed) => simulate(ARCHETYPES[id], { cores: 8, seed }))));
  return r;
}
/** Mean seconds on each of the eight cores. */
const clears = (id: ArchetypeId) => Array.from({ length: 8 }, (_, i) => mean(runs(id).map((r) => r.cores[i]!.seconds)));

describe('economy simulator', () => {
  it('gives the same run for the same seed, and leaves the given save alone', () => {
    const save = newSave();
    const a = simulate(ARCHETYPES.hybrid, { cores: 2, seed: 7, save });
    const b = simulate(ARCHETYPES.hybrid, { cores: 2, seed: 7, save });
    expect(a.cores).toEqual(b.cores);
    expect(save).toEqual(newSave());
  });

  it('never buys a banned upgrade', () => {
    const { sim } = simulate(ARCHETYPES.brawler, { cores: 1, ban: ['k_combo'] });
    expect(sim.state.data.stats.bestCombo).toBe(0);
  });
});

describe('pacing across prestiges', () => {
  for (const id of ARCHETYPE_IDS) {
    it(`${ARCHETYPES[id].name}: eight cores, one prestige each, no bad numbers`, () => {
      for (const { cores, sim } of runs(id)) {
        expect(cores.map((c) => c.tier)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
        expect(cores.map((c) => c.prestige)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
        for (const c of cores) expect(c.seconds).toBeGreaterThan(2 * MIN);
        checkFinite(sim);
      }
    });

    it(`${ARCHETYPES[id].name}: no core stalls against its neighbors, and tier 8 is the wall`, () => {
      const c = clears(id);
      for (let i = 1; i < 7; i++) expect(c[i], `tier ${i + 1}`).toBeLessThan(1.6 * Math.max(c[i - 1]!, c[i + 1]!));
      expect(Math.max(...c)).toBe(c[7]);
      expect(c[7]).toBeLessThan(25 * MIN);
      expect(Math.max(...c.slice(0, 3))).toBeLessThan(9 * MIN);
    });

    // Before the outer shield was thinned, one wait was 99% of a tier 6 core: a shield that paid nothing.
    it(`${ARCHETYPES[id].name}: something to buy all through every core`, () => {
      for (const { cores } of runs(id)) for (const c of cores) expect(c.longestWait / c.seconds, `tier ${c.tier}`).toBeLessThan(0.5);
    });

    it(`${ARCHETYPES[id].name}: each prestige makes the core just beaten 1.7 to 8 times faster, never instant`, () => {
      for (let p = 1; p <= 4; p++) {
        const replay = (shatters: number) => mean(runs(id).map((r, k) => {
          const save = shatters === 0 ? newSave() : structuredClone(r.saves[shatters - 1]!);
          save.tier = p;
          return simulate(ARCHETYPES[id], { cores: 1, seed: SEEDS[k]!, save }).cores[0]!.seconds;
        }));
        const after = replay(p);
        const factor = replay(p - 1) / after;
        expect(factor, `prestige ${p}`).toBeGreaterThan(1.7);
        expect(factor, `prestige ${p}`).toBeLessThan(8);
        expect(after, `prestige ${p}`).toBeGreaterThan(30);
      }
    });
  }

  const total = (id: ArchetypeId, from = 0) => clears(id).slice(from).reduce((x, y) => x + y, 0);

  it('the hybrid leads slightly and no pure style falls far behind', () => {
    for (const pure of ['laser', 'brawler'] as const) {
      expect(total(pure) / total('hybrid'), pure).toBeGreaterThan(0.95);
      expect(total(pure) / total('hybrid'), pure).toBeLessThan(1.35);
    }
  });

  it('the hybrid really carves and detonates: a few punches a minute, most of them into full heat', () => {
    for (const { cores } of runs('hybrid')) {
      for (const c of cores.slice(1)) {
        const minutes = c.seconds / MIN;
        expect(c.detonations / minutes, `tier ${c.tier}`).toBeGreaterThan(4);
        expect(c.punches / minutes, `tier ${c.tier}`).toBeLessThan(40);
      }
    }
  });

  it('tiers 3, 5, 7 and 8 are walls after the tier before them', () => {
    const c = clears('hybrid');
    for (const wall of [3, 5, 7, 8]) expect(c[wall - 1]! / c[wall - 2]!, `tier ${wall}`).toBeGreaterThan(1.1);
    expect(c[3]! / c[2]!).toBeLessThan(1);
    expect(c[5]! / c[4]!).toBeLessThan(1);
  });

  it('every tier up to 6 reveals a keystone or synergy the hybrid did not have before', () => {
    const seen = new Set<string>();
    for (const c of runs('hybrid')[0]!.cores.slice(0, 5)) {
      expect(c.owned.some((id) => !seen.has(id)), `tier ${c.tier}`).toBe(true);
      c.owned.forEach((id) => seen.add(id));
    }
  });
});

describe('endless tiers', () => {
  for (const id of ARCHETYPE_IDS) {
    it(`${ARCHETYPES[id].name}: tiers 9 to 20 stay between one minute and half an hour`, () => {
      const { cores, sim } = simulate(ARCHETYPES[id], { cores: 20, seed: 1 });
      expect(cores).toHaveLength(20);
      for (const c of cores.slice(8)) {
        expect(c.seconds, `tier ${c.tier}`).toBeGreaterThan(MIN);
        expect(c.seconds, `tier ${c.tier}`).toBeLessThan(30 * MIN);
      }
      checkFinite(sim);
    });

    it(`${ARCHETYPES[id].name}: a shopper who only ever buys the cheapest node is slower, never stuck`, () => {
      const { cores } = simulate(ARCHETYPES[id], { cores: 12, seed: 1, careless: true });
      expect(cores).toHaveLength(12);
      for (const c of cores) expect(c.seconds, `tier ${c.tier}`).toBeLessThan(35 * MIN);
    });
  }
});

describe('prestige preview', () => {
  it('promises exactly what the shatter pays, milestones included', () => {
    for (const tier of [1, 4, 8, 20]) {
      const s = newSave();
      s.tier = tier;
      s.milestones = ['tier_4', 'tier_8'];
      s.levels.m_legacy = 2;
      const { dark } = prestigePreview(s, new CoreModel(tier));
      expect(dark).toBe(shatterReward(s));
      expect(applyShatter(s)).toBe(dark);
      expect(s.dark).toBe(dark);
    }
  });

  it('shows the Might that payout and wallet can buy, and nothing that they cannot', () => {
    const s = newSave();
    expect(prestigePreview(s, new CoreModel(1))).toMatchObject({ dark: 12, power: 1, nextPower: META_POWER });
    s.dark = nodeCost('m_power', 0) + nodeCost('m_power', 1) - 12;
    expect(prestigePreview(s, new CoreModel(1)).nextPower).toBeCloseTo(META_POWER ** 2);
    s.dark--;
    expect(prestigePreview(s, new CoreModel(1)).nextPower).toBeCloseTo(META_POWER);
    s.levels.m_power = SKILL_NODES.find((u) => u.id === 'm_power')!.maxRank;
    const maxed = prestigePreview(s, new CoreModel(1));
    expect(maxed.nextPower).toBe(maxed.power);
  });

  it('progress climbs from 0 to 1 over the whole core and never falls back', () => {
    const core = new CoreModel(1), s = newSave(), def = tierDef(1);
    const whole = def.layerHp.reduce((a, b) => a + b, def.reactorHp);
    let last = prestigePreview(s, core).progress, dealt = 0;
    expect(last).toBe(0);
    while (!core.destroyed) {
      const r = core.damage({ x: 0, y: 0, z: 1 }, 700, 'punch');
      dealt += r.dealt;
      if (r.layerCleared) core.advanceLayer();
      const { progress } = prestigePreview(s, core);
      expect(progress).toBeGreaterThanOrEqual(last);
      expect(progress).toBeCloseTo(dealt / whole);
      last = progress;
    }
    expect(last).toBe(1);
  });
});
