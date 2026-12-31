// Parts torn off by knocks and the wreck.
import { api } from './api.js';
import { CAR_SCALE, COM_Y, K, STATIC, WHEEL_R } from './config.js';
import { Q_ID, add, clamp, cross, dot, len, norm, qAxis, qMul, qNorm, qRot, rand, scale, sub, trs } from './math.js';
import { car, state, wheels } from './state.js';
import { crumpleBody, dentFromWorld } from './damage.js';
import { stopEngine } from './engine-sound.js';
import { metalCrunch } from './crash-sound.js';
import { ROOT } from './render.js';
import { groundNormal } from './physics.js';
import { throwStart } from './throws.js';

// Totalled by crashes: engine dies, fuel catches fire a moment later
// Totalled: the car comes apart. Wheels tear off and tumble away, panels and underbody parts fly,
// the stripped shell drops onto its belly and keeps burning.

export const loose = [];
export let lastUnderbody = [];   // last frame's underbody parts (world matrices), torn off on a wreck
export const setLastUnderbody = (v) => { lastUnderbody = v; };
function carWorldMatrix() {
  return M.multiply(M.multiply(trs(car.pos, car.q, [1, 1, 1]), trs([0, -COM_Y, 0], Q_ID, [1, 1, 1])), ROOT);
}
// A part that breaks off keeps going the way the car was going just before the hit (car.vPre), more or less, while
// the car is stopped by the obstacle. The harder the hit (e, in m/s), the wider the scatter. From a car that is only
// rolling over, it leaves with the speed of the spot it was attached to. push: thrown by a blast as well
function flyOff(c0, e, r, push) {
  const at = add(car.vel, cross(car.angVel, sub(c0, car.pos))), keep = rand(0.4, 0.95);
  let v = at.map((x, i) => x + ((car.vPre || car.vel)[i] - x) * keep);
  // (whatever it was heading into, it glances off)
  const n = groundNormal(c0[0], c0[2]), vn = dot(v, n);
  if (vn < 0) v = add(v, scale(n, -vn * rand(1.1, 1.35)));
  const out = norm(sub([c0[0], car.pos[1], c0[2]], car.pos)), s = Math.min(e, 18);
  v = add(v, add(scale(out, s * rand(0, 0.12)), [s * rand(-0.12, 0.12), s * rand(0.02, 0.2), s * rand(-0.12, 0.12)]));
  if (push) v = add(v, scale(push, rand(0.5, 1.1)));
  // tumbling forward along its path, plus some of its own spin
  const roll = scale(cross([0, 1, 0], v), rand(0.25, 0.8) / Math.max(r, 0.3)), w = 0.6 + s * 0.6;
  return { pos: c0, q: [0, 0, 0, 1], vel: v, angVel: add(roll, [rand(-w, w), rand(-w, w), rand(-w, w)]) };
}
function spawnLoose(part, c0, e, push) {
  loose.push(Object.assign(part, flyOff(c0, e, part.r, push), { smoke: Math.random() < 0.3 }));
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
function dropBit(i, e, push) {
  const [key, , sz, mat] = SHED_BITS[i];
  const c0 = bitWorld(i);
  spawnLoose({ kind: 'bit', key, size: sz.map((v) => v * K), mat, r: Math.max(0.05, Math.min(...sz) * K * 0.5), rot0: car.q.slice() }, c0, e, push);
}
function dropWheel(name, e, push) {
  const wh = wheels.find((w) => w.name === name), node = api.carModel.find((n) => n.name === name);
  const m0 = M.multiply(carWorldMatrix(), trs([wh.nt[0], wh.nt[1] + (STATIC - wh.len) / CAR_SCALE, wh.nt[2]], node.r, wh.ns));
  const c0 = [m0[0] * 0.2 + m0[12], m0[1] * 0.2 + m0[13], m0[2] * 0.2 + m0[14]];
  const rel = m0.slice(); rel[12] -= c0[0]; rel[13] -= c0[1]; rel[14] -= c0[2];
  car.offWheels.add(name);
  spawnLoose({ kind: 'wheel', node, rel, r: WHEEL_R }, c0, e, push);
  const b = loose[loose.length - 1];
  b.vel[1] += rand(0.1, 0.25) * Math.min(e, 14);         // the tyre springs it up
  throwStart(b, 'tire');
  shedFx(c0, 0.7);
  if (car.offWheels.size === wheels.length) car.wheelsOff = true;
}
function dropUb(idx, e, push) {
  const d = lastUnderbody[idx];
  if (!d) return;
  car.ubOff.add(idx);
  const m0 = d.m, c0 = [m0[12], m0[13], m0[14]];
  const rel = m0.slice(); rel[12] = 0; rel[13] = 0; rel[14] = 0;
  const sz = Math.max(Math.hypot(m0[0], m0[1], m0[2]), Math.hypot(m0[4], m0[5], m0[6]), Math.hypot(m0[8], m0[9], m0[10]));
  spawnLoose({ kind: 'ub', key: d.key, rel, color: d.color, r: Math.min(0.12, Math.max(0.03, sz * 0.25)) }, c0, e, push);
  loose[loose.length - 1].smoke = Math.random() < 0.08;
}
// A knock at world point `at` with strength k (0..1): tears off what's near it
export function shedAt(at, k, push) {
  const e = 2 + 9 * k;
  if (!lastUnderbody) return;
  const S = shedPool();
  const low = at[1] < car.pos[1] - 0.15;             // a hit from below rips the underbody, from above the panels
  if (S.bits.length && Math.random() < (low ? 0.15 : 0.35) + 0.55 * k) {
    const n = k > 0.7 && Math.random() < 0.5 ? 2 : 1;
    for (let j = 0; j < n && S.bits.length; j++) { const r = nearestOf(S.bits, bitWorld, at, 0.8); if (r) { dropBit(r.item, e, push); if (!j) shedFx(bitWorld(r.item), k); } }
  }
  const nUb = Math.floor((low ? 1.5 : 0.4) + k * (low ? 9 : 4) + Math.random());
  for (let j = 0; j < nUb && S.ub.length; j++) { const r = nearestOf(S.ub, ubWorld, at, 0.5); if (r && r.d < 2.2) dropUb(r.item, e, push); }
  // wheels only go on a big knock, and more readily once the car is already beaten up
  const pw = (k - 0.45) * 0.9 + (state.health < 40 ? 0.25 : 0);
  if (S.wheels.length && Math.random() < pw) { const r = nearestOf(S.wheels, wheelWorld, at, 0.3); if (r && r.d < 2.2) dropWheel(r.item, e, push); }
}
// Wreck: a share of what's still attached comes off, the more violent the more. Most of it breaks at the impact itself;
// the rest works loose over the next moments, only while the wreck is still sliding or rolling
function detachParts(violence, blast) {
  if (car.detachQ || !lastUnderbody) return;
  const S = shedPool();
  const v = clamp(violence === undefined ? 0.6 : violence, 0.2, 1);
  car.detachQ = []; car.detachT = 0;
  const e0 = blast ? 14 : 3 + 12 * v;
  const at = (t, fn) => car.detachQ.push({ t, fn });
  const shed = (list, item, share, drop) => {
    if (Math.random() > share) { list.push(item); return; }
    if (Math.random() < 0.72) { at(rand(0, 0.07), () => drop(item, e0)); return; }
    at(rand(0.2, 1.6), () => {
      const m = len(car.vel) + 0.8 * len(car.angVel);
      if (m < 3.5) list.push(item); else drop(item, Math.min(5, m * 0.35));
    });
  };
  at(0, () => { for (let i = 0; i < 3; i++) api.spawnSmoke(car.pos[0] + rand(-1, 1), car.pos[1] + rand(0, 0.6), car.pos[2] + rand(-1, 1), 1, true, car.vel[0], car.vel[2]); });
  for (const i of S.bits.splice(0)) shed(S.bits, i, 0.25 + 0.7 * v, (it, e) => { dropBit(it, e); if (Math.random() < 0.3) shedFx(bitWorld(it), 0.3); });
  for (const w of S.wheels.splice(0)) shed(S.wheels, w, 0.1 + 0.75 * v, (it, e) => { dropWheel(it, e); metalCrunch(0.35 + 0.4 * v); });
  for (const u of S.ub.splice(0)) shed(S.ub, u, 0.2 + 0.6 * v, dropUb);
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
    if (b.still) continue;
    const wheel = b.kind === 'wheel', p0 = b.pos;
    b.vel[1] -= 9.81 * dt;
    b.pos = add(b.pos, scale(b.vel, dt));
    const w = len(b.angVel);
    if (w > 1e-5) b.q = qNorm(qMul(qAxis(scale(b.angVel, 1 / w), w * dt), b.q));
    const g = api.heightAt(b.pos[0], b.pos[2]);
    if (b.pos[1] - b.r < g) {
      if (g - b.pos[1] > 0.7) b.pos = [p0[0], Math.max(p0[1], api.heightAt(p0[0], p0[2]) + b.r), p0[2]];      // ran into a wall
      else b.pos[1] = g + b.r;
      // bounce along the slope of the ground: a hard landing also costs it some of its speed
      const n = groundNormal(b.pos[0], b.pos[2]), vn = dot(b.vel, n);
      let vt = sub(b.vel, scale(n, vn));
      const st = len(vt), up = vn < -0.9 ? -vn * (wheel ? 0.45 : 0.28) : 0;
      if (vn < 0) {
        if (st > 1e-3) vt = scale(vt, Math.max(0, 1 + vn * (wheel ? 0.08 : 0.4) / st));
        b.vel = add(vt, scale(n, up));
        const roll = scale(cross(n, vt), 1 / Math.max(b.r, wheel ? 0.1 : 0.16)), k = up ? 0.5 : 1 - Math.exp(-6 * dt);
        b.angVel = b.angVel.map((x, i) => x + (roll[i] - x) * k);
      }
      const f = Math.exp(-(wheel ? 0.7 : 3.2) * dt);
      b.vel[0] *= f; b.vel[2] *= f;
      if (!up && st < 0.35 && n[1] > 0.8) { b.still = true; b.vel = [0, 0, 0]; }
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
  crumpleBody(car.vel);
  // how much comes off depends on how violent the final crash was (speed + spin)
  const violence = clamp(len(car.vel) / 28 + len(car.angVel) / 14 + (car.lastHit || 0) / 10, 0.2, 1);
  detachParts(violence);
  // the engine bay bursts into flames (no blast in your face): a puff of fire and thick smoke
  for (let i = 0; i < 4; i++) {
    const hood = add(car.pos, qRot(car.q, [rand(-0.5, 0.5) * K, 0.4 * K, rand(0.5, 1.3) * K]));
    api.spawnSmoke(hood[0], hood[1], hood[2], 1, true, car.vel[0], car.vel[2]);
  }
}

export function killCar(b) {
  setTimeout(() => detachParts(1, true), 60);   // direct bomb hit: blown apart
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
