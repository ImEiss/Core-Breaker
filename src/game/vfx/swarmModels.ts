import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * Shapes and materials of the swarm. Each machine is one merged geometry, so one
 * draw call however many there are. aPart = (shade, glow) says how every vertex is
 * lit: shade darkens or lightens the hull, glow turns it into an emitter whose
 * brightness is the per-instance aPower.
 */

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

/** A thin solid fin through four points. Winding does not matter, the hull shader lights both sides. */
function fin(a: number[], b: number[], c: number[], d: number[]): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([...a, ...b, ...c, ...a, ...b, ...d, ...b, ...c, ...d, ...c, ...a, ...d], 3));
  return g;
}

const ENGINE_X = 0.34;
const ENGINE_Z = -0.95;

/** Swept-wing interceptor, nose along +Z, wings in XZ so a bank is easy to read. */
export function droneGeometry(): THREE.BufferGeometry {
  const wing = (s: number) => fin([0.2 * s, 0, 0.45], [0.2 * s, 0, -0.8], [1.3 * s, -0.1, -1], [0.34 * s, 0.14, -0.4]);
  const wingEdge = (s: number) => fin([0.24 * s, 0.01, 0.47], [0.24 * s, 0.03, 0.36], [1.34 * s, -0.1, -1], [1.26 * s, -0.08, -1.02]);
  const engine = (x: number) => new THREE.CylinderGeometry(0.15, 0.2, 0.5, 6).rotateX(Math.PI / 2).translate(x, 0.02, -0.72);
  const nozzle = (x: number) => new THREE.CylinderGeometry(0.13, 0.13, 0.06, 6).rotateX(Math.PI / 2).translate(x, 0.02, ENGINE_Z);
  return mergeGeometries([
    part(new THREE.OctahedronGeometry(1).scale(0.34, 0.24, 1.35), 1, 0),
    part(wing(1), 0.75, 0),
    part(wing(-1), 0.75, 0),
    part(wingEdge(1), 0.5, 0.55),
    part(wingEdge(-1), 0.5, 0.55),
    part(fin([0, 0.1, -0.1], [0, 0.12, -0.85], [0, 0.6, -1], [0.05, 0.2, -0.6]), 0.6, 0),
    part(engine(ENGINE_X), 0.4, 0),
    part(engine(-ENGINE_X), 0.4, 0),
    part(nozzle(ENGINE_X), 1, 1),
    part(nozzle(-ENGINE_X), 1, 1),
    part(new THREE.OctahedronGeometry(0.13).scale(1, 0.8, 1.8).translate(0, 0.13, 0.55), 1, 0.8),
  ])!;
}

/** Two crossed ribbons behind each engine. uv.y runs from the nozzle (0) to the tail (1). */
export function plumeGeometry(): THREE.BufferGeometry {
  const planes: THREE.BufferGeometry[] = [];
  for (const x of [ENGINE_X, -ENGINE_X]) {
    for (const roll of [0, Math.PI / 2]) {
      const g = new THREE.PlaneGeometry(0.42, 1).translate(0, 0.5, 0).rotateX(-Math.PI / 2).rotateZ(roll);
      planes.push(g.translate(x, 0.02, 0));
    }
  }
  return mergeGeometries(planes)!;
}

/** Hovering coil: spiked base, stacked discs and three prongs holding an orb. The orb sits at PYLON_TIP. */
export const PYLON_TIP = 1.62;
export function pylonGeometry(): THREE.BufferGeometry {
  const at = (g: THREE.BufferGeometry, y: number) => g.translate(0, y, 0);
  const parts = [
    part(at(new THREE.CylinderGeometry(0.62, 0.04, 0.85, 6), -1.35), 0.7, 0),
    part(at(new THREE.CylinderGeometry(0.66, 0.66, 0.08, 6), -0.89), 1, 0.7),
    part(at(new THREE.CylinderGeometry(0.12, 0.34, 1.9, 6), 0.08), 0.55, 0),
    part(new THREE.OctahedronGeometry(0.22).translate(0, PYLON_TIP, 0), 1, 1),
  ];
  [0.6, 0.48, 0.36].forEach((r, i) => {
    const y = -0.4 + i * 0.5;
    parts.push(part(at(new THREE.CylinderGeometry(r, r * 0.8, 0.12, 10), y), 1, 0));
    parts.push(part(at(new THREE.CylinderGeometry(r * 0.7, r * 0.7, 0.05, 10), y + 0.09), 1, 0.8));
  });
  for (let i = 0; i < 3; i++) {
    const prong = new THREE.CylinderGeometry(0.02, 0.09, 0.85, 4).rotateZ(-0.35).translate(0.3, 1.32, 0);
    parts.push(part(prong.rotateY((i * Math.PI * 2) / 3), 0.9, 0));
  }
  return mergeGeometries(parts)!;
}

/**
 * Circular saw blade around the core: a flat band with raked, alternately set teeth.
 * Unit radius in the XZ plane, teeth leaning the way it turns (+Y rotation).
 * aEdge = (heat 0..1, angle).
 */
