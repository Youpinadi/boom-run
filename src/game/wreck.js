// Parts torn off by knocks and the wreck.
import { api } from './api.js';
import { CAR_SCALE, COM_Y, K, STATIC, WHEEL_R } from './config.js';
import { Q_ID, add, clamp, len, norm, qAxis, qMul, qNorm, qRot, rand, scale, sub, trs } from './math.js';
import { car, state, wheels } from './state.js';
import { popup } from './dom.js';
import { crumpleBody, dentFromWorld } from './damage.js';
import { stopEngine } from './engine-sound.js';
import { metalCrunch } from './crash-sound.js';
import { ROOT } from './render.js';

// Totalled by crashes: engine dies, fuel catches fire a moment later
// Totalled: the car comes apart. Wheels tear off and tumble away, panels and underbody parts fly,
// the stripped shell drops onto its belly and keeps burning.

export const loose = [];
export let lastUnderbody = [];   // last frame's underbody parts (world matrices), torn off on a wreck
export const setLastUnderbody = (v) => { lastUnderbody = v; };
function carWorldMatrix() {
  return M.multiply(M.multiply(trs(car.pos, car.q, [1, 1, 1]), trs([0, -COM_Y, 0], Q_ID, [1, 1, 1])), ROOT);
}
function spawnLoose(part, c0, outward) {
  const v = add(car.vel, add(scale(outward, rand(3, 7)), [rand(-1.5, 1.5), rand(3.5, 7.5), rand(-1.5, 1.5)]));
  loose.push(Object.assign(part, { pos: c0, q: [0, 0, 0, 1], vel: v, angVel: [rand(-9, 9), rand(-9, 9), rand(-9, 9)], smoke: Math.random() < 0.3 }));
}
// Parts come off a bit at a time: every hard knock tears off what's near the impact (more for a harder
// hit), and a wreck sheds a share of what's left depending on how violent it was, spread over ~2 s.
const SHED_BITS = [
  ['box', [0, 0.75, 1.0], [1.2, 0.04, 0.8], 'paint'], ['box', [0.78, 0.6, 0.1], [0.05, 0.5, 0.9], 'paint'],
  ['box', [-0.78, 0.6, -0.4], [0.05, 0.45, 0.8], 'paint'], ['box', [0, 0.35, 1.65], [1.3, 0.2, 0.15], 'plastic'],
  ['box', [0, 0.35, -1.65], [1.3, 0.2, 0.15], 'plastic'], ['cyl', [0.3, 0.25, -0.9], [0.62, 0.21, 0.17], 'rust'],
  ['cyl', [0.06, 0.3, -0.3], [1.1, 0.065, 0.065], 'steel'], ['box', [0.5, 0.95, 0.5], [0.04, 0.4, 0.5], 'glass'],
  ['box', [-0.82, 0.55, 1.1], [0.05, 0.35, 0.6], 'paint'], ['box', [0.82, 0.55, -1.2], [0.05, 0.35, 0.6], 'paint'],
  ['box', [0, 1.05, -1.4], [0.9, 0.04, 0.35], 'paint'], ['box', [0.55, 0.5, 1.7], [0.25, 0.12, 0.06], 'plastic'],
];
function shedPool() {
  if (car.shed && (car.shed.ub.length || !lastUnderbody || car.shed.ubInit)) return car.shed;
  if (!car.offWheels) car.offWheels = new Set();
  if (!car.ubOff) car.ubOff = new Set();
  const ub = (lastUnderbody || []).map((d, i) => (d.keep ? -1 : i)).filter((i) => i >= 0 && !car.ubOff.has(i));
  car.shed = car.shed || { bits: SHED_BITS.map((_, i) => i), wheels: wheels.map((w) => w.name) };
  car.shed.ub = ub; car.shed.ubInit = true;
  return car.shed;
}
const bitWorld = (i) => { const p = SHED_BITS[i][1]; return add(car.pos, qRot(car.q, [p[0] * K, p[1] * K - COM_Y, p[2] * K])); };
const ubWorld = (i) => { const m = lastUnderbody[i].m; return [m[12], m[13], m[14]]; };
const wheelWorld = (name) => add(car.pos, qRot(car.q, wheels.find((w) => w.name === name).hard));
function nearestOf(list, posFn, at, jitter) {   // closest to the impact, with a little randomness
  let best = -1, bd = 1e9;
  list.forEach((it, k) => { const q = posFn(it); const d = Math.hypot(q[0] - at[0], q[1] - at[1], q[2] - at[2]) + rand(0, jitter); if (d < bd) { bd = d; best = k; } });
  return best < 0 ? null : { item: list.splice(best, 1)[0], d: bd };
}
function shedFx(p, k) {
  api.spawnSmoke(p[0] + rand(-0.3, 0.3), p[1] + 0.1, p[2] + rand(-0.3, 0.3), 0.4 + 0.5 * k, Math.random() < 0.6, car.vel[0], car.vel[2]);
}
function dropBit(i) {
  const [key, , sz, mat] = SHED_BITS[i];
  const c0 = bitWorld(i);
  const outward = norm(sub([c0[0], car.pos[1], c0[2]], car.pos));
  spawnLoose({ kind: 'bit', key, size: sz.map((v) => v * K), mat, r: Math.max(0.05, Math.min(...sz) * K * 0.5), rot0: car.q.slice() }, c0, outward);
}
function dropWheel(name) {
  const wh = wheels.find((w) => w.name === name), node = api.carModel.find((n) => n.name === name);
  const m0 = M.multiply(carWorldMatrix(), trs([wh.nt[0], wh.nt[1] + (STATIC - wh.len) / CAR_SCALE, wh.nt[2]], node.r, wh.ns));
  const c0 = [m0[0] * 0.2 + m0[12], m0[1] * 0.2 + m0[13], m0[2] * 0.2 + m0[14]];
  const rel = m0.slice(); rel[12] -= c0[0]; rel[13] -= c0[1]; rel[14] -= c0[2];
  car.offWheels.add(name);
  spawnLoose({ kind: 'wheel', node, rel, r: WHEEL_R }, c0, norm(sub([c0[0], car.pos[1], c0[2]], car.pos)));
  shedFx(c0, 0.7);
  if (car.offWheels.size === wheels.length) car.wheelsOff = true;
}
function dropUb(idx) {
  const d = lastUnderbody[idx];
  if (!d) return;
  car.ubOff.add(idx);
  const m0 = d.m, c0 = [m0[12], m0[13], m0[14]];
  const rel = m0.slice(); rel[12] = 0; rel[13] = 0; rel[14] = 0;
  const sz = Math.max(Math.hypot(m0[0], m0[1], m0[2]), Math.hypot(m0[4], m0[5], m0[6]), Math.hypot(m0[8], m0[9], m0[10]));
  const out = norm(sub([c0[0], car.pos[1], c0[2]], car.pos));
  const v = add(scale(car.vel, rand(0.4, 0.8)), add(scale(out, rand(1, 4.5)), [rand(-1, 1), rand(0.5, 4.5), rand(-1, 1)]));
  loose.push({ kind: 'ub', key: d.key, rel, color: d.color, pos: c0, q: [0, 0, 0, 1], vel: v,
    angVel: [rand(-7, 7), rand(-7, 7), rand(-7, 7)], r: Math.min(0.12, Math.max(0.03, sz * 0.25)), smoke: Math.random() < 0.08 });
}
// A knock at world point `at` with strength k (0..1): tears off what's near it
export function shedAt(at, k) {
  if (!lastUnderbody) return;
  const S = shedPool();
  const low = at[1] < car.pos[1] - 0.15;             // a hit from below rips the underbody, from above the panels
  if (S.bits.length && Math.random() < (low ? 0.15 : 0.35) + 0.55 * k) {
    const n = k > 0.7 && Math.random() < 0.5 ? 2 : 1;
    for (let j = 0; j < n && S.bits.length; j++) { const r = nearestOf(S.bits, bitWorld, at, 0.8); if (r) { dropBit(r.item); if (!j) shedFx(bitWorld(r.item), k); } }
  }
  const nUb = Math.floor((low ? 1.5 : 0.4) + k * (low ? 9 : 4) + Math.random());
  for (let j = 0; j < nUb && S.ub.length; j++) { const r = nearestOf(S.ub, ubWorld, at, 0.5); if (r && r.d < 2.2) dropUb(r.item); }
  // wheels only go on a big knock, and more readily once the car is already beaten up
  const pw = (k - 0.45) * 0.9 + (state.health < 40 ? 0.25 : 0);
  if (S.wheels.length && Math.random() < pw) { const r = nearestOf(S.wheels, wheelWorld, at, 0.3); if (r && r.d < 2.2) dropWheel(r.item); }
}
// Wreck: a share of what's still attached comes off over ~2 s; the more violent, the more
function detachParts(violence) {
  if (car.detachQ || !lastUnderbody) return;
  const S = shedPool();
  const v = clamp(violence === undefined ? 0.6 : violence, 0.2, 1);
  car.detachQ = []; car.detachT = 0;
  const at = (t, fn) => car.detachQ.push({ t, fn });
  at(0, () => {
    for (let i = 0; i < 3; i++) api.spawnSmoke(car.pos[0] + rand(-1, 1), car.pos[1] + rand(0, 0.6), car.pos[2] + rand(-1, 1), 1, true, car.vel[0], car.vel[2]);
    car.vel = add(scale(car.vel, 0.6), [0, 1.8 * v, 0]);
    car.angVel = add(car.angVel, [rand(-1.5, 1.5) * v, rand(-0.8, 0.8) * v, rand(-1.5, 1.5) * v]);
  });
  for (const i of S.bits.splice(0)) { if (Math.random() < 0.25 + 0.7 * v) at(rand(0.05, 2.0), () => { dropBit(i); if (Math.random() < 0.4) shedFx(bitWorld(i), 0.3); }); else S.bits.push(i); }
  for (const name of S.wheels.splice(0)) { if (Math.random() < 0.1 + 0.85 * v) at(rand(0.15, 2.3), () => { dropWheel(name); metalCrunch(0.35 + 0.4 * v); }); else S.wheels.push(name); }
  const ub = S.ub.splice(0).sort(() => Math.random() - 0.5), take = Math.round(ub.length * (0.2 + 0.75 * v));
  S.ub.push(...ub.slice(take));
  const CL = 6;
  ub.slice(0, take).forEach((idx, k) => at(0.3 + (k % CL) * 0.36 + Math.floor(k / CL) * 0.02 + rand(-0.08, 0.08), () => dropUb(idx)));
  car.detachQ.sort((a, b) => a.t - b.t);
}
export function runDetach(dt) {
  if (!car.detachQ) return;
  car.detachT += dt;
  while (car.detachQ.length && car.detachQ[0].t <= car.detachT) car.detachQ.shift().fn();
  if (!car.detachQ.length) car.detachQ = [];      // stays non-null: the wreck sheds only once
}
export function updateLoose(dt) {
  for (const b of loose) {
    b.vel[1] -= 9.81 * dt;
    b.pos = add(b.pos, scale(b.vel, dt));
    const w = len(b.angVel);
    if (w > 1e-5) b.q = qNorm(qMul(qAxis(scale(b.angVel, 1 / w), w * dt), b.q));
    const g = api.heightAt(b.pos[0], b.pos[2]);
    if (b.pos[1] - b.r < g) {
      b.pos[1] = g + b.r;
      if (b.vel[1] < 0) b.vel[1] = -b.vel[1] * (b.kind === 'wheel' ? 0.42 : 0.25);
      const f = Math.exp(-(b.kind === 'wheel' ? 1.2 : 4.5) * dt);
      b.vel[0] *= f; b.vel[2] *= f;
      b.angVel = scale(b.angVel, Math.exp(-(b.kind === 'wheel' ? 1.5 : 5) * dt));
      if (Math.abs(b.vel[1]) < 0.5) b.vel[1] = 0;
    }
    if (b.smoke && Math.random() < 0.04) api.spawnSmoke(b.pos[0], b.pos[1] + 0.05, b.pos[2], 0.6, Math.random() < 0.5, 0, 0);
  }
}

