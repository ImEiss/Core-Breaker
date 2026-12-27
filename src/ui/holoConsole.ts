import * as THREE from 'three';
import { VOLUME_MAX, type AudioSettings, type Volume } from '../audio/audioSettings';
import { BEAM, formatMult, formatNumber, legacyStrength, tierDef } from '../config/balance';
import {
  BRANCH_NODES, missingParents, nodeCost, visibility, type Branch, type Levels, type NodeId, type SkillNode,
} from '../config/skillTree';
import { MILESTONES, milestoneEffect, type MilestoneDef } from '../config/milestones';
import type { Effects } from '../game/fx';
import { prestigePreview } from '../game/prestigePreview';
import type { GameSim } from '../game/sim';
import { HAPTIC_LEVELS, LIMITS, type HapticLevel, type StepKey } from '../vr/calibrationStore';
import type { XrRig } from '../vr/xrRig';

export type Page = 'beam' | 'synergy' | 'darkMatter' | 'settings' | 'sound' | 'system';

export interface ConsoleActions {
  /** Buys up to `bulk` ranks. */
  buy(id: NodeId): void;
  /** Ranks per press: 1, 10 or Infinity. */
  bulk: number;
  cycleBulk(): void;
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
  synergy: { title: 'SYNERGY', sub: 'Two trees at once', color: '#ffd24d' },
  darkMatter: { title: 'DARK MATTER', sub: 'Permanent', color: '#cf95ff' },
};

const KEYSTONE_COLOR = '#ffd24d';
const FONT = 'system-ui, "Segoe UI", Roboto, sans-serif';
const INK = '#eaf2ff';
const MUTED = '#93a4c4';
/** Pressing closer than this (meters) counts as a poke; backing out past RELEASE re-arms. */
const POKE = { press: 0.006, release: 0.022, maxSpeed: 1.1 };

/** More upgrades than this do not fit one panel at a readable size, so the branch gets pages. */
const ROWS_PER_PAGE = 5;

/** The first-time guide. Each step ends when the save shows it was done. */
const GUIDE: ReadonlyArray<{ text: string; done(sim: GameSim): boolean; ready(sim: GameSim): boolean }> = [
  {
    text: '1. Punch the Core or aim for glowing Weakpoints',
    done: ({ state: { data } }) => data.stats.punches >= 3 || data.stats.weakpoints > 0,
    ready: () => true,
  },
  {
    text: '2. Unlock Dual Lasers or Drones on your console',
    done: ({ state }) => state.derived.lasers || state.data.levels.s_drone > 0,
    ready: ({ state }) => state.buyStatus('b_unlock') === 'ok' || state.buyStatus('s_drone') === 'ok',
  },
  {
    text: '3. Shatter the Core to earn permanent Dark Matter',
    done: ({ state }) => state.data.stats.shatters > 0,
    ready: ({ core }) => core.atReactor,
  },
];
/** Seconds. A step glows for `glow`, then rests dimmed until it can be done; a finished step shows its tick for `tick`. */
const GUIDE_TIME = { read: 3, glow: 12, tick: 1.8 };
/** Seconds each earned milestone stays up, with a fade at both ends, and how many may queue before they are summed up as one. */
const MILESTONE_TIME = 2.5;
const MILESTONE_FADE = 0.4;
const MILESTONE_QUEUE = 3;
const MILESTONE_COLOR = '#ffd24d';
const GUIDE_COLOR = '#5fe0ff';
const DONE_COLOR = '#63f5b4';

export const bulkLabel = (n: number) => `Buy ${Number.isFinite(n) ? `x${n}` : 'max'}`;
/** What a silhouette still waits for, for example "Needs Prism Split + Mining Drones". */
export const needs = (levels: Levels, n: SkillNode) => `Needs ${missingParents(levels, n.id).map((p) => p.name).join(' + ')}`;

