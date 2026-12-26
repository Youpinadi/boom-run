// Rocks: where they lie, and how they move when a car, a blast or another rock hits them.
import { api } from './api.js';
import { K, MASS } from './config.js';
import { TAU, add, clamp, cross, dot, len, norm, qAxis, qConj, qMul, qNorm, qRot, rand as rnd, scale, sub, trs } from './math.js';
import { ROAD_HW, fbm, groundTint, hashI, roadSD } from './world.js';
import { SP, openRamp, rampInfo } from './ramps.js';
import { HULL, HULL_BODY, SIM_AI, car, state } from './state.js';
import { BOX_C, addDent } from './damage.js';
import { rumble } from './input.js';
import { shedAt, wreckCar } from './wreck.js';
import { metalCrunch } from './crash-sound.js';
import { stoneHit } from './rock-sound.js';
import { pets } from './animals.js';

const CELL = 7, SEE = 92, FORGET = 125, DENSITY = 2600;
const ANCHORED = 0.7;                  // share of the rocks that are set in the ground: only a close blast tears them out
const LOOSE_MAX = 170;                 // rocks that were moved, and fragments: they stay where they ended up
const BIG = [0, 1, 2, 3], MID = [4, 5, 6, 7], SMALL = [8, 9, 10, 11, 12];
const cells = new Map();               // 'cx,cz' -> { cx, cz, rocks, shore }
const gone = new Map();                // cells some rocks have left: 'cx,cz' -> Set of their ids
const loose = [];
const blasts = [];                     // rocks waiting for the front to reach them: { rock, t, go }
let near = [];                         // rocks close enough to touch a car during this frame
let lastCell = null;

// ---- Making rocks
function makeRock(id, x, z, r, shape, h1, h2, fixed = h1 * 7.31 % 1 < ANCHORED) {
  const S = api.rockShapes()[shape];
  // lying the way it was scanned (its flat side down), turned at random and tilted a little
  const q = qNorm(qMul(qAxis([0, 1, 0], h1 * TAU), qAxis(norm([h2 - 0.5, 0, 0.31]), (h2 - 0.5) * 0.5)));
  const k = { id, p: [x, 0, z], q, v: [0, 0, 0], w: [0, 0, 0], r, shape, half: S.half.map((a) => a * r), vol: S.vol,
    m: DENSITY * S.vol * r * r * r, awake: false, calm: 0, tint: groundTint(x, z), grow: 1 };
  // the bigger it is, the deeper it sits in the ground
  k.fixed = fixed;
  k.sunk = fixed ? clamp(0.27 + 0.15 * r + 0.12 * h2, 0.27, 0.45) : clamp(0.06 + 0.1 * r + 0.08 * h2, 0.06, 0.2);
  settle(k);
  return k;
}
// Half size of a rock (an ellipsoid) along a world direction
function reach(k, n) {
  const l = qRot(qConj(k.q), n);
  return Math.hypot(l[0] * k.half[0], l[1] * k.half[1], l[2] * k.half[2]);
}
function settle(k) {
  k.ground = api.heightAt(k.p[0], k.p[2]);
  k.p[1] = k.ground + reach(k, [0, 1, 0]) * (1 - 2 * k.sunk);
}
const isWet = (x, z) => api.waterAt(x, z) > api.heightAt(x, z) + 0.02;

// Clear of the asphalt, and of the whole line of a jump: run-up, ramp, flight and landing
function clearOf(x, z, r) {
  if (Math.abs(roadSD(x, z)) < ROAD_HW + 1.2 + r * 1.5) return false;
  const inLane = (R, L, W) => {
    const u = (x - R.ox) * R.dx + (z - R.oz) * R.dz, v = (x - R.ox) * R.dz - (z - R.oz) * R.dx;
    return u > -34 && u < L + 32 && Math.abs(v) < W / 2 + 3.5 + r;
  };
  const k0 = Math.round(z / SP);
  for (let k = k0 - 2; k <= k0 + 2; k++) { const R = rampInfo(k); if (R && inLane(R, R.KT || 90, Math.max(R.W || 7, 12))) return false; }
  const cx = Math.round(x / 80), cz = Math.round(z / 80);
  for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { const R = openRamp(cx + i, cz + j); if (R && inLane(R, 50, 13)) return false; }
  return Math.hypot(x, z + 12) > 9;       // not where the game starts
}
function shapeFor(r, h) { const s = r > 0.3 ? BIG : r > 0.12 ? MID : SMALL; return s[Math.floor(h * 0.9999 * s.length)]; }

