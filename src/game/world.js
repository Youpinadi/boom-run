// The road, land noise and surface regions (CPU mirror of the terrain shader).
import { sstep } from './math.js';

// The road (mirror of roadX / roadDX / roadSD in the shaders)
// mirrors the WGSL road (same per-world phases, see TERRAIN in shaders.js)
export const TR = window.TERRAIN;
export const ROAD_HW = 3.6, ROAD_X0 = +TR.x0.toFixed(5);
const P0 = +TR.ph[0].toFixed(5), P1 = +TR.ph[1].toFixed(5), P2 = +TR.ph[2].toFixed(5);
export const roadX = (z) => 140 * Math.sin(z * 0.0021 + P0) + 45 * Math.sin(z * 0.0067 + P1) + 12 * Math.sin(z * 0.019 + P2) - ROAD_X0;
export const roadDX = (z) => 0.294 * Math.cos(z * 0.0021 + P0) + 0.3015 * Math.cos(z * 0.0067 + P1) + 0.228 * Math.cos(z * 0.019 + P2);
// two side roads ~430 m either side (mirror of roadXi / roadDXi in the shaders)
const Q1 = +(TR.ph[0] * 1.7 + 1.3).toFixed(5), Q2 = +(TR.ph[1] * 2.3 + 0.7).toFixed(5), Q3 = +(TR.ph[2] * 1.3 + 4.2).toFixed(5), Q4 = +(TR.ph[0] * 0.9 + 2.1).toFixed(5);
const roadX1 = (z) => 430 + 95 * Math.sin(z * 0.0026 + Q1) + 30 * Math.sin(z * 0.0081 + Q2) - ROAD_X0;
const roadDX1 = (z) => 0.247 * Math.cos(z * 0.0026 + Q1) + 0.243 * Math.cos(z * 0.0081 + Q2);
const roadX2 = (z) => -430 + 95 * Math.sin(z * 0.0024 + Q3) + 30 * Math.sin(z * 0.0077 + Q4) - ROAD_X0;
const roadDX2 = (z) => 0.228 * Math.cos(z * 0.0024 + Q3) + 0.231 * Math.cos(z * 0.0077 + Q4);
const mainRoadSD = (x, z) => (x - roadX(z)) / Math.sqrt(1 + roadDX(z) ** 2);
// signed distance across the nearest road
export const roadSD = (x, z) => {
  const s0 = mainRoadSD(x, z);
  if (Math.abs(x - roadX(z)) < 45) return s0;
  const side = x > roadX(z);
  const s1 = side ? (x - roadX1(z)) / Math.sqrt(1 + roadDX1(z) ** 2) : (x - roadX2(z)) / Math.sqrt(1 + roadDX2(z) ** 2);
  return Math.abs(s0) < Math.abs(s1) ? s0 : s1;
};