export function sawGeometry(): THREE.BufferGeometry {
  const teeth = 26;
  const pos: number[] = [], edge: number[] = [];
  const put = (r: number, angle: number, y: number, heat: number) => {
    // Angle runs against atan2(z, x) so that a larger angle is further along a +Y rotation.
    pos.push(Math.cos(angle) * r, y, -Math.sin(angle) * r);
    edge.push(heat, angle);
  };
  const pitch = (Math.PI * 2) / teeth;
  for (let i = 0; i < teeth; i++) {
    const set = i % 2 ? 0.022 : -0.022;
    const a = i * pitch;
    // Hooked tooth, in two facets so it catches the eye edge-on as well.
    put(1, a, 0, 0.35); put(1, a + pitch * 0.72, 0, 0.35); put(1.085, a + pitch * 1.05, set, 1);
    put(1, a + pitch * 0.72, 0, 0.35); put(1.02, a + pitch * 0.8, -set, 0.2); put(1.085, a + pitch * 1.05, set, 1);
    for (let k = 0; k < 2; k++) {
      const b0 = a + (k * pitch) / 2, b1 = b0 + pitch / 2;
      // Flat band, bright at the outside.
      put(0.965, b0, 0, 0.05); put(1, b0, 0, 0.55); put(1, b1, 0, 0.55);
      put(0.965, b0, 0, 0.05); put(1, b1, 0, 0.55); put(0.965, b1, 0, 0.05);
      // Low wall, so the ring never vanishes when seen from the side.
      put(1, b0, -0.013, 0.1); put(1, b1, -0.013, 0.1); put(1, b1, 0.013, 0.5);
      put(1, b0, -0.013, 0.1); put(1, b1, 0.013, 0.5); put(1, b0, 0.013, 0.5);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aEdge', new THREE.Float32BufferAttribute(edge, 2));
  return g;
}

/** Lit hull with emissive parts. One shader program shared by drones and pylons. */
export function hullMaterial(hull: number, glow: THREE.Color): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uHull: { value: new THREE.Color(hull) }, uGlow: { value: glow } },
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute vec2 aPart; attribute float aPower;
      varying vec3 vN, vV; varying vec3 vPart;
      void main() {
        vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
        vN = normalMatrix * mat3(instanceMatrix) * normal; vV = -mv.xyz;
        vPart = vec3(aPart, aPower);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uHull, uGlow; varying vec3 vN, vV; varying vec3 vPart;
      void main() {
        vec3 n = normalize(vN), v = normalize(vV);
        if (dot(n, v) < 0.0) n = -n;
        vec3 key = normalize(vec3(0.45, 0.8, 0.5));
        float spec = pow(max(0.0, dot(n, normalize(key + v))), 24.0) * 0.5;
        float rim = pow(1.0 - max(0.0, dot(n, v)), 3.0);
        vec3 col = uHull * vPart.x * (0.25 + 0.9 * max(0.0, dot(n, key))) + spec + uGlow * rim * 0.45;
        vec3 hot = uGlow * (0.35 + 1.1 * vPart.z) + vec3(1.0) * vPart.z * vPart.z * 0.45;
        gl_FragColor = vec4(mix(col, hot, vPart.y), 1.0);
        #include <colorspace_fragment>
      }`,
  });
}

function additive(uniforms: Record<string, THREE.IUniform>, vertexShader: string, fragmentShader: string): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms, vertexShader, fragmentShader,
    transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
  });
}

export function plumeMaterial(glow: THREE.Color): THREE.ShaderMaterial {
  return additive({ uGlow: { value: glow } }, /* glsl */ `
    attribute float aPower; varying vec2 vUv; varying float vPower;
    void main() {
      // The geometry points down -Z from the origin; power sets how far the flame reaches.
      vec3 p = position;
      p.z = p.z * (0.9 + 2.4 * aPower) + ${ENGINE_Z.toFixed(2)};
      p.x = mix(p.x, sign(p.x) * ${ENGINE_X.toFixed(2)}, uv.y * 0.6);
      gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(p, 1.0);
      vUv = vec2(uv.x * 2.0 - 1.0, uv.y); vPower = aPower;
    }`, /* glsl */ `
    uniform vec3 uGlow; varying vec2 vUv; varying float vPower;
    void main() {
      float side = max(0.0, 1.0 - abs(vUv.x)), fall = 1.0 - vUv.y;
      float a = side * side * fall * fall;
      gl_FragColor = vec4((uGlow * a * 1.3 + vec3(1.0) * pow(a, 3.0)) * (0.4 + 0.8 * vPower), 1.0);
      #include <colorspace_fragment>
    }`);
}

export function sawMaterial(time: THREE.IUniform<number>, color: THREE.Color): THREE.ShaderMaterial {
  return additive({ uTime: time, uColor: { value: color } }, /* glsl */ `
    attribute vec2 aEdge; varying vec2 vEdge;
    void main() {
      vEdge = aEdge;
      gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
    }`, /* glsl */ `
    uniform vec3 uColor; uniform float uTime; varying vec2 vEdge;
    void main() {
      // Three slow bands of plasma crawl round the blade against its spin.
      float flow = 0.72 + 0.28 * sin(vEdge.y * 3.0 - uTime * 4.0);
      float h = vEdge.x;
      gl_FragColor = vec4(uColor * (0.12 + 0.95 * h) * flow + vec3(1.0) * pow(h, 5.0) * 0.55, 1.0);
      #include <colorspace_fragment>
    }`);
}