function fillCell(c) {
  const H = (n) => hashI(c.cx * 3 + n * 101 + 5003, c.cz * 3 + n * 57 + 877);
  const mx = (c.cx + 0.5) * CELL, mz = (c.cz + 0.5) * CELL;
  // rocks come in fields, with a few strays in between
  const field = clamp((fbm(mx * 0.016 + 71, mz * 0.016 + 13, 3) - 0.5) * 5, 0, 1);
  if (H(1) > 0.09 + 0.5 * field) return;
  const x = (c.cx + H(2)) * CELL, z = (c.cz + H(3)) * CELL, u = H(4);
  const r = 0.06 + 0.16 * u * u + 0.3 * Math.pow(u, 40) * (0.4 + field);
  const lost = gone.get(c.key);
  const put = (id, px, pz, pr, h) => { if (!(lost && lost.has(id)) && clearOf(px, pz, pr)) c.rocks.push(makeRock(id, px, pz, pr, shapeFor(pr, h), H(id + 20), H(id + 40))); };
  put(0, x, z, r, H(5));
  // smaller ones that broke off it
  const n = Math.floor(H(6) * (1.5 + r * 5));
  for (let i = 1; i <= Math.min(n, 5); i++) {
    const a = H(6 + i) * TAU, d = r * 1.3 + 0.2 + H(12 + i) * (0.6 + r * 1.5);
    put(i, x + Math.cos(a) * d, z + Math.sin(a) * d, 0.035 + r * (0.15 + 0.25 * H(60 + i)), H(70 + i));
  }
}
// The banks of puddles and ponds: more rocks, some with their feet in the water. The water is only known
// near the car, so this comes a little after the rest of the cell
function fillShore(c) {
  const mx = (c.cx + 0.5) * CELL, mz = (c.cz + 0.5) * CELL;
  if (Math.abs(mx - car.pos[0]) > 42 || Math.abs(mz - car.pos[2]) > 42) return;
  c.shore = true;
  let wet = 0;
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) if (isWet(mx + i * CELL * 0.6, mz + j * CELL * 0.6)) wet++;
  if (!wet) return;
  const H = (n) => hashI(c.cx * 5 + n * 131 + 9001, c.cz * 5 + n * 73 + 4409), lost = gone.get(c.key);
  for (let i = 0; i < 16; i++) {
    const x = (c.cx + H(i)) * CELL, z = (c.cz + H(i + 20)) * CELL, id = 100 + i;
    const depth = api.waterAt(x, z) - api.heightAt(x, z);
    let ok = depth > 0 && depth < 0.16;
    for (let a = 0; !ok && depth <= 0 && a < 6; a++) ok = isWet(x + Math.cos(a * TAU / 6) * 1.3, z + Math.sin(a * TAU / 6) * 1.3);
    if (!ok || (lost && lost.has(id))) continue;
    const u = H(i + 40), r = 0.05 + 0.11 * u + 0.12 * Math.pow(u, 14);
    if (!clearOf(x, z, r)) continue;
    const k = makeRock(id, x, z, r, shapeFor(r, H(i + 60)), H(i + 80), H(i + 100));
    k.grow = 0;                          // these can appear in view: they grow in
    c.rocks.push(k);
  }
}

