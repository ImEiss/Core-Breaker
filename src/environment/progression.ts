import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { AUTHORED_TIERS, themeFor } from '../config/tiers';

/**
 * The arena grows with the core tier: every two tiers add a layer of scenery, and
 * eight nodes on the rim of the floor count the tiers themselves.
 *
 * Everything is built once and only shown, hidden or eased by uniforms, so changing
 * stage never allocates and there is nothing to clean up. All motion follows
 * update(dt); there are no timers. Seven draw calls per eye at most.
 */

export const STAGES = 4;
export const TRACKER_NODES = AUTHORED_TIERS;

export function stageForTier(tier: number): number {
  return Math.min(STAGES, Math.floor((tier - 1) / 2) + 1);
}

/** Seconds each layer takes to arrive. */
const ARRIVE = { debris: 4, pylons: 4, hoops: 5, motes: 4, energy: 5, veil: 6 } as const;
type Layer = keyof typeof ARRIVE;
const LAYERS = Object.keys(ARRIVE) as Layer[];
/** Stage from which each layer is present. */
const FROM_STAGE: Record<Layer, number> = { debris: 2, pylons: 2, hoops: 3, motes: 3, energy: 4, veil: 4 };

const NODES_PER_SECOND = 1.5;
const PULSE_SECONDS = 2.6;
/** Frames during which every layer is submitted, unlit, to compile shaders before play. */
const WARM_FRAMES = 2;

/** Light per stage for the rim pulse. */
const STAGE_COLOR = [0x6fa8ff, 0xffb35c, 0x5fd8ff, 0xc08aff] as const;
const SALVAGE = new THREE.Color(0xffa648);
const CONTAINMENT = new THREE.Color(0x46c8ff);

/** Outside the floor's outermost line (2.22 m) and its edge (2.3 m), so a standing player never walks into a mast. */
const PYLON_RADIUS = 2.5;
const NODE_RADIUS = 2.22;
/** Degrees either side of straight ahead, seen from the core. The gap in the middle is what the core hides from a seated player. */
const PYLON_ANGLES = [-76, -60, -44, 44, 60, 76] as const;
const NODE_ANGLES = [-66, -54, -42, -30, 30, 42, 54, 66] as const;

/**
 * 0 in the part of the view around the core, its status arc and the desktop panels, 1 to the sides and
 * overhead. `soft` widens the change from one to the other. Measured from each eye to the core, so it holds wherever a standing player walks.
 */
const CALM = /* glsl */ `
  uniform vec3 uFocus;
  float calm(vec3 world, float soft) {
    vec3 d = world - cameraPosition;
    vec2 f = uFocus.xz - cameraPosition.xz;
    float ahead = dot(d.xz, f) / max(1e-4, length(d.xz) * length(f));
    float up = d.y / max(1e-4, length(d));
    float side = 1.0 - smoothstep(0.80 - 0.25 * soft, 0.93, ahead);
    float over = smoothstep(0.42 - 0.04 * soft, 0.56 + 0.3 * soft, up);
    return side + over - side * over;
  }`;

/** Violet, rose and teal, never the full rainbow. */
const PRISM = /* glsl */ `
  vec3 prism(float t) {
    vec3 c = mix(vec3(0.42, 0.16, 1.0), vec3(1.0, 0.22, 0.62), 0.5 + 0.5 * sin(t));
    return mix(c, vec3(0.12, 0.85, 0.8), smoothstep(0.2, 1.0, sin(t * 0.7 + 2.0)));
  }`;

interface Uniform<T> {
  value: T;
}

interface HullOptions {
  color: number;
  show: Uniform<number>;
  energy: Uniform<number>;
  /** Meters below its place an instance starts from. */
  rise?: number;
  /** Solid hulls are there before they light up; the others fade in from the dark. */
  solid?: boolean;
  /** Glow of instances that arrived before the latest one. */
  past?: number;
  /** Keep the view around the core dark. */
  calm?: boolean;
}

/** (shade, glow) per vertex: shade scales the hull color, glow turns the part into an emitter. */
function part(source: THREE.BufferGeometry, shade: number, glow: number): THREE.BufferGeometry {
  const g = source.index ? source.toNonIndexed() : source;
  g.deleteAttribute('uv');
  g.computeVertexNormals();
  const n = g.getAttribute('position').count;
  const data = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) data.set([shade, glow], i * 2);
  g.setAttribute('aPart', new THREE.BufferAttribute(data, 2));
  return g;
}

