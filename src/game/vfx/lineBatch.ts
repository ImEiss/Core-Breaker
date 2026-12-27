import * as THREE from 'three';

/**
 * Every thin beam and electric filament in one THREE.LineSegments, rewritten each
 * frame so beams stay attached to moving drones. Only the used part is uploaded.
 */
export class LineBatch {
  readonly mesh: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private readonly pos: THREE.BufferAttribute;
  private readonly col: THREE.BufferAttribute;
  private used = 0;

  constructor(private readonly capacity: number) {
    this.pos = new THREE.BufferAttribute(new Float32Array(capacity * 6), 3).setUsage(THREE.DynamicDrawUsage);
    this.col = new THREE.BufferAttribute(new Float32Array(capacity * 6), 3).setUsage(THREE.DynamicDrawUsage);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', this.pos);
    g.setAttribute('color', this.col);
    this.mesh = new THREE.LineSegments(g, new THREE.LineBasicMaterial({
      vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 18;
  }

  begin() {
    this.used = 0;
  }

  /** One segment. Brightness can differ at each end, which is how pulses and fades are drawn. */
  add(ax: number, ay: number, az: number, bx: number, by: number, bz: number, c: THREE.Color, ka: number, kb: number) {
    if (this.used >= this.capacity) return;
    const o = this.used++ * 6;
    const p = this.pos.array as Float32Array, d = this.col.array as Float32Array;
    p[o] = ax; p[o + 1] = ay; p[o + 2] = az; p[o + 3] = bx; p[o + 4] = by; p[o + 5] = bz;
    d[o] = c.r * ka; d[o + 1] = c.g * ka; d[o + 2] = c.b * ka;
    d[o + 3] = c.r * kb; d[o + 4] = c.g * kb; d[o + 5] = c.b * kb;
  }

  /**
   * Jagged filament. The kinks are fixed by `seed` and only sway with `time`:
   * re-rolling them every frame would strobe.
   */
  arc(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Color, k: number, seed: number, time: number, segments: number, amp: number) {
    let x = a.x, y = a.y, z = a.z;
    for (let i = 1; i <= segments; i++) {
      const u = i / segments;
      const w = amp * Math.sin(Math.PI * u);
      const h = seed * 12.9898 + i * 78.233;
      const nx = a.x + (b.x - a.x) * u + w * (Math.sin(h) + 0.4 * Math.sin(time * 9 + h));
      const ny = a.y + (b.y - a.y) * u + w * (Math.sin(h * 1.7) + 0.4 * Math.sin(time * 11 + h));
      const nz = a.z + (b.z - a.z) * u + w * (Math.sin(h * 2.3) + 0.4 * Math.sin(time * 10 + h));
      this.add(x, y, z, nx, ny, nz, c, k, k);
      x = nx; y = ny; z = nz;
    }
  }

  end() {
    this.mesh.visible = this.used > 0;
    if (this.used === 0) return;
    this.mesh.geometry.setDrawRange(0, this.used * 2);
    for (const a of [this.pos, this.col]) {
      a.clearUpdateRanges();
      a.addUpdateRange(0, this.used * 6);
      a.needsUpdate = true;
    }
  }
}