function updateCells() {
  const cx = Math.floor(car.pos[0] / CELL), cz = Math.floor(car.pos[2] / CELL), n = Math.ceil(SEE / CELL);
  const key = cx + ',' + cz;
  if (key !== lastCell) {
    lastCell = key;
    for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) {
      if ((i * i + j * j) * CELL * CELL > SEE * SEE) continue;
      const k = (cx + i) + ',' + (cz + j);
      if (!cells.has(k)) cells.set(k, { key: k, cx: cx + i, cz: cz + j, rocks: null, shore: false });
    }
    for (const c of cells.values()) if (Math.hypot(c.cx - cx, c.cz - cz) * CELL > FORGET) cells.delete(c.key);
  }
  // spread over the frames; all at once the first time
  let budget = updateCells.done ? 24 : 1e9;
  updateCells.done = true;
  for (const c of cells.values()) {
    if (!c.rocks) { c.rocks = []; fillCell(c); budget--; }
    else if (!c.shore && (state.t * 60 + c.cx * 7 + c.cz * 13 & 15) === 0) { fillShore(c); budget--; }
    if (budget <= 0) break;
  }
}
// A rock that moves no longer belongs to its cell: it stays wherever it ends up
function free(k) {
  if (k.loose) return;
  const c = [...cells.values()].find((e) => e.rocks && e.rocks.includes(k));
  if (c) {
    c.rocks.splice(c.rocks.indexOf(k), 1);
    if (!gone.has(c.key)) gone.set(c.key, new Set());
    gone.get(c.key).add(k.id);
  }
  k.loose = true;
  loose.push(k);
  if (loose.length > LOOSE_MAX) {
    let far = 0, fd = -1;
    loose.forEach((l, i) => { const d = Math.hypot(l.p[0] - car.pos[0], l.p[2] - car.pos[2]) / (0.2 + l.r); if (l !== k && d > fd) { fd = d; far = i; } });
    loose[far].dead = true;
    loose.splice(far, 1);
  }
}
function wake(k) { free(k); k.fixed = false; if (!k.awake) { k.awake = true; k.sunk = 0.06; k.age = 0; } k.calm = 0; k.mark = null; }
function* allRocks() { for (const c of cells.values()) if (c.rocks) yield* c.rocks; yield* loose; }

