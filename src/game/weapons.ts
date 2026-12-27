import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { BEAM, PUNCH } from '../config/balance';
import { LASER_REFRESH, SHATTER_DOUBLE, laserBuzz, punchThump } from '../vr/haptics';
import type { HandInput, XrRig } from '../vr/xrRig';
import { CORE_RADIUS, type CoreEntity } from './coreEntity';
import { LiveBeams, type Effects } from './fx';
import type { GameSim, Hand } from './sim';

/** Knuckle radius added to the core surface for contact. */
const FIST_RADIUS = 0.05;
const CONTACT = CORE_RADIUS + FIST_RADIUS;
/** Pull back this far past the surface before the same fist can strike again. */
const REARM = CONTACT + 0.03;
/** Beams bend to the core when the aim passes within this multiple of its radius. */
const MAGNET = 1.7;
const DESKTOP_PUNCH = { reachAt: 0.09, total: 0.3 };

function gauntletGeometry(): { armor: THREE.BufferGeometry; glow: THREE.BufferGeometry } {
  const at = (g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0) => {
    const f = g.index ? g.toNonIndexed() : g;
    f.rotateX(rx).translate(x, y, z).deleteAttribute('uv');
    f.computeVertexNormals();
    return f;
  };
  // Points down -Z, knuckles at the origin.
  const armor = [
    at(new THREE.CylinderGeometry(0.036, 0.05, 0.11, 6), 0, -0.004, 0.115, -Math.PI / 2),
    at(new THREE.BoxGeometry(0.082, 0.05, 0.065), 0, 0, 0.035),
    at(new THREE.BoxGeometry(0.088, 0.03, 0.034), 0, 0.018, -0.002),
    ...[-0.03, -0.01, 0.01, 0.03].map((x) => at(new THREE.BoxGeometry(0.017, 0.032, 0.03), x, -0.004, -0.008)),
  ];
  const glow = [
    ...[-0.03, -0.01, 0.01, 0.03].map((x) => at(new THREE.OctahedronGeometry(0.0085), x, 0.02, -0.022)),
    at(new THREE.TorusGeometry(0.047, 0.0035, 4, 12), 0, -0.004, 0.15),
    at(new THREE.TorusGeometry(0.041, 0.003, 4, 12), 0, -0.004, 0.09),
    at(new THREE.BoxGeometry(0.012, 0.004, 0.05), 0, 0.0265, 0.045),
  ];
  return { armor: mergeGeometries(armor)!, glow: mergeGeometries(glow)! };
}

interface Gauntlet {
  root: THREE.Group;
  glow: THREE.MeshBasicMaterial;
  armed: boolean;
  /** Previous knuckle position relative to the core, for swept contact. */
  last: THREE.Vector3;
  hasLast: boolean;
  recoil: number;
  /** Desktop punch clock, -1 when idle. */
  swing: number;
  swingSpeed: number;
  swingTarget: THREE.Vector3;
  swingHit: boolean;
  buzz: number;
}

const v1 = new THREE.Vector3();
const v2 = new THREE.Vector3();
const v3 = new THREE.Vector3();
const color = new THREE.Color();
const COOL = new THREE.Color(0x4fe3ff);
const SWEET = new THREE.Color(0xffd24d);
const HOT = new THREE.Color(0xff3a1a);

/** Kinetic Gauntlets, Dual Focus Lasers and every haptic pulse. */
export class Weapons {
  readonly group = new THREE.Group();
  private gauntlets: [Gauntlet, Gauntlet];
  private beams = new LiveBeams(4);
  private nextFist: Hand = 0;
  private sparkTimer = 0;
  /** Hands currently pointing at the console: their trigger clicks instead of firing. */
  readonly uiHover: [boolean, boolean] = [false, false];

