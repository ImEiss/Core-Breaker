/**
 * What the ambience should know about the fight. The swarm layer sees every hit
 * and writes here; the sound engine reads it. Going through this small object
 * keeps the public methods of both classes as they were.
 */
export const soundscape = {
  /** Damage per second right now: the swarm's output plus recent punches and beams. */
  dps: 0,
};

/** Damage grows without limit but loudness cannot: 0 when idle, about 0.5 at 1K, 0.75 at 1B, never 1. */
export function dpsLevel(dps: number): number {
  if (!(dps > 0)) return 0;
  const digits = Math.log10(1 + Math.min(dps, 1e300));
  return digits / (digits + 3);
}