// ---- Motion of the loose rocks: tumbling ellipsoids
function stepRock(k, h) {
  k.age += h;                          // the longer it has been rolling, the harder the ground brakes it
  k.v[1] -= 9.81 * h;
  const wl = api.waterAt(k.p[0], k.p[2]);
  if (wl > k.p[1]) { const f = Math.exp(-3 * h); k.v = scale(k.v, f); k.w = scale(k.w, f); }
  k.p = add(k.p, scale(k.v, h));
  let wl2 = len(k.w);
  if (wl2 > 45) { k.w = scale(k.w, 45 / wl2); wl2 = 45; }
  if (wl2 > 1e-4) k.q = qNorm(qMul(qAxis(scale(k.w, 1 / wl2), wl2 * h), k.q));
  const gy = api.heightAt(k.p[0], k.p[2]);
  if (k.p[1] - k.r > gy + 0.3) return;
  const e = Math.max(0.15, k.r * 0.6);
  const n = norm([api.heightAt(k.p[0] - e, k.p[2]) - api.heightAt(k.p[0] + e, k.p[2]), 2 * e, api.heightAt(k.p[0], k.p[2] - e) - api.heightAt(k.p[0], k.p[2] + e)]);
  // lowest point of the ellipsoid against the ground
  const l = qRot(qConj(k.q), n), s = Math.hypot(l[0] * k.half[0], l[1] * k.half[1], l[2] * k.half[2]) || 1e-3;
  const c = scale(qRot(k.q, [l[0] * k.half[0] ** 2, l[1] * k.half[1] ** 2, l[2] * k.half[2] ** 2]), -(1 - k.sunk) / s);
  const pt = add(k.p, c), pen = api.heightAt(pt[0], pt[2]) - pt[1];
  if (pen <= 0) return;
  const push = Math.min(pen * n[1], 0.25);
  k.p = add(k.p, scale(n, push));
  // lifting it out of the ground gives it height for free: taken back from its speed
  { const s2 = dot(k.v, k.v); if (s2 > 1e-6) k.v = scale(k.v, Math.sqrt(Math.max(0, 1 - 2 * 9.81 * push * n[1] / s2))); }
  const v0 = len(k.v);
  const vp = add(k.v, cross(k.w, c)), vn = dot(vp, n), I = 0.4 * k.m * k.r * k.r * 0.7;
  if (vn < 0) {
    if (-vn > 2.2) {
      const now = performance.now();
      if (now - (k.hitT || 0) > 120) {
        k.hitT = now;
        stoneHit(k.p, Math.min(1, -vn / 14), k.r);
        for (let i = 0; i < (k.r > 0.3 ? 3 : 1); i++) api.spawnDust(pt[0] + rnd(-k.r, k.r), gy + 0.1, pt[2] + rnd(-k.r, k.r), k.v[0] * 0.25 + rnd(-1, 1), rnd(0.5, 1.6), k.v[2] * 0.25 + rnd(-1, 1), clamp(k.r * 2, 0.35, 1.6));
        if (wl > gy + 0.03) api.spawnSplash(pt[0], wl, pt[2], k.v[0] * 0.5, k.v[2] * 0.5, clamp(k.r * -vn, 1, 6));
      }
    }
    const rn = cross(c, n), kn = 1 / k.m + dot(rn, rn) / I;
    const j = -(1 + (vn < -1.5 ? 0.28 : 0)) * vn / kn;
    let J = scale(n, j);
    const vt = sub(vp, scale(n, vn)), vl = len(vt);
    if (vl > 1e-4) { const rt = cross(c, scale(vt, 1 / vl)), kt = 1 / k.m + dot(rt, rt) / I; J = sub(J, scale(vt, Math.min(vl / kt, 0.65 * j) / vl)); }
    k.v = add(k.v, scale(J, 1 / k.m));
    k.w = add(k.w, scale(cross(c, J), 1 / I));
  }
  // a contact never adds speed, and a rock can't spin much faster than it rolls: an uneven one tumbling on
  // would otherwise gain a little energy at every turn
  const v1 = len(k.v), w1 = len(k.w) * k.r;
  if (v1 > v0) k.v = scale(k.v, v0 / v1);
  if (w1 > v0 * 1.1 + 0.5) k.w = scale(k.w, (v0 * 1.1 + 0.5) / w1);
  // loose soil brakes the rolling
  // (the ground gives way under it: a steady drag, stronger than the slope unless that is steep)
  const sv = len(k.v), keep = sv > 1e-4 ? Math.max(0, 1 - (7 + 4 * Math.max(0, k.age - 3)) * h / sv) : 0;
  k.v = scale(k.v, keep); k.w = scale(k.w, keep * Math.exp(-2.2 * h));
  // slow, and the slope isn't steep: the soil holds it
  if (n[1] > 0.82 && len(k.v) < 0.45 && len(k.w) * k.r < 0.7) { const f = Math.exp(-14 * h); k.v = scale(k.v, f); k.w = scale(k.w, f); }
  // at rest once it has hardly moved for a moment
  k.calm += h;
  if (k.calm > 0.4) {
    if (k.mark && len(sub(k.p, k.mark)) < 0.05 + 0.04 * k.r) { k.awake = false; k.v = [0, 0, 0]; k.w = [0, 0, 0]; k.ground = gy; k.mark = null; return; }
    k.mark = k.p.slice(); k.calm = 0;
  }
}

