import {
  SHATTER_RESETS_TREES, UPGRADES, clampFinite, darkMatterFor, memoryKeep, type Levels,
} from '../config/balance';
import type { SaveData } from './state';

/** Choreography of a Core Shatter in seconds of real time. The simulation and the visuals share it. */
export const SHATTER = {
  /** Slow-motion swell and implosion. */
  implodeAt: 1.5,
  /** Next core starts assembling. */
  rebuildAt: 3.6,
  total: 5,
  slowMo: 0.22,
} as const;

export function levelsAfterShatter(levels: Levels): Levels {
  if (!SHATTER_RESETS_TREES) return { ...levels };
  const keep = memoryKeep(levels.m_memory);
  const next = { ...levels };
  for (const u of UPGRADES) {
    if (u.branch === 'meta') continue;
    next[u.id] = Math.floor(levels[u.id] * keep + 1e-9);
  }
  // Lasers stay unlocked for good: neither playstyle should ever be taken away.
  next.b_unlock = levels.b_unlock;
  next.s_drone = Math.max(next.s_drone, levels.m_echo);
  return next;
}

/** Apply a Core Shatter to the save in one step, so quitting mid-animation loses nothing. */
export function applyShatter(s: SaveData): number {
  const gained = darkMatterFor(s.tier);
  s.dark = clampFinite(s.dark + gained);
  s.levels = levelsAfterShatter(s.levels);
  s.shards = 0;
  s.tier += 1;
  s.core = null;
  s.stats.shatters += 1;
  return gained;
}
