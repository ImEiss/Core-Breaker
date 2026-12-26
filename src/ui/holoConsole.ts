import * as THREE from 'three';
import {
  BEAM, UPGRADES, formatNumber, tierDef, upgradeCost, type Branch, type UpgradeDef, type UpgradeId,
} from '../config/balance';
import type { Effects } from '../game/fx';
import type { GameSim } from '../game/sim';
import { ERGONOMICS, type XrRig } from '../vr/xrRig';

export type Page = 'beam' | 'meta' | 'system';

export interface ConsoleActions {
  buy(id: UpgradeId): void;
  toggleMode(): void;
  recenter(): void;
  toggleMute(): void;
  exportSave(): void;
  resetSave(): void;
  exitVr(): void;
}

interface Region {
  x: number;
  y: number;
  w: number;
  h: number;
  run: () => void;
}

export const BRANCH_STYLE: Record<Branch, { title: string; sub: string; color: string }> = {
  kinetic: { title: 'KINETIC', sub: 'Brawler', color: '#ff9d5c' },
  beam: { title: 'BEAM', sub: 'Precision', color: '#5fe0ff' },
  swarm: { title: 'SWARM', sub: 'Automation', color: '#63f5b4' },
  meta: { title: 'DARK MATTER', sub: 'Permanent', color: '#cf95ff' },
};

const FONT = 'system-ui, "Segoe UI", Roboto, sans-serif';
const INK = '#eaf2ff';
const MUTED = '#93a4c4';
/** Pressing closer than this (meters) counts as a poke; backing out past RELEASE re-arms. */
const POKE = { press: 0.006, release: 0.022, maxSpeed: 1.1 };

/** One curved sheet with a canvas on it. Redraws only when its key changes. */
class Panel {
  readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  readonly g: CanvasRenderingContext2D;
  regions: Region[] = [];
  private texture: THREE.CanvasTexture;
  private key = '';

