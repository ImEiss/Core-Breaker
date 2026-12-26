import * as THREE from 'three';
import { soundscape } from '../audio/soundscape';
import { SWARM } from '../config/balance';
import type { CoreEntity } from './coreEntity';
import type { Effects } from './fx';
import { SHATTER } from './prestige';
import type { GameSim } from './sim';
import { ImpactFx } from './vfx/impactFx';
import { LineBatch } from './vfx/lineBatch';
import {
  PYLON_TIP, droneGeometry, hullMaterial, plumeGeometry, plumeMaterial, pylonGeometry, sawGeometry, sawMaterial,
} from './vfx/swarmModels';

const MAX_DRONES = 64;
const MAX_SAWS = 4;
const MAX_PYLONS = 4;
const DRONE_SCALE = 0.0135;
const PYLON_SCALE = 0.055;
/** Micro-beams alive at once, and how many drones may join in on one target. */
const MAX_BEAMS = 36;
const WING = 6;
const BEAM_LIFE = 0.16;
const BOLT_LIFE = 0.3;
/** Seconds over which recent punches and beams count towards the DPS the ambience follows. */
const DPS_MEMORY = 3;
/** Frames during which everything is drawn once, invisibly, to compile shaders before play. */
const WARM_FRAMES = 2;

const m = new THREE.Matrix4();
const q = new THREE.Quaternion();
const spin = new THREE.Quaternion();
const p = new THREE.Vector3();
const s = new THREE.Vector3();
const a = new THREE.Vector3();
const b = new THREE.Vector3();
const n = new THREE.Vector3();
const heading = new THREE.Vector3();
const inward = new THREE.Vector3();
const wingUp = new THREE.Vector3();
const right = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);
const X = new THREE.Vector3(1, 0, 0);

const ZERO = new THREE.Vector3(0, 0, 0);
const SKY = new THREE.Color(0x66ccff);
const PLASMA = new THREE.Color(0x4dffd2);
const ARC = new THREE.Color(0x8fa8ff);
const VOID = new THREE.Color(0xb06bff);
const WHITE = new THREE.Color(1, 1, 1);

/** Three tilted orbital lanes, their nodes a third of a turn apart, alternating in direction. */
const LANES = [0, 1, 2].map((i) => {
  const node = (i * Math.PI * 2) / 3 + 0.4;
  const normal = new THREE.Vector3(Math.sin(0.55) * Math.cos(node), Math.cos(0.55), Math.sin(0.55) * Math.sin(node));
  const u = new THREE.Vector3().crossVectors(normal, new THREE.Vector3(0, 0, 1)).normalize();
  return { normal, u, v: new THREE.Vector3().crossVectors(normal, u), radius: 0.365 + i * 0.045, speed: (0.72 - i * 0.14) * (i === 1 ? -1 : 1) };
});

/** The automation layer: orbiting drones, plasma ring saws and lightning pylons, plus the impact effects around the core. */
export class Swarm {
  readonly group = new THREE.Group();
  private drones: THREE.InstancedMesh;
  private plumes: THREE.InstancedMesh;
  private saws: THREE.InstancedMesh;
  private pylons: THREE.InstancedMesh;
  private lines = new LineBatch(340);
  private impacts: ImpactFx;

