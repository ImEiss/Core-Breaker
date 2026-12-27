import { SHATTER_RESETS_TREES, clampFinite, darkMatterFor, headStart, memoryKeep } from '../config/balance';
import { SKILL_NODES, type Levels } from '../config/skillTree';
import { bonusOf, type SaveData } from './state';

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
  for (const u of SKILL_NODES) {
    if (u.branch === 'darkMatter') continue;
    // Rebuying the build-defining nodes on every core was a chore, so the first rank of Core Memory keeps them whole.
    const whole = levels.m_memory > 0 && (u.isKeystone || u.branch === 'synergy');
    next[u.id] = whole ? levels[u.id] : Math.floor(levels[u.id] * keep + 1e-9);
  }
  next.k_velocity += headStart(levels.m_echo);
  next.b_output += headStart(levels.m_echo);
  // Lasers stay unlocked for good: neither playstyle should ever be taken away.
  next.b_unlock = levels.b_unlock;
  next.s_drone = Math.max(next.s_drone, levels.m_echo);
  return next;
}

/** Dark Matter this save's core pays when it shatters, milestone bonuses included. */
export function shatterReward(s: SaveData): number {
  return Math.floor(clampFinite(darkMatterFor(s.tier) * bonusOf(s).dark));
}

/** Apply a Core Shatter to the save in one step, so quitting mid-animation loses nothing. */
export function applyShatter(s: SaveData): number {
  const gained = shatterReward(s);
  const { stats } = s;
  const seconds = stats.playTime - stats.coreStart;
  if (seconds > 0 && (stats.fastestCore === 0 || seconds < stats.fastestCore)) stats.fastestCore = seconds;
  // The next clock starts once the new core has assembled.
  stats.coreStart = stats.playTime + SHATTER.total;
  s.dark = clampFinite(s.dark + gained);
  s.levels = levelsAfterShatter(s.levels);
  s.shards = 0;
  s.tier += 1;
  s.core = null;
  stats.shatters += 1;
  return gained;
}
