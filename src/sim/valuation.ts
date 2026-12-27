/**
 * What a build is worth: a closed-form estimate of damage and income, so a simulated player can compare nodes without
 * playing them out. It only has to rank purchases; clear times always come from the real GameSim.
 */
import {
  ARMOR, BEAM, BURN, CASCADE, FAULT, OVERCHARGE, SHIELD, THERMAL, clusterInterval, computeStats, detonation, speedFactor,
  type TierDef,
} from '../config/balance';
import type { Bonus } from '../config/milestones';
import { NODE_BY_ID, nodeCost, unlocked, type Levels, type NodeId } from '../config/skillTree';

/** The parts of a playstyle that decide what a node is worth to it. */
export interface Habits {
  weapon: 'laser' | 'fists' | 'both';
  punchesPerSecond: number;
  speed: number;
}

/** Punches a mixed player throws per detonation, the detonating one included. */
export const FLURRY = 3;
/** Income speeds a core up less than damage does, because part of it always comes too late. */
const YIELD_WEIGHT = 0.6;

/** ln(damage per second) + weight * ln(shards per damage), on a given core. */
export function worth(l: Levels, bonus: Readonly<Bonus>, def: TierDef, h: Habits): number {
  const s = computeStats(l, bonus, def.tier);
  const beams = s.lasers && h.weapon !== 'fists';
  const fists = h.weapon !== 'laser' || !s.lasers;

  // One carve-and-detonate cycle for mixed play; the pure styles never leave their half of it.
  const carve = s.heatCap / (2 * THERMAL.perBeamSecond * s.heatRate * 0.85);
  const flurry = FLURRY / h.punchesPerSecond;
  const cycle = carve + flurry;
  const beamShare = !beams ? 0 : fists ? carve / cycle : 1;
  const punchRate = !fists ? 0 : beams ? FLURRY / cycle : h.punchesPerSecond;

  const { cluster, surge } = def.mechanics;
  const weakRate = 1 / Math.max(1.6, (s.weakInterval * clusterInterval(cluster)) / cluster + 1);
  const weakMult = s.weakMult * (surge ? 1 + (surge.weakMult - 1) * (surge.duration / surge.every) : 1);
  const melt = Math.min(ARMOR.maxMelt, (beams ? s.beamMelt : 0) + s.sawMelt);
  const armor = def.armor * (1 - melt);
  const through = (pierce: number) => 1 - armor * (1 - pierce);

  // ---- fists
  const crits = Math.min(1, s.critChance);
  const streak = 1 + s.comboPerStack * (beams ? Math.min(FLURRY, s.comboMax) * 0.5 : s.comboMax);
  const chargeEvery = 1 / (1 / OVERCHARGE.seconds + OVERCHARGE.perPunch * punchRate);
  const over = s.overcharge > 1 ? 1 + (s.overcharge - 1) * Math.min(1, 1 / Math.max(1e-6, punchRate * chargeEvery)) : 1;
  const blow = s.punchDamage * speedFactor(h.speed) * (1 + crits * (s.critMult - 1)) * streak;
  const cracks = Math.min(weakRate, punchRate * 0.5);
  let punch = punchRate * blow * (over + s.echo) + cracks * blow * (weakMult * s.punchWeak * (1 + s.shockFraction) - 1);
  punch *= through(crits * s.pierce);
  let blast = 0;
  if (beams && fists) {
    const k = s.heatCap ** THERMAL.curve;
    blast = ((blow * (detonation(s.heatCap) - 1) + s.beamDps * 2 * THERMAL.storedSeconds * k) * s.detonation * (1 + s.detonationSplash) * through(ARMOR.blastPierce)) / cycle;
  }

  // ---- beams
  const vented = fists ? Math.min(1, THERMAL.ventSeconds / carve) : 0;
  const flow = 1 + (THERMAL.ventBeam - 1) * vented;
  const full = fists ? 0.05 : 0.9;
  const hot = 1 + 0.3 * (s.sweetMult - 1);
  const beamCracks = beams && !fists ? weakRate * BEAM.crackSeconds * weakMult * hot * (1 + s.splitFraction) * 0.5 * (s.lock ? 1.3 : 1) : 0;
  const steady = 2 * hot * 0.85 * (1 + s.array + 0.5 * s.splitFraction + s.conduit) * (1 + s.rampMax * 0.8) + beamCracks;
  const saturated = s.burnDps > 0 ? 1 : 1 - (1 - THERMAL.saturated) * full;
  let beam = beamShare * s.beamDps * (steady * flow * saturated * (s.lock && def.faults ? FAULT.other + s.fault : 1) + 2 * s.burstSeconds / 3.4);
  beam = beam * through(0) + beamShare * s.burnDps * full * (fists ? 1 : BURN.growth) * through(ARMOR.weakPierce);

  // ---- swarm
  let swarm = s.droneDps + s.sawDps + ((s.pylonDamage * s.pylonChain) / s.pylonInterval) * (s.storm && def.faults ? 1.1 : 1);
  swarm *= (punchRate > 0 ? 1 + s.rally * Math.min(1, punchRate / 0.4) : 1) * through(0);

  const open = fists ? Math.min(0.9, cracks * s.exposeSeconds) : 0;
  const exposed = 1 + (s.expose - 1) * open;
  beam *= exposed;
  swarm *= exposed;
  const aimed = def.faults && fists ? 1 + (FAULT.punch + s.fault - 1) * 0.4 : 1;
  const pulse = s.cascade
    ? Math.min(1 / CASCADE.gap, weakRate + 0.15) * CASCADE.seconds * (s.punchDamage * 2 + s.beamDps * 2 + s.droneDps + s.sawDps + (s.pylonDamage * s.pylonChain) / s.pylonInterval)
    : 0;
  const body = (punch + blast) * aimed + beam + swarm + pulse;

  // Shields and plates take different damage; time on each adds up.
  const shield = def.shieldFraction * def.shieldPhases;
  const onShield = (punch + blast) * aimed * SHIELD.punch * s.shieldBreaker + beam * SHIELD.beam + swarm * SHIELD.swarm * s.shieldSap;
  const dps = shield > 0 ? (1 + shield) / (1 / body + shield / onShield) : body;

  const share = (part: number) => part / Math.max(1e-9, body);
  const income = s.yieldMult * (1 + s.scavenge) * (1 + s.punchSiphon * share((punch + blast) * aimed))
    * (1 + s.magnetBonus * beamShare * 0.6) * (surge ? 1 + ((surge.yieldMult + s.surgeYield - 1) * (surge.duration + s.surgeSeconds)) / surge.every : 1);
  return Math.log(dps) + YIELD_WEIGHT * Math.log(income);
}

