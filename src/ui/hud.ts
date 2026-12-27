import { formatNumber } from '../config/balance';
import { BRANCHES, BRANCH_NODES, NODE_BY_ID, nodeCost, visibility, type NodeId } from '../config/skillTree';
import type { GameSim } from '../game/sim';
import { decodeSave, type SaveData } from '../game/state';
import { BRANCH_STYLE, bulkLabel, needs, type ConsoleActions } from './holoConsole';

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};

/** Flat overlay for the browser: enter VR, readouts, and a Tab drawer that mirrors the 3D console. */
export class Hud {
  private root = el('div', 'hud');
  private drawer = el('aside', 'drawer');
  private wallet = el('div', 'wallet');
  private vr = el('button', 'vr', 'Enter VR');
  private vrNote = el('span', 'note');
  private bulk = el('button', '', '');
  private mode = el('button', '', '');
  private mute = el('button', '', '');
  private stats = el('div', 'stats');
  private rows: Array<{ id: NodeId; button: HTMLButtonElement; level: HTMLElement; effect: HTMLElement; cost: HTMLElement }> = [];
  private timer = 0;
  private open = false;

  constructor(
    private sim: GameSim, private act: ConsoleActions & { enterVr(): void; importSave(s: SaveData): void },
    private showStats: boolean,
  ) {
    const bar = el('div', 'bar');
    const shop = el('button', '', 'Upgrades (Tab)');
    shop.onclick = () => this.toggle();
    this.vr.hidden = true;
    this.vr.onclick = () => act.enterVr();
    this.mode.onclick = act.toggleMode;
    this.mute.onclick = act.toggleMute;
    bar.append(this.vr, this.vrNote, shop, this.mode, this.mute);

    const keys = el('div', 'keys', 'Click or Space: punch\nHold click: heavier punch\nRight mouse or E: lasers\nDrag: orbit, wheel: zoom\nR: recenter');
    this.root.append(bar, keys, this.drawer, this.stats);
    this.stats.hidden = !showStats;
    this.buildDrawer();
    document.body.append(this.root);
    // Buttons must not keep focus, or Space would press them again instead of punching.
    this.root.addEventListener('click', (e) => (e.target as HTMLElement).closest('button')?.blur());
    this.refresh();
  }

  setVrSupport(supported: boolean) {
    this.vr.hidden = !supported;
    this.vrNote.textContent = supported ? '' : 'Desktop preview. Open this page in the Quest browser to play in VR';
  }

  setError(message: string) {
    this.vrNote.textContent = message;
  }

  setVisible(v: boolean) {
    this.root.hidden = !v;
  }

  toggle() {
    this.open = !this.open;
    this.drawer.classList.toggle('open', this.open);
    this.drawer.inert = !this.open;
    this.refresh();
  }

  private buildDrawer() {
    this.drawer.inert = true;
    this.bulk.onclick = () => {
      this.act.cycleBulk();
      this.refresh();
    };
    this.drawer.append(this.wallet, this.bulk);
    for (const b of BRANCHES) {
      const section = el('section');
      section.style.setProperty('--c', BRANCH_STYLE[b].color);
      section.append(el('h2', '', `${BRANCH_STYLE[b].title}`));
      for (const u of BRANCH_NODES[b]) {
        const button = el('button', 'row');
        const main = el('span', 'main'), name = el('strong', u.isKeystone ? 'keystone' : '', u.name), level = el('em'), effect = el('small'), cost = el('span', 'cost');
        button.title = u.description;
        name.append(level);
        main.append(name, el('small', '', u.description), effect);
        button.append(main, cost);
        button.onclick = () => this.act.buy(u.id);
        section.append(button);
        this.rows.push({ id: u.id, button, level, effect, cost });
      }
      this.drawer.append(section);
    }

    const save = el('section');
    save.append(el('h2', '', 'SAVE'));
    const area = el('textarea');
    area.placeholder = 'Paste an exported save here, then press Import';
    area.setAttribute('aria-label', 'Save text');
    const line = el('div', 'line');
    const exp = el('button', '', 'Export'), imp = el('button', '', 'Import'), reset = el('button', 'danger', 'Reset');
    exp.onclick = () => this.act.exportSave();
    imp.onclick = () => {
      const s = decodeSave(area.value);
      if (s) {
        this.act.importSave(s);
        area.value = '';
        area.placeholder = 'Save imported';
      } else {
        area.value = '';
        area.placeholder = 'That text is not a Core Breaker save';
      }
    };
    let armed = 0;
    reset.onclick = () => {
      if (performance.now() < armed) {
        armed = 0;
        reset.textContent = 'Reset';
        this.act.resetSave();
        return;
      }
      armed = performance.now() + 4000;
      reset.textContent = 'Press again to erase';
      setTimeout(() => (reset.textContent = 'Reset'), 4000);
    };
    line.append(exp, imp, reset);
    save.append(area, line);
    this.drawer.append(save);
  }

  update(dt: number, stats: () => string) {
    if (this.root.hidden || (this.timer -= dt) > 0) return;
    this.timer = 0.2;
    this.refresh();
    if (this.showStats) this.stats.textContent = stats();
  }

  private refresh() {
    const s = this.sim.state;
    this.mode.textContent = s.data.settings.mode === 'seated' ? 'Seated' : 'Standing';
    this.mute.textContent = s.data.settings.muted ? 'Sound off' : 'Sound on';
    if (!this.open) return;
    this.bulk.textContent = bulkLabel(this.act.bulk);
    this.wallet.textContent = `${formatNumber(s.data.shards)} shards` + (s.data.stats.shatters > 0 ? `   ${formatNumber(s.data.dark)} dark matter` : '');
    for (const r of this.rows) {
      const u = NODE_BY_ID[r.id];
      r.button.hidden = visibility(s.data.levels, r.id) === 'hidden';
      if (r.button.hidden) continue;
      const level = s.data.levels[r.id];
      const status = s.buyStatus(r.id);
      r.button.dataset.status = status;
      r.button.disabled = status !== 'ok';
      r.level.textContent = u.maxRank > 1 ? ` ${level} / ${u.maxRank}` : '';
      r.effect.textContent = status === 'locked' ? needs(s.data.levels, u) : status === 'maxed' ? u.effect(level) : `${u.effect(level)} \u2192 ${u.effect(level + 1)}`;
      r.cost.textContent = status === 'maxed' ? (u.maxRank === 1 ? 'ONLINE' : 'MAX') : status === 'locked' ? 'LOCKED' : formatNumber(nodeCost(r.id, level));
    }
  }
}
