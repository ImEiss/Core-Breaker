import { META_POWER, clampFinite } from '../config/balance';
import { nodeCost } from '../config/skillTree';
import type { CoreModel } from './coreModel';
import { shatterReward } from './prestige';
import type { SaveData } from './state';

export interface PrestigePreview {
  /** Exactly what this core's shatter pays. */
  dark: number;
  /**
   * 0..1 share of the core broken. Dark Matter is paid in one piece by the shatter, never one at a time,
   * so this is also the progress to the next +1.
   */
  progress: number;
  /** Permanent damage multiplier from Singularity Might now. */
  power: number;
  /** The same after the shatter, with the payout and the wallet spent on Might. */
  nextPower: number;
}

/** What a Core Shatter would bring right now. Pure: reads the save and the core, changes nothing. */
export function prestigePreview(s: SaveData, core: Pick<CoreModel, 'brokenFraction'>): PrestigePreview {
  const dark = shatterReward(s);
  let level = s.levels.m_power, left = clampFinite(s.dark + dark);
  for (let cost = nodeCost('m_power', level); cost <= left; cost = nodeCost('m_power', level)) {
    left -= cost;
    level++;
  }
  return { dark, progress: core.brokenFraction, power: META_POWER ** s.levels.m_power, nextPower: META_POWER ** level };
}