function rockGeometry(): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(1, 1);
  const p = g.getAttribute('position');
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    // A function of the position alone, so faces that share a corner stay joined.
    v.multiplyScalar(0.8 + 0.22 * Math.sin(v.x * 5.1 + v.y * 3.3) + 0.14 * Math.sin(v.z * 6.7 + v.x * 2.9));
    p.setXYZ(i, v.x, v.y * 0.72, v.z);
  }
  return part(g, 1, 0);
}

/** Salvage mast, foot at the origin, crane arm along +X. */
function pylonGeometry(): THREE.BufferGeometry {
  const box = (w: number, h: number, d: number, x: number, y: number, z = 0, tilt = 0) =>
    new THREE.BoxGeometry(w, h, d).rotateZ(tilt).translate(x, y, z);
  return mergeGeometries([
    part(new THREE.CylinderGeometry(0.14, 0.22, 0.34, 6).translate(0, 0.05, 0), 0.7, 0),
    part(new THREE.CylinderGeometry(0.15, 0.15, 0.03, 6).translate(0, 0.25, 0), 1, 0.7),
    part(new THREE.CylinderGeometry(0.045, 0.1, 1.3, 5).translate(0, 0.85, 0), 1, 0),
    part(box(0.022, 0.9, 0.022, 0, 0.88, 0.085), 1, 0.55),
    part(box(0.42, 0.05, 0.07, 0.13, 1.32, 0, 0.42), 1.2, 0),
    part(box(0.05, 0.3, 0.05, -0.1, 1.12, 0, -0.5), 0.8, 0),
    part(box(0.05, 0.14, 0.05, 0.31, 1.34), 0.6, 0),
    part(box(0.07, 0.035, 0.07, 0.31, 1.26), 1, 0.9),
    part(new THREE.CylinderGeometry(0.1, 0.07, 0.06, 6).translate(0, 1.53, 0), 1.1, 0),
    part(new THREE.OctahedronGeometry(0.075).scale(1, 1.7, 1).translate(0, 1.69, 0), 1, 1),
  ])!;
}

const HOOP_SEGMENTS = 10;

/** One armored segment of a unit hoop in the XY plane, with a light along its inner face. */
function hoopGeometry(): THREE.BufferGeometry {
  const arc = (from: number, to: number, r0: number, r1: number, depth: number) => {
    const g = new THREE.BoxGeometry(1, 1, depth, 8, 1, 1);
    const p = g.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      const a = from + (p.getX(i) + 0.5) * (to - from);
      const r = r0 + (p.getY(i) + 0.5) * (r1 - r0);
      p.setXY(i, Math.cos(a) * r, Math.sin(a) * r);
    }
    return g;
  };
  const span = ((Math.PI * 2) / HOOP_SEGMENTS) * 0.8;
  return mergeGeometries([
    part(arc(0, span, 0.975, 1.03, 0.07), 1, 0),
    part(arc(span * 0.12, span * 0.42, 1.03, 1.055, 0.05), 0.7, 0),
    part(arc(span * 0.62, span * 0.8, 1.03, 1.075, 0.04), 1.3, 0),
    part(arc(span * 0.06, span * 0.94, 0.964, 0.975, 0.022), 1, 0.8),
    part(arc(-span * 0.03, 0, 0.985, 1.02, 0.045), 1, 0.45),
  ])!;
}

function nodeGeometry(): THREE.BufferGeometry {
  return mergeGeometries([
    part(new THREE.CylinderGeometry(0.085, 0.105, 0.03, 6).translate(0, 0.015, 0), 1, 0),
    part(new THREE.CylinderGeometry(0.052, 0.066, 0.022, 6).translate(0, 0.041, 0), 1, 1),
  ])!;
}

