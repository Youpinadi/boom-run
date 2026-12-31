// Animals: wandering, drinking, fleeing, tumbling.
import { api } from './api.js';
import { Q_ID, TAU, add, clamp, len, qAxis, qMul, qNorm, qRot, rand, scale, sstep, sub, trs, yawQ } from './math.js';
import { ROAD_HW, desertAt, fbm, roadSD } from './world.js';
import { car, state } from './state.js';
import { aiCar } from './rival.js';
import { throwEnd, throwStart } from './throws.js';

// Animals (Kenney Cube Pets, CC0): they wander, flee speeding cars, get bowled over by the cars
// and thrown by blasts, then shake it off and get back up. They also stir the smoke they're in.
const PET_SCALE = { cow: 0.95, pig: 0.72, chick: 0.5, bunny: 0.55, deer: 0.85, dog: 0.62, fox: 0.62, hog: 0.75 };
export const PET_MAX = 8, PET_CY = 0.62;   // how many (the nearest) cast soft shadows and stir the smoke; model-space height of the body center
const PET_COUNT = 22, PET_FAR = 300;   // animals alive at once, spread as far as this
export const pets = [];
let petTimer = 0;
// Habitat: grass patches (CPU mirror of the terrain shader's grass mask) and puddles
function grassAt(x, z) {
  if (Math.abs(roadSD(x, z)) < ROAD_HW + 3) return 0;
  if (sstep(0.48, 0.72, fbm(x * 0.018 + 40, z * 0.018 + 2, 4)) > 0.4) return 0;   // sand
  if (desertAt(x, z) > 0.5) return 0;
  return sstep(0.47, 0.55, fbm(x * 0.21 + 90, z * 0.21 + 15, 4));
}
const wetAt = (x, z) => api.waterAt(x, z) > api.heightAt(x, z) + 0.02;
function nearWater(x, z, r = 3) {
  for (let k = 0; k < 8; k++) { const a = k * TAU / 8; if (wetAt(x + Math.cos(a) * r, z + Math.sin(a) * r)) return a; }
  return null;
}
const habitat = (x, z) => (wetAt(x, z) ? -1 : nearWater(x, z) !== null ? 1.2 : grassAt(x, z) > 0.5 ? 1 : 0);
// A spot on a shore: next to an animal already drinking (so they gather), else at any puddle around
function shoreSpot() {
  const P = car.pos, far = (x, z) => Math.hypot(x - P[0], z - P[2]);
  let w = null;
  const mates = pets.filter((p) => p.water && far(p.water[0], p.water[1]) > 28 && pets.filter((q) => q.water === p.water).length < 4);
  if (mates.length && Math.random() < 0.65) w = mates[Math.floor(Math.random() * mates.length)].water;
  for (let i = 0; i < 80 && !w; i++) {
    const a = rand(0, TAU), d = rand(state.t < 6 ? 30 : 58, 76), x = P[0] + Math.cos(a) * d, z = P[2] + Math.sin(a) * d;
    if (Math.abs(roadSD(x, z)) > ROAD_HW + 4 && wetAt(x, z)) w = [x, z];
  }
  if (!w) return null;
  const a = rand(0, TAU), sx = Math.cos(a), sz = Math.sin(a);
  for (let r = 0; r < 24; r += 0.4) {
    if (wetAt(w[0] + sx * r, w[1] + sz * r)) continue;
    const x = w[0] + sx * (r + 0.7), z = w[1] + sz * (r + 0.7);
    if (wetAt(x, z) || Math.abs(roadSD(x, z)) < ROAD_HW + 2 || pets.some((p) => Math.hypot(p.pos[0] - x, p.pos[2] - z) < 1.3)) return null;
    return { x, z, water: w, yaw: Math.atan2(-sx, -sz) + rand(-0.4, 0.4) };
  }
  return null;
}
function petSpawn() {
  const P = car.pos, models = api.petModels;
  const early = pets.length < 9 && state.t < 6;                                    // the first ones may start close by
  const shore = Math.random() < (early ? 0.75 : 0.35) ? shoreSpot() || shoreSpot() : null;
  const ahead = Math.atan2(car.heading[0], car.heading[2]);
  for (let tries = 0; tries < 40; tries++) {
    // far off, mostly where the car is heading: they are there, small in the distance, long before it reaches them
    const a = early || Math.random() < 0.25 ? rand(0, TAU) : ahead + rand(-1, 1), d = early ? rand(28, 90) : rand(130, 260);
    const x = shore ? shore.x : P[0] + Math.cos(a) * d, z = shore ? shore.z : P[2] + Math.sin(a) * d;
    if (!shore && (Math.abs(roadSD(x, z)) < ROAD_HW + 2 || habitat(x, z) <= 0)) continue;
    const type = Math.floor(Math.random() * models.length), m = models[type];
    const s = (PET_SCALE[m.name] || 0.7) * rand(0.9, 1.1), yaw = shore ? shore.yaw : rand(0, TAU);
    const nodes = m.nodes.map((n) => ({ ...n,
      leg: n.name.startsWith('leg-') ? ((n.name.includes('front') === n.name.includes('right')) ? 0 : Math.PI) : null,
      wing: n.name === 'wing-left' ? 1 : n.name === 'wing-right' ? -1 : 0, body: n.name === 'body' }));
    pets.push({ type, m, nodes, s, pos: [x, api.heightAt(x, z) + PET_CY * s, z], vel: [0, 0, 0], yaw, q: yawQ(yaw), angVel: [0, 0, 0],
      mode: 'idle', t: rand(0.5, 2.5), want: yaw, speed: 0, ph: rand(0, TAU), restT: 0, flee: 0, getup: null, air: 0,
      home: [x, z], water: shore ? shore.water : null, graze: 0, checkT: 0, show: 0 });
    return;
  }
}
// Pick a heading that keeps the animal on its patch: back home if it strayed, else the best of a few tries
function petPickWay(p) {
  const dh = Math.hypot(p.home[0] - p.pos[0], p.home[1] - p.pos[2]);
  if (dh > 40 && habitat(p.pos[0], p.pos[2]) > 0) { p.home = [p.pos[0], p.pos[2]]; }
  else if (dh > 9) return Math.atan2(p.home[0] - p.pos[0], p.home[1] - p.pos[2]) + rand(-0.4, 0.4);
  let best = p.yaw + rand(-1.8, 1.8), bs = -9;
  for (let k = 0; k < 6; k++) {
    const a = p.yaw + rand(-2.4, 2.4), x = p.pos[0] + Math.sin(a) * 4, z = p.pos[2] + Math.cos(a) * 4;
    const sc = habitat(x, z) + Math.random() * 0.3;
    if (sc > bs) { bs = sc; best = a; }
  }
  return best;
}