// ---- Terrain hash (same as the shader's)
export function hashI(x, y) {
  let h = ((Math.imul(x >>> 0, 1597334673) ^ Math.imul(y >>> 0, 3812015801)) ^ TR.hseed) >>> 0;
  h = (Math.imul(h, 747796405) + 2891336453) >>> 0;
  h = Math.imul(((h >>> ((h >>> 28) + 4)) ^ h) >>> 0, 277803737) >>> 0;
  h = ((h >>> 22) ^ h) >>> 0;
  return h / 4294967295;
}
// ---- Desert test (mirror of desertAt() in the terrain shader): red clay, salt flats, sand drifts
const TOFF = TR.off;
function gnoise(x, y) {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10), uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const a = hashI(ix, iy), b = hashI(ix + 1, iy), c = hashI(ix, iy + 1), d = hashI(ix + 1, iy + 1);
  return (a + (b - a) * ux) * (1 - uy) + (c + (d - c) * ux) * uy;
}
export function fbm(x, y, oct) {
  let sum = 0, nrm = 0, a = 0.5;
  for (let i = 0; i < oct; i++) {
    sum += a * gnoise(x, y); nrm += a;
    const nx = (0.8 * x - 0.6 * y) * 2.03 + 1.7, ny = (0.6 * x + 0.8 * y) * 2.03 + 9.2;
    x = nx; y = ny; a *= 0.5;
  }
  return sum / nrm;
}
function biomeType(cx, cy) {
  if (hashI(Math.floor(cx / 3) + 91, Math.floor(cy / 3) + 517) < 0.12) return 8;     // a wide sand desert
  const r = hashI(cx + 7, cy + 733);
  return r < 0.16 ? 0 : r < 0.28 ? 1 : r < 0.37 ? 2 : r < 0.46 ? 3 : r < 0.57 ? 4 : r < 0.7 ? 5 : r < 0.81 ? 6 : r < 0.91 ? 7 : 8;
}
// Weights of the special regions (red clay, salt, dark gravel, meadow, savanna, badlands, mossy stone, dunes), like the shader's biome()
export function biomeAt(x, z) {
  const wx = x + TOFF[0] * 0.7 + (gnoise(x * 0.005 + 3, z * 0.005 + 7) - 0.5) * 150 + (gnoise(x * 0.02 + 5, z * 0.02 + 1) - 0.5) * 30;
  const wz = z + TOFF[1] * 0.7 + (gnoise(x * 0.005 + 11, z * 0.005 + 2) - 0.5) * 150 + (gnoise(x * 0.02 + 2, z * 0.02 + 9) - 0.5) * 30;
  const gx = wx / 320, gz = wz / 320, cx = Math.floor(gx), cz = Math.floor(gz);
  // soft Voronoi, same weights as the shader's biome()
  const ds = []; let d1 = 99;
  for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
    const ax = cx + i, az = cz + j;
    const d = Math.hypot(gx - ax - hashI(ax + 401, az + 17), gz - az - hashI(ax + 23, az + 409));
    ds.push([d, ax, az]); d1 = Math.min(d1, d);
  }
  const acc = [0, 0, 0, 0, 0, 0, 0, 0]; let ws = 0;
  for (const [d, ax, az] of ds) { const wt = Math.exp(-(d - d1) * 160 / 14); const t = biomeType(ax, az); if (t) acc[t - 1] += wt; ws += wt; }
  const k = (0.35 + 0.65 * sstep(ROAD_HW + 2, ROAD_HW + 14, Math.abs(roadSD(x, z)))) / ws;
  return acc.map((a) => a * k);
}
// Is this spot in the sand desert? (mirror of inDunes() in the terrain shader)
export function inDunes(x, z) {
  const gx = (x + TOFF[0] * 0.7 + (gnoise(x * 0.005 + 3, z * 0.005 + 7) - 0.5) * 150 + (gnoise(x * 0.02 + 5, z * 0.02 + 1) - 0.5) * 30) / 320;
  const gz = (z + TOFF[1] * 0.7 + (gnoise(x * 0.005 + 11, z * 0.005 + 2) - 0.5) * 150 + (gnoise(x * 0.02 + 2, z * 0.02 + 9) - 0.5) * 30) / 320;
  const cx = Math.floor(gx), cz = Math.floor(gz);
  let best = 99, kind = 0;
  for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
    const ax = cx + i, az = cz + j, d = Math.hypot(gx - ax - hashI(ax + 401, az + 17), gz - az - hashI(ax + 23, az + 409));
    if (d < best) { best = d; kind = biomeType(ax, az); }
  }
  return kind === 8;
}
// The region the sky takes its clouds from: the one that fills most of the surroundings (0 = plain soil, 1..8 as above)
export function regionAround(x, z) {
  const n = new Array(9).fill(0);
  for (let i = 0; i < 9; i++) {
    const a = i * Math.PI / 4, r = i < 8 ? 110 : 0, X = x + Math.cos(a) * r, Z = z + Math.sin(a) * r;
    const k = 0.35 + 0.65 * sstep(ROAD_HW + 2, ROAD_HW + 14, Math.abs(roadSD(X, Z)));
    let rest = 1;
    biomeAt(X, Z).forEach((w, j) => { n[j + 1] += w / k * (i < 8 ? 1 : 2); rest -= w / k; });
    n[0] += Math.max(0, rest) * (i < 8 ? 1 : 2);
  }
  return n.indexOf(Math.max(...n));
}
const sandAt = (x, z) => sstep(0.48, 0.72, fbm(x * 0.018 + 40, z * 0.018 + 2, 4));
export function desertAt(x, z) {
  const b = biomeAt(x, z);
  return Math.min(1, Math.max(b[0] + b[1] + b[5] + b[7], sandAt(x, z)));
}
// Colour of the loose soil (same as dustTint() in the shaders)
export function groundTint(x, z) {
  const b = biomeAt(x, z);
  let t = [0.36, 0.235, 0.15];
  const to = (c, k) => { t = t.map((v, i) => v + (c[i] - v) * Math.min(1, k)); };
  to([0.44, 0.345, 0.24], sandAt(x, z)); to([0.42, 0.2, 0.115], b[0]); to([0.56, 0.52, 0.45], b[1]); to([0.13, 0.12, 0.115], b[2]);
  to([0.4, 0.29, 0.15], b[4]); to([0.46, 0.28, 0.19], b[5]); to([0.2, 0.185, 0.14], b[6]); to([0.52, 0.31, 0.15], b[7]);
  return t;
}
