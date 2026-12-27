import * as THREE from 'three';

/**
 * Fracture sparks, shockwave rings and magnetic shard trails. They work like the
 * pools in fx.ts: one InstancedMesh per kind, instanceMatrix used as 16 raw floats
 * (columns m0..m3, see each shader), all motion in the vertex shader. A pool with
 * nothing alive is hidden, so it costs no draw call.
 */

const DEAD = 'gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return;';

class Pool {
  readonly mesh: THREE.InstancedMesh;
  private head = 0;
  private aliveUntil = -1;
  /** Token bucket: a late-game plate storm may not flood the GPU or recycle slots still in view. */
  private tokens: number;
  private readonly data: Float32Array;

  constructor(
    geometry: THREE.BufferGeometry, uniforms: Record<string, THREE.IUniform>, vertexShader: string, fragmentShader: string,
    private readonly capacity: number, private readonly perSecond: number, order: number,
  ) {
    this.mesh = new THREE.InstancedMesh(geometry, new THREE.ShaderMaterial({
      uniforms, vertexShader, fragmentShader,
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
    }), capacity);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = order;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.data = this.mesh.instanceMatrix.array as Float32Array;
    this.data.fill(0);
    for (let i = 0; i < capacity; i++) this.data[i * 16 + 3] = -1e6;
    this.tokens = capacity;
  }

  /** `birth` may lie in the future: the instance stays hidden until then. */
  spawn(
    at: THREE.Vector3, birth: number, b0: number, b1: number, b2: number, life: number,
    color: THREE.Color, c3: number, d0: number, d1: number, d2: number, d3: number,
  ) {
    if (this.tokens < 1) return;
    this.tokens--;
    const o = this.head * 16, d = this.data;
    d[o] = at.x; d[o + 1] = at.y; d[o + 2] = at.z; d[o + 3] = birth;
    d[o + 4] = b0; d[o + 5] = b1; d[o + 6] = b2; d[o + 7] = life;
    d[o + 8] = color.r; d[o + 9] = color.g; d[o + 10] = color.b; d[o + 11] = c3;
    d[o + 12] = d0; d[o + 13] = d1; d[o + 14] = d2; d[o + 15] = d3;
    this.mesh.instanceMatrix.addUpdateRange(o, 16);
    this.mesh.instanceMatrix.needsUpdate = true;
    this.head = (this.head + 1) % this.capacity;
    this.aliveUntil = Math.max(this.aliveUntil, birth + life);
  }

  update(now: number, dt: number, warm: boolean) {
    this.tokens = Math.min(this.capacity * 0.6, this.tokens + this.perSecond * dt);
    this.mesh.visible = warm || now < this.aliveUntil;
  }
}

/** Unit strip: x runs 0..1 along it, y -0.5..0.5 across. */
function strip(segments: number): THREE.BufferGeometry {
  return new THREE.PlaneGeometry(1, 1, segments, 1).translate(0.5, 0, 0);
}

const v = new THREE.Vector3();
const t1 = new THREE.Vector3();
const t2 = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);
const SIDE = new THREE.Vector3(1, 0, 0);

export class ImpactFx {
  readonly meshes: THREE.Object3D[];
  private sparks: Pool;
  private rings: Pool;
  private trails: Pool;

