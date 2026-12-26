import * as THREE from 'three';
import { formatNumber } from '../config/balance';

/**
 * GPU-driven effects. Each pool is one InstancedMesh, so one draw call no matter
 * how much is on screen, and its motion runs in the vertex shader: the CPU only
 * touches an instance when it spawns. instanceMatrix is not used as a matrix; it
 * is a convenient 16-float slot per instance (columns m0..m3, see each shader).
 *
 * Everything lives in stage space (origin on the floor under the core).
 */

const DEAD = 'gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return;';

class GpuPool {
  readonly mesh: THREE.InstancedMesh;
  private head = 0;
  private readonly data: Float32Array;

  constructor(geometry: THREE.BufferGeometry, material: THREE.Material, readonly capacity: number, order: number) {
    this.mesh = new THREE.InstancedMesh(geometry, material, capacity);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = order;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.data = this.mesh.instanceMatrix.array as Float32Array;
    this.data.fill(0);
    for (let i = 0; i < capacity; i++) this.data[i * 16 + 3] = -1e6;
  }

  /** Overwrite the oldest slot. */
  spawn(
    a0: number, a1: number, a2: number, a3: number, b0: number, b1: number, b2: number, b3: number,
    c0: number, c1: number, c2: number, c3: number, d0: number, d1: number, d2: number, d3: number,
  ) {
    const o = this.head * 16;
    const d = this.data;
    d[o] = a0; d[o + 1] = a1; d[o + 2] = a2; d[o + 3] = a3;
    d[o + 4] = b0; d[o + 5] = b1; d[o + 6] = b2; d[o + 7] = b3;
    d[o + 8] = c0; d[o + 9] = c1; d[o + 10] = c2; d[o + 11] = c3;
    d[o + 12] = d0; d[o + 13] = d1; d[o + 14] = d2; d[o + 15] = d3;
    // Upload only what changed. Three.js merges and clears the ranges after each upload.
    this.mesh.instanceMatrix.addUpdateRange(o, 16);
    this.mesh.instanceMatrix.needsUpdate = true;
    this.head = (this.head + 1) % this.capacity;
  }
}

const QUAD = new THREE.PlaneGeometry(1, 1);

function fxMaterial(uniforms: Record<string, THREE.IUniform>, vertexShader: string, fragmentShader: string, additive = true) {
  return new THREE.ShaderMaterial({
    uniforms, vertexShader, fragmentShader,
    transparent: additive, depthWrite: !additive, side: THREE.DoubleSide,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
  });
}

const GLYPHS = '0123456789.KMBTe+x!-';
const GLYPH_COLS = 5;

