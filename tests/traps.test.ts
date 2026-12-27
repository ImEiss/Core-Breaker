import { describe, expect, it } from 'vitest';
import type { NodeId } from '../src/config/skillTree';
import { ARCHETYPES, simulate, type ArchetypeId } from '../src/sim/economySim';

const SEEDS = [1, 2];
const CORES = 7;
const total = (id: ArchetypeId, ban: NodeId[]) =>
  SEEDS.reduce((sum, seed) => sum + simulate(ARCHETYPES[id], { cores: CORES, seed, ban }).cores.reduce((s, c) => s + c.seconds, 0), 0);

/** Each node is judged by the player who lives by it. Purchase order alone moves a total by several percent. */
const JUDGE: Array<[ArchetypeId, NodeId[]]> = [
  ['brawler', ['k_shock', 'k_combo', 'k_crit', 'k_weak', 'k_breaker', 'k_over', 'k_echo', 'k_siphon', 'k_pierce', 's_siphon', 'm_yield', 'm_memory', 'm_sight', 'm_crit']],
  ['laser', ['b_split', 'b_surge', 'b_magnet', 'b_ramp', 'b_melt', 'b_overheat', 'b_array', 'b_lock', 's_drone', 'm_overclock', 'm_abyss']],
  ['hybrid', ['s_saw', 's_pylon', 's_sapper', 's_carrier', 'b_heat', 'y_unity', 'y_fault', 'y_thermal', 'y_wound', 'y_rally', 'y_conduit', 'y_ember', 'y_salvage', 'y_cascade']],
];

describe('no node is a trap: refusing it never makes seven cores much faster', () => {
  for (const [id, ids] of JUDGE) {
    it(ARCHETYPES[id].name, { timeout: 60000 }, () => {
      const base = total(id, []);
      for (const ban of ids) expect(total(id, [ban]) / base, `without ${ban}`).toBeGreaterThan(0.85);
    });
  }
});
