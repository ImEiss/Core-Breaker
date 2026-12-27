import { describe, expect, it, vi } from 'vitest';
import { AUDIO_KEY, AudioSettings } from '../src/audio/audioSettings';
import { LAYERS, layerLevel, musicStage, type Layer } from '../src/audio/musicStages';
import { SFX_RULES, VoiceGate, punchShape, type SfxKind } from '../src/audio/sfxRules';
import { SoundEngine } from '../src/audio/soundEngine';
import { GameSim } from '../src/game/sim';
import { GameState, newSave, type KeyValueStore } from '../src/game/state';
import { CalibrationStore } from '../src/vr/calibrationStore';
import { HapticMotor, SHATTER_DOUBLE, laserBuzz, punchThump, type HapticPad } from '../src/vr/haptics';

function memory(key?: string, saved?: string): KeyValueStore {
  const items = new Map<string, string>(key !== undefined && saved !== undefined ? [[key, saved]] : []);
  return {
    getItem: (k) => items.get(k) ?? null,
    setItem: (k, v) => void items.set(k, v),
    removeItem: (k) => void items.delete(k),
  };
}

describe('music stages', () => {
  const playing = (tier: number): Layer[] => LAYERS.filter((l) => layerLevel(l, musicStage(tier)) > 0);

  it('changes every two tiers and stays on the last stage', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 30, 1e5].map(musicStage)).toEqual([1, 1, 2, 2, 3, 3, 4, 4, 4, 4, 4]);
    expect([0, -3, NaN].map(musicStage)).toEqual([1, 1, 1]);
  });

  it('adds layers at each stage and never drops one', () => {
    expect(playing(1)).toEqual(['drone', 'shimmer']);
    expect(playing(3)).toEqual(['drone', 'shimmer', 'groove', 'industry']);
    expect(playing(5)).toEqual(['drone', 'shimmer', 'groove', 'industry', 'pad', 'bass']);
    expect(playing(8)).toEqual([...LAYERS]);
  });

  it('follows the tier through a Core Shatter, and returns to stage 1 with a fresh save', () => {
    const save = newSave();
    save.tier = 6;
    const sim = new GameSim(new GameState(save));
    const stages: number[] = [];
    sim.on('coreReady', ({ tier }) => stages.push(musicStage(tier)));
    sim.core.damage = () => ({ dealt: 1, broken: [], shieldHit: false, shieldBroke: false, shieldRaised: false, layerCleared: false, destroyed: true });
    sim.punch({ x: 0, y: 0, z: 1 }, 5, 0);
    for (let i = 0; i < 80; i++) sim.update(0.1);
    expect(sim.state.data.tier).toBe(7);
    sim.loadSave(newSave());
    expect(stages).toEqual([4, 1]);
  });
});

describe('effect limits', () => {
  it('never exceeds the voice cap or the rate of any kind', () => {
    for (const kind of Object.keys(SFX_RULES) as SfxKind[]) {
      const { gap, voices, length } = SFX_RULES[kind];
      const gate = new VoiceGate();
      let played = 0, most = 0;
      // Ten seconds of a thousand requests a second.
      for (let i = 0; i < 10000; i++) {
        if (gate.allow(kind, i / 1000)) played++;
        most = Math.max(most, gate.active(kind, i / 1000));
      }
      expect(most).toBeLessThanOrEqual(voices);
      expect(played).toBeLessThanOrEqual(Math.ceil(10 / Math.max(gap, length / voices)) + 1);
      expect(played).toBeGreaterThan(5);
    }
  });

  it('keeps a full swarm to a dozen ticks a second, without silencing punches', () => {
    const gate = new VoiceGate();
    let ticks = 0;
    for (let i = 0; i < 1000; i++) if (gate.allow('swarm', i / 1000)) ticks++;
    expect(ticks).toBeLessThanOrEqual(12);
    expect(gate.allow('punch', 1)).toBe(true);
  });
});

describe('punch sound scaling', () => {
  it('grows with speed up to a limit', () => {
    const force = [0, 1, 2, 3, 4.5, 50].map((v) => punchShape(v, 0).force);
    expect(force).toEqual([...force].sort((a, b) => a - b));
    expect(force[0]).toBe(0);
    expect(force.at(-1)).toBe(1);
    expect(punchShape(NaN, NaN)).toEqual({ force: 0, gain: 1, lift: 0 });
  });

  it('grows slightly with the streak and levels off', () => {
    const none = punchShape(3, 0), some = punchShape(3, 10), huge = punchShape(3, 1e6);
    expect(none).toMatchObject({ gain: 1, lift: 0 });
    expect(some.gain).toBeGreaterThan(1);
    expect(huge.gain).toBeLessThanOrEqual(1.2);
    expect(huge.lift).toBeLessThanOrEqual(4);
  });
});