export function updateRocks(dt) {
  if (!api.rockShapes()) return;
  updateCells();
  near = [];
  const cars = [car, ...(updateRocks.rival ? [updateRocks.rival()] : [])].filter(Boolean);
  const tick = (updateRocks.n = (updateRocks.n || 0) + 1);
  let i = 0;
  const awake = [];
  for (const k of allRocks()) {
    if (k.grow < 1) k.grow = Math.min(1, k.grow + dt * 2.5);
    if (k.awake) awake.push(k);
    // the ground under it went away (crater), or came up: it moves again
    else if ((tick + i++) % 20 === 0) { const g = api.heightAt(k.p[0], k.p[2]); if (g < k.ground - 0.12) wake(k); else if (g > k.ground + 0.04) { k.p[1] += g - k.ground; k.ground = g; } }
    for (const c of cars) if (Math.hypot(k.p[0] - c.pos[0], k.p[2] - c.pos[2]) < 3.4 + k.r + len(c.vel) * dt * 1.2 && Math.abs(k.p[1] - c.pos[1]) < 4 + k.r) { near.push(k); break; }
  }
  for (let b = blasts.length - 1; b >= 0; b--) if ((blasts[b].t -= dt) <= 0) { const e = blasts.splice(b, 1)[0]; if (!e.rock.dead) e.go(); }
  if (dt <= 0) return;
  const n = Math.ceil(dt / (1 / 120));
  for (const k of awake) {
    for (let s = 0; s < n && k.awake; s++) stepRock(k, dt / n);
    if (!isFinite(k.p[0] + k.p[1] + k.p[2])) { k.dead = true; loose.splice(loose.indexOf(k), 1); }
  }
  // small stones shoot out from under the tires
  for (const c of cars) {
    const sp = Math.hypot(c.vel[0], c.vel[2]);
    if (sp < 5 || !c.contacts) continue;
    for (const k of near) {
      if (k.r > 0.32 || k.dead || k.fixed || (k.awake && len(k.v) > 2)) continue;
      const lc = qRot(qConj(c.q), sub(k.p, c.pos));
      if (Math.abs(Math.abs(lc[0]) - 0.68 * K) > 0.2 + k.r * 0.7 || Math.abs(Math.abs(lc[2]) - 1.1 * K) > 0.35 + k.r || Math.abs(lc[1]) > 1) continue;
      const g = Math.min(1, 0.16 / k.r) * Math.min(1, sp / 18), out = qRot(c.q, [Math.sign(lc[0]), 0, 0]);
      wake(k);
      k.v = add(scale(c.vel, rnd(0.05, 0.45) * g), add(scale(out, rnd(1.5, 6) * g), [0, rnd(1.5, 4.5) * g, 0]));
      k.w = [rnd(-15, 15) * g, rnd(-6, 6) * g, rnd(-15, 15) * g];
      if (Math.random() < 0.6) stoneHit(k.p, 0.25 + 0.3 * g, k.r);
    }
  }
  // moving rocks knock into the others
  if (awake.length) {
    const all = [...allRocks()];
    for (const a of awake) for (const b of all) {
      if (a === b || (b.awake && b.id < a.id)) continue;
      const d = sub(b.p, a.p), R = (a.r + b.r) * 0.78;
      if (Math.abs(d[0]) > R || Math.abs(d[2]) > R) continue;
      const l = len(d);
      if (l > R || l < 1e-3) continue;
      const nn = scale(d, 1 / l), rel = dot(sub(a.v, b.v), nn), mt = a.m + b.m;
      a.p = sub(a.p, scale(nn, (R - l) * b.m / mt * 0.5));
      if (rel <= 0.3) continue;
      const j = 1.2 * rel * a.m * b.m / mt;
      a.v = sub(a.v, scale(nn, j / a.m));
      if (!b.fixed && j / b.m > 0.5) { wake(b); b.v = add(b.v, scale(nn, j / b.m)); b.w = add(b.w, [rnd(-2, 2), rnd(-1, 1), rnd(-2, 2)]); }
      if (rel > 2) stoneHit(a.p, Math.min(1, rel / 12), Math.min(a.r, b.r));
    }
  }
  // animals walk round them
  for (const p of pets) for (const k of allRocks()) {
    if (k.r < 0.22) continue;
    const dx = p.pos[0] - k.p[0], dz = p.pos[2] - k.p[2], R = k.r * 0.85 + 0.4 * (p.s || 1);
    if (Math.abs(dx) > R || Math.abs(dz) > R) continue;
    const l = Math.hypot(dx, dz);
    if (l < R && l > 1e-3 && Math.abs(p.pos[1] - k.p[1]) < k.r + 0.6) { p.pos[0] += dx / l * (R - l); p.pos[2] += dz / l * (R - l); }
  }
}

