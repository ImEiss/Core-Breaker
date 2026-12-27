import { clampFinite, computeStats, headStart, legacyStrength, offlineShards, type Stats } from '../config/balance';
import { NODE_BY_ID, NODE_IDS, emptyLevels, nodeCost, retiredRefund, unlocked, type Levels, type NodeId } from '../config/skillTree';
import { MILESTONES, milestoneBonus, type Bonus, type MilestoneDef, type MilestoneId, type Progress } from '../config/milestones';
import type { CoreSave } from './coreModel';
import { Emitter } from './events';

export const SAVE_KEY = 'core-breaker-save';
export const SAVE_VERSION = 3;

export type PlayMode = 'seated' | 'standing';

export interface SaveData {
  v: number;
  shards: number;
  dark: number;
  tier: number;
  levels: Levels;
  stats: {
    shatters: number; punches: number; weakpoints: number; bestCombo: number; playTime: number;
    /** Play time when the current core appeared. */
    coreStart: number;
    /** Shortest time to break a whole core in seconds, 0 before the first. */
    fastestCore: number;
  };
  /** In the order they were earned. */
  milestones: MilestoneId[];
  /** Wall clock of the last save in ms, for Idle Siphon. 0 when unknown. */
  savedAt: number;
  settings: { mode: PlayMode; muted: boolean };
  core: CoreSave | null;
}

export type BuyStatus = 'ok' | 'maxed' | 'locked' | 'poor';

export interface StateEvents {
  /** Anything the UI shows may have changed. */
  change: void;
  purchase: { id: NodeId; level: number };
  /** A milestone was just earned. Its bonus is already in `derived`. */
  milestone: MilestoneDef;
}

/** The subset of Storage we use, so tests can pass a fake. */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function newSave(): SaveData {
  return {
    v: SAVE_VERSION,
    shards: 0,
    dark: 0,
    tier: 1,
    levels: emptyLevels(),
    stats: { shatters: 0, punches: 0, weakpoints: 0, bestCombo: 0, playTime: 0, coreStart: 0, fastestCore: 0 },
    milestones: [],
    savedAt: 0,
    settings: { mode: 'seated', muted: false },
    core: null,
  };
}

const num = (v: unknown, fallback = 0) => (typeof v === 'number' && !Number.isNaN(v) ? clampFinite(v) : fallback);

/** Accept only what we understand; a damaged or hand-edited save can never poison the game with NaN. */
export function sanitizeSave(raw: unknown): SaveData | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Partial<Record<keyof SaveData, unknown>>;
  // Version 1 had fewer upgrades and no milestones, version 2 a flat upgrade list. Whatever they lack falls back to
  // its default below; ranks carry over by id, and Dark Matter spent on upgrades that are gone comes back.
  if (r.v !== 1 && r.v !== 2 && r.v !== SAVE_VERSION) return null;
  const out = newSave();
  out.shards = num(r.shards);
  out.dark = num(r.dark);
  out.tier = Math.min(100000, Math.max(1, Math.floor(num(r.tier, 1))));
  const levels = (r.levels ?? {}) as Record<string, unknown>;
  for (const id of NODE_IDS) out.levels[id] = Math.min(NODE_BY_ID[id].maxRank, Math.floor(num(levels[id])));
  if (r.v !== SAVE_VERSION) out.dark = clampFinite(out.dark + retiredRefund(levels));
  const stats = (r.stats ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(out.stats) as Array<keyof SaveData['stats']>) out.stats[k] = num(stats[k]);
  const earned: unknown[] = Array.isArray(r.milestones) ? r.milestones : [];
  for (const id of earned) {
    const def = MILESTONES.find((m) => m.id === id);
    if (def && !out.milestones.includes(def.id)) out.milestones.push(def.id);
  }
  out.savedAt = num(r.savedAt);
  const settings = (r.settings ?? {}) as Record<string, unknown>;
  out.settings.mode = settings.mode === 'standing' ? 'standing' : 'seated';
  out.settings.muted = settings.muted === true;
  // CoreModel.restore validates the rest.
  out.core = typeof r.core === 'object' ? (r.core as CoreSave | null) : null;
  return out;
}

export function encodeSave(s: SaveData): string {
  return btoa(JSON.stringify(s));
}

export function decodeSave(text: string): SaveData | null {
  try {
    return sanitizeSave(JSON.parse(atob(text.trim())));
  } catch {
    return null;
  }
}

const NONE_EARNED: readonly MilestoneDef[] = [];

/** Milestone bonuses of a save, with Stellar Legacy applied. */
export function bonusOf(s: SaveData): Bonus {
  return milestoneBonus(s.milestones, legacyStrength(s.levels.m_legacy));
}