export function wreckCar() {
  car.dead = true;
  state.health = 0;
  state.mode = 'dead';
  state.deadTimer = 0;
  stopEngine();
  popup('WRECKED');
  crumpleBody(car.vel);
  // how much comes off depends on how violent the final crash was (speed + spin)
  const violence = clamp(len(car.vel) / 28 + len(car.angVel) / 14 + (car.lastHit || 0) / 10, 0.2, 1);
  setTimeout(() => detachParts(violence), 450);
  // the engine bay bursts into flames (no blast in your face): a puff of fire and thick smoke
  for (let i = 0; i < 4; i++) {
    const hood = add(car.pos, qRot(car.q, [rand(-0.5, 0.5) * K, 0.4 * K, rand(0.5, 1.3) * K]));
    api.spawnSmoke(hood[0], hood[1], hood[2], 1, true, car.vel[0], car.vel[2]);
  }
}

export function killCar(b) {
  setTimeout(() => detachParts(1), 120);   // direct bomb hit: blown apart
  for (let i = 0; i < 4; i++) dentFromWorld(b.x + rand(-2, 2), api.heightAt(b.x, b.z) + rand(0.3, 2.5), b.z + rand(-2, 2), 1);
  dentFromWorld(car.pos[0] + rand(-1, 1), car.pos[1] + 3, car.pos[2] + rand(-1, 1), 0.9);   // roof
  car.dead = true;
  crumpleBody([b.x - car.pos[0], 0, b.z - car.pos[2]]);
  state.health = 0;
  state.mode = 'dead';
  state.deadTimer = 0;
  const hd = Math.hypot(car.pos[0] - b.x, car.pos[2] - b.z) || 1;
  car.vel = [((car.pos[0] - b.x) / hd) * 8, 16, ((car.pos[2] - b.z) / hd) * 8];
  car.angVel = [rand(-6, 6), rand(-4, 4), rand(-6, 6)];
  car.grounded = false;
  stopEngine();
  // The car's own fuel tank goes up a moment later
  setTimeout(() => api.detonate(car.pos[0], car.pos[2], 0.35, 'fireball', true), 350);
}
