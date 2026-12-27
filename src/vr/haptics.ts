/**
 * What the controllers feel like, and the one place that drives their motors.
 * Everything here is a silent no-op without a gamepad, so desktop, hand
 * tracking, emulators and tests need no special case.
 */

export interface Pulse {
  /** Milliseconds after the pattern starts. */
  at: number;
  /** 0..1. */
  power: number;
  ms: number;
}

const one = (power: number, ms: number): Pulse[] => [{ at: 0, power, ms }];

/** Deeper and longer the harder the swing; weakpoints ring on. `heavy` comes from the crit upgrade. */
export function punchThump(speed: number, crit: boolean, weak: boolean, heavy = 1): Pulse[] {
  const v = Math.max(0, speed);
  return one(Math.min(1, (0.3 + 0.16 * v) * heavy * (crit ? 1.35 : 1)), weak ? 170 : Math.min(130, 45 + 16 * v));
}

/** Seconds between refreshes of the laser buzz. Shorter than its pulse, so it feels continuous. */
export const LASER_REFRESH = 0.08;
/** Barely there when cold, a little firmer in the sweet spot. */
export const laserBuzz = (heat: number, sweet: boolean): Pulse[] => one(sweet ? 0.26 : 0.07 + 0.12 * Math.min(1, Math.max(0, heat)), 90);

/** Core Shatter: crack, gap, crack. */
export const SHATTER_DOUBLE: readonly Pulse[] = [
  { at: 0, power: 1, ms: 80 },
  { at: 150, power: 1, ms: 130 },
];

type PulseActuator = { pulse?: (power: number, ms: number) => Promise<unknown> | undefined };
/** WebXR's motor list is missing from the DOM types. */
export type HapticPad = {
  hapticActuators?: readonly (PulseActuator | null)[];
  vibrationActuator?: { playEffect?: (type: 'dual-rumble', p: { duration: number; strongMagnitude: number; weakMagnitude: number }) => Promise<unknown> } | null;
};

/** The motor of one controller. */
export class HapticMotor {
  private until = 0;
  private power = 0;
  private queue: Array<{ time: number; power: number; ms: number }> = [];

  /** Times are in milliseconds. Returns false when nothing was played. */
  play(pad: HapticPad | null | undefined, pattern: readonly Pulse[], scale: number, now: number): boolean {
    const peak = Math.max(0, ...pattern.map((p) => p.power)) * scale;
    if (!pad || !(peak > 0)) return false;
    // A soft beam buzz must not cut a punch short, nor fill the gap in a double pulse.
    if (now < this.until && peak < this.power) return false;
    this.power = peak;
    this.until = now + Math.max(...pattern.map((p) => p.at + p.ms));
    this.queue = pattern.map((p) => ({ time: now + p.at, power: Math.min(1, p.power * scale), ms: p.ms }));
    this.update(pad, now);
    return true;
  }

  /** Call every frame: starts the later pulses of a pattern. */
  update(pad: HapticPad | null | undefined, now: number) {
    while (this.queue.length && this.queue[0]!.time <= now) {
      const { power, ms } = this.queue.shift()!;
      if (pad) drive(pad, power, ms);
    }
  }

  stop() {
    this.queue = [];
    this.until = 0;
  }
}

function drive(pad: HapticPad, power: number, ms: number) {
  // Browsers differ in whether an unsupported motor throws, rejects or returns nothing. None of it matters to the game.
  const quiet = (p: Promise<unknown> | undefined) => void p?.catch?.(() => {});
  try {
    const actuator = pad.hapticActuators?.[0];
    if (actuator?.pulse) quiet(actuator.pulse(power, ms));
    else quiet(pad.vibrationActuator?.playEffect?.('dual-rumble', { duration: ms, strongMagnitude: power, weakMagnitude: power }));
  } catch {
    // See above.
  }
}
