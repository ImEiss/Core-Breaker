/** Limits and scaling for sound effects. Pure: times come in as arguments. */

export type SfxKind = 'punch' | 'weakpoint' | 'plate' | 'swarm' | 'lightning' | 'shield' | 'collect' | 'fanfare' | 'ui';

interface Rule {
  /** Least seconds between two starts. */
  gap: number;
  /** Most that may ring at once. */
  voices: number;
  /** Seconds one of them rings. */
  length: number;
}

/** A tier 8 swarm asks for over a hundred sounds a second. These keep it a texture. */
export const SFX_RULES: Record<SfxKind, Rule> = {
  punch: { gap: 0.03, voices: 4, length: 0.4 },
  weakpoint: { gap: 0.04, voices: 5, length: 0.6 },
  plate: { gap: 0.045, voices: 3, length: 0.13 },
  swarm: { gap: 0.085, voices: 2, length: 0.1 },
  lightning: { gap: 0.2, voices: 2, length: 0.25 },
  shield: { gap: 0.09, voices: 3, length: 0.3 },
  collect: { gap: 0.05, voices: 3, length: 0.07 },
  fanfare: { gap: 0.8, voices: 2, length: 1.2 },
  ui: { gap: 0.04, voices: 2, length: 0.06 },
};

/** Decides whether a sound may start. Refused sounds are dropped, never queued. */
export class VoiceGate {
  private last = new Map<SfxKind, number>();
  private ends = new Map<SfxKind, number[]>();

  allow(kind: SfxKind, now: number): boolean {
    const { gap, voices, length } = SFX_RULES[kind];
    if (now - (this.last.get(kind) ?? -Infinity) < gap) return false;
    const ringing = (this.ends.get(kind) ?? []).filter((end) => end > now);
    const free = ringing.length < voices;
    if (free) {
      ringing.push(now + length);
      this.last.set(kind, now);
    }
    this.ends.set(kind, ringing);
    return free;
  }

  /** How many of a kind are ringing. */
  active(kind: SfxKind, now: number): number {
    return (this.ends.get(kind) ?? []).filter((end) => end > now).length;
  }
}

/** Swing speed that gives the full sound, in m/s. */
const FULL_SWING = 4.5;

export interface PunchShape {
  /** 0..1 from swing speed. Sets weight, brightness and length. */
  force: number;
  /** Loudness factor from the streak, 1 to 1.2. */
  gain: number;
  /** Semitones the crack climbs with the streak, 0 to 4. The thud stays low. */
  lift: number;
}

/** Both inputs level off, so no swing or streak can make the punch harsh. */
export function punchShape(speed: number, streak: number): PunchShape {
  const force = speed > 0 ? Math.min(1, speed / FULL_SWING) : 0;
  const heat = streak > 0 ? 1 - Math.exp(-streak / 12) : 0;
  return { force, gain: 1 + 0.2 * heat, lift: 4 * heat };
}