// ---- Cars. Low rocks: the wheels climb over them (added to the ground the tires feel)
export function rockBump(x, z) {
  let top = -1e9;
  for (const k of near) {
    const dx = x - k.p[0], dz = z - k.p[2], R = k.r * 0.85;
    if (dx * dx + dz * dz > R * R) continue;
    const up = k.p[1] + reach(k, [0, 1, 0]);
    if (up - k.ground > 0.36 * K || (k.awake && k.p[1] - k.ground > k.r * 1.5)) continue;
    top = Math.max(top, k.p[1] + (up - k.p[1]) * Math.sqrt(1 - (dx * dx + dz * dz) / (R * R)));
  }
  return top;
}
const LO = [0, 1, 2].map((i) => Math.min(...HULL.slice(0, HULL_BODY).map((p) => p[i]))), HI = [0, 1, 2].map((i) => Math.max(...HULL.slice(0, HULL_BODY).map((p) => p[i])));
// The body against the rocks: both get the same push, so a small stone flies off and a boulder stops the car
export function hitRocks(h, invI) {
  for (const k of near) {
    if (k.dead) continue;
    const lc = qRot(qConj(car.q), sub(k.p, car.pos));
    const cl = lc.map((v, i) => clamp(v, LO[i], HI[i]));
    let d = sub(lc, cl), dist = len(d), nl, pen;
    if (dist > k.r) continue;
    if (dist > 1e-4) { nl = scale(d, -1 / dist); }
    else {        // its centre is inside the body: out by the nearest side
      let best = 1e9; nl = [0, 0, 1];
      for (const i of [0, 2]) for (const s of [-1, 1]) { const g = s > 0 ? HI[i] - lc[i] : lc[i] - LO[i]; if (g < best) { best = g; nl = [0, 0, 0]; nl[i] = -s; } }
      dist = -best;
    }
    let n = qRot(car.q, nl);                         // from the rock to the car
    // an anchored rock that is barely higher than the chassis: the car is thrown up over it, not stopped dead
    const top = k.p[1] + reach(k, [0, 1, 0]) - k.ground;
    if (k.fixed && top < 0.5) n = norm(add(n, [0, 1.1 * clamp((0.5 - top) / 0.22, 0, 1), 0]));
    pen = reach(k, n) - dist;
    if (pen <= 0) continue;
    const r = qRot(car.q, cl), p = add(car.pos, r);
    // half buried and at rest: it takes a real blow to tear it out
    const held = !k.awake, m = held ? k.m * (1 + 3 * k.sunk) : k.m;
    const share = k.fixed || (held && k.m > 250) ? 1 : k.m / (k.m + MASS);
    car.pos = add(car.pos, scale(n, Math.min(pen, 0.3) * share));
    if (!held) k.p = sub(k.p, scale(n, Math.min(pen, 0.3) * (1 - share)));
    const vc = add(car.vel, cross(car.angVel, r)), rv = sub(vc, k.v), vn = dot(rv, n);
    if (vn >= 0) continue;
    const rn = cross(r, n), kc = 1 / MASS + dot(n, cross(invI(rn), r));
    let j = -1.12 * vn / (kc + 1 / m);
    const moves = !k.fixed && (!held || j / m > 0.35);
    if (!moves) j = -1.05 * vn / kc;
    let J = scale(n, j);
    const vt = sub(rv, scale(n, vn)), vl = len(vt);
    if (vl > 1e-3) J = sub(J, scale(vt, Math.min(vl / (kc + 1 / m), 0.35 * j) / vl));
    car.vel = add(car.vel, scale(J, 1 / MASS));
    car.angVel = add(car.angVel, invI(cross(r, J)));
    if (moves) {
      wake(k);
      k.v = sub(k.v, scale(J, 1 / k.m));
      const sp = len(k.v);
      k.v[1] += Math.min(3.5, sp * 0.22) * (1 - Math.min(1, k.r));       // kicked up off the bumper
      k.w = add(k.w, scale(cross([0, 1, 0], k.v), 0.6 / Math.max(k.r, 0.15)));
      if (sp > 30) k.v = scale(k.v, 30 / sp);
    }
    // what the car feels: the change of speed it just took
    const dv = j / MASS;
    if (dv > 0.6) stoneHit(k.p, Math.min(1, dv / 8), k.r);
    if (SIM_AI || (car.dentCooldown || 0) > 0) continue;
    if (dv > 0.5 && dv <= 1.6) { metalCrunch(0.12 + dv * 0.08); car.dentCooldown = 0.12; }
    if (dv <= 1.6) continue;
    const hit = dv - 1.6;
    addDent(sub(cl, BOX_C), Math.min(0.42, 0.07 + hit * 0.045), 0.5 + Math.min(0.5, hit * 0.06));
    car.dentCooldown = 0.12;
    car.lastHit = hit;
    metalCrunch(Math.min(1, 0.28 + hit * 0.08));
    rumble(Math.min(1, 0.35 + hit * 0.08), Math.min(0.6, hit * 0.07), 150 + Math.min(220, hit * 25));
    for (let i = 0; i < 4 + Math.min(10, hit * 2); i++) api.spawnStreak(p[0], p[1], p[2], n[0] * rnd(0, 4) + car.vel[0] * 0.4 + rnd(-3, 3), rnd(1, 5), n[2] * rnd(0, 4) + car.vel[2] * 0.4 + rnd(-3, 3), rnd(0.2, 0.5), 0.012, 0.8);
    for (let i = 0; i < 3; i++) api.spawnDust(p[0], k.p[1], p[2], rnd(-2, 2), rnd(0.6, 2), rnd(-2, 2), clamp(k.r * 2, 0.5, 1.5));
    if (hit > 1.5 && (car.shedCd || 0) <= 0) { shedAt(p, Math.min(1, hit / 10)); car.shedCd = 0.25; }
    if (!car.dead && state.mode === 'playing') {
      state.health -= 1 + hit * 2.4;
      if (state.health <= 0) wreckCar();
    }
  }
}