/** One curved sheet with a canvas on it. Redraws only when its key changes. */
class Panel {
  readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  readonly g: CanvasRenderingContext2D;
  regions: Region[] = [];
  private texture: THREE.CanvasTexture;
  private key = '';
  /** Panels that only inform let the pointer and the fists through. */
  interactive = true;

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
      uniforms: { uMap: { value: this.texture }, uHover: { value: new THREE.Vector4(0, 0, 0, 0) }, uPress: { value: 0 }, uFade: { value: 1 }, uGlow: { value: 1 } },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap; uniform vec4 uHover; uniform float uPress, uFade, uGlow; varying vec2 vUv;
        void main() {
          vec4 c = texture2D(uMap, vUv);
          vec2 in_ = step(uHover.xy, vUv) * step(vUv, uHover.zw);
          c.rgb += in_.x * in_.y * vec3(0.10, 0.16, 0.24) * (0.5 + uPress) * step(0.1, c.a);
          c.rgb *= uGlow;
          c.a *= uFade;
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

  /** Opacity and brightness, without a texture upload. A fully faded panel costs no draw call. */
  light(fade: number, glow: number) {
    this.mesh.visible = fade > 0.01;
    this.mesh.material.uniforms.uFade!.value = fade;
    this.mesh.material.uniforms.uGlow!.value = glow;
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
    return `Lasers unlock at ${formatNumber(nodeCost('b_unlock', 0))} shards`;
  }
  if (sim.coreHeat >= 1 && d.stats.shatters < 3) return vr ? 'Core Heat is full: punch now to detonate it' : 'Core Heat is full: click the core to detonate it';
  if (sim.inSweetSpot && (sim.firing[0] || sim.firing[1])) return 'SWEET SPOT: release now to vent a burst';
  if (d.stats.shatters > 0 && d.dark >= 5 && s.buyStatus('m_yield') === 'ok') return 'Spend Dark Matter: open DARK MATTER on the console';
  if (sim.core.shield > 0) return sim.core.shieldRecovering ? 'The shield is recovering: keep hitting it' : 'Shield up: fists and weakpoints break it fastest';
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
  private panels: Record<'kinetic' | 'center' | 'swarm' | 'strip' | 'status' | 'perf' | 'guide', Panel>;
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
  /** Milestones waiting for their turn on the status arc; the first is the one showing. */
  private earned: MilestoneDef[] = [];
  private earnedAge = 0;
  /** Page of each branch's list, so the side panels and the center turn on their own. */
  private branchPage: Record<Branch, number> = { kinetic: 0, beam: 0, swarm: 0, synergy: 0, darkMatter: 0 };
  /** Current step of the first-time guide, or -1 when it is over. */
  private guideStep = -1;
  private guideAge = 0;
  /** Seconds since the current step was completed, or -1. */
  private guideDone = -1;
  private guideFade = 0;
  onHover: () => void = () => {};
  onPoke: (hand: 0 | 1) => void = () => {};
  /** After any button ran, wherever the press came from. */
  onPress: () => void = () => {};

  constructor(private sim: GameSim, private rig: XrRig, private fx: Effects, private act: ConsoleActions, private audio: AudioSettings) {
    const branch = (b: () => Branch) => () => this.branchKey(b());
    const P = 0.37, bend = 0.55;
    this.panels = {
      kinetic: new Panel(1024, 740, P, bend, branch(() => 'kinetic'), (p) => this.drawBranch(p, 'kinetic')),
      center: new Panel(1024, 740, P, bend,
        () => this.page + this.centerKey(), (p) => this.drawCenter(p)),
      swarm: new Panel(1024, 740, P, bend, branch(() => 'swarm'), (p) => this.drawBranch(p, 'swarm')),
      strip: new Panel(1024, 132, P, bend, () => `${this.page}${rig.mode}${this.ready('darkMatter')}${this.ready('synergy')}`, (p) => this.drawStrip(p)),
      status: new Panel(1024, 300, 0.62, 1.1, () => this.statusKey(), (p) => this.drawStatus(p)),
      perf: new Panel(512, 72, P / 2, bend, () => this.perfKey(), (p) => this.drawPerf(p)),
      guide: new Panel(1024, 128, 0.56, 1.1, () => `${this.guideStep}${this.guideDone >= 0}`, (p) => this.drawGuide(p)),
    };
    this.panels.status.interactive = this.panels.perf.interactive = this.panels.guide.interactive = false;
    this.panels.perf.mesh.visible = false;
    this.panels.guide.light(0, 1);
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
    rig.onTune = () => this.place();
    this.layout();
    // Also fires when a save is reset or imported.
    sim.on('coreReady', () => this.startGuide());
    sim.state.on('milestone', (m) => this.earned.push(m));
    this.startGuide();
  }

  setNotice(s: string, seconds = 4) {
    this.notice = s;
    this.noticeUntil = performance.now() + seconds * 1000;
  }

  /** Little kick when shards land. */
  pulseCollector() {
    this.funnel.scale.setScalar(1.35);
  }

  /** Place the deck for a player who was just recentered. */
  layout() {
    this.turn = this.turnTarget = 0;
    this.place();
  }

  /** Place panels for the current mode and comfort settings. Positions are in stage space with the player on +Z. */
  private place() {
    const { rig } = this;
    const { kinetic, center, swarm, strip, status, perf, guide } = this.panels;
    const core = rig.coreHeight;
    const { deckTilt, deckHeight } = rig.calibration.fit(rig.mode);
    const tilt = -THREE.MathUtils.degToRad(deckTilt);
    // Small panels ride on the top edge of a big one.
    const onTop = (p: Panel, base: Panel, gap: number) => {
      const s = base.mesh.scale.x;
      p.mesh.scale.setScalar(s);
      p.mesh.quaternion.copy(base.mesh.quaternion);
      p.mesh.position.set(0, ((base.height + p.height) / 2 + gap) * s, 0).applyQuaternion(base.mesh.quaternion).add(base.mesh.position);
    };
    if (rig.presenting) {
      const e = rig.ergonomics;
      const eye = new THREE.Vector3(0, rig.eyeHeight, e.reach);
      const y = Math.max(0.35, rig.eyeHeight - e.deckDrop);
      const place = (p: Panel, angle: number, lift: number) => {
        p.mesh.scale.setScalar(1);
        p.mesh.position.set(Math.sin(angle) * e.deckReach, y + lift, e.reach - Math.cos(angle) * e.deckReach);
        faceTo(p.mesh, eye);
        p.mesh.rotateX(tilt);
      };
      place(kinetic, -e.deckSpread, 0.06);
      place(center, 0, 0);
      place(swarm, e.deckSpread, 0.06);
      // The control strip sits on top of the right panel: below the center one it would be in the player's lap.
      onTop(strip, swarm, 0.008);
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
      const deck = (p: Panel, x: number, dy: number, z: number, s: number) => {
        face(p, x, dy + deckHeight, z, s);
        p.mesh.rotateX(tilt);
      };
      deck(kinetic, -0.72, -0.05, 0.05, 1.5);
      deck(swarm, 0.72, -0.05, 0.05, 1.5);
      deck(center, 0, -0.47, 0.3, 1.2);
      deck(strip, 0, -0.655, 0.37, 1.2);
      face(status, 0, 0.445, -0.1, 1.25);
      this.funnel.position.set(0, core - 0.29, 0.22);
      this.funnel.quaternion.identity();
    }
    onTop(perf, kinetic, 0.008);
    onTop(guide, status, 0.002);
    this.applyTurn();
  }

  private applyTurn() {
    this.pivot.rotation.y = this.rig.deckTurn = this.turn;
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
    this.onPress();
  }

  private cast(stageRay: THREE.Ray): { panel: Panel; region: Region | null; point: THREE.Vector3 } | null {
    ray.copy(stageRay).applyMatrix4(this.rig.stage.matrixWorld);
    caster.ray.copy(ray);
    let best: { panel: Panel; region: Region | null; point: THREE.Vector3 } | null = null;
    let bestD = Infinity;
    for (const p of this.list) {
      if (!p.interactive) continue;
      const hit = caster.intersectObject(p.mesh, false)[0];
      if (!hit?.uv || hit.distance >= bestD) continue;
      bestD = hit.distance;
      best = { panel: p, region: p.region(hit.uv.x, hit.uv.y), point: hit.point };
    }
    return best;
  }

  /**
   * Exact test of a fingertip against the curved sheets. A finger that has just pressed is followed
   * further behind the sheet: a setting can move the deck toward the player, and pulling the finger
   * back out must not press again.
   */
  private poke(tip: THREE.Vector3, armed: boolean): { panel: Panel; region: Region | null; depth: number } | null {
    for (const p of this.list) {
      if (!p.interactive) continue;
      local.copy(tip).applyMatrix4(this.rig.stage.matrixWorld);
      p.mesh.worldToLocal(local);
      const a = Math.atan2(local.x, p.bend - local.z);
      const depth = p.bend - Math.hypot(local.x, p.bend - local.z);
      const u = (a * p.bend) / p.width + 0.5, v = local.y / p.height + 0.5;
      if (u < 0 || u > 1 || v < 0 || v > 1 || depth > 0.09 || depth < (armed ? -0.05 : -0.14)) continue;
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
        const near = this.poke(h.tip, this.pokeArmed[i as 0 | 1]);
        if (near) {
          uiHover[i] = true;
          if (near.region) hovered = { panel: near.panel, region: near.region };
          if (near.depth > POKE.release) this.pokeArmed[i] = true;
          else if (near.depth < POKE.press && this.pokeArmed[i]) {
            this.pokeArmed[i] = false;
            // A fist passing through at punching speed must not go shopping.
            // Hand velocity carries the punch sensitivity, which must not change how poking feels.
            if (near.region && h.velocity.length() < POKE.maxSpeed * this.rig.calibration.punch) {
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

    this.panels.perf.mesh.visible = this.rig.calibration.perfHud;
    this.updateGuide(dt);
    this.updateMilestones(dt);
    this.redraw(dt);
  }

  // ------------------------------------------------------------ milestones

  private updateMilestones(dt: number) {
    // Forget any that a reset or an import took away again.
    const owned = this.sim.state.data.milestones;
    if (this.earned.some((m) => !owned.includes(m.id))) this.earned = this.earned.filter((m) => owned.includes(m.id));
    if (!this.earned.length) return;
    this.earnedAge += dt;
    if (this.earnedAge < MILESTONE_TIME) return;
    this.earnedAge = 0;
    if (this.earned.length > MILESTONE_QUEUE) this.earned = [];
    else this.earned.shift();
  }

  private milestoneText(): string {
    const m = this.earned[0];
    if (!m) return '';
    // An older save can earn many at once; a minute of them in a row would bury every hint.
    if (this.earned.length > MILESTONE_QUEUE) return `${this.earned.length} milestones earned`;
    return `Milestone: ${m.name}   ${milestoneEffect(m, legacyStrength(this.sim.state.data.levels.m_legacy))}`;
  }

  /** 0..1 in tenths, so a fade costs a handful of canvas uploads rather than one per frame. */
  private milestoneAlpha(): number {
    if (!this.earned.length) return 0;
    const edge = Math.min(this.earnedAge, MILESTONE_TIME - this.earnedAge) / MILESTONE_FADE;
    return Math.round(Math.min(1, Math.max(0, edge)) * 10) / 10;
  }

  // ------------------------------------------------------------ first-time guide

  /** Begin on a brand-new save, or pick up where an earlier visit left off. */
  private startGuide() {
    const { calibration } = this.rig;
    const d = this.sim.state.data;
    if (d.tier === 1 && d.stats.punches === 0 && d.stats.shatters === 0 && d.shards === 0) calibration.setOnboarding(true);
    else if (this.guideStep >= 0) return; // An ordinary new core: let the last step finish.
    if (!calibration.onboarding) return;
    const step = GUIDE.findIndex((s) => !s.done(this.sim));
    if (step < 0) calibration.setOnboarding(false);
    this.showGuideStep(step);
  }

  private showGuideStep(step: number) {
    this.guideStep = step;
    this.guideAge = 0;
    this.guideDone = -1;
  }

  private updateGuide(dt: number) {
    let fade = 0;
    const step = GUIDE[this.guideStep];
    if (step) {
      this.guideAge += dt;
      if (this.guideDone >= 0) {
        this.guideDone += dt;
        if (this.guideDone >= GUIDE_TIME.tick) {
          const next = this.guideStep + 1;
          if (next < GUIDE.length) this.showGuideStep(next);
          else {
            // Keep the text while it fades out.
            this.guideStep = GUIDE.length;
            this.rig.calibration.setOnboarding(false);
          }
        }
      } else if (this.guideAge >= GUIDE_TIME.read && step.done(this.sim)) this.guideDone = 0;
      const awake = this.guideDone >= 0 || this.guideAge < GUIDE_TIME.glow || step.ready(this.sim);
      fade = awake ? 1 : 0.4;
    }
    this.guideFade += (fade - this.guideFade) * Math.min(1, dt * 4);
    // A slow swell, about one every three seconds: noticeable, never a flash.
    this.panels.guide.light(this.guideFade, 1 + 0.18 * this.guideFade * Math.sin(this.guideAge * 2));
  }

  private drawGuide(p: Panel) {
    // While the last step fades out there is no current one.
    const step = GUIDE[Math.min(this.guideStep, GUIDE.length - 1)];
    if (!step) return;
    const { g } = p;
    const done = this.guideDone >= 0;
    const color = done ? DONE_COLOR : GUIDE_COLOR;
    g.save();
    g.shadowColor = color;
    g.shadowBlur = 16;
    box(g, 18, 18, p.pxW - 36, p.pxH - 36, 30, 'rgba(7, 12, 28, 0.9)', color, 4);
    g.restore();
    text(g, done ? `\u2713  ${step.text.slice(3)}` : step.text, p.pxW / 2, 68, 36, done ? DONE_COLOR : INK, 700, 'center', 930);
    GUIDE.forEach((_, i) => {
      const on = i < this.guideStep || (i === this.guideStep && done);
      box(g, p.pxW / 2 - 100 + i * 70, 88, 60, 8, 4, on ? DONE_COLOR : i === this.guideStep ? GUIDE_COLOR : 'rgba(255,255,255,0.2)');
    });
  }

  /** At most one panel texture is uploaded per frame, so buying something never causes a hitch. */
  private redraw(dt: number) {
    this.statusTimer -= dt;
    for (let k = 0; k < this.list.length; k++) {
      const p = this.list[(this.refreshIndex + k) % this.list.length]!;
      if (!p.mesh.visible) continue;
      if (p === this.panels.status) {
        if (this.statusTimer > 0) continue;
        if (p.refresh()) {
          const alpha = this.milestoneAlpha();
          this.statusTimer = alpha > 0 && alpha < 1 ? 0.03 : 0.1;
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
      this.applyTurn();
    }
  }

  // ------------------------------------------------------------ drawing

  private ready(branch: Branch): boolean {
    return BRANCH_NODES[branch].some((n) => this.sim.state.buyStatus(n.id) === 'ok');
  }

  /** Nodes the player may know about, in tree order. Maxed ones sink to the end, so the first page is always for shopping. */
  private listed(b: Branch): SkillNode[] {
    const { levels } = this.sim.state.data;
    const seen = BRANCH_NODES[b].filter((n) => visibility(levels, n.id) !== 'hidden');
    const maxed = (n: SkillNode) => levels[n.id] >= n.maxRank;
    return [...seen.filter((n) => !maxed(n)), ...seen.filter(maxed)];
  }

  /** Redraw key: levels, statuses and progress in 5% steps, not every shard. */
  private branchKey(b: Branch): string {
    const s = this.sim.state;
    let k: string = `${b}${this.branchPage[b]}x${this.act.bulk}`;
    if (b === 'darkMatter') {
      const { dark, progress, nextPower } = prestigePreview(s.data, this.sim.core);
      k += `|${dark}|${Math.floor(progress * 100)}|${nextPower}`;
    }
    // Hidden nodes count too: whichever one appears next moves the pages.
    for (const n of BRANCH_NODES[b]) {
      const level = s.data.levels[n.id];
      k += `|${level}${s.buyStatus(n.id)}${missingParents(s.data.levels, n.id).length}${Math.floor(Math.min(1, s.wallet(n.id) / nodeCost(n.id, level)) * 20)}`;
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
    const all = this.listed(b);
    const pages = Math.max(1, Math.ceil(all.length / ROWS_PER_PAGE));
    const at = Math.min(this.branchPage[b], pages - 1);
    if (b !== 'darkMatter') this.button(p, 440, 12, 160, 70, bulkLabel(this.act.bulk), this.act.bulk > 1, style.color, this.act.cycleBulk, 30);
    if (pages > 1) {
      const turn = (by: number) => () => (this.branchPage[b] = (at + by + pages) % pages);
      this.button(p, 624, 12, 120, 70, '\u25c0', false, style.color, turn(-1));
      text(g, `${at + 1} / ${pages}`, 812, 60, 34, INK, 700, 'center');
      this.button(p, 880, 12, 120, 70, '\u25b6', false, style.color, turn(1));
    } else if (b === 'darkMatter') text(g, style.sub, p.pxW - 40, 64, 32, MUTED, 500, 'right');
    const defs = all.slice(at * ROWS_PER_PAGE, (at + 1) * ROWS_PER_PAGE);
    if (b === 'darkMatter') this.drawPrestige(p);
    if (all.length === 0) {
      text(g, 'Synergies join two trees', p.pxW / 2, 340, 40, INK, 700, 'center');
      text(g, 'Buy ranks in different trees to reveal them', p.pxW / 2, 392, 30, MUTED, 500, 'center', 900);
    }
    const top = b === 'darkMatter' ? 126 : 92, gap = b === 'darkMatter' ? 7 : 10;
    // Rows never change height, so a list that grows does not move under the player's finger.
    const slots = ROWS_PER_PAGE;
    const rowH = (p.pxH - top - 24 - gap * (slots - 1)) / slots;
    defs.forEach((u, i) => this.drawRow(p, u, 24, top + i * (rowH + gap), p.pxW - 48, rowH, style.color));
  }

  /** One line under the title: what this shatter pays, how close it is, and what spending it would do. */
  private drawPrestige(p: Panel) {
    const { dark, progress, power, nextPower } = prestigePreview(this.sim.state.data, this.sim.core);
    text(p.g, `Shatter pays +${formatNumber(dark)}   ${Math.floor(progress * 100)}% there`, 40, 112, 28, BRANCH_STYLE.darkMatter.color, 700, 'left', 460);
    text(p.g, `Might ${formatMult(power)}  \u2192  ${formatMult(nextPower)} if spent`, p.pxW - 40, 112, 28, INK, 600, 'right', 460);
  }

  private drawRow(p: Panel, u: SkillNode, x: number, y: number, w: number, h: number, color: string) {
    const g = p.g;
    const s = this.sim.state;
    const level = s.data.levels[u.id];
    const status = s.buyStatus(u.id);
    const cost = nodeCost(u.id, level);
    const wallet = s.wallet(u.id);
    const ok = status === 'ok';
    box(g, x, y, w, h, 20, ok ? hexAlpha(color, 0.17) : 'rgba(255,255,255,0.045)', ok ? color : u.isKeystone ? hexAlpha(KEYSTONE_COLOR, 0.5) : 'rgba(255,255,255,0.10)', ok ? 3 : 2);
    const dim = status === 'locked' ? 0.45 : 1;
    g.globalAlpha = dim;
    const buttonW = 236;
    const textW = w - buttonW - 60;
    const mid = y + h / 2;
    // The Dark Matter rows are a little shorter; keep their last line off the border.
    const line = mid - Math.max(0, 117 - h);
    text(g, u.name, x + 24, line - 16, 38, INK, 700, 'left', textW - 110);
    g.font = `700 38px ${FONT}`;
    const nameW = Math.min(textW - 110, g.measureText(u.name).width);
    if (u.isKeystone) text(g, '\u25c6 KEYSTONE', x + 40 + nameW, line - 16, 24, KEYSTONE_COLOR, 700, 'left', Math.max(40, w - buttonW - 90 - nameW));
    else text(g, `${level} / ${u.maxRank}`, x + 40 + nameW, line - 16, 28, color, 600);
    text(g, u.description, x + 24, line + 18, 26, MUTED, 500, 'left', textW);
    const effect = status === 'locked' ? needs(s.data.levels, u) : status === 'maxed' ? u.effect(level) : `${u.effect(level)}  \u2192  ${u.effect(level + 1)}`;
    text(g, effect, x + 24, line + 50, 26, ok ? INK : '#c3cee4', 600, 'left', textW);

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
    const label = status === 'maxed' ? (u.maxRank === 1 ? 'ONLINE' : 'MAX') : status === 'locked' ? 'LOCKED' : formatNumber(cost);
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
    if (page === 'synergy' || page === 'darkMatter') this.branchPage[page] = 0;
    this.page = this.page === page ? 'beam' : page;
  }

  private drawStrip(p: Panel) {
    this.frame(p, '#7f93bd');
    const dark = BRANCH_STYLE.darkMatter.color, gold = BRANCH_STYLE.synergy.color;
    const y = 18, h = 96, gap = 10;
    const widths = [140, 144, 164, 210, 142, 134];
    const at = (i: number) => 20 + widths.slice(0, i).reduce((a, w) => a + w + gap, 0);
    const blue = '#7fb4ff', size = 28;
    const open = (page: Page) => () => this.setPage(page);
    const dot = (b: Branch) => (this.ready(b) ? ' \u25cf' : '');
    const { page } = this;
    this.button(p, at(0), y, widths[0]!, h, this.rig.mode === 'seated' ? 'Seated' : 'Standing', false, blue, this.act.toggleMode, size);
    this.button(p, at(1), y, widths[1]!, h, 'Recenter', false, blue, this.act.recenter, size);
    this.button(p, at(2), y, widths[2]!, h, `Synergy${dot('synergy')}`, page === 'synergy', gold, open('synergy'), size);
    this.button(p, at(3), y, widths[3]!, h, `Dark Matter${dot('darkMatter')}`, page === 'darkMatter', dark, open('darkMatter'), size);
    this.button(p, at(4), y, widths[4]!, h, 'Settings', page === 'settings' || page === 'sound', blue, open(page === 'sound' ? 'sound' : 'settings'), size);
    this.button(p, at(5), y, widths[5]!, h, 'System', page === 'system', blue, open('system'), size);
  }

  private centerKey(): string {
    if (this.page === 'system') return this.systemKey();
    if (this.page === 'sound') return `${this.audio.version}|${this.rig.calibration.version}|${this.sim.state.data.settings.muted}`;
    if (this.page === 'settings') return `${this.rig.mode}${this.rig.calibration.version}`;
    return this.branchKey(this.page);
  }

  private drawCenter(p: Panel) {
    if (this.page === 'system') this.drawSystem(p);
    else if (this.page === 'settings') this.drawSettings(p);
    else if (this.page === 'sound') this.drawSound(p);
    else this.drawBranch(p, this.page);
  }

  private drawSettings(p: Panel) {
    const { rig } = this;
    const { calibration: cal, mode } = rig;
    const { g } = p;
    const blue = '#7fb4ff';
    this.frame(p, blue);
    text(g, 'SETTINGS', 40, 66, 44, '#9fc4ff', 800);
    text(g, `Calibrating ${mode} play`, 730, 64, 30, MUTED, 500, 'right');
    this.button(p, 764, 12, 220, 70, 'Sound \u25b6', false, blue, () => (this.page = 'sound'));

    const signed = (v: number, unit: string) => `${v > 0 ? '+' : ''}${v}${unit}`;
    const rows: Array<[StepKey, string, string, (v: number) => string]> = [
      ['reach', 'Core reach', 'Eyes to core center', (v) => `${v.toFixed(2)} m`],
      ['deckHeight', 'Console height', 'Raise or lower the panels', (v) => signed(Math.round(v * 100), ' cm')],
      ['deckTilt', 'Console tilt', 'Higher lies flatter', (v) => signed(v, '\u00b0')],
      ['punch', 'Punch sensitivity', 'Real swings only, in VR', (v) => `${v.toFixed(1)}x`],
    ];
    const h = 80;
    rows.forEach(([key, name, note, format], i) => {
      const y = 92 + i * 94;
      const v = cal.value(key, mode);
      text(g, name, 40, y + 36, 36, INK, 700);
      text(g, note, 40, y + 68, 25, MUTED);
      const step = (x: number, label: string, dir: 1 | -1) => {
        g.globalAlpha = cal.canStep(key, mode, dir) ? 1 : 0.35;
        this.button(p, x, y, 150, h, label, false, blue, () => cal.step(key, mode, dir), 52);
        g.globalAlpha = 1;
      };
      step(490, '\u2212', -1);
      step(834, '+', 1);
      text(g, format(v), 737, y + 42, 42, INK, 800, 'center', 170);
      const { min, max } = LIMITS[key];
      box(g, 662, y + 60, 150, 8, 4, 'rgba(255,255,255,0.14)');
      box(g, 662 + (142 * (v - min)) / (max - min), y + 56, 8, 16, 4, blue);
    });

    const y = 92 + 4 * 94;
    text(g, 'Haptics', 40, y + 36, 36, INK, 700);
    text(g, 'Controllers only', 40, y + 68, 25, MUTED);
    const names: Record<HapticLevel, string> = { off: 'Off', low: 'Low', med: 'Med', high: 'High' };
    HAPTIC_LEVELS.forEach((level, i) => {
      this.button(p, 490 + i * 125, y, 119, h, names[level], cal.haptics === level, '#63f5b4', () => {
        cal.setHaptics(level);
        // A sample of a solid punch at the new strength.
        rig.haptic(0, 0.6, 120);
        rig.haptic(1, 0.6, 120);
      });
    });

    const last = 584, w = 226, at = (i: number) => 40 + i * (w + 13);
    this.button(p, at(0), last, w, 120, mode === 'seated' ? 'Seated' : 'Standing', true, blue, this.act.toggleMode);
    this.button(p, at(1), last, w, 120, 'Recenter', false, blue, this.act.recenter);
    this.button(p, at(2), last, w, 120, cal.perfHud ? 'Perf HUD: on' : 'Perf HUD: off', cal.perfHud, '#63f5b4', () => cal.togglePerfHud(), 31);
    this.button(p, at(3), last, w, 120, 'Defaults', false, '#ff9d5c', () => cal.resetComfort(mode));
  }

  /** Second page of the settings: volumes, and the switch for controller haptics. */
  private drawSound(p: Panel) {
    const { audio, rig } = this;
    const { calibration: cal } = rig;
    const { muted } = this.sim.state.data.settings;
    const { g } = p;
    const blue = '#7fb4ff', green = '#63f5b4', h = 100;
    this.frame(p, blue);
    text(g, 'SOUND', 40, 66, 44, '#9fc4ff', 800);
    this.button(p, 764, 12, 220, 70, '\u25c0 Comfort', false, blue, () => (this.page = 'settings'));
    const head = (y: number, name: string, note: string, on: boolean, toggle: () => void) => {
      text(g, name, 40, y + 46, 38, INK, 700);
      text(g, note, 40, y + 80, 25, MUTED);
      this.button(p, 344, y, 130, h, on ? 'On' : 'Off', on, green, toggle);
    };
    const rows: Array<[Volume, string, string, boolean, () => void]> = [
      ['master', 'Master', 'Everything', !muted, this.act.toggleMute],
      ['music', 'Music', 'Changes with the arena', audio.on('music'), () => audio.toggle('music')],
      ['sfx', 'Effects', 'Punches, lasers, swarm', audio.on('sfx'), () => audio.toggle('sfx')],
    ];
    rows.forEach(([key, name, note, on, toggle], i) => {
      const y = 104 + i * 118;
      head(y, name, note, on, toggle);
      const step = (x: number, label: string, dir: 1 | -1) => {
        g.globalAlpha = audio.canStep(key, dir) ? 1 : 0.35;
        this.button(p, x, y, 130, h, label, false, blue, () => audio.step(key, dir), 52);
        g.globalAlpha = 1;
      };
      step(494, '\u2212', -1);
      step(854, '+', 1);
      const v = audio.volume(key);
      g.globalAlpha = on ? 1 : 0.45;
      text(g, `${v * 10}%`, 739, y + 52, 42, INK, 800, 'center', 190);
      box(g, 644, y + 72, 190, 10, 5, 'rgba(255,255,255,0.14)');
      if (v > 0) box(g, 644, y + 72, (190 * v) / VOLUME_MAX, 10, 5, blue);
      g.globalAlpha = 1;
    });
    head(104 + 3 * 118, 'Haptics', 'Controllers only', cal.haptics !== 'off', () => {
      cal.toggleHaptics();
      rig.haptic(0, 0.6, 120);
      rig.haptic(1, 0.6, 120);
    });
    text(g, 'Strength is on the Comfort page', 494, 104 + 3 * 118 + 60, 28, MUTED);
    this.button(p, 40, 594, 300, 104, 'Defaults', false, '#ff9d5c', () => audio.reset());
  }

  private perfKey() {
    const { fps, calls } = this.rig.perf;
    return `${Math.round(fps)}|${calls}|${this.rig.presenting}`;
  }

  private drawPerf(p: Panel) {
    const { fps, calls } = this.rig.perf;
    // Quest budget: 72 Hz and 150 draw calls. A flat screen usually runs at 60 Hz.
    const target = this.rig.presenting ? 72 : 60;
    const grade = (good: boolean, fair: boolean) => (good ? '#63f5b4' : fair ? '#ffd24d' : '#ff6b6b');
    this.frame(p, '#7f93bd');
    text(p.g, `${Math.round(fps)} fps`, 36, 50, 40, grade(fps >= target - 2, fps >= target * 0.85), 800);
    text(p.g, `${calls} draws`, 476, 50, 40, grade(calls <= 120, calls <= 150), 800, 'right');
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
      `Milestones ${d.milestones.length} of ${MILESTONES.length}`,
      'Saves automatically every 10 seconds',
    ];
    lines.forEach((l, i) => text(p.g, l, 40, 528 + i * 50, 30, i === 3 ? MUTED : INK, 500, 'left', 944));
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
      Math.ceil((c.shield / (c.shieldMax || 1)) * 50), Math.round(sim.heat * 40), Math.round(sim.coreHeat * 40), sim.exposed > 0, sim.core.shieldRecovering, Math.round(sim.armor * 20), sim.overheated > 0, sim.combo, this.milestoneText() || this.currentHint(), this.milestoneAlpha(),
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
      text(g, formatNumber(data.dark), 984, 64, 54, BRANCH_STYLE.darkMatter.color, 800, 'right', 270);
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
      // The laser's own temperature is the thin bar; the thick one is the charge a punch sets off.
      const x = 116, wBar = 520;
      box(g, x, 162, wBar, 10, 5, 'rgba(255,255,255,0.09)');
      const s0 = derived.sweetStart;
      box(g, x + wBar * s0, 162, wBar * (BEAM.sweetEnd - s0), 10, 3, 'rgba(255,210,77,0.4)');
      const color = sim.overheated > 0 ? '#ff4a2a' : sim.inSweetSpot ? '#ffd24d' : '#5fe0ff';
      text(g, 'Laser', 40, 174, 22, MUTED, 600);
      if (sim.heat > 0.01) box(g, x, 162, Math.max(8, wBar * sim.heat), 10, 5, color);

      const ready = sim.coreHeat >= 1, hot = ready ? '#ffb13d' : '#ff7a3d';
      text(g, 'Core', 40, 202, 26, ready ? hot : MUTED, 700);
      box(g, x, 180, wBar, 26, 8, 'rgba(255,255,255,0.09)');
      if (sim.coreHeat > 0.01) box(g, x, 180, Math.max(8, (wBar * sim.coreHeat) / derived.heatCap), 26, 8, hot);
      if (derived.heatCap > 1) box(g, x + wBar / derived.heatCap - 2, 180, 4, 26, 0, 'rgba(255,255,255,0.7)');
      text(g, ready ? `${Math.round(sim.coreHeat * 100)}%  PUNCH` : `${Math.round(sim.coreHeat * 100)}%`, x + wBar / 2, 201, 22, ready ? '#1c0d02' : INK, 800, 'center');
    }
    const armor = Math.round(sim.armor * 100);
    const state = sim.exposed > 0 ? 'Cracked open' : c.shieldRecovering ? 'Shield recovering' : armor > 0 ? `Armor ${armor}%` : '';
    if (state) text(g, state, 654, 202, 24, sim.exposed > 0 ? BRANCH_STYLE.synergy.color : MUTED, 700, 'left', 130);
    if (derived.comboMax > 0) {
      const t = sim.combo > 0 ? `Streak ${sim.combo}  +${Math.round(sim.comboBonus * 100)}%` : 'Streak 0';
      text(g, t, 984, 198, 30, sim.combo > 0 ? BRANCH_STYLE.kinetic.color : MUTED, 700, 'right', 190);
    }
    const milestone = this.milestoneText();
    const hint = this.currentHint();
    if (milestone) {
      g.globalAlpha = this.milestoneAlpha();
      box(g, 40, 216, 944, 56, 16, hexAlpha(MILESTONE_COLOR, 0.18), MILESTONE_COLOR, 3);
      text(g, milestone, 512, 256, 36, MILESTONE_COLOR, 700, 'center', 910);
      g.globalAlpha = 1;
    } else if (hint) text(g, hint, 512, 258, 34, '#ffe6a8', 600, 'center', 944);
  }
}