function glyphAtlas(): THREE.CanvasTexture {
  const cell = 64;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = cell * GLYPH_COLS;
  const g = canvas.getContext('2d')!;
  g.font = '900 54px system-ui, "Segoe UI", Roboto, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineWidth = 9;
  g.lineJoin = 'round';
  for (let i = 0; i < GLYPHS.length; i++) {
    const x = (i % GLYPH_COLS + 0.5) * cell, y = (Math.floor(i / GLYPH_COLS) + 0.53) * cell;
    // Red channel: fill. Green channel: fill plus outline.
    g.globalCompositeOperation = 'lighter';
    g.strokeStyle = g.fillStyle = '#0f0';
    g.strokeText(GLYPHS[i]!, x, y);
    g.fillStyle = '#ff0';
    g.fillText(GLYPHS[i]!, x, y);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.anisotropy = 4;
  return tex;
}

const tmp = new THREE.Vector3();
const tangent = new THREE.Vector3();

export class Effects {
  readonly group = new THREE.Group();
  /** Effect clock in seconds. Runs slow during a Core Shatter. */
  readonly time = { value: 0 };
  /** Where shards fly to, stage space. */
  readonly collector = { value: new THREE.Vector3(0, 0.7, 0.3) };

  private sparks: GpuPool;
  private debris: GpuPool;
  private shards: GpuPool;
  private rings: GpuPool;
  private bolts: GpuPool;
  private text: GpuPool;

  constructor() {
    const time = { uTime: this.time };

    // m0 origin,birth | m1 velocity,life | m2 color,size | m3 drag,stretch
    this.sparks = new GpuPool(QUAD, fxMaterial(time, /* glsl */ `
      uniform float uTime; varying vec2 vUv; varying vec4 vColor;
      void main() {
        float age = uTime - instanceMatrix[0].w, life = instanceMatrix[1].w, t = age / max(life, 1e-3);
        if (t < 0.0 || t >= 1.0) { ${DEAD} }
        float drag = instanceMatrix[3].x;
        vec3 vel = instanceMatrix[1].xyz;
        vec3 p = instanceMatrix[0].xyz + vel * (1.0 - exp(-drag * age)) / drag;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        vec3 vv = (modelViewMatrix * vec4(vel, 0.0)).xyz * exp(-drag * age);
        float speed = length(vv.xy);
        vec2 axis = speed > 1e-4 ? vv.xy / speed : vec2(1.0, 0.0);
        float size = instanceMatrix[2].w * (1.0 - t * t);
        mv.xy += axis * position.x * size * (1.0 + speed * instanceMatrix[3].y) + vec2(-axis.y, axis.x) * position.y * size;
        gl_Position = projectionMatrix * mv;
        vUv = position.xy * 2.0; vColor = vec4(instanceMatrix[2].xyz, 1.0 - t);
      }`, /* glsl */ `
      varying vec2 vUv; varying vec4 vColor;
      void main() {
        float d = max(0.0, 1.0 - dot(vUv, vUv));
        gl_FragColor = vec4(mix(vColor.rgb, vec3(1.0), d * d * 0.6) * d * d * vColor.a, 1.0);
        #include <colorspace_fragment>
      }`), 640, 20);

    // m0 origin,birth | m1 velocity,life | m2 color,size | m3 spin axis,spin speed
    const chunk = new THREE.CylinderGeometry(1, 0.8, 0.42, 3, 1).toNonIndexed();
    chunk.computeVertexNormals();
    this.debris = new GpuPool(chunk, fxMaterial(time, /* glsl */ `
      uniform float uTime; varying vec3 vColor;
      vec3 spin(vec3 v, vec3 k, float a) { return v * cos(a) + cross(k, v) * sin(a) + k * dot(k, v) * (1.0 - cos(a)); }
      void main() {
        float age = uTime - instanceMatrix[0].w, life = instanceMatrix[1].w, t = age / max(life, 1e-3);
        if (t < 0.0 || t >= 1.0) { ${DEAD} }
        vec3 axis = instanceMatrix[3].xyz; float a = instanceMatrix[3].w * age;
        vec3 p = instanceMatrix[0].xyz + instanceMatrix[1].xyz * (1.0 - exp(-1.6 * age)) / 1.6;
        p.y -= 0.12 * age * age;
        float s = instanceMatrix[2].w * (1.0 - smoothstep(0.55, 1.0, t));
        vec3 n = normalize((modelViewMatrix * vec4(spin(normal, axis, a), 0.0)).xyz);
        float light = 0.25 + 0.8 * max(0.0, dot(n, normalize(vec3(0.4, 0.8, 0.5))));
        float hot = exp(-3.5 * age);
        vColor = instanceMatrix[2].xyz * light + vec3(1.0, 0.45, 0.12) * hot * 1.2;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p + spin(position, axis, a) * s, 1.0);
      }`, /* glsl */ `
      varying vec3 vColor;
      void main() { gl_FragColor = vec4(vColor, 1.0);
        #include <colorspace_fragment>
      }`, false), 96, 2);

    // m0 origin,birth | m1 velocity,flight | m2 color,size | m3 swirl phase
    const gem = new THREE.OctahedronGeometry(1).toNonIndexed();
    gem.scale(0.65, 1.2, 0.65);
    gem.computeVertexNormals();
    this.shards = new GpuPool(gem, fxMaterial({ ...time, uCollector: this.collector }, /* glsl */ `
      uniform float uTime; uniform vec3 uCollector; varying vec3 vColor;
      void main() {
        float age = uTime - instanceMatrix[0].w, t = age / max(instanceMatrix[1].w, 1e-3);
        if (t < 0.0 || t >= 1.0) { ${DEAD} }
        float phase = instanceMatrix[3].x;
        vec3 out_ = instanceMatrix[0].xyz + instanceMatrix[1].xyz * (1.0 - (1.0 - t) * (1.0 - t));
        float pull = t * t * t;
        vec3 p = mix(out_, uCollector, pull);
        float swirl = 0.05 * sin(t * 3.14159);
        p += swirl * vec3(cos(phase + t * 9.0), sin(phase + t * 9.0), 0.0);
        float a = phase + age * 7.0, c = cos(a), s = sin(a);
        mat3 r = mat3(c, 0.0, -s, 0.0, 1.0, 0.0, s, 0.0, c);
        float size = instanceMatrix[2].w * smoothstep(0.0, 0.12, t) * (1.0 - 0.6 * pull);
        vec3 n = normalize((modelViewMatrix * vec4(r * normal, 0.0)).xyz);
        vColor = instanceMatrix[2].xyz * (0.45 + 0.9 * abs(n.y)) + pow(max(n.z, 0.0), 6.0) * 0.7;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p + r * position * size, 1.0);
      }`, /* glsl */ `
      varying vec3 vColor;
      void main() { gl_FragColor = vec4(vColor, 1.0);
        #include <colorspace_fragment>
      }`, false), 192, 3);

    // m0 origin,birth | m1 normal,life | m2 color | m3 startRadius,endRadius,thickness
    this.rings = new GpuPool(QUAD, fxMaterial(time, /* glsl */ `
      uniform float uTime; varying vec2 vUv; varying vec4 vColor; varying float vThick;
      void main() {
        float t = (uTime - instanceMatrix[0].w) / max(instanceMatrix[1].w, 1e-3);
        if (t < 0.0 || t >= 1.0) { ${DEAD} }
        vec3 n = instanceMatrix[1].xyz;
        vec3 u = normalize(cross(n, abs(n.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
        vec3 v = cross(n, u);
        float r = mix(instanceMatrix[3].x, instanceMatrix[3].y, 1.0 - pow(1.0 - t, 3.0));
        gl_Position = projectionMatrix * modelViewMatrix * vec4(instanceMatrix[0].xyz + (u * position.x + v * position.y) * 2.0 * r, 1.0);
        vUv = position.xy * 2.0; vThick = instanceMatrix[3].z * (1.0 - 0.6 * t);
        vColor = vec4(instanceMatrix[2].xyz, (1.0 - t) * (1.0 - t));
      }`, /* glsl */ `
      varying vec2 vUv; varying vec4 vColor; varying float vThick;
      void main() {
        float d = abs(length(vUv) - (1.0 - vThick)) / vThick;
        float a = max(0.0, 1.0 - d);
        gl_FragColor = vec4(vColor.rgb * a * a * vColor.a, 1.0);
        #include <colorspace_fragment>
      }`), 32, 19);

    // m0 start,birth | m1 end,life | m2 color,width
    this.bolts = new GpuPool(QUAD, fxMaterial(time, BOLT_VERTEX, BOLT_FRAGMENT), 160, 18);

    // m0 origin,birth | m1 glyph,x offset,height,life | m2 color
    this.text = new GpuPool(QUAD, fxMaterial({ ...time, uAtlas: { value: glyphAtlas() } }, /* glsl */ `
      uniform float uTime; varying vec2 vUv; varying vec4 vColor;
      void main() {
        float life = instanceMatrix[1].w, t = (uTime - instanceMatrix[0].w) / max(life, 1e-3);
        if (t < 0.0 || t >= 1.0) { ${DEAD} }
        float h = instanceMatrix[1].z * (0.7 + 0.5 * smoothstep(0.0, 0.08, t) - 0.2 * smoothstep(0.08, 0.2, t));
        vec4 mv = modelViewMatrix * vec4(instanceMatrix[0].xyz + vec3(0.0, 0.1 * (1.0 - (1.0 - t) * (1.0 - t)), 0.0), 1.0);
        // Nudge toward the eye so numbers are not buried in the plates.
        mv.xyz *= 0.93;
        mv.xy += vec2(position.x + instanceMatrix[1].y, position.y) * h;
        gl_Position = projectionMatrix * mv;
        float g = instanceMatrix[1].x;
        vUv = (vec2(mod(g, ${GLYPH_COLS}.0), ${GLYPH_COLS - 1}.0 - floor(g / ${GLYPH_COLS}.0)) + uv) / ${GLYPH_COLS}.0;
        vColor = vec4(instanceMatrix[2].xyz, 1.0 - smoothstep(0.6, 1.0, t));
      }`, /* glsl */ `
      uniform sampler2D uAtlas; varying vec2 vUv; varying vec4 vColor;
      void main() {
        vec2 s = texture2D(uAtlas, vUv).rg;
        if (s.g < 0.05) discard;
        gl_FragColor = vec4(vColor.rgb * s.r, s.g * vColor.a);
        #include <colorspace_fragment>
      }`), 160, 30);
    const tm = this.text.mesh.material as THREE.ShaderMaterial;
    tm.blending = THREE.NormalBlending;
    tm.depthTest = false;

    for (const p of [this.sparks, this.debris, this.shards, this.rings, this.bolts, this.text]) this.group.add(p.mesh);
  }

  update(dt: number) {
    this.time.value += dt;
  }

  /** A cone of sparks around `dir`. spread 0 = tight jet, 1 = hemisphere, 2 = sphere. */
  burst(at: THREE.Vector3, dir: THREE.Vector3, count: number, color: THREE.Color, speed = 1, size = 0.012, spread = 0.8, life = 0.6) {
    for (let i = 0; i < count; i++) {
      tmp.randomDirection().multiplyScalar(spread).add(dir).normalize();
      const v = speed * (0.35 + 0.9 * Math.random());
      this.sparks.spawn(
        at.x, at.y, at.z, this.time.value, tmp.x * v, tmp.y * v, tmp.z * v, life * (0.5 + 0.7 * Math.random()),
        color.r, color.g, color.b, size * (0.6 + 0.8 * Math.random()), 3.2, 3.5, 0, 0,
      );
    }
  }

  /** Sparks rushing inward to a point. */
  implode(center: THREE.Vector3, radius: number, count: number, color: THREE.Color, life = 0.5) {
    for (let i = 0; i < count; i++) {
      tmp.randomDirection();
      const r = radius * (0.7 + 0.5 * Math.random());
      const v = -r * 1.05 / life;
      this.sparks.spawn(
        center.x + tmp.x * r, center.y + tmp.y * r, center.z + tmp.z * r, this.time.value,
        tmp.x * v, tmp.y * v, tmp.z * v, life, color.r, color.g, color.b, 0.014, 0.4, 3, 0, 0,
      );
    }
  }

  chunk(at: THREE.Vector3, dir: THREE.Vector3, color: THREE.Color, size: number, speed: number) {
    tmp.randomDirection();
    const sx = tmp.x, sy = tmp.y, sz = tmp.z;
    tmp.randomDirection().multiplyScalar(0.5).add(dir).normalize().multiplyScalar(speed * (0.6 + 0.7 * Math.random()));
    this.debris.spawn(
      at.x, at.y, at.z, this.time.value, tmp.x, tmp.y, tmp.z, 1.1 + 0.6 * Math.random(),
      color.r, color.g, color.b, size, sx, sy, sz, 3 + 8 * Math.random(),
    );
  }

  /** Visual only: the simulation credits the value when `flight` seconds have passed. */
  shard(at: THREE.Vector3, dir: THREE.Vector3, color: THREE.Color, flight: number, size = 0.011, throwDist = 0.16) {
    tmp.randomDirection().multiplyScalar(0.6).add(dir).normalize().multiplyScalar(throwDist * (0.6 + 0.8 * Math.random()));
    this.shards.spawn(
      at.x, at.y, at.z, this.time.value, tmp.x, tmp.y, tmp.z, flight,
      color.r, color.g, color.b, size, Math.random() * 6.28, 0, 0, 0,
    );
  }

  ring(at: THREE.Vector3, normal: THREE.Vector3, color: THREE.Color, r0: number, r1: number, life = 0.45, thickness = 0.18) {
    this.rings.spawn(
      at.x, at.y, at.z, this.time.value, normal.x, normal.y, normal.z, life,
      color.r, color.g, color.b, 1, r0, r1, thickness, 0,
    );
  }

  /** One glowing ribbon from a to b that fades over `life`. */
  bolt(a: THREE.Vector3, b: THREE.Vector3, color: THREE.Color, width: number, life: number) {
    this.bolts.spawn(
      a.x, a.y, a.z, this.time.value, b.x, b.y, b.z, life, color.r, color.g, color.b, width, 0, 0, 0, 0,
    );
  }

  /** Jagged lightning between two points. */
  lightning(a: THREE.Vector3, b: THREE.Vector3, color: THREE.Color, segments = 5) {
    const from = new THREE.Vector3().copy(a);
    const to = new THREE.Vector3();
    const jitter = a.distanceTo(b) * 0.13;
    for (let i = 1; i <= segments; i++) {
      to.lerpVectors(a, b, i / segments);
      if (i < segments) to.add(tangent.randomDirection().multiplyScalar(jitter));
      this.bolt(from, to, color, 0.011, 0.28);
      from.copy(to);
    }
  }

  number(at: THREE.Vector3, value: number, color: THREE.Color, height = 0.022, prefix = '', suffix = '') {
    const s = prefix + formatNumber(value) + suffix;
    const x = at.x + (Math.random() - 0.5) * 0.08, y = at.y + (Math.random() - 0.5) * 0.04;
    const advance = 0.58;
    for (let i = 0; i < s.length; i++) {
      const g = GLYPHS.indexOf(s[i]!);
      if (g < 0) continue;
      this.text.spawn(
        x, y, at.z, this.time.value, g, (i - (s.length - 1) / 2) * advance, height, 0.85,
        color.r, color.g, color.b, 1, 0, 0, 0, 0,
      );
    }
  }
}

const BOLT_VERTEX = /* glsl */ `
  uniform float uTime; varying vec2 vUv; varying vec4 vColor;
  void main() {
    float t = (uTime - instanceMatrix[0].w) / max(instanceMatrix[1].w, 1e-3);
    if (t < 0.0 || t >= 1.0) { ${DEAD} }
    vec3 a = (modelViewMatrix * vec4(instanceMatrix[0].xyz, 1.0)).xyz;
    vec3 b = (modelViewMatrix * vec4(instanceMatrix[1].xyz, 1.0)).xyz;
    vec3 mid = mix(a, b, position.x + 0.5);
    vec3 side = normalize(cross(b - a, mid) + vec3(0.0, 1e-6, 0.0));
    gl_Position = projectionMatrix * vec4(mid + side * position.y * instanceMatrix[2].w, 1.0);
    vUv = vec2(position.x + 0.5, position.y * 2.0);
    vColor = vec4(instanceMatrix[2].xyz, 1.0 - t);
  }`;

const BOLT_FRAGMENT = /* glsl */ `
  varying vec2 vUv; varying vec4 vColor;
  void main() {
    float d = max(0.0, 1.0 - abs(vUv.y));
    vec3 c = vColor.rgb * d * d + vec3(1.0) * pow(d, 9.0);
    gl_FragColor = vec4(c * vColor.a, 1.0);
    #include <colorspace_fragment>
  }`;

/** A few ribbons that are rewritten every frame: the hand lasers and their forks. */
export class LiveBeams {
  readonly mesh: THREE.InstancedMesh;
  private time = { value: 0.5 };
  constructor(readonly count: number) {
    this.mesh = new THREE.InstancedMesh(QUAD, fxMaterial({ uTime: this.time }, BOLT_VERTEX, BOLT_FRAGMENT), count);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 18;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.instanceMatrix.array.fill(0);
    this.mesh.visible = false;
  }
  set(i: number, a: THREE.Vector3, b: THREE.Vector3, color: THREE.Color, width: number) {
    const d = this.mesh.instanceMatrix.array as Float32Array;
    d.set([a.x, a.y, a.z, 0, b.x, b.y, b.z, 1e6, color.r, color.g, color.b, width], i * 16);
    this.mesh.instanceMatrix.needsUpdate = true;
  }
  hide(i: number) {
    (this.mesh.instanceMatrix.array as Float32Array)[i * 16 + 11] = 0;
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}