/** Single source of truth. Everything else reads `data` / `derived` and calls methods. */
export class GameState extends Emitter<StateEvents> {
  data: SaveData;
  derived: Stats;
  /** Shards in flight to the collector: already earned, not yet spendable. */
  pending = 0;
  /** Bumped on every change; the console redraws only when it moves. */
  version = 0;
  private readonly progress: Progress = {
    shatters: 0, weakpoints: 0, punches: 0, bestCombo: 0, fastestCore: 0, tier: 1, drones: 0, saws: 0, pylons: 0, beamOutput: 0,
  };

  constructor(data: SaveData = newSave()) {
    super();
    this.data = data;
    this.derived = computeStats(data.levels, bonusOf(data), data.tier);
  }

  touch() {
    const earned = this.claimMilestones();
    if (earned.length) this.derived = this.compute();
    this.version++;
    this.emit('change', undefined);
    for (const m of earned) this.emit('milestone', m);
  }

  refresh() {
    this.derived = this.compute();
    this.touch();
  }

  private compute(): Stats {
    return computeStats(this.data.levels, bonusOf(this.data), this.data.tier);
  }

  /** Runs on every touch, which collected shards alone trigger many times a second, so it allocates only on success. */
  private claimMilestones(): readonly MilestoneDef[] {
    const { data } = this;
    if (data.milestones.length === MILESTONES.length) return NONE_EARNED;
    const p = this.progress;
    Object.assign(p, data.stats);
    p.tier = data.tier;
    p.drones = data.levels.s_drone;
    p.saws = data.levels.s_saw;
    p.pylons = data.levels.s_pylon;
    p.beamOutput = data.levels.b_output;
    let earned: MilestoneDef[] | null = null;
    for (const m of MILESTONES) {
      if (data.milestones.includes(m.id) || !m.done(p)) continue;
      data.milestones.push(m.id);
      (earned ??= []).push(m);
    }
    return earned ?? NONE_EARNED;
  }

  addShards(n: number) {
    this.data.shards = clampFinite(this.data.shards + n);
    this.touch();
  }

  buyStatus(id: NodeId): BuyStatus {
    const { levels } = this.data;
    if (levels[id] >= NODE_BY_ID[id].maxRank) return 'maxed';
    if (!unlocked(levels, id)) return 'locked';
    return this.wallet(id) >= nodeCost(id, levels[id]) ? 'ok' : 'poor';
  }

  /** What this node is paid from. */
  wallet(id: NodeId): number {
    return NODE_BY_ID[id].branch === 'darkMatter' ? this.data.dark : this.data.shards;
  }

  buy(id: NodeId): BuyStatus {
    const status = this.buyStatus(id);
    if (status !== 'ok') return status;
    const { levels } = this.data;
    const cost = nodeCost(id, levels[id]);
    if (NODE_BY_ID[id].branch === 'darkMatter') this.data.dark -= cost;
    else this.data.shards -= cost;
    levels[id]++;
    // Vanguard Echo should pay off right away, not one core later.
    if (id === 'm_echo') {
      const ranks = headStart(levels.m_echo) - headStart(levels.m_echo - 1);
      levels.s_drone = Math.max(levels.s_drone, levels.m_echo);
      levels.k_velocity = Math.min(NODE_BY_ID.k_velocity.maxRank, levels.k_velocity + ranks);
      levels.b_output = Math.min(NODE_BY_ID.b_output.maxRank, levels.b_output + ranks);
    }
    this.refresh();
    this.emit('purchase', { id, level: levels[id] });
    return 'ok';
  }

  /** Snapshot for saving. In-flight shards count as collected so a quit never loses them. */
  snapshot(core: CoreSave | null): SaveData {
    return {
      ...this.data, v: SAVE_VERSION, milestones: [...this.data.milestones], savedAt: Date.now(),
      shards: clampFinite(this.data.shards + this.pending), core,
    };
  }
}

export function saveTo(store: KeyValueStore, s: SaveData): boolean {
  try {
    store.setItem(SAVE_KEY, JSON.stringify(s));
    return true;
  } catch {
    return false; // Private browsing or quota: keep playing without a save.
  }
}

/** Idle Siphon income since the save was written. A clock set back pays nothing. */
export function offlineIncome(s: SaveData, now: number): number {
  if (s.savedAt <= 0) return 0;
  return offlineShards(s.levels, computeStats(s.levels, bonusOf(s), s.tier), s.tier, (now - s.savedAt) / 1000);
}

/** Load the browser's own save and pay out the time away. Imported saves go through decodeSave and earn nothing. */
export function loadFrom(store: KeyValueStore, now = Date.now()): SaveData | null {
  try {
    const raw = store.getItem(SAVE_KEY);
    const s = raw ? sanitizeSave(JSON.parse(raw)) : null;
    if (s) s.shards = clampFinite(s.shards + offlineIncome(s, now));
    return s;
  } catch {
    return null;
  }
}
