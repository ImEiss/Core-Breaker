import { afterEach, describe, expect, it, vi } from 'vitest';
import type { KeyValueStore } from '../src/game/state';
import { FULL_UNLOCK, Monetization } from '../src/store/monetization';
import { CALIBRATION_KEY, CalibrationStore, LIMITS, type StepKey } from '../src/vr/calibrationStore';

function memory(saved?: string): KeyValueStore {
  const items = new Map<string, string>(saved === undefined ? [] : [[CALIBRATION_KEY, saved]]);
  return {
    getItem: (k) => items.get(k) ?? null,
    setItem: (k, v) => void items.set(k, v),
    removeItem: (k) => void items.delete(k),
  };
}

describe('calibration settings', () => {
  it('steps from an odd default onto round values', () => {
    const c = new CalibrationStore(memory());
    c.step('reach', 'seated', 1);
    expect(c.fit('seated').reach).toBe(0.75);
    c.step('reach', 'seated', -1);
    expect(c.fit('seated').reach).toBe(0.7);
  });

  it('stops at both limits', () => {
    const c = new CalibrationStore(memory());
    for (const key of Object.keys(LIMITS) as StepKey[]) {
      for (let i = 0; i < 50; i++) c.step(key, 'standing', 1);
      expect(c.value(key, 'standing')).toBe(LIMITS[key].max);
      for (let i = 0; i < 50; i++) c.step(key, 'standing', -1);
      expect(c.value(key, 'standing')).toBe(LIMITS[key].min);
    }
  });

  it('saves every change and keeps seated and standing apart', () => {
    const storage = memory();
    const c = new CalibrationStore(storage);
    c.step('reach', 'standing', 1);
    c.setHaptics('off');
    const again = new CalibrationStore(storage);
    expect(again.fit('standing').reach).toBe(0.95);
    expect(again.fit('seated').reach).toBe(0.72);
    expect(again.haptics).toBe('off');
  });

  it('turns damaged settings into usable ones', () => {
    for (const bad of ['', '{', 'null', '[]', '5', '{"fit":5,"punch":"x"}', '{"fit":{"seated":{"reach":1e999,"deckTilt":null}},"haptics":"zap"}']) {
      const c = new CalibrationStore(memory(bad));
      expect(c.fit('seated')).toEqual({ reach: 0.72, deckHeight: 0, deckTilt: 0 });
      expect(c.punch).toBe(1);
      expect(c.haptics).toBe('med');
    }
  });

  it('works when storage is blocked', () => {
    const blocked = () => {
      throw new Error('blocked');
    };
    const c = new CalibrationStore({ getItem: blocked, setItem: blocked, removeItem: blocked });
    c.step('punch', 'seated', 1);
    expect(c.punch).toBe(1.1);
  });
});

describe('store purchase', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** A pretend store build. The checkout grants the unlock unless `checkout` says otherwise. */
  function storeBuild(options: { checkout?: () => Promise<unknown>; listFails?: boolean } = {}) {
    let owned = false;
    const show = vi.fn(options.checkout ?? (async () => {
      owned = true;
      return { complete: async () => {} };
    }));
    vi.stubGlobal('window', {
      getDigitalGoodsService: async () => ({
        getDetails: async () => [{ itemId: FULL_UNLOCK.sku, title: 'Unlock', price: { currency: 'EUR', value: '5.49' } }],
        listPurchases: async () => {
          if (options.listFails) throw new Error('offline');
          return owned ? [{ itemId: FULL_UNLOCK.sku, purchaseToken: 't' }] : [];
        },
      }),
    });
    vi.stubGlobal('PaymentRequest', class {
      show = show;
    });
    return show;
  }

  it('is free while the testing flag is on, and never opens a checkout', async () => {
    const show = storeBuild();
    const m = new Monetization(true);
    expect(await m.entitlement()).toBe('free');
    expect(await m.purchase()).toBe('owned');
    expect(show).not.toHaveBeenCalled();
  });

  it('answers quietly in a normal browser', async () => {
    vi.stubGlobal('window', {});
    const m = new Monetization(false);
    expect(await m.available()).toBe(false);
    expect(await m.entitlement()).toBe('not-owned');
    expect(await m.purchase()).toBe('unavailable');
    expect((await m.product()).price).toBe('$4.99');
  });

  it('charges once for a double press and not at all when owned', async () => {
    const show = storeBuild();
    const m = new Monetization(false);
    expect(await Promise.all([m.purchase(), m.purchase()])).toEqual(['owned', 'owned']);
    expect(await m.purchase()).toBe('owned');
    expect(show).toHaveBeenCalledTimes(1);
    expect((await m.product()).price).toContain('5.49');
  });

  it('reports a cancelled checkout', async () => {
    storeBuild({ checkout: async () => Promise.reject(new DOMException('closed', 'AbortError')) });
    expect(await new Monetization(false).purchase()).toBe('cancelled');
  });

  it('does not sell when ownership cannot be checked', async () => {
    const show = storeBuild({ listFails: true });
    const m = new Monetization(false);
    expect(await m.entitlement()).toBe('unknown');
    expect(await m.purchase()).toBe('failed');
    expect(show).not.toHaveBeenCalled();
  });
});
