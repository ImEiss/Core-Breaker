// Draws the app icon procedurally: a dark faceted core, cyan seams, amber heart. No dependencies.
// Run `npm run icons` after changing it; the results are committed.
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const OUT = new URL('../public/icons/', import.meta.url);
mkdirSync(OUT, { recursive: true });

// Facets of an icosahedron seen face-on, in a unit circle.
const ring = (r, off) => Array.from({ length: 6 }, (_, i) => {
  const a = ((i * 60 + off) * Math.PI) / 180;
  return [Math.cos(a) * r, Math.sin(a) * r];
});
const outer = ring(0.92, 30);
const tri = [ring(0.5, 30)[0], ring(0.5, 30)[2], ring(0.5, 30)[4]];
const facets = [
  [tri[0], tri[1], tri[2], 1],
  [tri[0], outer[0], outer[1], 0.62], [tri[0], outer[1], tri[1], 0.5], [tri[1], outer[1], outer[2], 0.4],
  [tri[1], outer[2], outer[3], 0.32], [tri[1], outer[3], tri[2], 0.42], [tri[2], outer[3], outer[4], 0.55],
  [tri[2], outer[4], outer[5], 0.8], [tri[2], outer[5], tri[0], 0.95], [tri[0], outer[5], outer[0], 0.78],
];
const BG = [5, 6, 15], PLATE = [30, 88, 128], CYAN = [79, 227, 255], AMBER = [255, 160, 40], CORE = [255, 240, 196];
// Half width of a seam and of its soft edge, in circle units: wide enough to survive at launcher size.
const SEAM = 0.026, SOFT = 0.012;
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

function edgeDistance(p, a, b) {
  const ab = [b[0] - a[0], b[1] - a[1]], ap = [p[0] - a[0], p[1] - a[1]];
  const t = Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1]) / (ab[0] ** 2 + ab[1] ** 2)));
  return Math.hypot(ap[0] - ab[0] * t, ap[1] - ab[1] * t);
}
const side = (p, a, b) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);

function colorAt(x, y) {
  const r = Math.hypot(x, y);
  // Cyan halo behind the core, gone before the edge of the icon.
  let c = mix(BG, CYAN, 0.5 * Math.max(0, 1 - Math.abs(r - 0.72) / 0.42) ** 2);
  for (const [a, b, d, light] of facets) {
    const s = [side([x, y], a, b), side([x, y], b, d), side([x, y], d, a)];
    if (!(s.every((v) => v >= 0) || s.every((v) => v <= 0))) continue;
    c = light === 1 ? mix(CORE, AMBER, Math.min(1, r * 2.4)) : PLATE.map((v) => v * (0.25 + 0.95 * light));
    // Heat from the open heart spills onto the plates around it.
    if (light !== 1) c = mix(c, AMBER, 0.4 * Math.max(0, 1 - r / 0.7));
    break;
  }
  // Seams are measured against every facet so both sides of an edge match.
  let e = Infinity, heart = Infinity;
  for (const [a, b, d, light] of facets) {
    const near = Math.min(edgeDistance([x, y], a, b), edgeDistance([x, y], b, d), edgeDistance([x, y], d, a));
    e = Math.min(e, near);
    if (light === 1) heart = near;
  }
  c = mix(heart < SEAM + SOFT ? CORE : CYAN, c, Math.min(1, Math.max(0, (e - SEAM) / SOFT)));
  return c;
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
const crc = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc(body), body.length + 4);
  return out;
}

function png(name, size, fill) {
  const AA = 3, raw = Buffer.alloc(size * (size * 3 + 1));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const sum = [0, 0, 0];
      for (let s = 0; s < AA * AA; s++) {
        const px = (x + ((s % AA) + 0.5) / AA) / size, py = (y + (Math.floor(s / AA) + 0.5) / AA) / size;
        colorAt(((px * 2 - 1)) / fill, (py * 2 - 1) / fill).forEach((v, i) => (sum[i] += v));
      }
      sum.forEach((v, i) => (raw[y * (size * 3 + 1) + 1 + x * 3 + i] = Math.min(255, v / (AA * AA))));
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head.set([8, 2, 0, 0, 0], 8);
  writeFileSync(new URL(name, OUT), Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]));
}

png('icon-192.png', 192, 0.86);
png('icon-512.png', 512, 0.86);
png('icon-maskable-512.png', 512, 0.66); // Inside the 80% safe zone.

const hex = (c) => '#' + c.map((v) => Math.round(Math.min(255, v)).toString(16).padStart(2, '0')).join('');
const pts = (f) => f.slice(0, 3).map(([x, y]) => `${(50 + x * 43).toFixed(1)},${(50 + y * 43).toFixed(1)}`).join(' ');
writeFileSync(new URL('icon.svg', OUT), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="${hex(BG)}"/><g stroke="${hex(CYAN)}" stroke-width="2.4" stroke-linejoin="round">${
  // The heart goes last so its bright seam lies on top.
  [...facets.slice(1), facets[0]].map((f) => `<polygon points="${pts(f)}" fill="${f[3] === 1 ? hex(AMBER) : hex(PLATE.map((v) => v * (0.25 + 0.95 * f[3])))}"${f[3] === 1 ? ` stroke="${hex(CORE)}"` : ''}/>`).join('')
}</g></svg>\n`);
