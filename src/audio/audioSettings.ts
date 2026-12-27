import type { KeyValueStore } from '../game/state';

/** Volumes belong to the player's ears, not to a save, so like the comfort settings they have their own key. */
export const AUDIO_KEY = 'core-breaker-audio';

export type Volume = 'master' | 'music' | 'sfx';
export type Bus = Exclude<Volume, 'master'>;
/** Volumes are whole steps from 0 to this. */
export const VOLUME_MAX = 10;

interface AudioData {
  volume: Record<Volume, number>;
  on: Record<Bus, boolean>;
}

const defaults = (): AudioData => ({ volume: { master: 10, music: 8, sfx: 10 }, on: { music: true, sfx: true } });

const record = (v: unknown) => (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>;

/** Accepts anything and always returns usable volumes. */
function sanitize(raw: unknown): AudioData {
  const out = defaults();
  const volume = record(record(raw).volume), on = record(record(raw).on);
  for (const key of ['master', 'music', 'sfx'] as const) {
    const v = volume[key];
    if (typeof v === 'number' && Number.isFinite(v)) out.volume[key] = Math.min(VOLUME_MAX, Math.max(0, Math.round(v)));
  }
  for (const key of ['music', 'sfx'] as const) if (typeof on[key] === 'boolean') out.on[key] = on[key];
  return out;
}

export class AudioSettings {
  /** Bumped on every change, for redraw keys. */
  version = 0;
  onChange: () => void = () => {};
  private data: AudioData;

  constructor(private storage: KeyValueStore | null) {
    let raw: unknown = null;
    try {
      raw = JSON.parse(storage?.getItem(AUDIO_KEY) ?? 'null');
    } catch {
      // Damaged settings are replaced by the defaults.
    }
    this.data = sanitize(raw);
  }

  volume(key: Volume): number {
    return this.data.volume[key];
  }

  on(bus: Bus): boolean {
    return this.data.on[bus];
  }

  /** Gain to apply. Squared, because hearing is closer to logarithmic: 5 should sound about half as loud as 10. */
  gain(key: Volume): number {
    if (key !== 'master' && !this.data.on[key]) return 0;
    return (this.data.volume[key] / VOLUME_MAX) ** 2;
  }

  canStep(key: Volume, dir: 1 | -1): boolean {
    return dir > 0 ? this.data.volume[key] < VOLUME_MAX : this.data.volume[key] > 0;
  }

  step(key: Volume, dir: 1 | -1) {
    if (!this.canStep(key, dir)) return;
    this.data.volume[key] += dir;
    this.commit();
  }

  toggle(bus: Bus) {
    this.data.on[bus] = !this.data.on[bus];
    this.commit();
  }

  reset() {
    this.data = defaults();
    this.commit();
  }

  private commit() {
    this.version++;
    try {
      this.storage?.setItem(AUDIO_KEY, JSON.stringify(this.data));
    } catch {
      // Private browsing or quota: the change still applies now.
    }
    this.onChange();
  }
}
