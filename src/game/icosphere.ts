import { normalize, type Vec3 } from './vec';

/** One triangular armor plate on the unit sphere. */
export interface PlateFace {
  a: Vec3;
  b: Vec3;
  c: Vec3;
  /** Unit centroid. */
  dir: Vec3;
}

const cache = new Map<number, PlateFace[]>();

/**
 * Icosahedron split into 20 * frequency^2 plates. Shared by the simulation
 * (which plate got hit) and the renderer (what to draw), so indices always agree.
 */
export function icosphereFaces(frequency: number): PlateFace[] {
  const hit = cache.get(frequency);
  if (hit) return hit;
  const t = (1 + Math.sqrt(5)) / 2;
  const v = [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t],
    [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
  ].map(([x, y, z]) => normalize({ x: x!, y: y!, z: z! }));
  const f = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
  ];
  const faces: PlateFace[] = [];
  const push = (a: Vec3, b: Vec3, c: Vec3) =>
    faces.push({ a, b, c, dir: normalize({ x: a.x + b.x + c.x, y: a.y + b.y + c.y, z: a.z + b.z + c.z }) });
  for (const tri of f) {
    const A = v[tri[0]!]!, B = v[tri[1]!]!, C = v[tri[2]!]!;
    const at = (i: number, j: number) => {
      const u = i / frequency, w = j / frequency, s = 1 - u - w;
      return normalize({
        x: A.x * s + B.x * u + C.x * w, y: A.y * s + B.y * u + C.y * w, z: A.z * s + B.z * u + C.z * w,
      });
    };
    for (let i = 0; i < frequency; i++) {
      for (let j = 0; j < frequency - i; j++) {
        push(at(i, j), at(i + 1, j), at(i, j + 1));
        if (i + j < frequency - 1) push(at(i + 1, j), at(i + 1, j + 1), at(i, j + 1));
      }
    }
  }
  cache.set(frequency, faces);
  return faces;
}