  /** `time` and `collector` are the live uniforms of Effects, so these stay in step with its shards. */
  constructor(private time: { value: number }, collector: { value: THREE.Vector3 }) {
    const uTime = this.time;

    // m0 origin,birth | m1 velocity,life | m2 color,width | m3 gravity
    this.sparks = new Pool(strip(1), { uTime }, /* glsl */ `
      uniform float uTime; varying vec2 vUv; varying vec4 vColor;
      void main() {
        float age = uTime - instanceMatrix[0].w, t = age / max(instanceMatrix[1].w, 1e-3);
        if (t < 0.0 || t >= 1.0) { ${DEAD} }
        vec3 vel = instanceMatrix[1].xyz; float g = instanceMatrix[3].x;
        // Head and tail are the same path a moment apart, so the streak bends with its fall.
        float back = max(0.0, age - 0.05 * (1.0 - 0.5 * t));
        vec3 head = instanceMatrix[0].xyz + vel * (1.0 - exp(-3.0 * age)) / 3.0 - vec3(0.0, g * age * age, 0.0);
        vec3 tail = instanceMatrix[0].xyz + vel * (1.0 - exp(-3.0 * back)) / 3.0 - vec3(0.0, g * back * back, 0.0);
        vec3 a = (modelViewMatrix * vec4(tail, 1.0)).xyz, b = (modelViewMatrix * vec4(head, 1.0)).xyz;
        vec3 mid = mix(a, b, position.x);
        vec3 side = normalize(cross(b - a, mid) + vec3(0.0, 1e-6, 0.0));
        gl_Position = projectionMatrix * vec4(mid + side * position.y * instanceMatrix[2].w * (1.0 - t), 1.0);
        vUv = vec2(position.x, position.y * 2.0); vColor = vec4(instanceMatrix[2].xyz, 1.0 - t * t);
      }`, /* glsl */ `
      varying vec2 vUv; varying vec4 vColor;
      void main() {
        // A needle: wide and white at the head, tapering to nothing.
        float d = max(0.0, 1.0 - abs(vUv.y) / max(vUv.x, 0.02));
        gl_FragColor = vec4((vColor.rgb * d + vec3(1.0) * pow(d * vUv.x, 4.0)) * vUv.x * vColor.a, 1.0);
        #include <colorspace_fragment>
      }`, 384, 500, 20);

    // m0 center,birth | m1 normal,life | m2 color,brightness | m3 startRadius,endRadius,width,seed
    // A real annulus instead of a quad: the empty middle costs no fill, which matters for room-sized waves.
    this.rings = new Pool(strip(56), { uTime }, /* glsl */ `
      uniform float uTime; varying vec3 vUv; varying vec4 vColor;
      void main() {
        float t = (uTime - instanceMatrix[0].w) / max(instanceMatrix[1].w, 1e-3);
        if (t < 0.0 || t >= 1.0) { ${DEAD} }
        vec3 n = instanceMatrix[1].xyz;
        vec3 u = normalize(cross(n, abs(n.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
        vec3 w = cross(n, u);
        float a = position.x * 6.2831853;
        float r = mix(instanceMatrix[3].x, instanceMatrix[3].y, 1.0 - pow(1.0 - t, 3.0));
        r = max(0.0, r + (position.y - 0.5) * instanceMatrix[3].z * (1.0 - 0.5 * t));
        gl_Position = projectionMatrix * modelViewMatrix * vec4(instanceMatrix[0].xyz + (u * cos(a) + w * sin(a)) * r, 1.0);
        vUv = vec3(a, position.y + 0.5, instanceMatrix[3].w);
        vColor = vec4(instanceMatrix[2].xyz, (1.0 - t) * (1.0 - t) * instanceMatrix[2].w);
      }`, /* glsl */ `
      varying vec3 vUv; varying vec4 vColor;
      void main() {
        // Hard leading edge, long wake broken into streaks. Whole-number frequencies close the seam.
        float edge = smoothstep(1.0, 0.93, vUv.y) * pow(vUv.y, 9.0);
        float streak = 0.6 + 0.4 * sin(vUv.x * 17.0 + vUv.z) * sin(vUv.x * 41.0 - vUv.z * 2.0);
        float wake = vUv.y * vUv.y * streak * 0.4 * smoothstep(1.0, 0.93, vUv.y);
        gl_FragColor = vec4((vColor.rgb * (wake + edge) + vec3(1.0) * edge * 0.5) * vColor.a, 1.0);
        #include <colorspace_fragment>
      }`, 24, 14, 19);

    // m0 origin,birth | m1 launch offset,life | m2 color,width | m3 bend offset,flight share of life
    this.trails = new Pool(strip(14), { uTime, uCollector: collector }, /* glsl */ `
      uniform float uTime; uniform vec3 uCollector; varying vec2 vUv; varying vec4 vColor;
      vec3 path(float s) {
        vec3 p0 = instanceMatrix[0].xyz, p1 = p0 + instanceMatrix[1].xyz;
        vec3 p2 = uCollector + instanceMatrix[3].xyz;
        float r = 1.0 - s;
        return p0 * r * r * r + p1 * 3.0 * r * r * s + p2 * 3.0 * r * s * s + uCollector * s * s * s;
      }
      // Drifts off the core, then the magnet takes hold.
      float along(float t) { t = clamp(t, 0.0, 1.0); return t * (0.35 + 0.65 * t * t); }
      void main() {
        float t = (uTime - instanceMatrix[0].w) / max(instanceMatrix[1].w, 1e-3);
        if (t < 0.0 || t >= 1.0) { ${DEAD} }
        float h = t / instanceMatrix[3].w;
        // The tail replays the head's path with a delay, and catches up once the head has landed.
        float s = along(h - 0.17 * (1.0 - position.x));
        vec3 c = (modelViewMatrix * vec4(path(s), 1.0)).xyz;
        vec3 d = (modelViewMatrix * vec4(path(min(1.0, s + 0.02)) - path(s - 0.02), 0.0)).xyz;
        vec3 side = normalize(cross(d, c) + vec3(0.0, 1e-6, 0.0));
        gl_Position = projectionMatrix * vec4(c + side * position.y * instanceMatrix[2].w * position.x, 1.0);
        vUv = vec2(position.x, position.y * 2.0);
        vColor = vec4(instanceMatrix[2].xyz, smoothstep(0.0, 0.06, t) * (1.0 - smoothstep(0.92, 1.0, t)));
      }`, /* glsl */ `
      varying vec2 vUv; varying vec4 vColor;
      void main() {
        float d = max(0.0, 1.0 - abs(vUv.y)), x = vUv.x * vUv.x;
        gl_FragColor = vec4((vColor.rgb * d * d * x + vec3(1.0) * pow(d * vUv.x, 8.0) * 0.8) * vColor.a, 1.0);
        #include <colorspace_fragment>
      }`, 72, 42, 17);

    this.meshes = [this.sparks.mesh, this.rings.mesh, this.trails.mesh];
  }

