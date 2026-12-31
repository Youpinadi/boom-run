// Dents pushed into the body mesh, broken glass, repair timing.
import { api } from './api.js';
import { CAR_SCALE, COM_Y, K } from './config.js';
import { add, dot, len, norm, qConj, qRot, rand, scale, sub } from './math.js';
import { car } from './state.js';
import { glassSmash } from './crash-sound.js';

const BODY = api.carModel.find((n) => n.name === 'body') || { t: [0, 0, 0] };
export const dents = [];
export let lastDmg = -1;
export const setLastDmg = (v) => { lastDmg = v; };
export let dentsDirty = true;
export const setDentsDirty = (v) => { dentsDirty = v; };
// car-local (COM frame, meters) -> body mesh space (model units, model faces -Z)
const toBody = (v) => [-v[0] / CAR_SCALE - BODY.t[0], (v[1] + COM_Y) / CAR_SCALE - BODY.t[1], -v[2] / CAR_SCALE - BODY.t[2]];
const dirToBody = (d) => [-d[0], d[1], -d[2]];
// Body box in car-local space (meters)
export const BOX_C = [0, 0.35 * K, 0], BOX_H = [0.88 * K, 0.64 * K, 1.66 * K];
// Windows: 1 front, 2 rear, 4 / 8 the two sides (bits match the mesh shader)
// at: where the hit is (car space). face: the side of the car turned towards what it hit, when known: a rolling car
// lands on its corners, and only this tells a side from the front
function paneFor(at, face) {
  let x = at[0] / BOX_H[0], z = at[2] / BOX_H[2];
  if (face && Math.hypot(face[0], face[2]) > 0.35) { x = face[0]; z = face[2]; }
  else if (Math.min(Math.abs(x), Math.abs(z)) > 0.75 * Math.max(Math.abs(x), Math.abs(z))) { if (Math.random() < 0.5) x = 0; else z = 0; }     // flat on a roof corner: either
  const m = dirToBody([x, 0, z]);               // mesh space: front is -z
  if (Math.abs(m[2]) >= Math.abs(m[0])) return m[2] < 0 ? 1 : 2;
  return m[0] < 0 ? 4 : 8;
}
function breakGlass(bit) {
  if ((car.glassMask || 0) & bit) return;
  car.glassMask = (car.glassMask || 0) | bit;
  if (car.glassSeed === undefined) car.glassSeed = Math.random() * 50;
  // a burst of glinting shards from that pane, and the crash of breaking glass
  const dirL = bit === 1 ? [0, 0.35, 1] : bit === 2 ? [0, 0.35, -1] : bit === 4 ? [1, 0.4, 0] : [-1, 0.4, 0];
  const c = add(car.pos, qRot(car.q, [dirL[0] * 0.75 * K, 0.75 * K, dirL[2] * 1.0 * K]));
  const dw = qRot(car.q, norm(dirL));
  for (let i = 0; i < 40; i++) {
    const sp = rand(1.5, 5);
    api.spawnGlass(c[0] + rand(-0.4, 0.4), c[1] + rand(-0.2, 0.25), c[2] + rand(-0.4, 0.4),
      car.vel[0] * 0.8 + dw[0] * sp + rand(-1.5, 1.5), car.vel[1] * 0.5 + dw[1] * sp + rand(0, 2.5), car.vel[2] * 0.8 + dw[2] * sp + rand(-1.5, 1.5));
  }
  glassSmash();
}
export function addDent(localDir, depth, radius, face) {
  // a hard enough hit breaks the window on that side (roof hits: the nearest side or the windshield)
  if (depth > 0.12) {
    const ld = norm(localDir);
    const flat = Math.hypot(ld[0], ld[2]);
    if (flat > 0.35) breakGlass(paneFor(localDir, face));
    else if (depth > 0.2) breakGlass([1, 2, 4, 8][Math.floor(Math.random() * 4)]);
  }
  // Point on the body surface facing localDir
  const d = norm(localDir);
  let t = Infinity;
  for (let i = 0; i < 3; i++) if (Math.abs(d[i]) > 1e-4) t = Math.min(t, BOX_H[i] / Math.abs(d[i]));
  const hitL = add(BOX_C, scale(d, t * 0.98));
  const c = toBody(hitL);
  const inward = dirToBody(scale(d, -1));
  const r = radius / CAR_SCALE, dep = depth / CAR_SCALE;
  // Merge with a nearby dent instead of stacking dozens
  for (const e of dents) {
    if (Math.hypot(e.c[0] - c[0], e.c[1] - c[1], e.c[2] - c[2]) < e.r * 0.5) {
      const total = Math.min((car.dead ? 0.8 : 0.5) / CAR_SCALE, len(e.k) + dep * 0.8);
      e.k = scale(norm(add(e.k, scale(inward, dep))), total);
      e.r = Math.min(1.3 / CAR_SCALE, Math.max(e.r, r * 1.05));
      dentsDirty = true;
      return;
    }
  }
  dents.push({ c, r, k: scale(inward, Math.min(dep, (car.dead ? 0.8 : 0.5) / CAR_SCALE)) });
  if (dents.length > 24) dents.shift();
  dentsDirty = true;
}
export function dentFromWorld(px, py, pz, severity) {
  const local = qRot(qConj(car.q), sub([px, py, pz], car.pos));
  addDent(sub(local, BOX_C), 0.06 + 0.26 * severity, 0.55 + 0.55 * severity);
}
export function clearDents() { dents.length = 0; dentsDirty = true; car.glassMask = 0; car.glassSeed = undefined; }
// Total wreck: the shell folds in over ~half a second. Nose and tail crushed, roof caved, sides pushed in,
// with an uneven, buckled look (deep overlapping dents, more on the side that took the hit).
export function crumpleBody(hitDir) {
  const hd = hitDir ? norm(qRot(qConj(car.q), hitDir)) : null;
  const spots = [];
  for (const z of [-1, 1]) for (const x of [-0.6, 0, 0.6]) spots.push([x, rand(-0.2, 0.4), z]);                // nose & tail
  for (const z of [-0.5, 0.2, 0.7]) spots.push([rand(-0.3, 0.3), 1, z]);                                     // roof
  for (const x of [-1, 1]) for (const z of [-0.6, 0, 0.6]) spots.push([x, rand(-0.2, 0.5), z]);               // doors
  for (const z of [-0.7, 0.05, 0.75]) spots.push([rand(-0.5, 0.5), -1, z]);                                  // floor pan buckles up
  spots.sort(() => Math.random() - 0.5);
  [1, 2, 4, 8].forEach((bit, i) => setTimeout(() => breakGlass(bit), 40 + i * 90 + Math.random() * 60));   // every window goes
  spots.forEach((d, i) => {
    setTimeout(() => {
      const bias = hd ? 0.6 + 0.8 * Math.max(0, dot(norm(d), hd)) : 1;                    // deeper where it was hit
      addDent(d, rand(0.25, 0.45) * bias, rand(0.7, 1.15));
    }, 30 + i * 28);
  });
}
// Repair sequence (R): 1) the car turns back onto its four wheels, 2) the body pops back into shape,
// 3) the scratches and grime fade away
export const REP_UP = 0.55, REP_DENT = 0.6, REP_MARKS = 0.6;
export const HEAL_T = REP_UP + REP_DENT + REP_MARKS;