// Cartoon sounds (CC0 recordings): bonk + squeak when hit, slide-whistle fall when blasted,
// boing on the bounces, dizzy whistle or a cork pop when they get back up
const PET_SFX = { pet_boing1: [10, 0, 0], pet_boing2: [0.5, 0, 0], pet_bonk: [0.95, 0, 0], pet_dizzy: [1.4, 0, 0],
  pet_fall: [1.1, 0, 0], pet_pop: [1, 0.08, 0], pet_squeak: [0.6, 0, 0] };
const SQUEAKS = [[0.1, 1.05], [1.6, 1.05], [3.3, 1.2]];
let petSfxT = {};
function petSfx(name, p, gain = 1, opts = {}) {
  const ctx = api.audio();
  if (!ctx || !api.soundOn() || ctx.state !== 'running') return;
  const buf = api.rec(name), cfg = PET_SFX[name];
  if (!buf || !cfg) return;
  const d = Math.hypot(p.pos[0] - car.pos[0], p.pos[2] - car.pos[2]);
  if (d > 90) return;
  const now = ctx.currentTime;
  if (now - (petSfxT[name] || 0) < (opts.gap ?? 0.12)) return;   // don't stack copies of the same sound
  petSfxT[name] = now;
  const src = ctx.createBufferSource(); src.buffer = buf;
  src.playbackRate.value = (opts.rate ?? 1) * (1.3 - 0.45 * p.s) * rand(0.94, 1.06);   // small animals squeak higher
  const g = ctx.createGain(); g.gain.value = cfg[0] * gain * 0.55 * Math.min(1, 9 / (6 + d));
  const pn = ctx.createStereoPanner();
  const h = car.heading, hl = Math.hypot(h[0], h[2]) || 1;
  pn.pan.value = clamp(((p.pos[0] - car.pos[0]) * h[2] - (p.pos[2] - car.pos[2]) * h[0]) / hl / Math.max(6, d), -0.8, 0.8);
  src.connect(g).connect(pn).connect((ctx.gameOut || ctx.destination));
  const off = opts.offset ?? cfg[1], dur = opts.dur;
  if (dur) src.start(now + (opts.delay || 0), off, dur); else src.start(now + (opts.delay || 0), off);
}
const squeak = (p, gain = 1, delay = 0) => { const [o, d] = SQUEAKS[Math.floor(Math.random() * SQUEAKS.length)]; petSfx('pet_squeak', p, gain, { offset: o, dur: d, delay, gap: 0.2 }); };
function petKnock(p, v, spin) {
  p.mode = 'tumble'; p.getup = null; p.restT = 0; p.bounces = 0; p.tumbleT = 0;
  p.vel = v;
  p.angVel = [rand(-1, 1) * spin, rand(-0.5, 0.5) * spin, rand(-1, 1) * spin];
  api.spawnDust(p.pos[0], p.pos[1] - 0.3, p.pos[2], v[0] * 0.2, 1, v[2] * 0.2, 1.2);
}
export function petBlast(x, z, power) {
  const R = 12 + 4 * Math.min(3, power || 1);
  let voiced = 0;
  for (const p of pets) {
    const dx = p.pos[0] - x, dz = p.pos[2] - z, d = Math.hypot(dx, dz);
    if (d > R || d < 1e-3) continue;
    const k = 1 - d / R;
    p.pos[1] += 0.1;
    petKnock(p, add(p.vel, [dx / d * 13 * k, 6 + 11 * k, dz / d * 13 * k]), 6 + 12 * k);
    p.flee = 4;
    if (voiced === 0) petSfx('pet_fall', p, 1, { delay: 0.12, gap: 0.8 });
    else if (voiced < 3) squeak(p, 0.8, 0.05 + voiced * 0.13);
    voiced++;
  }
}
// Blast waves: when the ring reaches an animal it is bowled over, or, further out, shoved and scared off.
// (right next to the explosion, petBlast has already sent it flying)
function petShocks() {
  for (const s of api.shocks()) {
    if (!s.R || s.R > 90) continue;
    if (!s.pets) s.pets = new Set();
    let voiced = 0;
    for (const p of pets) {
      if (s.pets.has(p)) continue;
      const dx = p.pos[0] - s.x, dz = p.pos[2] - s.z, d = Math.hypot(dx, dz);
      if (d > s.R || d < 1e-3) continue;
      s.pets.add(p);
      if (p.mode === 'tumble' || p.frozen) continue;
      const ux = dx / d, uz = dz / d, k = s.size * (0.6 + 0.8 * s.k) * 28 / (28 + d) / Math.max(0.8, p.s || 1);
      if (k > 0.75) {                                     // off its feet, rolling away from the blast
        p.pos[1] += 0.1;
        petKnock(p, add(p.vel, [ux * 6.5 * k, 2 + 2.6 * k, uz * 6.5 * k]), 4 + 4 * k);
        p.flee = 4;
      } else if (k > 0.3) {                               // staggers, then runs
        p.pos[0] += ux * 0.35 * k; p.pos[2] += uz * 0.35 * k;
        p.flee = Math.max(p.flee || 0, 2 + 3 * k); p.want = Math.atan2(ux, uz);
      } else continue;
      if (voiced < 2) squeak(p, 0.7, 0.05 + voiced * 0.12);
      voiced++;
    }
  }
}
function petHit(p, C) {
  if (!C || !C.heading) return;
  const h = C.heading, hl = Math.hypot(h[0], h[2]) || 1, fx = h[0] / hl, fz = h[2] / hl;
  const dx = p.pos[0] - C.pos[0], dz = p.pos[2] - C.pos[2], dy = p.pos[1] - C.pos[1];
  const along = dx * fx + dz * fz, side = dx * fz - dz * fx, r = 0.45 * p.s + 0.1;
  if (Math.abs(along) > 2.1 + r || Math.abs(side) > 1.05 + r || dy < -1.4 || dy > 1.6) return;
  const rel = sub(C.vel, p.vel), sp = len(rel);
  const sd = Math.sign(side) || 1;
  if (sp > 3) {
    // bowled over: thrown ahead and a little to the side, spinning
    petKnock(p, add(scale(C.vel, 1.1), [fz * sd * sp * 0.25, 3 + sp * 0.28, -fx * sd * sp * 0.25]), 8 + sp * 0.5);
    p.pos[1] += 0.2; p.flee = 4;
    if (C === car && state.mode === 'playing') throwStart(p, p.m.name);
    petSfx('pet_bonk', p, Math.min(1.2, 0.6 + sp * 0.03));
    squeak(p, 1, 0.06);
    if (C === car) C.vel = scale(C.vel, 0.985);
  } else {
    // nudged: slide out of the way
    const push = (1.05 + r - Math.abs(side)) * 0.5;
    p.pos[0] += fz * sd * push; p.pos[2] -= fx * sd * push;
    p.flee = Math.max(p.flee, 1.5); p.want = Math.atan2(fz * sd, -fx * sd);
  }
}
function petWalk(p, dt) {
  p.t -= dt; p.flee = Math.max(0, p.flee - dt);
  for (const C of [car, aiCar]) {
    const dx = p.pos[0] - C.pos[0], dz = p.pos[2] - C.pos[2], d = Math.hypot(dx, dz), sp = Math.hypot(C.vel[0], C.vel[2]);
    if (d < 16 && sp > 5) { p.flee = Math.max(p.flee, 2.5); p.want = Math.atan2(dx, dz); }
  }
  if (p.flee > 0) p.mode = 'run';
  else if (p.mode === 'run' || p.t <= 0) {
    if (Math.random() < 0.5) { p.mode = 'walk'; p.want = petPickWay(p); p.t = rand(2, 5); }
    else { p.mode = 'idle'; p.t = rand(2, 5); }
  }
  // walking: don't wade into puddles or wander off the patch (check a step ahead now and then)
  p.checkT -= dt;
  if (p.mode === 'walk' && p.checkT <= 0) {
    p.checkT = 0.5;
    const ax = p.pos[0] + Math.sin(p.yaw) * 1.2, az = p.pos[2] + Math.cos(p.yaw) * 1.2;
    if (wetAt(ax, az)) { p.mode = 'idle'; p.t = rand(3, 6); }                 // reached the water: drink
    else if (habitat(ax, az) <= 0 && habitat(p.pos[0], p.pos[2]) > 0) p.want = petPickWay(p);
  }
  // grazing / drinking: head down while standing on grass or at the water's edge
  const feed = p.mode === 'idle' && (grassAt(p.pos[0], p.pos[2]) > 0.5 || nearWater(p.pos[0], p.pos[2], 1.6) !== null);
  p.graze += ((feed ? 1 : 0) - p.graze) * Math.min(1, dt * 3);
  const vmax = (p.mode === 'run' ? 5.5 : p.mode === 'walk' ? 1.3 : 0) * (0.55 + 0.5 * p.s);
  p.speed += (vmax - p.speed) * Math.min(1, dt * 4);
  const e = Math.atan2(Math.sin(p.want - p.yaw), Math.cos(p.want - p.yaw));
  p.yaw += e * Math.min(1, dt * (p.mode === 'run' ? 6 : 2));
  const fx = Math.sin(p.yaw), fz = Math.cos(p.yaw);
  p.pos[0] += fx * p.speed * dt; p.pos[2] += fz * p.speed * dt;
  // small hop in the stride for the little ones, and sticking to the ground
  const hop = (p.s < 0.6 && p.speed > 0.3) ? Math.abs(Math.sin(p.ph)) * 0.12 * p.s * 2 : 0;
  p.pos[1] = api.heightAt(p.pos[0], p.pos[2]) + PET_CY * p.s + hop;
  p.vel = [fx * p.speed, 0, fz * p.speed];
  p.ph += dt * (2 + p.speed * 5 / Math.max(0.4, p.s));
  // keep facing along a slope a little (tilt to the ground normal)
  const g = (x, z) => api.heightAt(x, z), e2 = 0.6;
  const nx = g(p.pos[0] - e2, p.pos[2]) - g(p.pos[0] + e2, p.pos[2]), nz = g(p.pos[0], p.pos[2] - e2) - g(p.pos[0], p.pos[2] + e2);
  const tilt = qMul(qAxis([1, 0, 0], clamp(-nz / (2 * e2), -0.4, 0.4)), qAxis([0, 0, 1], clamp(nx / (2 * e2), -0.4, 0.4)));
  p.q = qNorm(qMul(tilt, yawQ(p.yaw)));
}
function petTumble(p, dt) {
  p.vel[1] -= 16 * dt;
  p.tumbleT = (p.tumbleT || 0) + dt;
  p.pos = add(p.pos, scale(p.vel, dt));
  const w = len(p.angVel);
  if (w > 1e-4) p.q = qNorm(qMul(qAxis(scale(p.angVel, 1 / w), w * dt), p.q));
  p.ph += dt * 14;
  const gnd = api.heightAt(p.pos[0], p.pos[2]) + 0.42 * p.s;
  if (p.pos[1] < gnd) {
    p.pos[1] = gnd;
    if (p.vel[1] < -2.5) {
      api.spawnDust(p.pos[0], gnd - 0.3, p.pos[2], p.vel[0] * 0.15, 0.6, p.vel[2] * 0.15, 0.9);
      if (p.bounces++ < 2) petSfx(Math.random() < 0.5 ? 'pet_boing1' : 'pet_boing2', p, Math.min(1.3, -p.vel[1] / 8) * (p.bounces === 1 ? 1 : 0.6), { gap: 0.18 });
    }
    p.vel[1] = p.vel[1] < -1.5 ? -p.vel[1] * 0.35 : 0;
    const f = Math.exp(-3.5 * dt);
    p.vel[0] *= f; p.vel[2] *= f;
    p.angVel = scale(p.angVel, Math.exp(-4 * dt));
    if (Math.hypot(p.vel[0], p.vel[2]) < 0.9 && w < 1.8 && Math.abs(p.vel[1]) < 0.5) p.restT += dt; else p.restT = 0;
    if (p.restT > 0.45 || (p.tumbleT > 3.5 && Math.abs(p.vel[1]) < 0.5)) {   // settled (or sliding on a slope for too long)
      // stand back up, facing wherever the nose ended up
      const f3 = qRot(p.q, [0, 0, 1]);
      const yaw = Math.hypot(f3[0], f3[2]) > 0.2 ? Math.atan2(f3[0], f3[2]) : rand(0, TAU);
      p.getup = { from: p.q.slice(), to: yawQ(yaw), yaw, t: 0, y0: p.pos[1] };
      if (Math.random() < 0.55) petSfx('pet_dizzy', p, 0.8, { gap: 0.5 }); else petSfx('pet_pop', p, 0.9, { delay: 0.35, gap: 0.3 });
      p.mode = 'getup';
    }
  }
}
function petGetup(p, dt) {
  const G = p.getup; G.t += dt / 0.55;
  const k = Math.min(1, G.t), e = k * k * (3 - 2 * k);
  const to = (G.from[0] * G.to[0] + G.from[1] * G.to[1] + G.from[2] * G.to[2] + G.from[3] * G.to[3]) < 0 ? G.to.map((x) => -x) : G.to;
  p.q = qNorm(G.from.map((x, i) => x + (to[i] - x) * e));
  const yGround = api.heightAt(p.pos[0], p.pos[2]) + PET_CY * p.s;
  p.pos[1] = G.y0 + (yGround - G.y0) * e + Math.sin(k * Math.PI) * 0.25 * p.s;
  p.vel = [0, 0, 0];
  if (k >= 1) { p.yaw = G.yaw; p.getup = null; p.mode = 'run'; p.speed = 0; p.flee = Math.max(p.flee, 1.5); }
}
export function updatePets(dt) {
  if (dt <= 0) return;
  petShocks();
  petTimer -= dt;
  if (petTimer <= 0 && pets.length < PET_COUNT) { petSpawn(); petTimer = rand(0.15, 0.5); }
  for (let i = pets.length - 1; i >= 0; i--) {
    const p = pets[i];
    const dx = p.pos[0] - car.pos[0], dz = p.pos[2] - car.pos[2], d = Math.hypot(dx, dz);
    p.show = Math.min(1, (p.show ?? 1) + dt * 2.5);
    if (d > PET_FAR || (d > 100 && dx * car.heading[0] + dz * car.heading[2] < -0.3 * d)) {     // too far, or left behind
      if (p.thrown) throwEnd(p); pets.splice(i, 1); continue; }
    if (p.frozen) continue;   // debug: hold a pose
    if (p.mode === 'tumble') petTumble(p, dt);
    else if (p.mode === 'getup') petGetup(p, dt);
    else petWalk(p, dt);
    if (p.mode !== 'tumble') { petHit(p, car); petHit(p, aiCar); }
  }
}
export function drawPets(draws) {
  const color = [0.68, 0.68, 0.68, 0.12], emit = [0, 0, 0, 0];   // Kenney colors are near-white: tone down so sunlit faces stay out of the bloom
  for (const p of pets) {
    const W = M.multiply(trs(p.pos, p.q, [1, 1, 1].map(() => p.s * (p.show ?? 1))), trs([0, -PET_CY, 0], Q_ID, [1, 1, 1]));
    const amp = p.mode === 'run' ? 0.85 : p.mode === 'walk' ? 0.45 : p.mode === 'tumble' ? 0.9 : 0;
    const world = [];
    p.nodes.forEach((n, i) => {
      let r = n.r, t = n.t;
      if (n.leg !== null && amp) r = qMul(r, qAxis([1, 0, 0], Math.sin(p.ph + n.leg) * amp));
      if (n.wing) r = qMul(r, qAxis([0, 0, 1], n.wing * (p.mode === 'idle' ? 0 : (0.25 + 0.55 * Math.abs(Math.sin(p.ph * 1.7))) * (p.mode === 'walk' ? 0.4 : 1))));
      if (n.body && p.speed > 0.2 && p.mode !== 'tumble') t = [t[0], t[1] + Math.abs(Math.sin(p.ph)) * 0.05, t[2]];
      if (n.body && p.mode === 'idle') t = [t[0], t[1] + Math.sin(state.t * 2 + p.ph) * 0.012, t[2]];
      if (n.body && p.graze > 0.01 && p.mode !== 'tumble') r = qMul(r, qAxis([1, 0, 0], p.graze * (0.32 + 0.06 * Math.sin(state.t * 7 + p.ph))));   // head down: graze / drink
      const L = trs(t, r, n.s);
      world[i] = n.parent >= 0 ? M.multiply(world[n.parent], L) : M.multiply(W, L);
      if (n.mesh >= 0) draws.push({ key: `pet:${p.type}:${n.mesh}`, m: world[i], color, emit });
    });
  }
}
export function nearPets() {
  const d = (p) => (p.pos[0] - car.pos[0]) ** 2 + (p.pos[2] - car.pos[2]) ** 2;
  return pets.slice().sort((a, b) => d(a) - d(b)).slice(0, PET_MAX);
}
export function petUniforms(u) {
  nearPets().forEach((p, i) => {
    const h = Math.max(0, p.pos[1] - PET_CY * p.s - api.heightAt(p.pos[0], p.pos[2]));
    u.set([p.pos[0], p.pos[2], 0.55 * p.s + 0.2, 0.8 * Math.exp(-h * 0.6)], 204 + i * 4);
  });
}
