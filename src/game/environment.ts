import * as THREE from 'three';

/** Backdrop: sky, stars, dust and the walkable orbital bay. Four draw calls. */
export class Environment {
  readonly group = new THREE.Group();
  private sky: THREE.ShaderMaterial;
  private bay: THREE.ShaderMaterial;
  private target = new THREE.Color();
  private accent = new THREE.Color();
  private flashMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;

  constructor(scene: THREE.Scene) {
    this.sky = new THREE.ShaderMaterial({
      uniforms: { uTint: { value: new THREE.Color(0x2a1530) } },
      vertexShader: 'varying vec3 vP; void main() { vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: /* glsl */ `
        uniform vec3 uTint; varying vec3 vP;
        float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
        void main() {
          vec3 d = normalize(vP);
          float cloud = sin(d.x * 3.1 + sin(d.y * 4.0)) * sin(d.z * 2.7 + sin(d.x * 3.0)) * 0.5 + 0.5;
          float band = exp(-pow((d.y - 0.25 * d.x) * 2.4, 2.0));
          vec3 c = vec3(0.004, 0.005, 0.012) + uTint * (0.12 + 0.75 * band * cloud * cloud);
          // One step of dither hides banding on the headset's 8-bit panels.
          gl_FragColor = vec4(c + (hash(gl_FragCoord.xy) - 0.5) / 400.0, 1.0);
          #include <colorspace_fragment>
        }`,
      side: THREE.BackSide, depthWrite: false,
    });
    const dome = new THREE.Mesh(new THREE.SphereGeometry(60, 24, 16), this.sky);
    dome.renderOrder = -10;
    dome.frustumCulled = false;

    const count = 900;
    const pos = new Float32Array(count * 3), col = new Float32Array(count * 3);
    const v = new THREE.Vector3(), c = new THREE.Color();
    for (let i = 0; i < count; i++) {
      v.randomDirection().multiplyScalar(50).toArray(pos, i * 3);
      c.setHSL(0.55 + 0.15 * Math.random(), 0.5, 0.35 + 0.6 * Math.random() ** 3).toArray(col, i * 3);
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    starGeo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const stars = new THREE.Points(starGeo, new THREE.PointsMaterial({ size: 2, sizeAttenuation: false, vertexColors: true, depthWrite: false }));
    stars.renderOrder = -9;
    stars.frustumCulled = false;

    // The bay floor: standing players walk this ring. Drawn as light on glass, so it is one quad.
    this.bay = new THREE.ShaderMaterial({
      uniforms: { uColor: { value: this.accent } },
      vertexShader: 'varying vec2 vP; void main() { vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: /* glsl */ `
        uniform vec3 uColor; varying vec2 vP;
        float line(float d, float w) { float f = fwidth(d); return 1.0 - smoothstep(w, w + f * 1.5, abs(d)); }
        void main() {
          float r = length(vP), a = atan(vP.y, vP.x);
          if (r > 2.3) discard;
          float rings = line(r - 0.42, 0.006) + line(r - 1.55, 0.005) + line(r - 2.22, 0.014);
          float spokes = line((fract(a * 24.0 / 6.28318) - 0.5) * r * 0.2618, 0.002) * step(1.55, r);
          float dashes = line(r - 0.9, 0.004) * step(0.5, fract(a * 36.0 / 6.28318));
          float glow = 0.05 * smoothstep(2.3, 0.3, r) + 0.12 * exp(-r * 3.0);
          float light = rings * 0.55 + spokes * 0.18 + dashes * 0.5 + glow;
          gl_FragColor = vec4(uColor * light + vec3(0.006, 0.008, 0.016), 0.86);
          #include <colorspace_fragment>
        }`,
      transparent: true, depthWrite: false,
    });
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(4.6, 4.6), this.bay);
    floor.rotation.x = -Math.PI / 2;
    floor.renderOrder = -5;
    this.group.add(floor);

    scene.add(dome, stars, new THREE.HemisphereLight(0xbfd4ff, 0x1a1024, 1.4));
    const sun = new THREE.DirectionalLight(0xffffff, 2.2);
    sun.position.set(0.5, 1.6, 0.9);
    scene.add(sun);

    // Core Shatter flash: a sphere around the eyes, so it works identically in both eyes.
    this.flashMesh = new THREE.Mesh(
      new THREE.SphereGeometry(1, 12, 8),
      new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.BackSide, transparent: true, opacity: 0, depthTest: false, depthWrite: false }),
    );
    this.flashMesh.renderOrder = 100;
    this.flashMesh.frustumCulled = false;
    this.flashMesh.visible = false;
    this.group.add(this.flashMesh);
  }

  /** One soft flash. Capped well below full white and never repeated quickly, for photosensitive players. */
  flash(strength: number) {
    this.flashMesh.material.opacity = Math.min(0.6, strength);
  }

  setPalette(sky: number, accent: number, instant = false) {
    this.target.set(sky);
    this.accent.set(accent);
    if (instant) (this.sky.uniforms.uTint!.value as THREE.Color).copy(this.target);
  }

  update(dt: number, head: THREE.Vector3) {
    (this.sky.uniforms.uTint!.value as THREE.Color).lerp(this.target, Math.min(1, dt * 0.8));
    const m = this.flashMesh.material;
    m.opacity = Math.max(0, m.opacity - dt * 0.75);
    this.flashMesh.visible = m.opacity > 0.002;
    this.flashMesh.position.copy(head);
  }
}