  private dronePos = Array.from({ length: MAX_DRONES }, () => new THREE.Vector3());
  private dronePower = new THREE.InstancedBufferAttribute(new Float32Array(MAX_DRONES), 1).setUsage(THREE.DynamicDrawUsage);
  private pylonPower = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PYLONS), 1).setUsage(THREE.DynamicDrawUsage);
  /** 1 when a drone has just fired, decaying. Adds to its engine pulse. */
  private kick = new Float32Array(MAX_DRONES);
  private beams = Array.from({ length: MAX_BEAMS }, () => ({ drone: 0, target: new THREE.Vector3(), age: BEAM_LIFE }));
  private nextBeam = 0;
  /** The last discharge, redrawn as thin branches while it fades. */
  private bolt = { points: Array.from({ length: 12 }, () => new THREE.Vector3()), count: 0, age: BOLT_LIFE, seed: 0 };
  private orbs = Array.from({ length: MAX_PYLONS }, () => new THREE.Vector3());
  private charge = 0;

  private time = { value: 0 };
  private frames = 0;
  private next = 0;
  private imploded = false;
  private recentDamage = 0;
  private beamColor = new THREE.Color();

  constructor(private sim: GameSim, private core: CoreEntity, private fx: Effects) {
    this.impacts = new ImpactFx(fx.time, fx.collector);

    const body = droneGeometry();
    body.setAttribute('aPower', this.dronePower);
    this.drones = new THREE.InstancedMesh(body, hullMaterial(0xc8d8e8, this.beamColor), MAX_DRONES);
    // The exhaust shares the drones' matrices and power: one more draw call, no more uploads.
    const flame = plumeGeometry();
    flame.setAttribute('aPower', this.dronePower);
    this.plumes = new THREE.InstancedMesh(flame, plumeMaterial(this.beamColor), MAX_DRONES);
    this.plumes.instanceMatrix = this.drones.instanceMatrix;
    this.saws = new THREE.InstancedMesh(sawGeometry(), sawMaterial(this.time, PLASMA), MAX_SAWS);
    const coil = pylonGeometry();
    coil.setAttribute('aPower', this.pylonPower);
    this.pylons = new THREE.InstancedMesh(coil, hullMaterial(0x6a7aa8, ARC), MAX_PYLONS);
    for (const mesh of [this.drones, this.plumes, this.saws, this.pylons]) {
      mesh.frustumCulled = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      (mesh.instanceMatrix.array as Float32Array).fill(0);
      this.group.add(mesh);
    }
    this.saws.renderOrder = 8;
    this.plumes.renderOrder = 9;
    this.group.add(this.lines.mesh, ...this.impacts.meshes);
    this.listen();
  }

  private listen() {
    const { sim, core, fx, impacts } = this;
    sim.on('hit', (h) => {
      if (h.source !== 'swarm') this.recentDamage = Math.min(1e300, this.recentDamage + h.amount);
      if (h.source !== 'punch') return;
      core.surface(h.dir, b, 1.01);
      impacts.fracture(b, core.outward(h.dir, n), h.crit ? 14 : 8, core.color.hot, 0.7 + 0.25 * Math.min(4.5, h.speed));
    });
    sim.on('plateBreak', ({ dir, flight }) => {
      core.surface(dir, b);
      core.outward(dir, n);
      impacts.fracture(b, n, 6, core.color.hot, 0.9);
      impacts.trail(b, n, core.color.accent, flight);
    });
    sim.on('reactorChip', ({ dir, flight }) => {
      core.surface(dir, b, 0.9);
      core.outward(dir, n);
      impacts.fracture(b, n, 9, core.color.reactor, 1.1, 0.8);
      for (let i = 0; i < 2; i++) impacts.trail(b, n, core.color.accent, flight, 0.26);
    });
    sim.on('weakShatter', ({ dir }) => {
      core.surface(dir, b, 1.04);
      core.outward(dir, n);
      impacts.fracture(b, n, 20, WHITE, 1.7, 0.3, 0.007, 0.55);
      impacts.ring(b, n, core.color.hot, 0.03, 0.27, 0.5, 0.09);
    });
    sim.on('burst', ({ dir }) => {
      core.surface(dir, b, 1.03);
      core.outward(dir, n);
      impacts.jet(b, n, 24, core.color.hot, 2.4, 0.5, 0.007, 0.6);
      impacts.ring(b, n, core.color.hot, 0.04, 0.5, 0.7, 0.14);
    });
    sim.on('layerBreak', () => {
      const c = core.group.position;
      impacts.ring(c, LANES[0]!.normal, core.color.hot, 0.24, 1, 0.9, 0.2);
      impacts.ring(c, LANES[2]!.normal, core.color.accent, 0.24, 0.8, 0.8, 0.16, 0.8, 0.12);
      impacts.jet(c, ZERO, 40, core.color.hot, 2.6, 1, 0.007, 0.8);
    });

    sim.on('droneFire', ({ dir }) => this.volley(dir));
    sim.on('sawBite', ({ dir }) => {
      core.surface(dir, b, 1.02);
      core.outward(dir, n);
      // Sparks leave along the blade's edge, as from a grinder.
      s.crossVectors(UP, n).normalize();
      impacts.jet(b, s, 5, PLASMA, 1.5, 0.3);
    });
    sim.on('lightning', ({ dirs }) => {
      const pylons = Math.max(1, this.pylons.count);
      const bolt = this.bolt;
      bolt.points[0]!.copy(this.orbs[Math.floor(Math.random() * pylons)]!);
      bolt.count = Math.min(bolt.points.length, dirs.length + 1);
      bolt.age = 0;
      bolt.seed = Math.random() * 100;
      this.charge = 0;
      impacts.jet(bolt.points[0]!, UP, 8, ARC, 0.8, 1, 0.005, 0.35);
      for (let i = 1; i < bolt.count; i++) {
        const d = dirs[i - 1]!;
        const to = core.surface(d, bolt.points[i]!, 1.03);
        core.outward(d, n);
        fx.lightning(bolt.points[i - 1]!, to, ARC);
        impacts.fracture(to, n, 5, ARC, 1, 0.5, 0.005, 0.35);
        if (i <= 3) impacts.ring(to, n, ARC, 0.01, 0.1, 0.35, 0.04);
      }
    });
  }

  /** The simulation fires three targets per tick. Every drone with a clear line to one joins in, so a volley lands as one. */
  private volley(dir: { x: number; y: number; z: number }) {
    const count = this.drones.count;
    if (count === 0) return;
    const { core, fx, impacts } = this;
    core.surface(dir, b);
    core.outward(dir, n);
    const c = core.group.position;
    const surface = a.subVectors(b, c).dot(n);
    let lead = 0, leadD = Infinity, joined = 0;
    this.next = (this.next + 7) % count;
    for (let i = 0; i < count; i++) {
      const k = (this.next + i) % count;
      const from = this.dronePos[k]!;
      const d = from.distanceToSquared(b);
      if (d < leadD) { leadD = d; lead = k; }
      // Above the plane that touches the core at the target means the beam cannot pass through the core.
      if (joined < WING && a.subVectors(from, c).dot(n) > surface) {
        joined++;
        this.fire(k, b);
      }
    }
    if (joined === 0) this.fire(lead, b);
    // The nearest drone also gets a soft ribbon, which gives the thin lines some body.
    fx.bolt(this.dronePos[lead]!, b, this.beamColor, 0.006, 0.12);
    impacts.fracture(b, n, 2 + Math.min(3, joined), this.beamColor, 0.6, 0.8, 0.004, 0.3);
  }

  private fire(drone: number, target: THREE.Vector3) {
    const beam = this.beams[this.nextBeam]!;
    this.nextBeam = (this.nextBeam + 1) % MAX_BEAMS;
    beam.drone = drone;
    beam.target.copy(target);
    beam.age = 0;
    this.kick[drone] = 1;
  }

  /** Pylons stand behind and beside the core, out of the seated player's swing. */
  private pylonTip(i: number, out: THREE.Vector3) {
    const angle = Math.PI + (i - 1.5) * 0.75;
    return out.set(Math.sin(angle) * 0.62, 0.05 + 0.015 * Math.sin(this.time.value * 1.4 + i), Math.cos(angle) * 0.62).add(this.core.group.position);
  }

  update(dt: number) {
    this.time.value += dt;
    const warm = this.frames < WARM_FRAMES;
    if (warm) this.frames++;
    this.beamColor.copy(this.core.color.accent).lerp(SKY, 0.5);

    this.updateDrones(dt, warm);
    this.updateSaws(warm);
    this.updatePylons(dt, warm);
    this.updateLines(dt, warm);
    this.updateShatter();
    this.impacts.update(dt, warm);
    this.updateSoundscape(dt);
  }

  private updateDrones(dt: number, warm: boolean) {
    const count = Math.min(MAX_DRONES, this.sim.state.derived.drones);
    this.drones.count = this.plumes.count = count;
    this.drones.visible = this.plumes.visible = count > 0;
    if (count === 0) {
      // One instance with an all-zero matrix: compiled, never seen.
      if (warm) this.warm(this.drones, this.plumes);
      return;
    }
    const c = this.core.group.position;
    const time = this.time.value;
    for (let i = 0; i < count; i++) {
      const lane = LANES[i % 3]!;
      const t = time * lane.speed + i * 2.399;
      const cos = Math.cos(t), sin = Math.sin(t);
      // Weave in and out of the lane. The bank follows the weave, so drones lean into each swerve.
      const weave = time * 1.3 + i * 1.7;
      const r = lane.radius + 0.016 * Math.sin(weave);
      inward.copy(lane.u).multiplyScalar(-cos).addScaledVector(lane.v, -sin);
      const d = this.dronePos[i]!.copy(c).addScaledVector(inward, -r).addScaledVector(lane.normal, 0.014 * Math.sin(time * 1.9 + i * 2));
      heading.copy(lane.u).multiplyScalar(-sin).addScaledVector(lane.v, cos).multiplyScalar(Math.sign(lane.speed));
      heading.addScaledVector(inward, -0.12 * Math.cos(weave)).normalize();
      const bank = 0.7 - 0.45 * Math.cos(weave + 0.6);
      wingUp.copy(lane.normal).multiplyScalar(Math.cos(bank)).addScaledVector(inward, Math.sin(bank));
      right.crossVectors(wingUp, heading).normalize();
      wingUp.crossVectors(heading, right);
      m.makeBasis(right, wingUp, heading).scale(s.setScalar(DRONE_SCALE)).setPosition(d);
      this.drones.setMatrixAt(i, m);
      this.kick[i] = Math.max(0, this.kick[i]! - dt * 5);
      this.dronePower.setX(i, 0.45 + 0.2 * Math.sin(time * 5 + i * 1.1) + 0.6 * this.kick[i]!);
    }
    this.drones.instanceMatrix.needsUpdate = true;
    this.dronePower.needsUpdate = true;
  }

  private updateSaws(warm: boolean) {
    const count = Math.min(MAX_SAWS, this.sim.state.derived.saws);
    this.saws.count = count;
    this.saws.visible = count > 0 && !this.sim.shattering;
    if (!this.saws.visible) {
      if (warm) this.warm(this.saws);
      return;
    }
    const c = this.core.group.position;
    for (let i = 0; i < count; i++) {
      const tilt = [0.12, -0.5, 0.75, -1.05][i]!;
      q.setFromAxisAngle(a.set(Math.cos(i * 1.9), 0, Math.sin(i * 1.9)), tilt);
      // Odd blades are turned over, so their teeth also lead when they counter-rotate.
      if (i % 2) q.multiply(spin.setFromAxisAngle(X, Math.PI));
      q.multiply(spin.setFromAxisAngle(UP, this.time.value * 3.2));
      this.saws.setMatrixAt(i, m.compose(c, q, s.setScalar(0.29 + i * 0.012)));
    }
    this.saws.instanceMatrix.needsUpdate = true;
  }

  private updatePylons(dt: number, warm: boolean) {
    const count = Math.min(MAX_PYLONS, this.sim.state.derived.pylons);
    this.pylons.count = count;
    this.pylons.visible = count > 0;
    if (count === 0) {
      if (warm) this.warm(this.pylons);
      return;
    }
    this.charge = Math.min(1, this.charge + dt / SWARM.pylonInterval);
    const flash = Math.max(0, 1 - this.bolt.age / BOLT_LIFE);
    for (let i = 0; i < count; i++) {
      const orb = this.pylonTip(i, this.orbs[i]!);
      q.setFromAxisAngle(UP, this.time.value * 0.5 + i);
      this.pylons.setMatrixAt(i, m.compose(p.copy(orb).setY(orb.y - PYLON_TIP * PYLON_SCALE), q, s.setScalar(PYLON_SCALE)));
      // Builds up over the interval and lets go with the discharge.
      this.pylonPower.setX(i, 0.15 + 0.6 * this.charge * this.charge + 0.7 * flash);
    }
    this.pylons.instanceMatrix.needsUpdate = true;
    this.pylonPower.needsUpdate = true;
  }

  private updateLines(dt: number, warm: boolean) {
    const { lines } = this;
    const time = this.time.value;
    lines.begin();
    for (const beam of this.beams) {
      if (beam.age >= BEAM_LIFE) continue;
      beam.age += dt;
      const t = beam.age / BEAM_LIFE;
      if (t >= 1 || beam.drone >= this.drones.count) continue;
      const f = this.dronePos[beam.drone]!, g = beam.target;
      lines.add(f.x, f.y, f.z, g.x, g.y, g.z, this.beamColor, 0.35 * (1 - t), 0.9 * (1 - t));
      // A bright packet runs down the line.
      a.lerpVectors(f, g, Math.max(0, t * 1.3 - 0.3));
      b.lerpVectors(f, g, Math.min(1, t * 1.3));
      lines.add(a.x, a.y, a.z, b.x, b.y, b.z, WHITE, 0, 0.9);
    }

    const count = this.pylons.count;
    if (count > 0) {
      const k = this.charge * this.charge;
      for (let i = 0; i < count; i++) {
        const orb = this.orbs[i]!;
        for (let j = 0; j < 2; j++) {
          const angle = time * 1.3 + i + j * Math.PI;
          a.set(orb.x + Math.cos(angle) * 0.03, orb.y - 0.05, orb.z + Math.sin(angle) * 0.03);
          lines.arc(orb, a, ARC, 0.25 + 0.6 * k, i * 3 + j, time, 4, 0.007);
        }
        // Neighbours link up as they near full charge.
        if (i > 0 && k > 0.15) lines.arc(this.orbs[i - 1]!, orb, ARC, 0.7 * (k - 0.15), i * 7, time * 0.6, 9, 0.018);
      }
    }

    const bolt = this.bolt;
    if (bolt.age < BOLT_LIFE) {
      bolt.age += dt;
      const k = Math.max(0, 1 - bolt.age / BOLT_LIFE);
      for (let i = 1; i < bolt.count; i++) {
        const from = bolt.points[i - 1]!, to = bolt.points[i]!;
        const amp = from.distanceTo(to) * 0.1;
        for (let j = 0; j < 2; j++) lines.arc(from, to, j ? ARC : WHITE, k * k, bolt.seed + i * 5 + j, time, 6, amp);
      }
    }
    if (warm) lines.add(0, 0, 0, 0, 0, 0, WHITE, 0, 0);
    lines.end();
  }

  /** The implosion throws three waves and pulls the Dark Matter home. */
  private updateShatter() {
    const t = this.sim.shatterTime;
    if (t < SHATTER.implodeAt) {
      this.imploded = false;
      return;
    }
    if (this.imploded) return;
    this.imploded = true;
    const c = this.core.group.position;
    const { impacts } = this;
    impacts.ring(c, UP, WHITE, 0.05, 3, 1.3, 0.55, 1);
    impacts.ring(c, LANES[0]!.normal, this.core.color.hot, 0.05, 2.2, 1.2, 0.4, 0.9, 0.1);
    impacts.ring(c, LANES[2]!.normal, VOID, 0.05, 1.7, 1.4, 0.35, 0.9, 0.2);
    impacts.jet(c, ZERO, 110, this.core.color.hot, 3.6, 1, 0.009, 1.1);
    for (let i = 0; i < 22; i++) impacts.trail(c, n.randomDirection(), VOID, 1.2 + Math.random(), 0.7, 0.018);
  }

  private updateSoundscape(dt: number) {
    if (!(dt > 0)) return;
    this.recentDamage *= Math.exp(-dt / DPS_MEMORY);
    const st = this.sim.state.derived;
    const swarm = this.sim.shattering ? 0 : st.droneDps + st.sawDps + (st.pylonDamage * st.pylonChain) / SWARM.pylonInterval;
    soundscape.dps = this.recentDamage / DPS_MEMORY + swarm;
  }

  private warm(...meshes: THREE.InstancedMesh[]) {
    for (const mesh of meshes) {
      mesh.count = 1;
      mesh.visible = true;
    }
  }
}
