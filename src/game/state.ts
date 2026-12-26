import {
  UPGRADE_BY_ID, UPGRADE_IDS, clampFinite, computeStats, emptyLevels, upgradeCost,
  type Levels, type Stats, type UpgradeId,
} from '../config/balance';
import type { CoreSave } from './coreModel';
import { Emitter } from './events';

export const SAVE_KEY = 'core-breaker-save';
export const SAVE_VERSION = 1;

export type PlayMode = 'seated' | 'standing';

export interface SaveData {
  v: number;
  shards: number;
  dark: number;
  tier: number;
  levels: Levels;
  stats: { shatters: number; punches: number; weakpoints: number; bestCombo: number; playTime: number };
  settings: { mode: PlayMode; muted: boolean };
  core: CoreSave | null;
}

export type BuyStatus = 'ok' | 'maxed' | 'locked' | 'poor';

export interface StateEvents {
  /** Anything the UI shows may have changed. */
  change: void;
  purchase: { id: UpgradeId; level: number };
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
    stats: { shatters: 0, punches: 0, weakpoints: 0, bestCombo: 0, playTime: 0 },
    settings: { mode: 'seated', muted: false },
    core: null,
  };
}

const num = (v: unknown, fallback = 0) => (typeof v === 'number' && !Number.isNaN(v) ? clampFinite(v) : fallback);

/** Accept only what we understand; a damaged or hand-edited save can never poison the game with NaN. */
export function sanitizeSave(raw: unknown): SaveData | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Partial<Record<keyof SaveData, unknown>>;
  if (r.v !== SAVE_VERSION) return null;
  const out = newSave();
  out.shards = num(r.shards);
  out.dark = num(r.dark);
  out.tier = Math.min(100000, Math.max(1, Math.floor(num(r.tier, 1))));
  const levels = (r.levels ?? {}) as Record<string, unknown>;
  for (const id of UPGRADE_IDS) out.levels[id] = Math.min(UPGRADE_BY_ID[id].max, Math.floor(num(levels[id])));
  const stats = (r.stats ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(out.stats) as Array<keyof SaveData['stats']>) out.stats[k] = num(stats[k]);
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

/** Single source of truth. Everything else reads `data` / `derived` and calls methods. */
export class GameState extends Emitter<StateEvents> {
  data: SaveData;
  derived: Stats;
  /** Shards in flight to the collector: already earned, not yet spendable. */
  pending = 0;
  /** Bumped on every change; the console redraws only when it moves. */
  version = 0;

  constructor(data: SaveData = newSave()) {
    super();
    this.data = data;
    this.derived = computeStats(data.levels);
  }

  touch() {
    this.version++;
    this.emit('change', undefined);
  }

  refresh() {
    this.derived = computeStats(this.data.levels);
    this.touch();
  }

  addShards(n: number) {
    this.data.shards = clampFinite(this.data.shards + n);
    this.touch();
  }

  buyStatus(id: UpgradeId): BuyStatus {
    const def = UPGRADE_BY_ID[id];
    const level = this.data.levels[id];
    if (level >= def.max) return 'maxed';
    if (def.requires && this.data.levels[def.requires] === 0) return 'locked';
    const wallet = def.branch === 'meta' ? this.data.dark : this.data.shards;
    return wallet >= upgradeCost(id, level) ? 'ok' : 'poor';
  }

  buy(id: UpgradeId): BuyStatus {
    const status = this.buyStatus(id);
    if (status !== 'ok') return status;
    const cost = upgradeCost(id, this.data.levels[id]);
    if (UPGRADE_BY_ID[id].branch === 'meta') this.data.dark -= cost;
    else this.data.shards -= cost;
    this.data.levels[id]++;
    // Echo Swarm should pay off right away, not one core later.
    if (id === 'm_echo') this.data.levels.s_drone = Math.max(this.data.levels.s_drone, this.data.levels.m_echo);
    this.refresh();
    this.emit('purchase', { id, level: this.data.levels[id] });
    return 'ok';
  }

  /** Snapshot for saving. In-flight shards count as collected so a quit never loses them. */
  snapshot(core: CoreSave | null): SaveData {
    return { ...this.data, shards: clampFinite(this.data.shards + this.pending), core };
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

export function loadFrom(store: KeyValueStore): SaveData | null {
  try {
    const raw = store.getItem(SAVE_KEY);
    return raw ? sanitizeSave(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}
