/** Major pentatonic: any run of these notes is in tune with any other, so effects never clash with the music. */
const PENTATONIC = [0, 2, 4, 7, 9];
/** Each tier has its own key, in semitones from A. */
const TIER_SHIFT = [0, 3, 5, -2, 2, -4];

export const semitones = (n: number) => 2 ** (n / 12);
export const pentatonic = (step: number) => PENTATONIC[step % 5]! + 12 * Math.floor(step / 5);
export const tierShift = (tier: number) => TIER_SHIFT[(tier - 1) % TIER_SHIFT.length]!;