  constructor(private sim: GameSim, private rig: XrRig, private core: CoreEntity, private fx: Effects) {
    const { armor, glow } = gauntletGeometry();
    const plate = new THREE.MeshLambertMaterial({ color: 0x39435a, emissive: 0x0a0f1c });
    const make = (): Gauntlet => {
      const root = new THREE.Group();
      const glowMat = new THREE.MeshBasicMaterial({ color: 0x4fe3ff });
      const shell = new THREE.Mesh(armor, plate), light = new THREE.Mesh(glow, glowMat);
      // Hands move freely around the eye; culling tests would only cost time.
      shell.frustumCulled = light.frustumCulled = false;
      root.add(shell, light);
      return {
        root, glow: glowMat, armed: true, last: new THREE.Vector3(), hasLast: false, recoil: 0,
        swing: -1, swingSpeed: 0, swingTarget: new THREE.Vector3(), swingHit: false, buzz: 0,
      };
    };
    this.gauntlets = [make(), make()];
    this.group.add(this.gauntlets[0].root, this.gauntlets[1].root, this.beams.mesh);

    sim.on('hit', (h) => {
      if (h.source !== 'punch' || h.hand === null) return;
      const heavy = 1 + 0.06 * sim.state.data.levels.k_crit;
      rig.feel(h.hand, punchThump(h.speed, h.crit, h.weak, heavy));
    });
    sim.on('burst', () => this.both(0.9, 160));
    sim.on('overheat', () => this.both(0.6, 320));
    sim.on('sweetSpot', () => this.both(0.35, 40));
    sim.on('layerBreak', () => this.both(0.8, 260));
    sim.on('weakShatter', (w) => {
      if (w.source === 'beam') this.both(0.7, 110);
    });
  }

  both(power: number, ms: number) {
    this.rig.haptic(0, power, ms);
    this.rig.haptic(1, power, ms);
  }

  /** The double crack of a Core Shatter, in both hands. */
  shatterPulse() {
    this.rig.feel(0, SHATTER_DOUBLE);
    this.rig.feel(1, SHATTER_DOUBLE);
  }

  /** Desktop: throw the next fist at whatever the pointer is over. */
  desktopPunch(speed: number) {
    const g = this.gauntlets[this.nextFist];
    if (g.swing >= 0 && !g.swingHit) return;
    this.aimPoint(this.rig.hands[0].ray, Infinity, g.swingTarget);
    g.swing = 0;
    g.swingSpeed = speed;
    g.swingHit = false;
    this.nextFist = this.nextFist ? 0 : 1;
  }

  /** Where a ray meets the core, bending near misses onto it. False when it is a clear miss. */
  private aimPoint(ray: THREE.Ray, magnet: number, out: THREE.Vector3): boolean {
    const c = this.core.group.position;
    const along = Math.max(0, v1.subVectors(c, ray.origin).dot(ray.direction));
    const closest = v2.copy(ray.direction).multiplyScalar(along).add(ray.origin);
    const miss = closest.distanceTo(c);
    if (miss > CORE_RADIUS * magnet) return false;
    if (miss < CORE_RADIUS * 0.97) {
      out.copy(ray.direction).multiplyScalar(along - Math.sqrt(CORE_RADIUS ** 2 - miss ** 2)).add(ray.origin);
    } else {
      // Graze the visible edge, slightly on the player's side.
      out.subVectors(closest, c).normalize().addScaledVector(ray.direction, -0.35).normalize().multiplyScalar(CORE_RADIUS).add(c);
    }
    return true;
  }

  update(dt: number) {
    const sweet = this.sim.inSweetSpot;
    for (let i = 0 as Hand; i < 2; i++) {
      const h = i as Hand;
      const hand = this.rig.hands[h];
      const g = this.gauntlets[h];
      g.root.visible = hand.active;
      g.recoil = Math.max(0, g.recoil - dt * 7);
      if (hand.active) {
        g.root.position.copy(hand.fist);
        g.root.quaternion.copy(hand.orientation);
        if (this.rig.presenting) this.contact(h, hand, g);
        else this.animateSwing(h, g, dt);
        g.root.position.addScaledVector(hand.ray.direction, -0.03 * g.recoil * (hand.trigger ? 0.5 : 0));
      } else g.hasLast = false;

      this.fireBeam(h, hand, g, dt, sweet);

      // Heat reads on the gauntlets themselves: cyan, then gold in the sweet spot, then red.
      if (this.sim.overheated > 0) color.copy(HOT).multiplyScalar(0.5 + 0.5 * Math.sin(performance.now() * 0.03));
      else if (sweet) color.copy(SWEET);
      else color.copy(COOL).lerp(SWEET, Math.min(1, this.sim.heat * 0.8)).lerp(HOT, Math.max(0, this.sim.heat - BEAM.sweetEnd) * 8);
      color.multiplyScalar(1 + g.recoil + this.sim.comboBonus * 0.8);
      g.glow.color.copy(color);
    }
    this.beams.mesh.visible = this.sim.firing[0] || this.sim.firing[1];
  }