/** Repeatable scatter, so the arena is the same place on every visit. */
function scatter(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

export class ArenaProgression {
  readonly group = new THREE.Group();
  tier = 1;
  stage = 1;

  private readonly time: Uniform<number> = { value: 0 };
  /** Core center in world space. */
  private readonly focus: Uniform<THREE.Vector3> = { value: new THREE.Vector3(0, 1, 0) };
  /** How far each layer has arrived, 0 to 1. The shaders read these directly. */
  private readonly show: Record<Layer, Uniform<number>> = {
    debris: { value: 0 }, pylons: { value: 0 }, hoops: { value: 0 }, motes: { value: 0 }, energy: { value: 0 }, veil: { value: 0 },
  };
  /** Tiers shown on the tracker. A fraction while the next node lights up. */
  private readonly nodes: Uniform<number> = { value: 1 };
  /** 0 to 1 while the rim pulse travels, 1 at rest. */
  private readonly pulse: Uniform<number> = { value: 1 };
  private readonly pulseColor: Uniform<THREE.Color> = { value: new THREE.Color() };
  private readonly debris: THREE.InstancedMesh;
  private readonly rim: THREE.Mesh;
  private readonly layers: ReadonlyArray<[THREE.Object3D, Layer]>;
  private frames = 0;

  constructor() {
    this.debris = this.buildDebris();
    const belt = new THREE.Group();
    // Tilted, so it climbs on one side and dips on the other instead of drawing a second horizon.
    belt.position.y = 1.3;
    belt.rotation.set(0.05, 0, 0.15);
    belt.add(this.debris);
    const pylons = this.buildPylons(), hoops = this.buildHoops(), motes = this.buildMotes(), veil = this.buildVeil();
    this.rim = this.buildRim();
    this.layers = [[this.debris, 'debris'], [pylons, 'pylons'], [hoops, 'hoops'], [motes, 'motes'], [veil, 'veil']];
    this.group.add(belt, pylons, hoops, motes, veil, this.rim, this.buildNodes());
    // Shaders move the vertices, so the bounds three.js would cull by are wrong.
    this.group.traverse((o) => (o.frustumCulled = false));
  }

  /**
   * Follow the core. Climbing eases the new scenery in and sends a pulse round the rim. Going back, which
   * only a reset or an imported save does, returns at once to exactly how that tier looks.
   */
  setTier(tier: number, instant = false) {
    const stage = stageForTier(tier);
    if (instant || tier < this.tier) {
      for (const k of LAYERS) this.show[k].value = stage >= FROM_STAGE[k] ? 1 : 0;
      this.nodes.value = Math.min(TRACKER_NODES, tier);
      this.pulse.value = 1;
    } else if (stage > this.stage) {
      this.pulse.value = 0;
      this.pulseColor.value.set(STAGE_COLOR[stage - 1]!);
    }
    this.tier = tier;
    this.stage = stage;
    this.applyVisibility();
  }

  update(dt: number, coreHeight: number) {
    this.time.value += dt;
    for (const k of LAYERS) {
      if (this.stage >= FROM_STAGE[k]) this.show[k].value = Math.min(1, this.show[k].value + dt / ARRIVE[k]);
    }
    this.nodes.value = Math.min(TRACKER_NODES, this.tier, this.nodes.value + dt * NODES_PER_SECOND);
    this.pulse.value = Math.min(1, this.pulse.value + dt / PULSE_SECONDS);
    this.debris.rotation.y = this.time.value * 0.012;
    this.group.localToWorld(this.focus.value.set(0, coreHeight, 0));
    if (this.frames <= WARM_FRAMES) this.frames++;
    this.applyVisibility();
  }

  /** A layer that has not arrived costs no draw call. */
  private applyVisibility() {
    const warm = this.frames > 0 && this.frames <= WARM_FRAMES;
    for (const [mesh, layer] of this.layers) mesh.visible = warm || this.show[layer].value > 0;
    this.rim.visible = warm || this.pulse.value < 1;
  }

  // ------------------------------------------------------------ building

  /**
   * One shader program lights every solid thing here. Per instance, aMotion = (angle, radians per second,
   * order of arrival) turns it about its own Z, and aTint is the color of its lamps.
   */
  private hull(o: HullOptions): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: {
        uTime: this.time, uFocus: this.focus, uShow: o.show, uEnergy: o.energy,
        uHull: { value: new THREE.Color(o.color) }, uRise: { value: o.rise ?? 0 }, uSolid: { value: o.solid ? 1 : 0 },
        uPast: { value: o.past ?? 1 }, uCalm: { value: o.calm === false ? 0 : 1 },
      },
      vertexShader: /* glsl */ `
        attribute vec2 aPart; attribute vec3 aMotion, aTint;
        uniform float uTime, uShow, uEnergy, uRise, uSolid, uPast, uCalm;
        varying vec3 vN, vLamp; varying float vShade, vLight;
        ${CALM}
        ${PRISM}
        void main() {
          float since = uShow - aMotion.z;
          float on = smoothstep(0.0, 1.0, since);
          float a = aMotion.x + aMotion.y * uTime, c = cos(a), s = sin(a);
          mat3 turn = mat3(c, s, 0.0, -s, c, 0.0, 0.0, 0.0, 1.0);
          vec4 local = instanceMatrix * vec4(turn * position, 1.0);
          local.y -= (1.0 - on) * uRise;
          vec4 world = modelMatrix * local;
          vN = mat3(modelMatrix) * mat3(instanceMatrix) * (turn * normal);
          float dim = mix(1.0, mix(0.1, 1.0, calm(world.xyz, 0.0)), uCalm);
          // Lamps come on last, once the hull is in place.
          float lamp = 0.05 + smoothstep(0.6, 1.0, since) * mix(1.0, uPast, smoothstep(1.0, 2.0, since));
          vec3 tint = mix(aTint, prism(aMotion.z * 9.0 + aMotion.x + uTime * 0.15) * 0.9, uEnergy);
          vLamp = tint * aPart.y * lamp * dim;
          vShade = aPart.x * (1.0 - aPart.y);
          vLight = dim * mix(on, 1.0, uSolid);
          gl_Position = projectionMatrix * viewMatrix * world;
          if (uShow <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uHull; varying vec3 vN, vLamp; varying float vShade, vLight;
        void main() {
          vec3 n = normalize(vN);
          float key = max(0.0, dot(n, normalize(vec3(0.5, 1.0, 0.7))));
          vec3 light = vec3(0.10, 0.13, 0.20) * (0.7 + 0.3 * n.y) + vec3(0.85, 0.88, 1.0) * key;
          gl_FragColor = vec4(uHull * light * vShade * vLight + vLamp * (0.55 + 0.45 * abs(n.z)), 1.0);
          #include <colorspace_fragment>
        }`,
    });
  }

  private instances(
    name: string, geometry: THREE.BufferGeometry, material: THREE.Material, count: number,
    place: (i: number, at: THREE.Object3D, motion: THREE.Vector3, tint: THREE.Color) => void,
  ): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(geometry, material, count);
    const motions = new Float32Array(count * 3), tints = new Float32Array(count * 3);
    const at = new THREE.Object3D(), motion = new THREE.Vector3(), tint = new THREE.Color();
    for (let i = 0; i < count; i++) {
      place(i, at, motion.set(0, 0, 0), tint.set(0));
      at.updateMatrix();
      mesh.setMatrixAt(i, at.matrix);
      motion.toArray(motions, i * 3);
      tint.toArray(tints, i * 3);
    }
    geometry.setAttribute('aMotion', new THREE.InstancedBufferAttribute(motions, 3));
    geometry.setAttribute('aTint', new THREE.InstancedBufferAttribute(tints, 3));
    mesh.name = name;
    return mesh;
  }

  private buildDebris() {
    const rnd = scatter(71);
    const material = this.hull({ color: 0x5a5468, show: this.show.debris, energy: { value: 0 } });
    return this.instances('arena-debris', rockGeometry(), material, 130, (_, at, motion) => {
      const angle = rnd() * Math.PI * 2, r = 10 + 4 * rnd();
      // Mostly gravel, a few boulders.
      const size = 0.09 + 0.55 * rnd() ** 4;
      at.position.set(Math.sin(angle) * r, (rnd() + rnd() - 1) * 0.9, Math.cos(angle) * r);
      at.rotation.set(rnd() * 6, rnd() * 6, rnd() * 6);
      at.scale.set(size, size * (0.7 + 0.5 * rnd()), size);
      motion.set(0, (rnd() - 0.5) * 0.3, 0);
    });
  }

  private buildPylons() {
    const count = PYLON_ANGLES.length;
    const material = this.hull({ color: 0x55607c, show: this.staggered('pylons', 0.8), energy: this.show.energy, rise: 2.4, solid: true });
    return this.instances('arena-pylons', pylonGeometry(), material, count, (i, at, motion, tint) => {
      const angle = THREE.MathUtils.degToRad(PYLON_ANGLES[i]!);
      at.position.set(Math.sin(angle) * PYLON_RADIUS, 0, -Math.cos(angle) * PYLON_RADIUS);
      // Crane arms reach in over the deck.
      at.rotation.set(0, Math.atan2(at.position.z, -at.position.x), 0);
      motion.z = (0.8 * Math.min(i, count - 1 - i)) / 2;
      tint.copy(SALVAGE).multiplyScalar(0.75);
    });
  }

  /** Wide hoops standing behind the core and facing the player: they frame it and never cross in front of or behind it. */
  private buildHoops() {
    const hoops = [
      { r: 4.5, y: 1.2, z: -4.4, tiltX: 0.05, tiltY: 0.06, spin: 0.018 },
      { r: 6.3, y: 1.4, z: -4.6, tiltX: -0.12, tiltY: -0.1, spin: -0.013 },
      { r: 7.8, y: 1.6, z: -3.2, tiltX: 0.2, tiltY: 0.12, spin: 0.009 },
    ];
    const material = this.hull({ color: 0x4a587a, show: this.staggered('hoops', 0.8), energy: this.show.energy });
    return this.instances('arena-hoops', hoopGeometry(), material, hoops.length * HOOP_SEGMENTS, (i, at, motion, tint) => {
      const ring = Math.floor(i / HOOP_SEGMENTS), h = hoops[ring]!;
      at.position.set(0, h.y, h.z);
      at.rotation.set(h.tiltX, h.tiltY, 0);
      at.scale.set(h.r, h.r, h.r);
      motion.set((i % HOOP_SEGMENTS) * ((Math.PI * 2) / HOOP_SEGMENTS), h.spin, ring * 0.4);
      tint.copy(CONTAINMENT).multiplyScalar(0.55);
    });
  }

  /** The tracker: tiers 1 to 8 from left to right, each in its core's own color. Bright for the current tier, softer for those behind it. */
  private buildNodes() {
    const material = this.hull({ color: 0x3c4660, show: this.nodes, energy: { value: 0 }, solid: true, past: 0.5, calm: false });
    return this.instances('arena-nodes', nodeGeometry(), material, TRACKER_NODES, (i, at, motion, tint) => {
      const angle = THREE.MathUtils.degToRad(NODE_ANGLES[i]!);
      at.position.set(Math.sin(angle) * NODE_RADIUS, 0, -Math.cos(angle) * NODE_RADIUS);
      motion.z = i;
      tint.set(themeFor(i + 1).palette.accent);
    });
  }

  /** A layer's progress stretched past 1, so instances with a later order still arrive in full. */
  private staggered(layer: Layer, extra: number): Uniform<number> {
    const source = this.show[layer];
    return {
      get value() {
        return source.value * (1 + extra);
      },
    };
  }

  private buildMotes() {
    const rnd = scatter(29), count = 90;
    const g = new THREE.InstancedBufferGeometry();
    g.instanceCount = count;
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    const data = new Float32Array(count * 4);
    // (angle from straight ahead, radius, phase, half size)
    for (let i = 0; i < count; i++) data.set([(rnd() - 0.5) * 3.6, 2.7 + 4 * rnd(), rnd(), 0.007 + 0.012 * rnd()], i * 4);
    g.setAttribute('aMote', new THREE.InstancedBufferAttribute(data, 4));
    const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
      uniforms: { uTime: this.time, uFocus: this.focus, uShow: this.show.motes, uEnergy: this.show.energy },
      vertexShader: /* glsl */ `
        attribute vec4 aMote; uniform float uTime, uShow, uEnergy; varying vec2 vP; varying vec3 vC;
        ${CALM}
        ${PRISM}
        void main() {
          float life = fract(aMote.z + uTime * (0.03 + 0.02 * fract(aMote.z * 7.0)));
          float sway = aMote.x + 0.03 * sin(uTime * 0.4 + aMote.z * 40.0);
          vec4 world = modelMatrix * vec4(sin(sway) * aMote.y, life * 4.4 - 0.6, -cos(sway) * aMote.y, 1.0);
          float fade = smoothstep(0.0, 0.2, life) * (1.0 - smoothstep(0.7, 1.0, life));
          vC = mix(vec3(0.2, 0.62, 0.9), prism(aMote.z * 12.0), uEnergy) * fade * uShow * calm(world.xyz, 0.0);
          vP = position.xy;
          vec4 mv = viewMatrix * world;
          mv.xy += position.xy * aMote.w;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        varying vec2 vP; varying vec3 vC;
        void main() {
          float d = max(0.0, 1.0 - dot(vP, vP));
          gl_FragColor = vec4(vC * d * d, 1.0);
          #include <colorspace_fragment>
        }`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    mesh.name = 'arena-motes';
    mesh.renderOrder = 1;
    return mesh;
  }

  /** Curtains of color over the sky, open around the core. Part of the stage, so the opening turns with the player on recenter. */
  private buildVeil() {
    const g = new THREE.SphereGeometry(45, 56, 18, Math.PI * 1.5 - 1.95, 3.9, 0.2, 1.6);
    const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
      uniforms: { uTime: this.time, uFocus: this.focus, uShow: this.show.veil },
      vertexShader: /* glsl */ `
        varying vec3 vD; varying float vOpen;
        ${CALM}
        void main() {
          vec4 world = modelMatrix * vec4(position, 1.0);
          vD = normalize(position);
          // Gone before the patch ends, below the horizon, overhead and behind the player.
          vOpen = calm(world.xyz, 1.0) * smoothstep(-0.18, 0.12, vD.y) * (1.0 - smoothstep(0.75, 0.97, vD.y)) * smoothstep(0.33, -0.1, vD.z);
          gl_Position = projectionMatrix * viewMatrix * world;
        }`,
      fragmentShader: /* glsl */ `
        uniform float uTime, uShow; varying vec3 vD; varying float vOpen;
        float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
        void main() {
          if (vOpen < 0.004) discard;
          float t = uTime * 0.03;
          float fold = vD.x * 5.0 + 1.3 * sin(vD.y * 4.0 + t) + 0.7 * sin(vD.z * 5.0 - t);
          float curtain = 0.5 + 0.5 * sin(fold);
          vec3 c = mix(vec3(0.030, 0.012, 0.115), vec3(0.100, 0.016, 0.095), curtain);
          c = mix(c, vec3(0.008, 0.095, 0.110), smoothstep(0.45, 1.0, sin(fold * 0.6 + vD.y * 5.0 + 1.0)));
          gl_FragColor = vec4(c * (0.45 + 0.55 * curtain) * vOpen * uShow + (hash(gl_FragCoord.xy) - 0.5) / 400.0 * uShow, 1.0);
          #include <colorspace_fragment>
        }`,
      side: THREE.BackSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    mesh.name = 'arena-veil';
    mesh.renderOrder = -8;
    return mesh;
  }

  /** Low flared band on the floor's edge. The pulse starts straight ahead and runs back along both sides, once. */
  private buildRim() {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(2.4, 2.29, 0.1, 96, 1, true).translate(0, 0.05, 0), new THREE.ShaderMaterial({
      uniforms: { uPulse: this.pulse, uColor: this.pulseColor },
      vertexShader: 'varying vec3 vP; void main() { vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: /* glsl */ `
        uniform float uPulse; uniform vec3 uColor; varying vec3 vP;
        void main() {
          float behind = abs(atan(vP.x, -vP.z)) / 3.14159;
          float d = behind - uPulse * 1.2;
          // Short edge ahead of the wave, long tail after it.
          float wave = exp(-d * d * (d > 0.0 ? 260.0 : 22.0));
          float ease = smoothstep(0.0, 0.12, uPulse) * (1.0 - smoothstep(0.6, 1.0, uPulse));
          gl_FragColor = vec4(uColor * wave * ease * 0.55 * (1.0 - vP.y * 9.0), 1.0);
          #include <colorspace_fragment>
        }`,
      side: THREE.DoubleSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    mesh.name = 'arena-rim';
    mesh.renderOrder = -4;
    return mesh;
  }
}