it('the sound engine is silent and harmless without Web Audio', () => {
  const a = new SoundEngine();
  a.unlock();
  a.setVolumes(1, 1, 1);
  a.punch(4, true, 20);
  a.weakpoint();
  a.sawBite();
  a.shieldHit();
  a.milestone();
  a.shatterCharge(1.5);
  a.implosion();
  a.coreReady(3);
  a.updateLaser(true, true, 0.5, false);
  a.setPaused(true);
  a.setMuted(true);
});

describe('haptics', () => {
  function pad() {
    const pulse = vi.fn(async (_power: number, _ms: number) => true);
    return { pulse, pad: { hapticActuators: [{ pulse }] } satisfies HapticPad };
  }

  it('scales a punch with its speed and never exceeds full power', () => {
    const power = [1, 2, 4, 40].map((v) => punchThump(v, false, false)[0]!.power);
    expect(power).toEqual([...power].sort((a, b) => a - b));
    expect(power.at(-1)).toBe(1);
    expect(power[0]).toBeLessThan(0.5);
    expect(laserBuzz(1, false)[0]!.power).toBeLessThan(power[0]!);
  });

  it('plays the shatter as two separate pulses that a beam cannot fill in', () => {
    const { pulse, pad: p } = pad();
    const m = new HapticMotor();
    m.play(p, SHATTER_DOUBLE, 1, 1000);
    m.update(p, 1050);
    expect(pulse).toHaveBeenCalledTimes(1);
    expect(m.play(p, laserBuzz(1, true), 1, 1100)).toBe(false);
    m.update(p, 1160);
    m.update(p, 1500);
    expect(pulse.mock.calls).toEqual([[1, 80], [1, 130]]);
    expect(m.play(p, laserBuzz(0, false), 1, 1500)).toBe(true);
  });

  it('does nothing without a motor, when off, or when the browser refuses', () => {
    const m = new HapticMotor();
    const { pulse, pad: p } = pad();
    expect(m.play(undefined, SHATTER_DOUBLE, 1, 0)).toBe(false);
    expect(m.play(p, SHATTER_DOUBLE, 0, 0)).toBe(false);
    expect(pulse).not.toHaveBeenCalled();
    const broken: HapticPad[] = [
      {}, { hapticActuators: [] }, { hapticActuators: [null] }, { hapticActuators: [{}], vibrationActuator: null },
      { hapticActuators: [{ pulse: () => { throw new Error('unsupported'); } }] },
      { hapticActuators: [{ pulse: () => Promise.reject(new Error('unsupported')) }] },
      { hapticActuators: [{ pulse: () => undefined }] },
    ];
    for (const b of broken) expect(() => new HapticMotor().play(b, SHATTER_DOUBLE, 1, 0)).not.toThrow();
  });

  it('switches off and back on to the strength used before, across reloads', () => {
    const storage = memory();
    new CalibrationStore(storage).setHaptics('high');
    new CalibrationStore(storage).toggleHaptics();
    const c = new CalibrationStore(storage);
    expect(c.haptics).toBe('off');
    c.toggleHaptics();
    expect(new CalibrationStore(storage).haptics).toBe('high');
  });
});

describe('audio settings', () => {
  it('survive a reload', () => {
    const storage = memory();
    const a = new AudioSettings(storage);
    a.step('master', -1);
    a.step('music', 1);
    a.toggle('sfx');
    const b = new AudioSettings(storage);
    expect([b.volume('master'), b.volume('music'), b.volume('sfx')]).toEqual([9, 9, 10]);
    expect([b.on('music'), b.on('sfx')]).toEqual([true, false]);
    expect(b.gain('sfx')).toBe(0);
    expect(b.gain('master')).toBeCloseTo(0.81);
  });

  it('stop at both ends', () => {
    const a = new AudioSettings(memory());
    for (let i = 0; i < 20; i++) a.step('music', -1);
    expect(a.gain('music')).toBe(0);
    for (let i = 0; i < 20; i++) a.step('music', 1);
    expect(a.gain('music')).toBe(1);
  });

  it('turn damaged storage into usable volumes', () => {
    for (const bad of ['', '{', 'null', '[]', '5', '{"volume":3,"on":"x"}', '{"volume":{"master":"loud","music":null},"on":{"sfx":0}}']) {
      const a = new AudioSettings(memory(AUDIO_KEY, bad));
      expect([a.volume('master'), a.volume('music'), a.volume('sfx'), a.on('music'), a.on('sfx')]).toEqual([10, 8, 10, true, true]);
    }
    expect(new AudioSettings(memory(AUDIO_KEY, '{"volume":{"master":1e9,"sfx":-4}}')).volume('master')).toBe(10);
    const blocked = () => {
      throw new Error('blocked');
    };
    const a = new AudioSettings({ getItem: blocked, setItem: blocked, removeItem: blocked });
    a.toggle('music');
    expect(a.on('music')).toBe(false);
  });
});