  /** `warm` keeps every pool drawn, so its shader compiles at startup and not on the first hit. */
  update(dt: number, warm: boolean) {
    const now = this.time.value;
    this.sparks.update(now, dt, warm);
    this.rings.update(now, dt, warm);
    this.trails.update(now, dt, warm);
  }

  /** Splinters racing outward along the surface in an even star, like glass giving way. */
  fracture(at: THREE.Vector3, normal: THREE.Vector3, count: number, color: THREE.Color, speed: number, lift = 0.35, width = 0.006, life = 0.45) {
    t1.crossVectors(normal, Math.abs(normal.y) < 0.9 ? UP : SIDE).normalize();
    t2.crossVectors(normal, t1);
    const turn = Math.random() * Math.PI * 2;
    for (let i = 0; i < count; i++) {
      const a = turn + ((i + Math.random() * 0.5) / count) * Math.PI * 2;
      const s = speed * (0.5 + 0.8 * Math.random());
      v.copy(t1).multiplyScalar(Math.cos(a)).addScaledVector(t2, Math.sin(a)).addScaledVector(normal, lift * (0.4 + Math.random())).multiplyScalar(s);
      this.spark(at, v, color, width, life * (0.6 + 0.6 * Math.random()));
    }
  }

  /** A narrow jet along `dir`, for grinding and discharges. */
  jet(at: THREE.Vector3, dir: THREE.Vector3, count: number, color: THREE.Color, speed: number, spread: number, width = 0.005, life = 0.4) {
    for (let i = 0; i < count; i++) {
      v.randomDirection().multiplyScalar(spread).add(dir).normalize().multiplyScalar(speed * (0.5 + 0.8 * Math.random()));
      this.spark(at, v, color, width, life * (0.6 + 0.6 * Math.random()));
    }
  }

  private spark(at: THREE.Vector3, vel: THREE.Vector3, color: THREE.Color, width: number, life: number) {
    this.sparks.spawn(at, this.time.value, vel.x, vel.y, vel.z, life, color, width, 0.35, 0, 0, 0);
  }

  ring(at: THREE.Vector3, normal: THREE.Vector3, color: THREE.Color, from: number, to: number, life: number, width: number, bright = 1, delay = 0) {
    this.rings.spawn(at, this.time.value + delay, normal.x, normal.y, normal.z, life, color, bright, from, to, width, Math.random() * 6.28);
  }

  /** A comet that leaves the surface, bows out to one side and curls into the collector after `flight` seconds. */
  trail(at: THREE.Vector3, normal: THREE.Vector3, color: THREE.Color, flight: number, reach = 0.2, width = 0.012) {
    const arrive = 0.85;
    v.randomDirection().multiplyScalar(0.5).add(normal).normalize().multiplyScalar(reach * (0.8 + 0.6 * Math.random()));
    // Enter from above, on the side it was thrown to, so neighbours fan out and converge.
    const bx = v.x * 0.9 + (Math.random() - 0.5) * 0.12, by = 0.1 + 0.1 * Math.random(), bz = v.z * 0.5 + 0.05;
    this.trails.spawn(at, this.time.value, v.x, v.y, v.z, flight / arrive, color, width, bx, by, bz, arrive);
  }
}
