import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { ArenaProgression, STAGES, TRACKER_NODES, stageForTier } from '../src/environment/progression';
import { GameSim } from '../src/game/sim';
import { GameState, newSave } from '../src/game/state';

const run = (arena: ArenaProgression, seconds: number) => {
  for (let t = 0; t < seconds; t += 1 / 72) arena.update(1 / 72, 0.92);
};
const settled = (tier: number) => {
  const arena = new ArenaProgression();
  arena.setTier(tier, true);
  run(arena, 1);
  return arena;
};
const meshes = (arena: ArenaProgression) => {
  const list: THREE.Mesh[] = [];
  arena.group.traverse((o) => o instanceof THREE.Mesh && list.push(o));
  return list;
};
const shown = (arena: ArenaProgression) => meshes(arena).filter((m) => m.visible).map((m) => m.name).sort();
/** Every uniform that decides how the arena looks, apart from the clock and the core's position. */
const look = (arena: ArenaProgression) => meshes(arena).map((m) => {
  const u = (m.material as THREE.ShaderMaterial).uniforms;
  return [m.name, m.visible, u.uShow?.value, u.uEnergy?.value, u.uPulse?.value];
});

describe('arena stages', () => {
  it('advances every two tiers and stays at the last stage', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8].map(stageForTier)).toEqual([1, 1, 2, 2, 3, 3, 4, 4]);
    for (const tier of [9, 10, 29, 1000]) expect(stageForTier(tier)).toBe(STAGES);
  });

  it('adds scenery stage by stage, within the draw call budget', () => {
    expect(shown(settled(1))).toEqual(['arena-nodes']);
    expect(shown(settled(3))).toEqual(['arena-debris', 'arena-nodes', 'arena-pylons']);
    expect(shown(settled(5))).toEqual(['arena-debris', 'arena-hoops', 'arena-motes', 'arena-nodes', 'arena-pylons']);
    expect(shown(settled(8))).toEqual(['arena-debris', 'arena-hoops', 'arena-motes', 'arena-nodes', 'arena-pylons', 'arena-veil']);
    // Both eyes, with the pulse on top.
    expect(meshes(settled(1)).length * 2).toBeLessThanOrEqual(20);
  });

  it('lights one tracker node per tier and stops at the last', () => {
    for (const tier of [1, 2, 5, 8, 9, 40]) {
      const nodes = meshes(settled(tier)).find((m) => m.name === 'arena-nodes')!;
      expect((nodes.material as THREE.ShaderMaterial).uniforms.uShow!.value).toBe(Math.min(TRACKER_NODES, tier));
    }
  });

  it('pulses once on a new stage only, and climbing ends where loading that tier starts', () => {
    const arena = settled(1);
    const pulsing = () => shown(arena).includes('arena-rim');
    for (let tier = 2; tier <= 9; tier++) {
      arena.setTier(tier);
      expect(pulsing()).toBe(tier === 3 || tier === 5 || tier === 7);
      run(arena, 8);
      expect(pulsing()).toBe(false);
      expect(look(arena)).toEqual(look(settled(tier)));
    }
  });
});

describe('arena reset', () => {
  it('returns to stage 1 at once, even in the middle of a transition', () => {
    const fresh = look(settled(1));
    for (const seconds of [0, 0.5, 20]) {
      const arena = settled(6);
      arena.setTier(7);
      run(arena, seconds);
      arena.setTier(1);
      expect(look(arena)).toEqual(fresh);
      run(arena, 10);
      expect(look(arena)).toEqual(fresh);
      expect([arena.stage, arena.tier]).toEqual([1, 1]);
    }
  });

  it('creates no object, geometry or material over repeated climbs and resets', () => {
    const arena = settled(1);
    const parts = () => {
      const ids: string[] = [];
      arena.group.traverse((o) => {
        ids.push(o.uuid);
        if (o instanceof THREE.Mesh) ids.push(o.geometry.uuid, (o.material as THREE.Material).uuid);
      });
      return ids;
    };
    const before = parts();
    for (let lap = 0; lap < 5; lap++) {
      for (let tier = 1; tier <= 9; tier++) {
        arena.setTier(tier);
        run(arena, 0.5);
      }
      arena.setTier(1);
    }
    expect(parts()).toEqual(before);
  });

  it('follows the game: a later core moves it on, erasing the save takes it back', () => {
    const save = newSave();
    save.tier = 2;
    const sim = new GameSim(new GameState(save));
    const arena = new ArenaProgression();
    arena.setTier(2, true);
    sim.on('coreReady', ({ tier }) => arena.setTier(tier));
    sim.loadSave({ ...newSave(), tier: 7 });
    expect(arena.stage).toBe(4);
    sim.loadSave(newSave());
    expect(arena.stage).toBe(1);
  });
});
