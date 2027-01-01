// Where the ramps stand and their shape (CPU mirror of the terrain shader).
import { TAU } from './math.js';
import { ROAD_HW, TR, hashI, inDunes, roadDX, roadSD, roadX } from './world.js';

export const SP = 60, PAD_LEN = 8, PAD_W = 5;
function chainOf(k) {
  const kc = Math.floor(k / 3);
  if (k < 3 && k > -6) return null;
  if (hashI(kc, 7001) > 0.15) return null;
  return { i: k - kc * 3, side: hashI(kc, 7003) < 0.5 ? 1 : -1 };
}
// ---- Jump kits along the road (mirror of roadKit / kitSlot / kitFrame in the terrain shader)
// Mirror of varyKit in the terrain shader: every ramp has its own face length and lip slope
const mix = (a, b, t) => a + (b - a) * t;
function varyKit(L, banked, a, b) {
  const l = L * mix(0.8, 1.12, a);
  return { L: l, S: Math.min(banked ? mix(0.31, 0.38, b) : mix(0.19, 0.4, b), 4.6 / (0.7 * l)) };
}
function roadKit(k) {
  const rk = hashI(k, 6047);
  let K = { L: 12, W: 6, LW: 10, D: 14, Ld: 24, type: 'kicker' };
  if (rk >= 0.16 && rk < 0.30) K = { L: 16, W: 7, LW: 12, D: 22, Ld: 30, type: 'big' };
  if ((rk >= 0.30 && rk < 0.50) || k === 1 || k === -1) K = { L: 16, W: 10, LW: 14, D: 16, Ld: 26, type: 'twisted' };
  if (rk >= 0.50 && rk < 0.64 && Math.abs(k) > 1) K = { L: 12, W: 7, LW: 12, D: 12, Ld: 26, type: 'hip' };
  if (rk >= 0.64 && rk < 0.72 && Math.abs(k) > 1) K = { L: 40, W: 7, LW: 7, D: 0, Ld: 0, type: 'rollers' };
  if ((rk >= 0.72 && Math.abs(k) > 1) || k === 2) K = { L: 18, W: 10, LW: 15, D: 18, Ld: 28, type: 'corkscrew' };
  if (k === 0) K = { L: 16, W: 7, LW: 12, D: 22, Ld: 30, type: 'big' };
  // which way the face twists (+1 / -1: direction of the barrel roll it gives), 0 = flat
  const fwd = hashI(k, 6043) < 0.75 ? 1 : -1;
  K.tw = K.type === 'twisted' ? (hashI(k, 6067) < 0.5 ? 1 : -1) : K.type === 'corkscrew' ? -slotSide(k) * fwd : 0;
  K.KT = K.L + K.D + K.Ld;
  if (K.type !== 'rollers') {
    const v = varyKit(K.L, !!K.tw, hashI(k, 6101), hashI(k, 6103));
    K.D += K.L - v.L; K.L = v.L; K.S = v.S;
  }
  K.LT = K.L;
  return K;
}
export const slotSide = (k) => (((k + Math.trunc(TR.off[0])) & 1) === 0 ? 1 : -1);
const isLoopSlotK = (k) => false;   // half loops removed
function kitSlot(k) {
  if (chainOf(k) || isLoopSlotK(k)) return false;
  if (chainOf(k - 1) || chainOf(k + 1)) return false;
  return hashI(k, 6011) < 0.38 || Math.abs(k) <= 1;
}
function kitFrame(k, K) {
  const zc = (k + (hashI(k, 6029) - 0.5) * 0.06) * SP;
  let tx = roadDX(zc), tz = 1; const tl = Math.hypot(tx, tz); tx /= tl; tz /= tl;
  const nx = tz, nz = -tx, side = slotSide(k);
  const fwd = k === 0 || hashI(k, 6043) < 0.75 ? 1 : -1;
  const off = ROAD_HW + Math.max(K.W, K.LW) * 0.5 + 4 + 2 * hashI(k, 6053);
  let dx = tx * fwd + nx * side * 0.08, dz = tz * fwd + nz * side * 0.08; const dl = Math.hypot(dx, dz); dx /= dl; dz /= dl;
  return { ox: roadX(zc) + nx * side * off - dx * K.KT * 0.5, oz: zc + nz * side * off - dz * K.KT * 0.5, dx, dz };
}
// In the sand desert, a dune stands in for the ramp (mirror of sandKicker in the terrain shader). x, z: its middle
function sandKicker(x, z, dx, dz, hw, a, b) {
  const H = hw * mix(0.3, 0.4, a), S = mix(0.27, 0.38, b), L = H * 1.7 / S, KT = L + H / 0.55;
  return { ox: x - dx * KT / 2, oz: z - dz * KT / 2, dx, dz, LT: L, KT: KT + 40, W: hw, tw: 0, S, dune: true };
}
// These are asked for every frame and never change
const cached = (fn) => { const m = new Map(); return (...k) => { const id = k.join(); if (!m.has(id)) { if (m.size > 2000) m.clear(); m.set(id, fn(...k)); } return m.get(id); }; };
// Ramps out in the open (mirror of bigRamp in the terrain shader): start of the face, direction
export const openRamp = cached((cx, cz) => {
  const r0 = hashI(cx + 101, cz + 7);
  if (r0 >= 0.92 || hashI(cx + 211, cz + 97) > 0.3) return null;
  const x = (cx + (hashI(cx + 9, cz + 1) - 0.5) * 0.3) * 80, z = (cz + (hashI(cx + 4, cz + 8) - 0.5) * 0.3) * 80;
  if (Math.abs(roadSD(x, z)) < 42) return null;
  const a = hashI(cx + 3, cz + 55) * TAU, dx = Math.sin(a), dz = Math.cos(a), rv = hashI(cx + 91, cz + 41);
  if (inDunes(x, z)) return sandKicker(x, z, dx, dz, 15, hashI(cx + 131, cz + 59), hashI(cx + 61, cz + 173));
  const L = r0 < 0.16 ? (rv < 0.5 ? 36 : 49) : r0 < 0.28 ? 50 : r0 < 0.38 ? 40 : rv < 0.35 ? 43 : 49;   // kit lengths
  const sd = hashI(cx + 77, cz + 3) < 0.5 ? 1 : -1;
  const rollers = r0 < 0.16 && rv < 0.5, hip = r0 >= 0.38 && rv < 0.35;
  const tw = r0 < 0.16 ? (rv < 0.5 ? 0 : -sd) : r0 >= 0.38 && rv >= 0.35 ? sd : 0;
  const base = { ox: x - dx * L / 2, oz: z - dz * L / 2, dx, dz, tw };
  if (rollers) return { ...base, LT: 36, W: 7 };
  const v = varyKit(r0 < 0.16 ? 15 : r0 < 0.28 ? 14 : r0 < 0.38 ? 10 : hip ? 11 : 15, !!tw, hashI(cx + 131, cz + 59), hashI(cx + 61, cz + 173));
  return { ...base, LT: v.L, S: v.S, W: tw ? 10 : r0 < 0.38 && r0 >= 0.28 ? 6 : 7 };
});
export const rampInfo = cached((k) => {     // roadside ramp k: start point, direction, length (mirror of padSlot / shaders)
  const ch = chainOf(k);
  if (ch) {
    if (ch.i !== 0) return null;
    if (inDunes(roadX((k + 1) * SP), (k + 1) * SP)) return null;
    const zc = k * SP;
    let tx = roadDX(zc), tz = 1; const tl = Math.hypot(tx, tz); tx /= tl; tz /= tl;
    const nx = tz, nz = -tx, LT = 10 + 3.5 + 38, off = ROAD_HW + 3.5 + 5.6;
    return { ox: roadX(zc) + nx * ch.side * off - tx * LT * 0.5, oz: zc + nz * ch.side * off - tz * LT * 0.5, dx: tx, dz: tz, LT, chain: true };
  }
  if (!kitSlot(k)) return null;
  const K = roadKit(k), F = kitFrame(k, K);
  const mx = F.ox + F.dx * K.KT / 2, mz = F.oz + F.dz * K.KT / 2;
  if (inDunes(mx, mz)) return sandKicker(mx, mz, F.dx, F.dz, Math.max(K.W, K.LW) / 2 + 3.5, hashI(k, 6101), hashI(k, 6103));
  return { ox: F.ox, oz: F.oz, dx: F.dx, dz: F.dz, LT: K.LT, KT: K.KT, type: K.type, W: K.W, tw: K.tw, S: K.S };
});