/** Every node still missing on the way to `id`, prerequisites first. */
export function pathTo(levels: Levels, id: NodeId, out: NodeId[] = []): NodeId[] {
  if (!unlocked(levels, id)) for (const p of NODE_BY_ID[id].parentIds) if (levels[p] === 0) pathTo(levels, p, out);
  if (!out.includes(id)) out.push(id);
  return out;
}

/**
 * The next node on the way to the best value for money, affordable or not. A node behind closed prerequisites is
 * judged with the price of its whole path, which is how a player saves up for a keystone. Paths that leave `ids` are out.
 */
export function bestBuy(
  levels: Levels, bonus: Readonly<Bonus>, def: TierDef, h: Habits, ids: ReadonlySet<NodeId>,
): NodeId | null {
  const now = worth(levels, bonus, def, h);
  const trial = { ...levels };
  let best: NodeId | null = null, bestScore = 0;
  for (const id of ids) {
    if (levels[id] >= NODE_BY_ID[id].maxRank) continue;
    const path = pathTo(levels, id);
    if (path.some((p) => !ids.has(p))) continue;
    let cost = 0;
    for (const p of path) {
      cost += nodeCost(p, levels[p]);
      trial[p]++;
    }
    const score = (worth(trial, bonus, def, h) - now) / cost;
    for (const p of path) trial[p]--;
    if (score > bestScore) [best, bestScore] = [path[0]!, score];
  }
  return best;
}