  /** Real swings: swept test of the knuckles against the core, so fast jabs cannot tunnel through. */
  private contact(h: Hand, hand: HandInput, g: Gauntlet) {
    const rel = v1.subVectors(hand.fist, this.core.group.position);
    const dist = rel.length();
    if (!g.hasLast) {
      g.last.copy(rel);
      g.hasLast = true;
      g.armed = dist > REARM;
      return;
    }
    const step = v2.subVectors(rel, g.last);
    const len2 = step.lengthSq();
    const t = len2 > 1e-10 ? THREE.MathUtils.clamp(-g.last.dot(step) / len2, 0, 1) : 1;
    const nearest = v3.copy(g.last).addScaledVector(step, t);
    if (g.armed && nearest.length() < CONTACT) {
      const speed = hand.velocity.length();
      const from = g.last.clone().normalize();
      const inward = -hand.velocity.dot(from);
      if (speed >= PUNCH.minSpeed && inward > speed * 0.15) {
        const point = from.multiplyScalar(CORE_RADIUS).add(this.core.group.position);
        this.land(h, point, speed);
        g.recoil = 1;
        g.armed = false;
      } else if (dist < CONTACT) g.armed = false; // Resting a hand on the core is not a punch.
    }
    if (dist > REARM) g.armed = true;
    g.last.copy(rel);
  }

  private animateSwing(h: Hand, g: Gauntlet, dt: number) {
    if (g.swing < 0) return;
    g.swing += dt;
    const { reachAt, total } = DESKTOP_PUNCH;
    if (!g.swingHit && g.swing >= reachAt) {
      g.swingHit = true;
      this.land(h, g.swingTarget, g.swingSpeed);
      g.recoil = 1;
    }
    const k = g.swing < reachAt ? (g.swing / reachAt) ** 2 : Math.max(0, 1 - (g.swing - reachAt) / (total - reachAt)) ** 1.5;
    v1.copy(g.swingTarget).sub(this.core.group.position).normalize().multiplyScalar(0.045).add(g.swingTarget);
    g.root.position.lerp(v1, k);
    if (g.swing >= total) g.swing = -1;
  }

  private land(h: Hand, point: THREE.Vector3, speed: number) {
    const dir = this.core.toCoreDir(point);
    const normal = v2.copy(point).sub(this.core.group.position).normalize().clone();
    if (!this.sim.punch(dir, speed, h)) return;
    const k = Math.min(1, speed / 4.5);
    this.fx.ring(point, normal, COOL, 0.03, 0.11 + 0.17 * k, 0.4, 0.22);
    this.fx.burst(point, normal, 8 + Math.floor(16 * k), this.core.color.hot, 0.8 + 1.4 * k, 0.012, 1);
  }

  private fireBeam(h: Hand, hand: HandInput, g: Gauntlet, dt: number, sweet: boolean) {
    const wants = hand.active && hand.trigger && !this.uiHover[h] && this.sim.state.derived.lasers;
    if (!wants) {
      this.sim.setBeam(h, false, null);
      this.beams.hide(h);
      this.beams.hide(h + 2);
      return;
    }
    const start = v3.set(0, 0.012, -0.035).applyQuaternion(g.root.quaternion).add(g.root.position).clone();
    const end = new THREE.Vector3();
    // On desktop both beams share the pointer, so spread the contact points a little.
    const hit = this.aimPoint(hand.ray, MAGNET, end);
    if (!hit) end.copy(hand.ray.direction).multiplyScalar(3).add(hand.ray.origin);
    const dir = hit ? this.core.toCoreDir(end) : null;
    this.sim.setBeam(h, true, dir);
    if (!this.sim.firing[h] || this.sim.overheated > 0) {
      this.beams.hide(h);
      this.beams.hide(h + 2);
      return;
    }
    const heat = this.sim.heat;
    color.copy(COOL).lerp(sweet ? SWEET : HOT, sweet ? 0.9 : heat * 0.45);
    this.beams.set(h, start, end, color, (0.013 + 0.012 * heat) * (0.85 + 0.3 * Math.random()));
    const target = this.sim.state.derived.splitFraction > 0 && hit ? this.sim.weakpoints[h] ?? this.sim.weakpoints[0] : undefined;
    if (target) this.beams.set(h + 2, end, this.core.surface(target.dir, new THREE.Vector3(), 1.05), color, 0.008);
    else this.beams.hide(h + 2);

    if (hit) {
      this.sparkTimer -= dt;
      if (this.sparkTimer <= 0) {
        this.sparkTimer = 0.03;
        const n = v1.copy(end).sub(this.core.group.position).normalize();
        this.fx.burst(end, n, sweet ? 4 : 2, sweet ? SWEET : this.core.color.hot, 1 + heat, 0.011, 0.9, 0.4);
      }
      if ((g.buzz -= dt) <= 0) {
        g.buzz = LASER_REFRESH;
        this.rig.feel(h, laserBuzz(heat, sweet));
      }
    }
  }
}
