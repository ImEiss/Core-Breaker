import * as THREE from 'three';
import { WEAKPOINT, type TierDef } from '../config/balance';
import type { Effects } from './fx';
import { icosphereFaces } from './icosphere';
import { SHATTER } from './prestige';
import type { GameSim } from './sim';
import type { Vec3 } from './vec';

/** Radius of the layer being fought. Every layer unfolds to this size, so reach never changes. */
export const CORE_RADIUS = 0.25;
const INNER_SCALE = 0.78;
const REACTOR_REST = 0.15;
const REACTOR_EXPOSED = 0.215;
const MAX_PLATES = 180;

/** Merged geometry for all plates of a layer: one draw call, posed per plate in the vertex shader. */
function buildPlates(frequency: number): THREE.BufferGeometry {
  const pos: number[] = [], nor: number[] = [], dir: number[] = [], info: number[] = [], uv: number[] = [];
  const v = new THREE.Vector3(), n = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
  const u = new THREE.Vector3(), w = new THREE.Vector3();
  icosphereFaces(frequency).forEach((f, index) => {
    const c = new THREE.Vector3(f.dir.x, f.dir.y, f.dir.z);
    const corners = [f.a, f.b, f.c].map((p) => new THREE.Vector3(p.x, p.y, p.z));
    const seed = (Math.sin(index * 127.1 + frequency * 31.7) * 43758.5453) % 1;
    u.copy(corners[0]!).sub(c).normalize();
    w.crossVectors(c, u).normalize();
    const ring = (shrink: number, radius: number) =>
      corners.map((p) => new THREE.Vector3().lerpVectors(p, c, shrink).normalize().multiplyScalar(radius));
    const top = ring(0.2, 1), bevel = ring(0.07, 0.955), base = ring(0.1, 0.84);
    const tri = (a: THREE.Vector3, b: THREE.Vector3, d: THREE.Vector3, edge: number) => {
      n.crossVectors(e1.subVectors(b, a), e2.subVectors(d, a)).normalize();
      for (const p of [a, b, d]) {
        pos.push(p.x, p.y, p.z);
        nor.push(n.x, n.y, n.z);
        dir.push(c.x, c.y, c.z);
        info.push(index, Math.abs(seed), edge);
        v.copy(p).sub(c);
        uv.push(v.dot(u) * 0.9 + Math.abs(seed) * 5, v.dot(w) * 0.9 + Math.abs(seed * 7) % 5);
      }
    };
    tri(top[0]!, top[1]!, top[2]!, 0);
    for (let i = 0; i < 3; i++) {
      const j = (i + 1) % 3;
      tri(bevel[i]!, bevel[j]!, top[j]!, 1);
      tri(bevel[i]!, top[j]!, top[i]!, 1);
      tri(base[i]!, base[j]!, bevel[j]!, 2);
      tri(base[i]!, bevel[j]!, bevel[i]!, 2);
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('aDir', new THREE.Float32BufferAttribute(dir, 3));
  g.setAttribute('aInfo', new THREE.Float32BufferAttribute(info, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return g;
}

/** Tiling Voronoi edge-distance map, baked once: cracks then cost a single texture read per pixel. */
function crackTexture(): THREE.DataTexture {
  const size = 256, cells = 7;
  const px: number[] = [], py: number[] = [];
  for (let i = 0; i < cells * cells; i++) {
    px.push(Math.random());
    py.push(Math.random());
  }
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const fx = (x / size) * cells, fy = (y / size) * cells;
      let d1 = 9, d2 = 9;
      for (let j = -1; j <= 1; j++) {
        for (let i = -1; i <= 1; i++) {
          const cx = Math.floor(fx) + i, cy = Math.floor(fy) + j;
          const k = ((cy + cells) % cells) * cells + ((cx + cells) % cells);
          const d = Math.hypot(cx + px[k]! - fx, cy + py[k]! - fy);
          if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
        }
      }
      const o = (y * size + x) * 4;
      data[o] = Math.min(255, (d2 - d1) * 255);
      data[o + 1] = Math.min(255, d1 * 255);
      data[o + 3] = 255;
    }
  }
  const t = new THREE.DataTexture(data, size, size);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}

const LIGHTING = /* glsl */ `
  vec3 shade(vec3 base, vec3 n, vec3 v, float gloss) {
    vec3 key = normalize(vec3(0.45, 0.8, 0.5)), fill = normalize(vec3(-0.7, -0.1, 0.4));
    float k = max(0.0, dot(n, key)), f = max(0.0, dot(n, fill));
    float spec = pow(max(0.0, dot(n, normalize(key + v))), 28.0) * gloss;
    return base * (0.22 + 0.95 * k + 0.3 * f) + spec;
  }`;

class PlateLayer {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  readonly state = new Uint8Array(256 * 4);
  readonly flash = new Float32Array(MAX_PLATES);
  private texture: THREE.DataTexture;
  u: Record<string, THREE.IUniform>;

  constructor(cracks: THREE.Texture, private geometries: Map<number, THREE.BufferGeometry>) {
    this.texture = new THREE.DataTexture(this.state, 256, 1);
    this.u = {
      uState: { value: this.texture }, uCracks: { value: cracks }, uTime: { value: 0 }, uRough: { value: 0 },
      uAssemble: { value: 1 }, uPlate: { value: new THREE.Color() }, uAlt: { value: new THREE.Color() },
      uHot: { value: new THREE.Color() }, uDim: { value: 1 },
    };
    this.mesh = new THREE.Mesh(this.geometry(2), new THREE.ShaderMaterial({
      uniforms: this.u,
      vertexShader: /* glsl */ `
        uniform highp sampler2D uState; uniform float uRough, uAssemble;
        attribute vec3 aDir, aInfo;
        varying vec3 vN, vV, vP; varying vec4 vS; varying vec2 vUv; varying vec2 vI;
        void main() {
          vS = texelFetch(uState, ivec2(int(aInfo.x + 0.5), 0), 0);
          float seed = aInfo.y;
          float rise = (fract(seed * 13.7) - 0.6) * 0.13 * uRough;
          vec3 c = aDir * (0.9 + rise);
          vec3 p = position + aDir * rise;
          // Damaged plates work loose, struck plates jolt inward.
          p += aDir * (vS.r * 0.035 - vS.g * 0.05);
          p = mix(c, p, vS.b * (1.0 - 0.06 * vS.r));
          float t = clamp(uAssemble * 1.8 - seed * 0.8, 0.0, 1.0);
          float away = pow(1.0 - t, 3.0);
          p = mix(p, c, away) + aDir * away * 2.6 + cross(aDir, vec3(0.0, 1.0, 0.0)) * away * 1.4;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          vN = normalMatrix * normal; vV = -mv.xyz; vUv = uv; vI = vec2(seed, aInfo.z); vP = p;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D uCracks; uniform vec3 uPlate, uAlt, uHot; uniform float uTime, uDim;
        varying vec3 vN, vV, vP; varying vec4 vS; varying vec2 vUv; varying vec2 vI;
        ${LIGHTING}
        void main() {
          vec3 n = normalize(vN), v = normalize(vV);
          float damage = vS.r;
          vec2 cr = texture2D(uCracks, vUv).rg;
          vec3 base = mix(uPlate, uAlt, fract(vI.x * 7.3) * 0.7 + 0.25 * cr.g);
          base *= 0.8 + 0.4 * cr.g;
          vec3 col = shade(base, n, v, 0.35);
          float rim = pow(1.0 - max(0.0, dot(n, v)), 3.0);
          col += uAlt * rim * 0.5;
          float width = 0.02 + 0.2 * damage;
          float crack = (1.0 - smoothstep(width * 0.35, width, cr.r)) * smoothstep(0.02, 0.18, damage);
          float pulse = 0.85 + 0.15 * sin(uTime * 5.0 + vI.x * 30.0);
          float seam = vI.y > 1.5 ? 0.5 : vI.y > 0.5 ? 0.1 : 0.0;
          col += uHot * (crack * (0.5 + 1.5 * damage) + seam * (0.35 + damage) + damage * damage * 0.35) * pulse;
          col = mix(col, vec3(1.0), vS.g * 0.75);
          gl_FragColor = vec4(col * uDim, 1.0);
          #include <colorspace_fragment>
        }`,
    }));
    this.mesh.frustumCulled = false;
  }

  geometry(frequency: number): THREE.BufferGeometry {
    let g = this.geometries.get(frequency);
    if (!g) this.geometries.set(frequency, (g = buildPlates(frequency)));
    return g;
  }

  configure(def: TierDef, layer: number) {
    this.mesh.geometry = this.geometry(def.layerFrequency[layer]!);
    const depth = layer / Math.max(1, def.layerHp.length - 1);
    (this.u.uPlate!.value as THREE.Color).set(def.palette.plate).lerp(new THREE.Color(def.palette.plateAlt), depth * 0.5);
    (this.u.uAlt!.value as THREE.Color).set(def.palette.plateAlt).lerp(new THREE.Color(def.palette.hot), depth * 0.3);
    (this.u.uHot!.value as THREE.Color).set(def.palette.hot);
    this.u.uRough!.value = def.roughness;
    this.flash.fill(0);
    for (let i = 0; i < 256; i++) this.state.set([0, 0, 255, 0], i * 4);
    this.texture.needsUpdate = true;
  }

  sync(hp: Float64Array, max: number, dt: number) {
    for (let i = 0; i < hp.length; i++) {
      const f = (this.flash[i] = Math.max(0, this.flash[i]! - dt * 6));
      this.state[i * 4] = 255 * (1 - hp[i]! / max);
      this.state[i * 4 + 1] = 255 * f;
      this.state[i * 4 + 2] = hp[i]! > 0 ? 255 : 0;
    }
    this.texture.needsUpdate = true;
  }
}

const tmpV = new THREE.Vector3();
const tmpQ = new THREE.Quaternion();
const tmpM = new THREE.Matrix4();
const tmpS = new THREE.Vector3();
const FORWARD = new THREE.Vector3(0, 0, 1);

/** Everything you can see of the Cosmic Core. Reads the simulation, never changes it. */
export class CoreEntity {
  readonly group = new THREE.Group();
  /** Rotating part. Simulation directions are in this frame. */
  readonly spin = new THREE.Group();
  readonly color = { hot: new THREE.Color(), accent: new THREE.Color(), plate: new THREE.Color(), reactor: new THREE.Color() };

  private outer: PlateLayer;
  private inner: PlateLayer;
  private reactor: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private halo: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private shield: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private crystals: THREE.InstancedMesh;
  private fractures: THREE.InstancedMesh;
  private time = 0;
  private unfold = 1;
  private assemble = 0;
  private dirty = true;
  private exposed = 0;
  private flare = 0;
  private knock = new THREE.Vector3();
  private knockVel = new THREE.Vector3();
  private imploded = false;
  private rebuilt = true;
  private shieldGlow = 0;

  constructor(private sim: GameSim, private fx: Effects) {
    const cracks = crackTexture();
    const geometries = new Map<number, THREE.BufferGeometry>();
    this.outer = new PlateLayer(cracks, geometries);
    this.inner = new PlateLayer(cracks, geometries);
    this.outer.geometry(3); // Build both resolutions up front so no layer change can hitch.
    this.inner.mesh.scale.setScalar(CORE_RADIUS * INNER_SCALE);
    this.inner.u.uDim!.value = 0.55;

    this.reactor = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 3), new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 }, uColor: { value: this.color.reactor }, uHot: { value: this.color.hot }, uCracks: { value: cracks },
        uDamage: { value: 0 }, uFlare: { value: 0 },
      },
      vertexShader: /* glsl */ `
        uniform float uTime, uDamage; varying vec3 vN, vV, vP;
        void main() {
          float w = sin(position.x * 9.0 + uTime * 3.0) * sin(position.y * 8.0 - uTime * 2.2) * sin(position.z * 7.0 + uTime * 1.7);
          vec3 p = position * (1.0 + w * (0.03 + 0.09 * uDamage));
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          vN = normalMatrix * normal; vV = -mv.xyz; vP = position;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D uCracks; uniform vec3 uColor, uHot; uniform float uTime, uDamage, uFlare;
        varying vec3 vN, vV, vP;
        void main() {
          float f = max(0.0, dot(normalize(vN), normalize(vV)));
          vec2 uv = vec2(atan(vP.x, vP.z) * 0.637, vP.y) + uTime * vec2(0.02, 0.035);
          vec2 c = texture2D(uCracks, uv * 0.75).rg;
          float vein = 1.0 - smoothstep(0.0, 0.16 + 0.3 * uDamage, c.r);
          vec3 col = mix(uHot * 0.35, uColor, f * 0.8) + uColor * vein * 0.9;
          col += vec3(1.0) * (pow(f, 5.0) * 0.45 + uFlare);
          gl_FragColor = vec4(col, 1.0);
          #include <colorspace_fragment>
        }`,
    }));

    this.halo = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({
      uniforms: { uColor: { value: this.color.reactor }, uPower: { value: 0.5 } },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv * 2.0 - 1.0;
          vec4 mv = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          mv.xy += position.xy * length(modelMatrix[0].xyz);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor; uniform float uPower; varying vec2 vUv;
        void main() {
          float d = max(0.0, 1.0 - length(vUv));
          gl_FragColor = vec4(uColor * (d * d * 0.8 + pow(d, 6.0)) * uPower, 1.0);
          #include <colorspace_fragment>
        }`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    this.halo.renderOrder = 5;

    this.shield = new THREE.Mesh(new THREE.IcosahedronGeometry(CORE_RADIUS * 1.13, 5), new THREE.ShaderMaterial({
      uniforms: { uColor: { value: this.color.accent }, uGlow: { value: 0 }, uAmount: { value: 0 }, uTime: { value: 0 } },
      vertexShader: /* glsl */ `
        varying vec3 vN, vV, vP;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vN = normalMatrix * normalize(position); vV = -mv.xyz; vP = normalize(position);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor; uniform float uGlow, uAmount, uTime; varying vec3 vN, vV, vP;
        void main() {
          float rim = pow(1.0 - max(0.0, dot(normalize(vN), normalize(vV))), 2.2);
          float bands = smoothstep(0.9, 1.0, sin(vP.y * 60.0 - uTime * 2.0)) + smoothstep(0.93, 1.0, sin(atan(vP.x, vP.z) * 18.0));
          gl_FragColor = vec4(uColor * (rim * 0.9 + bands * 0.12 + uGlow * 0.4) * (0.35 + 0.65 * uAmount), 1.0);
          #include <colorspace_fragment>
        }`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    this.shield.renderOrder = 6;

    // Weakpoints: crystal cluster with its own glow, drawn on top of the plates.
    const crystal = new THREE.OctahedronGeometry(1, 0);
    crystal.scale(0.6, 0.6, 1.5);
    crystal.computeVertexNormals();
    this.crystals = new THREE.InstancedMesh(crystal, new THREE.MeshBasicMaterial({
      transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    }), WEAKPOINT.max * 3);
    this.crystals.frustumCulled = false;
    this.crystals.renderOrder = 7;
    this.crystals.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < this.crystals.count; i++) this.crystals.setColorAt(i, new THREE.Color(1, 1, 1));

    // The glowing fracture each cluster grows from, plus a closing ring that shows how long it lasts.
    this.fractures = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({
      uniforms: { uCracks: { value: cracks }, uTime: { value: 0 } },
      vertexShader: /* glsl */ `
        varying vec2 vUv; varying float vAge;
        void main() {
          vUv = uv * 2.0 - 1.0; vAge = instanceColor.r;
          gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D uCracks; uniform float uTime; varying vec2 vUv; varying float vAge;
        void main() {
          float r = length(vUv), fall = max(0.0, 1.0 - r);
          float vein = 1.0 - smoothstep(0.02, 0.14, texture2D(uCracks, vUv * 0.32 + 0.5).r);
          float ring = smoothstep(0.05, 0.0, abs(r - mix(0.9, 0.3, vAge)));
          float beat = 0.75 + 0.25 * sin(uTime * 9.0);
          vec3 c = vec3(1.0, 0.72, 0.25) * (fall * fall * 1.1 * beat + vein * fall * 1.6) + vec3(1.0, 0.93, 0.7) * ring * 0.8;
          gl_FragColor = vec4(c, 1.0);
          #include <colorspace_fragment>
        }`,
      transparent: true, depthWrite: false, depthTest: true, blending: THREE.AdditiveBlending,
    }), WEAKPOINT.max);
    this.fractures.frustumCulled = false;
    this.fractures.renderOrder = 6;
    this.fractures.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < WEAKPOINT.max; i++) this.fractures.setColorAt(i, new THREE.Color(0, 0, 0));

    this.spin.add(this.outer.mesh, this.inner.mesh, this.reactor, this.crystals, this.fractures);
    this.group.add(this.spin, this.halo, this.shield);
    this.applyTier();
    this.listen();
  }

  /** Core-space direction to a stage-space surface point. */
  surface(dir: Vec3, out: THREE.Vector3, lift = 1): THREE.Vector3 {
    return this.outward(dir, out).multiplyScalar(CORE_RADIUS * lift).add(this.group.position);
  }
  /** Core-space direction to a stage-space direction. */
  outward(dir: Vec3, out: THREE.Vector3): THREE.Vector3 {
    return out.set(dir.x, dir.y, dir.z).applyQuaternion(this.spin.quaternion);
  }
  /** Stage-space point to a core-space unit direction. */
  toCoreDir(point: THREE.Vector3): Vec3 {
    tmpV.copy(point).sub(this.group.position).applyQuaternion(tmpQ.copy(this.spin.quaternion).invert()).normalize();
    return { x: tmpV.x, y: tmpV.y, z: tmpV.z };
  }

  private listen() {
    const { sim, fx } = this;
    const at = new THREE.Vector3(), n = new THREE.Vector3();
    sim.on('hit', (h) => {
      this.dirty = true;
      const reach = h.source === 'punch' ? 0.95 : 0.985;
      const cos = h.weak ? reach - 0.05 : reach;
      sim.core.faces.forEach((f, i) => {
        if (f.dir.x * h.dir.x + f.dir.y * h.dir.y + f.dir.z * h.dir.z > cos) {
          this.outer.flash[i] = Math.max(this.outer.flash[i]!, h.source === 'punch' ? 1 : 0.35);
        }
      });
      if (h.source === 'punch') {
        this.outward(h.dir, n);
        this.knockVel.addScaledVector(n, -0.35 * Math.min(1.6, h.speed / 2.5));
        this.flare = Math.max(this.flare, h.crit ? 0.5 : 0.25);
      }
    });
    sim.on('plateBreak', (p) => {
      this.dirty = true;
      this.surface(p.dir, at);
      this.outward(p.dir, n);
      fx.chunk(at, n, this.color.plate, 0.03, 0.55);
      if (Math.random() < 0.6) fx.chunk(at, n, this.color.plate, 0.016, 0.8);
      fx.burst(at, n, 5, this.color.hot, 0.9, 0.012, 0.7);
      const gems = p.layer === 0 ? 1 : 2;
      for (let i = 0; i < gems; i++) fx.shard(at, n, this.color.accent, p.flight);
    });
    sim.on('reactorChip', (c) => {
      this.surface(c.dir, at, 0.9);
      this.outward(c.dir, n);
      fx.burst(at, n, 14, this.color.reactor, 1.2, 0.014, 0.8);
      for (let i = 0; i < 4; i++) fx.shard(at, n, this.color.accent, c.flight);
    });
    sim.on('layerBreak', () => {
      this.dirty = true;
      this.showLayer();
      this.unfold = 0;
      this.flare = 1;
      fx.ring(this.group.position, n.set(0, 1, 0), this.color.accent, 0.2, 1.1, 0.9, 0.12);
      fx.burst(this.group.position, n.set(0, 0, 0), 50, this.color.hot, 1.8, 0.016, 2, 0.9);
    });
    sim.on('shieldHit', () => (this.shieldGlow = 1));
    sim.on('shieldUp', () => (this.shieldGlow = 1.5));
    sim.on('shieldBreak', () => {
      fx.burst(this.group.position, n.set(0, 0, 0), 40, this.color.accent, 1.6, 0.014, 2, 0.7);
      fx.ring(this.group.position, n.set(0, 1, 0), this.color.accent, 0.28, 0.7, 0.5, 0.1);
      fx.ring(this.group.position, n.set(0, 0, 1), this.color.accent, 0.28, 0.7, 0.5, 0.1);
    });
    sim.on('weakShatter', (w) => {
      this.surface(w.dir, at, 1.04);
      this.outward(w.dir, n);
      fx.burst(at, n, 26, new THREE.Color(1, 0.95, 0.75), 1.7, 0.015, 0.9, 0.7);
      fx.ring(at, n, this.color.hot, 0.02, 0.2, 0.5, 0.25);
    });
    sim.on('shatter', () => {
      this.imploded = false;
      this.rebuilt = false;
    });
    sim.on('coreReady', () => {
      // Also reached after importing a save, when no shatter animation ran.
      if (!this.rebuilt || !sim.shattering) this.applyTier();
      this.assemble = Math.max(this.assemble, 0.999);
    });
  }

  private applyTier() {
    const p = this.sim.core.def.palette;
    this.color.hot.set(p.hot);
    this.color.accent.set(p.accent);
    this.color.plate.set(p.plateAlt);
    this.color.reactor.set(p.reactor);
    this.rebuilt = true;
    this.imploded = false;
    this.showLayer();
    this.unfold = 1;
  }

  private showLayer() {
    const c = this.sim.core;
    this.outer.mesh.visible = !c.atReactor;
    this.inner.mesh.visible = c.layer + 1 < c.layerCount;
    if (!c.atReactor) this.outer.configure(c.def, c.layer);
    if (this.inner.mesh.visible) this.inner.configure(c.def, c.layer + 1);
    this.dirty = true;
  }

  /** Returns events the caller should sound or flash: 'implode' exactly once per shatter. */
  update(dt: number): 'implode' | null {
    const { sim, fx } = this;
    const core = sim.core;
    this.time += dt;
    let event: 'implode' | null = null;

    // Slow drift plus a springy recoil from punches.
    this.spin.rotation.y += dt * 0.06;
    this.knockVel.addScaledVector(this.knock, -220 * dt).multiplyScalar(Math.exp(-9 * dt));
    this.knock.addScaledVector(this.knockVel, dt).clampLength(0, 0.03);
    this.spin.position.copy(this.knock);
    this.shield.position.copy(this.knock);
    this.flare = Math.max(0, this.flare - dt * 3);
    this.shieldGlow = Math.max(0, this.shieldGlow - dt * 4);

    this.unfold = Math.min(1, this.unfold + dt / 0.7);
    const ease = 1 - (1 - this.unfold) ** 3;
    this.outer.mesh.scale.setScalar(CORE_RADIUS * (INNER_SCALE + (1 - INNER_SCALE) * ease));
    this.outer.u.uDim!.value = 0.55 + 0.45 * ease;
    this.exposed += ((core.atReactor ? 1 : 0) - this.exposed) * Math.min(1, dt * 5);
    let reactorR = REACTOR_REST + (REACTOR_EXPOSED - REACTOR_REST) * this.exposed;
    let haloPower = 0.35 + 0.1 * Math.sin(this.time * 2) + this.flare * 0.5 + 0.35 * this.exposed;
    let reactorFlare = this.flare * 0.4;

    if (sim.shattering) {
      const t = sim.shatterTime;
      if (t < SHATTER.implodeAt) {
        const k = t / SHATTER.implodeAt;
        this.outer.mesh.visible = this.inner.mesh.visible = false;
        this.exposed = 1;
        // Swell with a tremor, then collapse in the last fifth.
        reactorR = REACTOR_EXPOSED * (k < 0.8 ? 1 + 0.35 * k + 0.03 * Math.sin(t * 70) : 1.28 * ((1 - k) / 0.2) ** 2 + 0.05);
        reactorFlare = k;
        haloPower = 0.7 + 1.2 * k;
        if (Math.random() < dt * 50) fx.implode(this.group.position, 0.7, 3, this.color.hot, 0.16);
      } else if (!this.imploded) {
        this.imploded = true;
        event = 'implode';
        this.explode();
      }
      if (t >= SHATTER.implodeAt) {
        reactorR = 0.001;
        haloPower = Math.max(0, 1.6 - (t - SHATTER.implodeAt) * 1.2);
      }
      if (t >= SHATTER.rebuildAt) {
        if (!this.rebuilt) {
          this.applyTier();
          this.assemble = 0;
        }
        const k = (t - SHATTER.rebuildAt) / (SHATTER.total - SHATTER.rebuildAt);
        this.assemble = k;
        reactorR = REACTOR_REST * Math.min(1, k * 1.5);
        haloPower = 0.5 * k;
      } else if (this.imploded) {
        this.outer.mesh.visible = this.inner.mesh.visible = false;
      }
    } else if (this.assemble < 1) {
      this.assemble = Math.min(1, this.assemble + dt / 1.4);
    }
    this.outer.u.uAssemble!.value = this.inner.u.uAssemble!.value = this.assemble;

    const flashing = !core.atReactor && this.outer.flash.some((f) => f > 0);
    if (!core.atReactor && this.rebuilt && (this.dirty || flashing)) {
      this.outer.sync(core.hp, core.plateMaxHp, dt);
      this.dirty = flashing;
    }

    this.outer.u.uTime!.value = this.inner.u.uTime!.value = this.time;
    this.reactor.scale.setScalar(reactorR);
    const ru = this.reactor.material.uniforms;
    ru.uTime!.value = this.time;
    ru.uDamage!.value = core.atReactor ? 1 - core.layerFraction : sim.shattering ? 1 : 0;
    ru.uFlare!.value = reactorFlare;
    this.halo.scale.setScalar(1.15);
    this.halo.material.uniforms.uPower!.value = haloPower;

    this.shield.visible = core.shield > 0 && !sim.shattering;
    if (this.shield.visible) {
      const su = this.shield.material.uniforms;
      su.uGlow!.value = this.shieldGlow;
      su.uAmount!.value = core.shield / core.shieldMax;
      su.uTime!.value = this.time;
    }
    this.updateCrystals();
    return event;
  }

  private explode() {
    const c = this.group.position, n = new THREE.Vector3();
    const white = new THREE.Color(1, 1, 1);
    const dark = new THREE.Color(0xb06bff);
    this.fx.ring(c, n.set(0, 1, 0), white, 0.05, 2.4, 1.1, 0.1);
    this.fx.ring(c, n.set(0.35, 0.9, 0.2).normalize(), this.color.hot, 0.05, 1.7, 0.9, 0.08);
    this.fx.ring(c, n.set(-0.4, 0.85, 0.3).normalize(), dark, 0.05, 1.4, 1.3, 0.08);
    this.fx.burst(c, n.set(0, 0, 0), 160, this.color.hot, 3, 0.02, 2, 1.3);
    for (let i = 0; i < 44; i++) {
      n.randomDirection();
      this.fx.chunk(c, n, this.color.plate, 0.012 + 0.025 * Math.random(), 1.6);
    }
    for (let i = 0; i < 40; i++) {
      n.randomDirection();
      this.fx.shard(c, n, dark, 1.3 + Math.random() * 1.1, 0.015, 0.75);
    }
  }

  private updateCrystals() {
    const list = this.sim.weakpoints;
    let i = 0, f = 0;
    for (const w of list) {
      const grow = Math.min(1, w.age * 4) * Math.min(1, (WEAKPOINT.lifetime - w.age) * 2);
      const beat = 1 + 0.12 * Math.sin(this.time * 9 + w.id);
      tmpV.set(w.dir.x, w.dir.y, w.dir.z);
      const base = tmpQ.setFromUnitVectors(FORWARD, tmpV).clone();
      const size = 0.21 * grow;
      tmpM.compose(tmpS.copy(tmpV).multiplyScalar(CORE_RADIUS * 1.045), base, new THREE.Vector3(size, size, size));
      this.fractures.setMatrixAt(f, tmpM);
      this.fractures.instanceColor!.setX(f++, w.age / WEAKPOINT.lifetime);
      for (let k = 0; k < 3; k++, i++) {
        const s = 0.02 * grow * (k === 0 ? 1.25 * beat : 0.75) * (1 + 0.5 * w.focus);
        const a = (k * 2.1) + w.id;
        tmpS.set(k ? Math.cos(a) * 0.022 : 0, k ? Math.sin(a) * 0.022 : 0, 0).applyQuaternion(base);
        tmpS.addScaledVector(tmpV, CORE_RADIUS * 1.03);
        tmpM.compose(tmpS, base, new THREE.Vector3(s, s, s));
        this.crystals.setMatrixAt(i, tmpM);
        const c = k === 0 ? 1 : 0.7;
        this.crystals.instanceColor!.setXYZ(i, c, c * (0.85 - 0.35 * w.focus), c * (0.35 + 0.4 * beat - 0.5 * w.focus));
      }
    }
    this.crystals.count = i;
    this.fractures.count = f;
    this.crystals.visible = this.fractures.visible = i > 0;
    (this.fractures.material as THREE.ShaderMaterial).uniforms.uTime!.value = this.time;
    if (i > 0) {
      this.fractures.instanceMatrix.needsUpdate = true;
      this.fractures.instanceColor!.needsUpdate = true;
      this.crystals.instanceMatrix.needsUpdate = true;
      this.crystals.instanceColor!.needsUpdate = true;
    }
  }
}