// ---- Blasts: the front throws them, and close to the centre it breaks them
export function blastRocks(x, y, z, s) {
  if (!api.rockShapes()) return;
  const R = 15 * s;
  for (const k of [...allRocks()]) {
    const dx = k.p[0] - x, dz = k.p[2] - z, d = Math.hypot(dx, dz, Math.max(0, y - k.p[1] - 2));
    if (d > R) continue;
    const f = 1 - d / R;
    // a push on its surface against its mass: the small ones go much faster
    const dv = Math.min(27, 30 * f * f * s * 0.42 / (k.r + 0.2)) * rnd(0.8, 1.15);
    if (dv < 0.7 || (k.fixed && f < 0.5)) continue;
    blasts.push({ rock: k, t: Math.max(0, d - 5) / 95, go: () => {
      const hd = Math.hypot(dx, dz) || 1, a = [dx / hd, 0, dz / hd];
      const v = [a[0] * dv + rnd(-0.12, 0.12) * dv, dv * rnd(0.45, 0.85), a[2] * dv + rnd(-0.12, 0.12) * dv];
      const spin = Math.min(16, dv * 0.7 / Math.max(k.r, 0.2));
      const w = [rnd(-1, 1) * spin, rnd(-0.4, 0.4) * spin, rnd(-1, 1) * spin];
      if (k.r > 0.2 && f > 0.52) { shatter(k, v, w); return; }
      wake(k);
      k.v = add(k.v, v); k.w = add(k.w, w); k.p[1] += 0.04;
      if (k.r > 0.15) api.spawnDust(k.p[0], k.p[1], k.p[2], v[0] * 0.3, 1.5, v[2] * 0.3, clamp(k.r * 2.5, 0.5, 2));
    } });
  }
}
function shatter(k, v, w) {
  free(k);
  k.dead = true;
  loose.splice(loose.indexOf(k), 1);
  stoneHit(k.p, 1, k.r);
  const n = 4 + Math.floor(Math.random() * 3 + k.r * 2);
  // big pieces, then chips; together they weigh less than the rock (the rest is dust)
  for (let i = 0; i < n + 3; i++) {
    const r = i < n ? k.r * rnd(0.32, 0.55) : k.r * rnd(0.1, 0.18);
    const o = norm([rnd(-1, 1), rnd(-0.2, 1), rnd(-1, 1)]);
    const e = makeRock('f' + (shatter.n = (shatter.n || 0) + 1), k.p[0], k.p[2], Math.max(0.05, r), BIG.includes(k.shape) ? BIG[Math.floor(Math.random() * 4)] : k.shape, Math.random(), Math.random());
    e.q = qNorm([rnd(-1, 1), rnd(-1, 1), rnd(-1, 1), rnd(-1, 1)]);
    e.p = add(k.p, scale(o, k.r * 0.55)); e.p[1] = Math.max(e.p[1], k.ground + e.r);
    e.tint = k.tint;
    wake(e);
    e.v = add(scale(v, rnd(0.75, 1.25)), scale(o, rnd(2, 6)));
    e.w = add(w, [rnd(-8, 8), rnd(-8, 8), rnd(-8, 8)]);
  }
  for (let i = 0; i < 9; i++) api.spawnDust(k.p[0] + rnd(-1, 1) * k.r, k.p[1] + rnd(0, 1) * k.r, k.p[2] + rnd(-1, 1) * k.r, v[0] * 0.25 + rnd(-3, 3), rnd(1, 4), v[2] * 0.25 + rnd(-3, 3), clamp(k.r * 3, 0.8, 2.6));
}
// Is this point inside a rock? (missiles)
export function rockAt(p) {
  for (const k of allRocks()) {
    if (k.r < 0.3) continue;
    const d = sub(p, k.p), l = len(d);
    if (l < k.r + 0.2 && l < reach(k, scale(d, 1 / (l || 1))) + 0.2) return k;
  }
  return null;
}
// Big rocks ahead of a car, for the rival: which way to steer round the nearest one (0 = nothing in the way)
export function rockAhead(c) {
  const f = c.heading, sp = Math.hypot(c.vel[0], c.vel[2]);
  let best = 0, bd = 6 + sp * 1.1;
  for (const k of allRocks()) {
    if (k.r < 0.3) continue;
    const dx = k.p[0] - c.pos[0], dz = k.p[2] - c.pos[2], u = dx * f[0] + dz * f[2];
    if (u < 0 || u > bd) continue;
    const v = dx * f[2] - dz * f[0];
    if (Math.abs(v) < 1.5 + k.r) { bd = u; best = v > 0 ? 1 : -1; }
  }
  return best;
}
export function resetRocks() { for (const k of loose) if (k.awake) { k.awake = false; settle(k); } blasts.length = 0; }

// ---- What to draw
export function rockList(eye) {
  if (!api.rockShapes()) return [];
  const out = [];
  for (const k of allRocks()) {
    const d = Math.hypot(k.p[0] - eye[0], k.p[1] - eye[1], k.p[2] - eye[2]);
    if (d > SEE + 20) continue;
    const g = k.grow * k.grow * (3 - 2 * k.grow), gy = k.awake ? api.heightAt(k.p[0], k.p[2]) : k.ground;
    const up = reach(k, [0, 1, 0]);
    out.push({ m: trs(k.p, k.q, [k.r * g, k.r * g, k.r * g]), r: k.r * g, shape: k.shape, tint: k.tint, d,
      rad: (reach(k, [1, 0, 0]) + reach(k, [0, 0, 1])) * 0.5 * g, h: (k.p[1] + up - gy) * g, gy });
  }
  return out;
}
export const rocksDebug = { cells, loose, all: () => [...allRocks()], near: () => near, put: (x, z, r, shape = 0, fixed = false) => { const k = makeRock('t' + Math.random(), x, z, r, shape, 0.2, 0.5, fixed); k.loose = true; loose.push(k); return k; }, clearOf };
