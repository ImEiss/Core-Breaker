import * as THREE from 'three';
import type { CoreEntity } from './coreEntity';
import type { Effects } from './fx';
import type { GameSim } from './sim';

const MAX_DRONES = 64;
const m = new THREE.Matrix4();
const q = new THREE.Quaternion();
const p = new THREE.Vector3();
const s = new THREE.Vector3();
const a = new THREE.Vector3();
const b = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);
const FORWARD = new THREE.Vector3(0, 0, 1);

function droneGeometry(): THREE.BufferGeometry {
  // A dart: stretched octahedron, nose along +Z.
  const g = new THREE.OctahedronGeometry(1, 0).toNonIndexed();
  g.scale(0.8, 0.35, 1.3);
  g.computeVertexNormals();
  return g;
}

function sawGeometry(): THREE.BufferGeometry {
  // Flat toothed ring of unit radius in the XZ plane.
  const teeth = 40, pos: number[] = [];
  for (let i = 0; i < teeth; i++) {
    const a0 = (i / teeth) * Math.PI * 2, a1 = ((i + 1) / teeth) * Math.PI * 2;
    const pt = (r: number, t: number) => [Math.cos(t) * r, 0, Math.sin(t) * r];
    const o0 = pt(1, a0), o1 = pt(1, a1), i0 = pt(0.955, a0), i1 = pt(0.955, a1), tip = pt(0.915, a0 + (a1 - a0) * 0.2);
    pos.push(...i0, ...o0, ...o1, ...i0, ...o1, ...i1, ...i0, ...i1, ...tip);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  return g;
}

/** The automation layer: orbiting drones, plasma ring saws and lightning pylons. */
export class Swarm {
  readonly group = new THREE.Group();
  private drones: THREE.InstancedMesh;
  private saws: THREE.InstancedMesh;
  private pylons: THREE.InstancedMesh;
  private dronePos = Array.from({ length: MAX_DRONES }, () => new THREE.Vector3());
  private time = 0;
  private next = 0;
  private beamColor = new THREE.Color();

  constructor(private sim: GameSim, private core: CoreEntity, fx: Effects) {
    this.drones = new THREE.InstancedMesh(droneGeometry(), new THREE.MeshLambertMaterial({ color: 0xc8d8e8, emissive: 0x1a4060 }), MAX_DRONES);
    this.saws = new THREE.InstancedMesh(sawGeometry(), new THREE.MeshBasicMaterial({
      color: 0x4dffd2, transparent: true, opacity: 0.75, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, depthWrite: false,
    }), 4);
    const spire = new THREE.CylinderGeometry(0.1, 0.55, 3, 5, 1).toNonIndexed();
    spire.computeVertexNormals();
    this.pylons = new THREE.InstancedMesh(spire, new THREE.MeshLambertMaterial({ color: 0x5a6a90, emissive: 0x2a3f9a }), 4);
    for (const mesh of [this.drones, this.saws, this.pylons]) {
      mesh.frustumCulled = false;
      mesh.count = 0;
      mesh.visible = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.group.add(mesh);
    }
    this.saws.renderOrder = 8;

    sim.on('droneFire', ({ dir }) => {
      const n = this.drones.count;
      if (n === 0) return;
      core.surface(dir, b);
      // Of three candidates, fire the one with the clearest shot, so beams rarely cross the core.
      let best = 0, bestD = Infinity;
      for (let i = 0; i < Math.min(3, n); i++) {
        const k = (this.next + i * 7) % n;
        const d = this.dronePos[k]!.distanceToSquared(b);
        if (d < bestD) { bestD = d; best = k; }
      }
      this.next = (this.next + 1) % n;
      const from = this.dronePos[best]!;
      fx.bolt(from, b, this.beamColor, 0.006, 0.12);
      fx.burst(b, core.outward(dir, a), 2, this.beamColor, 0.5, 0.008, 0.8, 0.3);
    });
    sim.on('sawBite', ({ dir }) => {
      core.surface(dir, b, 1.02);
      core.outward(dir, a);
      s.crossVectors(UP, a).normalize();
      fx.burst(b, s, 4, new THREE.Color(0x7dffe0), 1.3, 0.009, 0.35, 0.35);
    });
    sim.on('lightning', ({ dirs }) => {
      const color = new THREE.Color(0x8fa8ff);
      const n = Math.max(1, this.pylons.count);
      const from = new THREE.Vector3();
      this.pylonTip(Math.floor(Math.random() * n), from);
      for (const d of dirs) {
        core.surface(d, b, 1.03);
        fx.lightning(from, b, color);
        fx.burst(b, core.outward(d, a), 4, color, 0.9, 0.011, 0.9, 0.35);
        from.copy(b);
      }
    });
  }

  /** Pylons stand behind and beside the core, out of the seated player's swing. */
  private pylonTip(i: number, out: THREE.Vector3) {
    const angle = Math.PI + (i - 1.5) * 0.75;
    return out.set(Math.sin(angle) * 0.62, 0.05, Math.cos(angle) * 0.62).add(this.core.group.position);
  }

  update(dt: number) {
    this.time += dt;
    const st = this.sim.state.derived;
    const c = this.core.group.position;
    this.beamColor.copy(this.core.color.accent).lerp(new THREE.Color(0x66ccff), 0.5);

    const n = Math.min(MAX_DRONES, st.drones);
    this.drones.count = n;
    this.drones.visible = n > 0;
    if (n > 0) {
      for (let i = 0; i < n; i++) {
        // Three interleaved orbit shells with different tilts.
        const shell = i % 3;
        const speed = 0.7 - shell * 0.16;
        const t = this.time * speed * (shell === 1 ? -1 : 1) + i * 2.399;
        const r = 0.36 + shell * 0.05 + 0.012 * Math.sin(this.time * 1.7 + i);
        const tilt = (shell - 1) * 0.65 + 0.2 * Math.sin(i * 1.3);
        const x = Math.cos(t) * r, z = Math.sin(t) * r;
        const d = this.dronePos[i]!.set(x, z * Math.sin(tilt) + 0.02 * Math.sin(this.time * 3 + i * 2), z * Math.cos(tilt)).add(c);
        // Nose toward the core.
        q.setFromUnitVectors(FORWARD, a.copy(c).sub(d).normalize());
        this.drones.setMatrixAt(i, m.compose(d, q, s.setScalar(0.0125)));
      }
      this.drones.instanceMatrix.needsUpdate = true;
    }

    this.saws.count = st.saws;
    this.saws.visible = st.saws > 0 && !this.sim.shattering;
    if (this.saws.visible) {
      for (let i = 0; i < st.saws; i++) {
        const tilt = [0.12, -0.5, 0.75, -1.05][i]!;
        q.setFromAxisAngle(a.set(Math.cos(i * 1.9), 0, Math.sin(i * 1.9)), tilt);
        q.multiply(new THREE.Quaternion().setFromAxisAngle(UP, this.time * (i % 2 ? -5 : 5)));
        this.saws.setMatrixAt(i, m.compose(c, q, s.setScalar(0.29 + i * 0.012)));
      }
      this.saws.instanceMatrix.needsUpdate = true;
    }

    this.pylons.count = st.pylons;
    this.pylons.visible = st.pylons > 0;
    if (this.pylons.visible) {
      for (let i = 0; i < st.pylons; i++) {
        this.pylonTip(i, p).y += 0.015 * Math.sin(this.time * 1.4 + i) - 0.09;
        q.setFromAxisAngle(UP, this.time * 0.5 + i);
        this.pylons.setMatrixAt(i, m.compose(p, q, s.setScalar(0.055)));
      }
      this.pylons.instanceMatrix.needsUpdate = true;
    }
  }
}
