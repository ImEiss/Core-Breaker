/** Prints the balance report as Markdown. Run it with `npm run sim`. */
import { formatNumber } from '../config/balance';
import { newSave } from '../game/state';
import { NODE_BY_ID } from '../config/skillTree';
import { ARCHETYPES, ARCHETYPE_IDS, simulate, type Archetype, type ArchetypeId, type Run } from './economySim';

const SEEDS = [1, 2, 3, 4, 5];
const CORES = 8;
const ENDLESS = 20;
const REPLAYS = 4;

const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
const minutes = (seconds: number) => (seconds / 60).toFixed(1);
const row = (cells: string[]) => `| ${cells.join(' | ')} |`;
const table = (head: string[], rows: string[][]) => [row(head), row(head.map(() => '---')), ...rows.map(row)].join('\n');

/**
 * How much faster the core you just broke would fall with the Dark Matter it paid: the same tier, played with
 * the save from before and from after that shatter.
 */
function speedUp(id: ArchetypeId, runs: Run[], prestige: number): number {
  const clear = (shatters: number) => mean(runs.map((r, k) => {
    const save = shatters === 0 ? newSave() : structuredClone(r.saves[shatters - 1]!);
    save.tier = prestige;
    return simulate(ARCHETYPES[id], { cores: 1, seed: SEEDS[k]!, save }).cores[0]?.seconds ?? Infinity;
  }));
  return clear(prestige - 1) / clear(prestige);
}

export function main() {
  const tiers = Array.from({ length: CORES }, (_, i) => i);
  const clear: string[][] = [], waits: string[][] = [], factors: string[][] = [], work: string[][] = [], deep: string[][] = [];
  const news: string[][] = [];
  let dark: number[] = [];
  for (const id of ARCHETYPE_IDS) {
    const { name } = ARCHETYPES[id];
    const runs = SEEDS.map((seed) => simulate(ARCHETYPES[id], { cores: ENDLESS, seed }));
    const per = (f: (c: Run['cores'][number]) => number) => tiers.map((i) => mean(runs.map((r) => (r.cores[i] ? f(r.cores[i]) : Infinity))));
    const seconds = per((c) => c.seconds);
    clear.push([name, ...seconds.map(minutes), minutes(seconds.reduce((a, b) => a + b, 0))]);
    waits.push([name, ...per((c) => c.longestWait / c.seconds).map((v) => `${Math.round(v * 100)}%`)]);
    factors.push([name, ...Array.from({ length: REPLAYS }, (_, i) => `${speedUp(id, runs, i + 1).toFixed(1)}x`)]);
    dark = per((c) => c.dark);
    const seconds20 = Array.from({ length: ENDLESS - CORES }, (_, i) => mean(runs.map((r) => r.cores[CORES + i]?.seconds ?? Infinity)));
    deep.push([name, ...seconds20.map(minutes)]);
    work.push(
      [`${name}: ranks bought`, ...per((c) => c.bought).map((v) => v.toFixed(0))],
      [`${name}: punches per minute`, ...per((c) => (c.punches / c.seconds) * 60).map((v) => v.toFixed(0))],
      [`${name}: detonations per minute`, ...per((c) => (c.detonations / c.seconds) * 60).map((v) => v.toFixed(1))],
    );
    const seen = new Set<string>();
    news.push([name, ...tiers.map((i) => {
      const fresh = (runs[0]!.cores[i]?.owned ?? []).filter((n) => !seen.has(n));
      fresh.forEach((n) => seen.add(n));
      return fresh.map((n) => NODE_BY_ID[n].name).join(', ') || '-';
    })]);
  }
  // Not a fourth style: the laser player as above, who throws one punch at a full core now and then.
  const variant = (label: string, more: Partial<Archetype>, careless = false, id: ArchetypeId = 'laser') => {
    const runs = SEEDS.map((seed) => simulate({ ...ARCHETYPES[id], ...more }, { cores: CORES, seed, careless }));
    const seconds = tiers.map((i) => mean(runs.map((r) => r.cores[i]?.seconds ?? Infinity)));
    return [label, ...seconds.map(minutes), minutes(seconds.reduce((a, b) => a + b, 0))];
  };
  const others = [
    variant('Seated laser, one punch every 15 s', { oddPunch: 15 }),
    variant('Seated laser, one punch every 30 s', { oddPunch: 30 }),
    ...ARCHETYPE_IDS.map((id) => variant(`${ARCHETYPES[id].name}, always buys the cheapest node`, {}, true, id)),
  ];
  const heads = tiers.map((i) => `T${i + 1} / P${i}`);
  console.log([
    `Every Core Shatter is a prestige and moves up one tier, so tier N is played at prestige N-1. Means of ${SEEDS.length} seeds.`,
    `### Minutes to clear\n\n${table(['Player', ...heads, 'Total'], clear)}`,
    `### Endless tiers, minutes to clear\n\n${table(['Player', ...Array.from({ length: ENDLESS - CORES }, (_, i) => `T${CORES + i + 1}`)], deep)}`,
    `### Variants, minutes to clear\n\n${table(['Player', ...heads, 'Total'], others)}`,
    `### What a core asks for\n\n${table(['', ...heads], work)}`,
    `### New keystones and synergies per core, seed 1\n\n${table(['Player', ...heads], news)}`,
    `### Longest wait between purchases, share of the core\n\n${table(['Player', ...heads], waits)}`,
    `### Speed-up from one prestige, same tier replayed\n\n${table(['Player', ...factors[0]!.slice(1).map((_, i) => `P${i} to P${i + 1}, on T${i + 1}`)], factors)}`,
    `### Dark Matter per shatter\n\n${table(heads, [dark.map(formatNumber)])}`,
  ].join('\n\n'));
}
