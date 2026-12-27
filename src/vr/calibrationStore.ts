import type { KeyValueStore, PlayMode } from '../game/state';

/**
 * Per-player comfort settings. They describe a body, a chair and a headset, not
 * progress, so they live under their own key: resetting or importing a save
 * leaves them alone.
 */
export const CALIBRATION_KEY = 'core-breaker-calibration';

export type HapticLevel = 'off' | 'low' | 'med' | 'high';
export const HAPTIC_LEVELS: readonly HapticLevel[] = ['off', 'low', 'med', 'high'];
/** Med is the strength the game was tuned with. */
export const HAPTIC_SCALE: Record<HapticLevel, number> = { off: 0, low: 0.5, med: 1, high: 1.5 };

/** Where the player likes things. Seated and standing are kept apart because they need different reaches. */
export interface Fit {
  /** Eyes to core center, meters. */
  reach: number;
  /** Added to the console's normal height, meters. */
  deckHeight: number;
  /** Added to the console's normal tilt, degrees. Positive lies flatter. */
  deckTilt: number;
}

export type FitKey = keyof Fit;
export type StepKey = FitKey | 'punch';

export const LIMITS: Record<StepKey, { min: number; max: number; step: number }> = {
  reach: { min: 0.55, max: 1.15, step: 0.05 },
  deckHeight: { min: -0.2, max: 0.2, step: 0.02 },
  deckTilt: { min: -30, max: 30, step: 5 },
  punch: { min: 0.6, max: 1.6, step: 0.1 },
};

const DEFAULT_FIT: Record<PlayMode, Fit> = {
  seated: { reach: 0.72, deckHeight: 0, deckTilt: 0 },
  standing: { reach: 0.9, deckHeight: 0, deckTilt: 0 },
};

interface CalibrationData {
  fit: Record<PlayMode, Fit>;
  /** Multiplies measured swing speed. */
  punch: number;
  haptics: HapticLevel;
  /** Strength to return to when haptics are switched back on. */
  hapticsOn: Exclude<HapticLevel, 'off'>;
  perfHud: boolean;
  /** The first-time guide is under way. */
  onboarding: boolean;
}

const defaults = (): CalibrationData => ({
  fit: { seated: { ...DEFAULT_FIT.seated }, standing: { ...DEFAULT_FIT.standing } },
  punch: 1,
  haptics: 'med',
  hapticsOn: 'med',
  perfHud: false,
  onboarding: false,
});

const limit = (key: StepKey, v: unknown, fallback: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(LIMITS[key].max, Math.max(LIMITS[key].min, v)) : fallback;

const record = (v: unknown) => (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>;

/** Accepts anything and always returns usable numbers. */
function sanitize(raw: unknown): CalibrationData {
  const out = defaults();
  const r = record(raw);
  const fit = record(r.fit);
  for (const mode of ['seated', 'standing'] as const) {
    const saved = record(fit[mode]);
    for (const key of ['reach', 'deckHeight', 'deckTilt'] as const) out.fit[mode][key] = limit(key, saved[key], out.fit[mode][key]);
  }
  out.punch = limit('punch', r.punch, out.punch);
  out.haptics = HAPTIC_LEVELS.find((l) => l === r.haptics) ?? out.haptics;
  const on = HAPTIC_LEVELS.find((l) => l === (out.haptics === 'off' ? r.hapticsOn : out.haptics));
  if (on && on !== 'off') out.hapticsOn = on;
  out.perfHud = r.perfHud === true;
  out.onboarding = r.onboarding === true;
  return out;
}

function browserStorage(): KeyValueStore | null {
  try {
    return window.localStorage;
  } catch {
    return null; // Blocked by the browser: settings last until the page closes.
  }
}

export class CalibrationStore {
  /** Bumped on every change, for redraw keys. */
  version = 0;
  /** The rig listens here to move the core and the deck at once. */
  onChange: () => void = () => {};
  private data: CalibrationData;

  constructor(private storage: KeyValueStore | null = browserStorage()) {
    let raw: unknown = null;
    try {
      raw = JSON.parse(storage?.getItem(CALIBRATION_KEY) ?? 'null');
    } catch {
      // Damaged settings are replaced by the defaults.
    }
    this.data = sanitize(raw);
  }

  fit(mode: PlayMode): Readonly<Fit> {
    return this.data.fit[mode];
  }
  get punch() {
    return this.data.punch;
  }
  get haptics() {
    return this.data.haptics;
  }
  get perfHud() {
    return this.data.perfHud;
  }
  get onboarding() {
    return this.data.onboarding;
  }

  value(key: StepKey, mode: PlayMode): number {
    return key === 'punch' ? this.data.punch : this.data.fit[mode][key];
  }

  canStep(key: StepKey, mode: PlayMode, dir: 1 | -1): boolean {
    const v = this.value(key, mode);
    return dir > 0 ? v < LIMITS[key].max - 1e-6 : v > LIMITS[key].min + 1e-6;
  }

  /** Move to the next multiple of the step, so an odd default such as 0.72 m lands on 0.75 or 0.70. */
  step(key: StepKey, mode: PlayMode, dir: 1 | -1) {
    if (!this.canStep(key, mode, dir)) return;
    const { step } = LIMITS[key];
    const at = this.value(key, mode) / step;
    const next = dir > 0 ? Math.floor(at + 1e-6) + 1 : Math.ceil(at - 1e-6) - 1;
    const v = limit(key, Math.round(next * step * 1000) / 1000, 0);
    if (key === 'punch') this.data.punch = v;
    else this.data.fit[mode][key] = v;
    this.commit();
  }

  setHaptics(level: HapticLevel) {
    this.data.haptics = level;
    if (level !== 'off') this.data.hapticsOn = level;
    this.commit();
  }

  /** Off, or back to the strength used before. */
  toggleHaptics() {
    this.setHaptics(this.data.haptics === 'off' ? this.data.hapticsOn : 'off');
  }

  togglePerfHud() {
    this.data.perfHud = !this.data.perfHud;
    this.commit();
  }

  setOnboarding(active: boolean) {
    if (this.data.onboarding === active) return;
    this.data.onboarding = active;
    this.commit();
  }

  /** Defaults for the current posture and the shared feel settings. The guide and the readout stay as they are. */
  resetComfort(mode: PlayMode) {
    this.data.fit[mode] = { ...DEFAULT_FIT[mode] };
    this.data.punch = 1;
    this.data.haptics = this.data.hapticsOn = 'med';
    this.commit();
  }

  private commit() {
    this.version++;
    try {
      this.storage?.setItem(CALIBRATION_KEY, JSON.stringify(this.data));
    } catch {
      // Private browsing or quota: the change still applies now.
    }
    this.onChange();
  }
}