  constructor(
    readonly pxW: number, readonly pxH: number, readonly width: number, readonly bend: number,
    private keyOf: () => string, private draw: (p: Panel) => void,
  ) {
    const canvas = document.createElement('canvas');
    canvas.width = pxW;
    canvas.height = pxH;
    this.g = canvas.getContext('2d')!;
    this.texture = new THREE.CanvasTexture(canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 4;
    const height = (width * pxH) / pxW;
    const geo = new THREE.PlaneGeometry(width, height, 14, 1);
    const p = geo.attributes.position!;
    for (let i = 0; i < p.count; i++) {
      const a = p.getX(i) / bend;
      p.setXYZ(i, bend * Math.sin(a), p.getY(i), bend * (1 - Math.cos(a)));
    }
    geo.computeBoundingSphere();
    this.mesh = new THREE.Mesh(geo, new THREE.ShaderMaterial({
      uniforms: { uMap: { value: this.texture }, uHover: { value: new THREE.Vector4(0, 0, 0, 0) }, uPress: { value: 0 } },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap; uniform vec4 uHover; uniform float uPress; varying vec2 vUv;
        void main() {
          vec4 c = texture2D(uMap, vUv);
          vec2 in_ = step(uHover.xy, vUv) * step(vUv, uHover.zw);
          c.rgb += in_.x * in_.y * vec3(0.10, 0.16, 0.24) * (0.5 + uPress) * step(0.1, c.a);
          gl_FragColor = c;
          #include <colorspace_fragment>
        }`,
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
    }));
    this.mesh.renderOrder = 10;
  }

  get height() {
    return (this.width * this.pxH) / this.pxW;
  }

  /** Redraw if stale. True when a texture upload was spent this frame. */
  refresh(): boolean {
    const key = this.keyOf();
    if (key === this.key) return false;
    this.key = key;
    this.regions = [];
    this.g.clearRect(0, 0, this.pxW, this.pxH);
    this.draw(this);
    this.texture.needsUpdate = true;
    return true;
  }

  region(u: number, v: number): Region | null {
    const x = u * this.pxW, y = (1 - v) * this.pxH;
    return this.regions.find((r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) ?? null;
  }

  highlight(r: Region | null, press: number) {
    const u = this.mesh.material.uniforms;
    (u.uHover!.value as THREE.Vector4).set(
      r ? r.x / this.pxW : 2, r ? 1 - (r.y + r.h) / this.pxH : 2, r ? (r.x + r.w) / this.pxW : 2, r ? 1 - r.y / this.pxH : 2,
    );
    u.uPress!.value = press;
  }
}

// ---------------------------------------------------------------- canvas helpers

function box(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number, fill?: string, stroke?: string, line = 2) {
  g.beginPath();
  g.roundRect(x, y, w, h, r);
  if (fill) {
    g.fillStyle = fill;
    g.fill();
  }
  if (stroke) {
    g.lineWidth = line;
    g.strokeStyle = stroke;
    g.stroke();
  }
}

function text(
  g: CanvasRenderingContext2D, s: string, x: number, y: number, size: number, color = INK, weight = 500,
  align: CanvasTextAlign = 'left', maxWidth?: number,
) {
  g.font = `${weight} ${size}px ${FONT}`;
  g.textAlign = align;
  g.textBaseline = 'alphabetic';
  g.fillStyle = color;
  g.fillText(s, x, y, maxWidth);
}

function hexAlpha(hex: string, a: number) {
  return hex + Math.round(a * 255).toString(16).padStart(2, '0');
}

// ---------------------------------------------------------------- hints

/** One line on the status arc telling the player the most useful next thing. */
export function hintFor(sim: GameSim, vr: boolean): string {
  const s = sim.state;
  const d = s.data;
  const shop = vr ? 'poke or point and pull the trigger' : 'click it on the console or press Tab';
  if (sim.shattering) return 'CORE SHATTER';
  if (sim.overheated > 0) return 'Overheated! Release earlier, while your gauntlets glow gold';
  if (d.stats.punches < 6 && d.tier === 1) return vr ? 'Punch the core. Faster swings hit harder' : 'Click the core to punch. Hold for a heavier swing';
  if (!s.derived.lasers) {
    if (s.buyStatus('b_unlock') === 'ok') return `Dual Focus Lasers ready: ${shop}`;
    if (d.levels.k_velocity === 0 && s.buyStatus('k_velocity') === 'ok') return `Upgrade available: ${shop}`;
    if (sim.weakpoints.length) return 'Strike the glowing crystal for a massive crit';
    return `Lasers unlock at ${formatNumber(upgradeCost('b_unlock', 0))} shards`;
  }
  if (sim.inSweetSpot && (sim.firing[0] || sim.firing[1])) return 'SWEET SPOT: release now to vent a burst';
  if (d.stats.shatters > 0 && d.dark >= 5 && s.buyStatus('m_yield') === 'ok') return 'Spend Dark Matter: open DARK MATTER on the console';
  if (sim.core.shield > 0) return 'Shield up: fists and weakpoints break it fastest';
  if (d.levels.b_output === 0 && d.tier === 1) return vr ? 'Hold the triggers to fire. Release when gold' : 'Hold right mouse or E to fire. Release when gold';
  if (d.levels.s_drone === 0 && s.buyStatus('s_drone') === 'ok') return 'Your first Mining Drone is ready to buy';
  return '';
}

// ---------------------------------------------------------------- console

const ray = new THREE.Ray();
const caster = new THREE.Raycaster();
const local = new THREE.Vector3();
const facing = new THREE.Matrix4();

/** Turn a mesh's +Z toward a point given in its parent's space. (Object3D.lookAt wants world space.) */
function faceTo(mesh: THREE.Object3D, target: THREE.Vector3) {
  mesh.quaternion.setFromRotationMatrix(facing.lookAt(target, mesh.position, THREE.Object3D.DEFAULT_UP));
}

/** The lap deck: three upgrade panels, a control strip, and a status arc above the core. */
export class HoloConsole {
  readonly group = new THREE.Group();
  /** Turns about the core axis so the deck follows a player who walks around it. */
  private pivot = new THREE.Group();
  private panels: Record<'kinetic' | 'center' | 'swarm' | 'strip' | 'status', Panel>;
  private list: Panel[];
  private page: Page = 'beam';
  private resetArmedUntil = 0;
  private turn = 0;
  private turnTarget = 0;
  private refreshIndex = 0;
  private statusTimer = 0;
  private pokeArmed: [boolean, boolean] = [true, true];
  private pressGlow = 0;
  private cursors: [THREE.Mesh, THREE.Mesh];
  private funnel: THREE.Mesh;
  private hoverId = '';
  private notice = '';
  private noticeUntil = 0;
  onHover: () => void = () => {};
  onPoke: (hand: 0 | 1) => void = () => {};

  constructor(private sim: GameSim, private rig: XrRig, private fx: Effects, private act: ConsoleActions) {
    const branch = (b: () => Branch) => () => this.branchKey(b());
    const P = 0.37, bend = 0.55;
    this.panels = {
      kinetic: new Panel(1024, 740, P, bend, branch(() => 'kinetic'), (p) => this.drawBranch(p, 'kinetic')),
      center: new Panel(1024, 740, P, bend,
        () => this.page + (this.page === 'system' ? this.systemKey() : this.branchKey(this.page)),
        (p) => (this.page === 'system' ? this.drawSystem(p) : this.drawBranch(p, this.page))),
      swarm: new Panel(1024, 740, P, bend, branch(() => 'swarm'), (p) => this.drawBranch(p, 'swarm')),
      strip: new Panel(1024, 132, P, bend, () => `${this.page}${rig.mode}${this.metaReady()}`, (p) => this.drawStrip(p)),
      status: new Panel(1024, 300, 0.62, 1.1, () => this.statusKey(), (p) => this.drawStatus(p)),
    };
    this.list = Object.values(this.panels);
    for (const p of this.list) this.pivot.add(p.mesh);

    const dot = new THREE.RingGeometry(0.0035, 0.006, 20);
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, depthTest: false, side: THREE.DoubleSide });
    this.cursors = [new THREE.Mesh(dot, mat), new THREE.Mesh(dot, mat)];
    for (const c of this.cursors) {
      c.renderOrder = 40;
      c.visible = false;
      this.group.add(c);
    }
    // The collector every shard flies into.
    this.funnel = new THREE.Mesh(
      new THREE.TorusGeometry(0.026, 0.0035, 6, 28),
      new THREE.MeshBasicMaterial({ color: 0x9fe8ff, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    this.funnel.renderOrder = 9;
    this.pivot.add(this.funnel);
    this.group.add(this.pivot);
    rig.onLayout = () => this.layout();
    this.layout();
  }

  setNotice(s: string, seconds = 4) {
    this.notice = s;
    this.noticeUntil = performance.now() + seconds * 1000;
  }

  /** Little kick when shards land. */
  pulseCollector() {
    this.funnel.scale.setScalar(1.35);
  }

  /** Place panels for the current mode. Positions are in stage space with the player on +Z. */
  layout() {
    const { rig } = this;
    const { kinetic, center, swarm, strip, status } = this.panels;
    const core = rig.coreHeight;
    this.turn = this.turnTarget = 0;
    if (rig.presenting) {
      const e = ERGONOMICS[rig.mode];
      const eye = new THREE.Vector3(0, rig.eyeHeight, e.reach);
      const y = Math.max(0.35, rig.eyeHeight - e.deckDrop);
      const place = (p: Panel, angle: number, lift: number) => {
        p.mesh.scale.setScalar(1);
        p.mesh.position.set(Math.sin(angle) * e.deckReach, y + lift, e.reach - Math.cos(angle) * e.deckReach);
        faceTo(p.mesh, eye);
      };
      place(kinetic, -e.deckSpread, 0.06);
      place(center, 0, 0);
      place(swarm, e.deckSpread, 0.06);
      // The control strip sits on top of the right panel: below the center one it would be in the player's lap.
      strip.mesh.scale.setScalar(1);
      strip.mesh.quaternion.copy(swarm.mesh.quaternion);
      strip.mesh.position.set(0, (swarm.height + strip.height) / 2 + 0.008, 0).applyQuaternion(swarm.mesh.quaternion).add(swarm.mesh.position);
      status.mesh.scale.setScalar(1);
      status.mesh.position.set(0, core + 0.42, -0.22);
      faceTo(status.mesh, eye);
      this.funnel.position.set(0, center.height / 2 + 0.03, 0.01).applyQuaternion(center.mesh.quaternion).add(center.mesh.position);
      this.funnel.quaternion.copy(center.mesh.quaternion);
    } else {
      const face = (p: Panel, x: number, dy: number, z: number, s: number) => {
        p.mesh.scale.setScalar(s);
        p.mesh.position.set(x, core + dy, z);
        faceTo(p.mesh, new THREE.Vector3(0, core + 0.1, 1.6));
      };
      face(kinetic, -0.72, -0.05, 0.05, 1.5);
      face(swarm, 0.72, -0.05, 0.05, 1.5);
      face(center, 0, -0.47, 0.3, 1.2);
      face(strip, 0, -0.655, 0.37, 1.2);
      face(status, 0, 0.47, -0.1, 1.25);
      this.funnel.position.set(0, core - 0.29, 0.22);
      this.funnel.quaternion.identity();
    }
    this.pivot.rotation.y = 0;
    this.pivot.updateMatrixWorld(true);
    this.updateCollector();
  }

  private updateCollector() {
    this.fx.collector.value.copy(this.funnel.position).applyAxisAngle(THREE.Object3D.DEFAULT_UP, this.pivot.rotation.y);
  }

  /** Desktop press. True when something on the console took the click. */
  desktopClick(): boolean {
    const hit = this.cast(this.rig.hands[0].ray);
    if (!hit) return false;
    if (hit.region) this.press(hit.region);
    return true;
  }

  private press(r: Region) {
    this.pressGlow = 1;
    r.run();
  }

  private cast(stageRay: THREE.Ray): { panel: Panel; region: Region | null; point: THREE.Vector3 } | null {
    ray.copy(stageRay).applyMatrix4(this.rig.stage.matrixWorld);
    caster.ray.copy(ray);
    let best: { panel: Panel; region: Region | null; point: THREE.Vector3 } | null = null;
    let bestD = Infinity;
    for (const p of this.list) {
      if (p === this.panels.status) continue;
      const hit = caster.intersectObject(p.mesh, false)[0];
      if (!hit?.uv || hit.distance >= bestD) continue;
      bestD = hit.distance;
      best = { panel: p, region: p.region(hit.uv.x, hit.uv.y), point: hit.point };
    }
    return best;
  }

  /** Exact test of a fingertip against the curved sheets. */
  private poke(tip: THREE.Vector3): { panel: Panel; region: Region | null; depth: number } | null {
    for (const p of this.list) {
      if (p === this.panels.status) continue;
      local.copy(tip).applyMatrix4(this.rig.stage.matrixWorld);
      p.mesh.worldToLocal(local);
      const a = Math.atan2(local.x, p.bend - local.z);
      const depth = p.bend - Math.hypot(local.x, p.bend - local.z);
      const u = (a * p.bend) / p.width + 0.5, v = local.y / p.height + 0.5;
      if (u < 0 || u > 1 || v < 0 || v > 1 || depth > 0.09 || depth < -0.05) continue;
      return { panel: p, region: p.region(u, v), depth };
    }
    return null;
  }

  /** Runs input for both hands. Writes which hands are busy with the console into `uiHover`. */
  update(dt: number, uiHover: [boolean, boolean]) {
    this.follow(dt);
    this.funnel.scale.lerp(new THREE.Vector3(1, 1, 1), Math.min(1, dt * 10));
    this.pressGlow = Math.max(0, this.pressGlow - dt * 5);

    let hovered: { panel: Panel; region: Region } | null = null;
    for (let i = 0; i < 2; i++) {
      const h = this.rig.hands[i as 0 | 1];
      const cursor = this.cursors[i]!;
      cursor.visible = false;
      if (!h.active || (!this.rig.presenting && i === 1)) {
        uiHover[i] = !this.rig.presenting && uiHover[0];
        continue;
      }
      if (this.rig.presenting) {
        const near = this.poke(h.tip);
        if (near) {
          uiHover[i] = true;
          if (near.region) hovered = { panel: near.panel, region: near.region };
          if (near.depth > POKE.release) this.pokeArmed[i] = true;
          else if (near.depth < POKE.press && this.pokeArmed[i]) {
            this.pokeArmed[i] = false;
            // A fist passing through at punching speed must not go shopping.
            if (near.region && h.velocity.length() < POKE.maxSpeed) {
              this.press(near.region);
              this.onPoke(i as 0 | 1);
            }
          }
          continue;
        }
        this.pokeArmed[i] = true;
      }
      const hit = this.cast(h.ray);
      // A beam already firing keeps firing while it sweeps across the deck.
      const busy = this.sim.firing[i as 0 | 1];
      uiHover[i] = !!hit && !busy;
      if (!hit || busy) continue;
      if (hit.region) hovered = { panel: hit.panel, region: hit.region };
      if (this.rig.presenting) {
        cursor.visible = true;
        cursor.position.copy(this.rig.stage.worldToLocal(hit.point));
        hit.panel.mesh.getWorldQuaternion(cursor.quaternion).premultiply(this.rig.stage.quaternion.clone().invert());
        if (h.pressed && hit.region) {
          this.press(hit.region);
          this.onPoke(i as 0 | 1);
        }
      }
    }
    const id = hovered ? `${this.list.indexOf(hovered.panel)}:${hovered.region.x}:${hovered.region.y}` : '';
    if (id && id !== this.hoverId) this.onHover();
    this.hoverId = id;
    for (const p of this.list) p.highlight(hovered?.panel === p ? hovered.region : null, this.pressGlow);
    if (!this.rig.presenting) this.rig.desktop.setCursor(hovered ? 'pointer' : 'grab');

    this.redraw(dt);
  }

  /** At most one panel texture is uploaded per frame, so buying something never causes a hitch. */
  private redraw(dt: number) {
    this.statusTimer -= dt;
    for (let k = 0; k < this.list.length; k++) {
      const p = this.list[(this.refreshIndex + k) % this.list.length]!;
      if (p === this.panels.status) {
        if (this.statusTimer > 0) continue;
        if (p.refresh()) {
          this.statusTimer = 0.1;
          this.refreshIndex = (this.refreshIndex + k + 1) % this.list.length;
          return;
        }
      } else if (p.refresh()) {
        this.refreshIndex = (this.refreshIndex + k + 1) % this.list.length;
        return;
      }
    }
  }

  private follow(dt: number) {
    const head = this.rig.head;
    const bearing = Math.atan2(head.x, head.z);
    if (!this.rig.presenting) this.turn = this.turnTarget = bearing;
    else if (this.rig.mode === 'standing' && Math.hypot(head.x, head.z) > 0.35) {
      // Lazy follow: the deck stays put for small steps and swings round when you circle the core.
      const off = Math.atan2(Math.sin(bearing - this.turnTarget), Math.cos(bearing - this.turnTarget));
      if (Math.abs(off) > 0.6) this.turnTarget = this.turnTarget + off;
      this.turn += (this.turnTarget - this.turn) * Math.min(1, dt * 4);
    }
    if (this.pivot.rotation.y !== this.turn) {
      this.pivot.rotation.y = this.turn;
      this.pivot.updateMatrixWorld(true);
      this.updateCollector();
    }
  }

  // ------------------------------------------------------------ drawing

  private metaReady(): boolean {
    return UPGRADES.some((u) => u.branch === 'meta' && this.sim.state.buyStatus(u.id) === 'ok');
  }

  /** Redraw key: levels, statuses and progress in 5% steps, not every shard. */
  private branchKey(b: Branch): string {
    const s = this.sim.state;
    let k = b;
    for (const u of UPGRADES) {
      if (u.branch !== b) continue;
      const level = s.data.levels[u.id];
      const wallet = b === 'meta' ? s.data.dark : s.data.shards;
      (k as string) += `|${level}${s.buyStatus(u.id)}${Math.floor(Math.min(1, wallet / upgradeCost(u.id, level)) * 20)}`;
    }
    return k;
  }

  private frame(p: Panel, color: string) {
    const { g, pxW: w, pxH: h } = p;
    box(g, 3, 3, w - 6, h - 6, 34, 'rgba(7, 12, 28, 0.88)', hexAlpha(color, 0.55), 3);
  }

  private drawBranch(p: Panel, b: Branch) {
    const g = p.g;
    const style = BRANCH_STYLE[b];
    this.frame(p, style.color);
    text(g, style.title, 40, 66, 44, style.color, 800);
    text(g, style.sub, p.pxW - 40, 64, 32, MUTED, 500, 'right');
    const defs = UPGRADES.filter((u) => u.branch === b);
    const top = 92, gap = 10;
    const rowH = (p.pxH - top - 24 - gap * (defs.length - 1)) / defs.length;
    defs.forEach((u, i) => this.drawRow(p, u, 24, top + i * (rowH + gap), p.pxW - 48, rowH, style.color));
  }

  private drawRow(p: Panel, u: UpgradeDef, x: number, y: number, w: number, h: number, color: string) {
    const g = p.g;
    const s = this.sim.state;
    const level = s.data.levels[u.id];
    const status = s.buyStatus(u.id);
    const cost = upgradeCost(u.id, level);
    const wallet = u.branch === 'meta' ? s.data.dark : s.data.shards;
    const ok = status === 'ok';
    box(g, x, y, w, h, 20, ok ? hexAlpha(color, 0.17) : 'rgba(255,255,255,0.045)', ok ? color : 'rgba(255,255,255,0.10)', ok ? 3 : 2);
    const dim = status === 'locked' ? 0.45 : 1;
    g.globalAlpha = dim;
    const buttonW = 236;
    const textW = w - buttonW - 60;
    const mid = y + h / 2;
    text(g, u.name, x + 24, mid - 16, 38, INK, 700, 'left', textW - 110);
    g.font = `700 38px ${FONT}`;
    const nameW = Math.min(textW - 110, g.measureText(u.name).width);
    if (u.max > 1) text(g, `Lv ${level}`, x + 40 + nameW, mid - 16, 28, color, 600);
    text(g, u.desc, x + 24, mid + 18, 26, MUTED, 500, 'left', textW);
    const effect = status === 'maxed' ? u.effect(level) : `${u.effect(level)}  \u2192  ${u.effect(level + 1)}`;
    text(g, effect, x + 24, mid + 50, 26, ok ? INK : '#c3cee4', 600, 'left', textW);

    const bx = x + w - buttonW - 14, bh = Math.min(84, h - 24), by = mid - bh / 2;
    box(g, bx, by, buttonW, bh, 16, ok ? color : 'rgba(255,255,255,0.06)');
    if (status === 'poor' && Number.isFinite(cost)) {
      g.save();
      g.beginPath();
      g.roundRect(bx, by, buttonW, bh, 16);
      g.clip();
      g.fillStyle = hexAlpha(color, 0.3);
      g.fillRect(bx, by, buttonW * Math.min(1, wallet / cost), bh);
      g.restore();
    }
    const label = status === 'maxed' ? (u.max === 1 ? 'ONLINE' : 'MAX') : status === 'locked' ? 'LOCKED' : formatNumber(cost);
    text(g, label, bx + buttonW / 2, by + bh / 2 + 14, 40, ok ? '#06101f' : INK, 800, 'center', buttonW - 20);
    g.globalAlpha = 1;
    p.regions.push({ x, y, w, h, run: () => this.act.buy(u.id) });
  }

  private button(p: Panel, x: number, y: number, w: number, h: number, label: string, on: boolean, color: string, run: () => void, size = 34) {
    box(p.g, x, y, w, h, 20, on ? hexAlpha(color, 0.35) : 'rgba(255,255,255,0.07)', on ? color : 'rgba(255,255,255,0.22)', 3);
    text(p.g, label, x + w / 2, y + h / 2 + size * 0.35, size, INK, 700, 'center', w - 24);
    p.regions.push({ x, y, w, h, run });
  }

  setPage(page: Page) {
    this.page = this.page === page ? 'beam' : page;
  }

  private drawStrip(p: Panel) {
    this.frame(p, '#7f93bd');
    const meta = BRANCH_STYLE.meta.color;
    const y = 18, h = 96, gap = 14, w = (1024 - 40 - gap * 3) / 4;
    const at = (i: number) => 20 + i * (w + gap);
    this.button(p, at(0), y, w, h, this.rig.mode === 'seated' ? 'Seated' : 'Standing', false, '#7fb4ff', this.act.toggleMode);
    this.button(p, at(1), y, w, h, 'Recenter', false, '#7fb4ff', this.act.recenter);
    this.button(p, at(2), y, w, h, this.metaReady() ? 'Dark Matter \u25cf' : 'Dark Matter', this.page === 'meta', meta, () => this.setPage('meta'));
    this.button(p, at(3), y, w, h, 'System', this.page === 'system', '#7fb4ff', () => this.setPage('system'));
  }

  private get resetArmed() {
    return performance.now() < this.resetArmedUntil;
  }

  private systemKey() {
    const d = this.sim.state.data;
    return `${this.rig.mode}${d.settings.muted}${this.resetArmed}${this.rig.presenting}${Math.floor(d.stats.playTime / 5)}`;
  }

  private drawSystem(p: Panel) {
    const d = this.sim.state.data;
    this.frame(p, '#7fb4ff');
    text(p.g, 'SYSTEM', 40, 66, 44, '#9fc4ff', 800);
    const w = 460, h = 110, x1 = 40, x2 = 524;
    this.button(p, x1, 100, w, h, this.rig.mode === 'seated' ? 'Switch to standing' : 'Switch to seated', false, '#7fb4ff', this.act.toggleMode);
    this.button(p, x2, 100, w, h, 'Recenter height', false, '#7fb4ff', this.act.recenter);
    this.button(p, x1, 230, w, h, d.settings.muted ? 'Sound: off' : 'Sound: on', !d.settings.muted, '#63f5b4', this.act.toggleMute);
    this.button(p, x2, 230, w, h, 'Export save', false, '#7fb4ff', this.act.exportSave);
    this.button(p, x1, 360, w, h, this.resetArmed ? 'Press again to erase' : 'Reset save', this.resetArmed, '#ff6b6b', () => {
      if (this.resetArmed) {
        this.resetArmedUntil = 0;
        this.act.resetSave();
      } else this.resetArmedUntil = performance.now() + 4000;
    });
    if (this.rig.presenting) this.button(p, x2, 360, w, h, 'Exit VR', false, '#7fb4ff', this.act.exitVr);
    const t = d.stats.playTime;
    const lines = [
      `Played ${Math.floor(t / 3600)}h ${Math.floor((t / 60) % 60)}m     Cores shattered ${d.stats.shatters}`,
      `Punches ${formatNumber(d.stats.punches)}     Weakpoints ${formatNumber(d.stats.weakpoints)}     Best streak ${d.stats.bestCombo}`,
      'Saves automatically every 10 seconds',
    ];
    lines.forEach((l, i) => text(p.g, l, 40, 540 + i * 52, 30, i === 2 ? MUTED : INK, 500, 'left', 944));
  }

  private currentHint() {
    return performance.now() < this.noticeUntil ? this.notice : hintFor(this.sim, this.rig.presenting);
  }

  private statusKey() {
    const { sim } = this;
    const c = sim.core;
    const s = sim.state;
    return [
      formatNumber(s.data.shards), s.data.dark, c.def.tier, c.layer, Math.ceil(c.layerFraction * 200),
      Math.ceil((c.shield / (c.shieldMax || 1)) * 50), Math.round(sim.heat * 40), sim.overheated > 0, sim.combo, this.currentHint(),
    ].join('|');
  }

  private drawStatus(p: Panel) {
    const { g } = p;
    const { sim } = this;
    const { data, derived } = sim.state;
    const def = sim.shattering ? tierDef(Math.max(1, data.tier - 1)) : sim.core.def;
    const accent = '#' + new THREE.Color(def.palette.accent).getHexString();
    this.frame(p, accent);
    text(g, formatNumber(data.shards), 40, 64, 54, INK, 800, 'left', 270);
    text(g, 'shards', 40, 96, 26, MUTED, 600);
    text(g, `Tier ${def.tier}`, 512, 48, 30, MUTED, 600, 'center');
    text(g, def.name, 512, 90, 40, accent, 700, 'center', 380);
    if (data.dark > 0 || data.stats.shatters > 0) {
      text(g, formatNumber(data.dark), 984, 64, 54, BRANCH_STYLE.meta.color, 800, 'right', 270);
      text(g, 'dark matter', 984, 96, 26, MUTED, 600, 'right');
    }

    // One segment per armor layer plus the reactor.
    const c = sim.core;
    const n = c.layerCount + 1, gap = 10, segW = (944 - gap * (n - 1)) / n;
    for (let i = 0; i < n; i++) {
      const x = 40 + i * (segW + gap);
      box(g, x, 112, segW, 34, 10, 'rgba(255,255,255,0.09)');
      const left = sim.shattering ? 0 : i < c.layer ? 0 : i > c.layer ? 1 : c.layerFraction;
      if (left > 0) box(g, x, 112, Math.max(12, segW * left), 34, 10, i === n - 1 ? accent : i === c.layer ? '#e8eefc' : 'rgba(232,238,252,0.4)');
      if (i === c.layer && c.shield > 0 && !sim.shattering) box(g, x, 112, Math.max(12, (segW * c.shield) / c.shieldMax), 34, 10, undefined, accent, 6);
    }

    if (derived.lasers) {
      text(g, 'Heat', 40, 192, 28, MUTED, 600);
      const x = 116, wBar = 520;
      box(g, x, 170, wBar, 24, 8, 'rgba(255,255,255,0.09)');
      const s0 = derived.sweetStart;
      box(g, x + wBar * s0, 170, wBar * (BEAM.sweetEnd - s0), 24, 4, 'rgba(255,210,77,0.4)');
      const color = sim.overheated > 0 ? '#ff4a2a' : sim.inSweetSpot ? '#ffd24d' : '#5fe0ff';
      if (sim.heat > 0.01) box(g, x, 170, Math.max(8, wBar * sim.heat), 24, 8, color);
    }
    if (derived.comboMax > 0) {
      const t = sim.combo > 0 ? `Streak ${sim.combo}  +${Math.round(sim.comboBonus * 100)}%` : 'Streak 0';
      text(g, t, 984, 194, 34, sim.combo > 0 ? BRANCH_STYLE.kinetic.color : MUTED, 700, 'right');
    }
    const hint = this.currentHint();
    if (hint) text(g, hint, 512, 258, 34, '#ffe6a8', 600, 'center', 944);
  }
}
