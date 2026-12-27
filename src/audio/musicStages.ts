/**
 * Which parts of the soundtrack play at which tier. Pure data, so the tests can
 * check the arrangement without any audio.
 */

export type MusicStage = 1 | 2 | 3 | 4;

/** The arena changes every two tiers and the music changes with it. */
export function musicStage(tier: number): MusicStage {
  if (!(tier > 1)) return 1; // Also catches NaN.
  return Math.min(4, Math.floor((tier - 1) / 2) + 1) as MusicStage;
}

export const LAYERS = ['drone', 'shimmer', 'groove', 'industry', 'pad', 'bass', 'arp', 'tension'] as const;
export type Layer = (typeof LAYERS)[number];

/** Level of each layer per stage. Older layers step back as new ones arrive, so the mix gets richer rather than louder. */
const STAGE_MIX: Record<Layer, readonly [number, number, number, number]> = {
  drone: [1, 0.8, 0.65, 0.55],
  shimmer: [1, 0.7, 0.4, 0.3],
  groove: [0, 1, 0.7, 0.55],
  industry: [0, 1, 0.8, 0.6],
  pad: [0, 0, 1, 1],
  bass: [0, 0, 1, 0.9],
  arp: [0, 0, 0, 1],
  tension: [0, 0, 0, 1],
};

export const layerLevel = (layer: Layer, stage: MusicStage): number => STAGE_MIX[layer][stage - 1]!;

/** Seconds for a layer to get within 5% of its new level. */
export const CROSSFADE = 2.5;
