// Tumbleweeds rolling across the desert.
import { api } from './api.js';
import { Q_ID, TAU, add, dot, len, norm, qAxis, qMul, qNorm, qRot, scale, sub, trs } from './math.js';
import { ROAD_HW, desertAt, roadSD } from './world.js';
import { car, state } from './state.js';

// ---- Tumbleweeds: a few dry bushes rolling with the wind across the desert
export const weeds = [];
// A tumbleweed: stems radiate evenly from the core, then curl along the shell, forking into fine twigs,
// so the twigs mesh into a round, see-through ball (unit radius). Each twig: [a, b, thickness, shade].
function buildWeed() {
  const t = [];
  const rnd = (a, b) => a + Math.random() * (b - a);
  const rndDir = () => { const a = Math.random() * TAU, z = 2 * Math.random() - 1, r = Math.sqrt(1 - z * z); return [r * Math.cos(a), z, r * Math.sin(a)]; };
  const MAXT = 330;
  const grow = (p, d, th, depth) => {
    for (let k = 0; k < 4 && t.length < MAXT; k++) {
      const r = len(p);
      // outward near the core, tangent (curling round) near the shell
      if (r > 0.55) { const nrm = scale(p, 1 / r); d = norm(sub(d, scale(nrm, dot(d, nrm) * (r > 0.85 ? 1.15 : 0.6)))); }
      d = norm(add(d, scale(rndDir(), 0.45)));
      let q = add(p, scale(d, rnd(0.1, 0.2)));
      const rq = len(q); if (rq > 1) q = scale(q, rnd(0.93, 1) / rq);
      t.push([p, q, th, 0.72 + 0.4 * Math.min(1, rq) + rnd(-0.07, 0.07)]);
      p = q; th = Math.max(0.016, th * 0.88);
      if (depth < 3 && Math.random() < 0.55) grow(p, norm(add(d, scale(rndDir(), 1.1))), th * 0.85, depth + 1);
    }
  };
  // evenly spread stems (golden-spiral directions)
  const N = 20;
  for (let k = 0; k < N; k++) {
    const z = 1 - 2 * (k + 0.5) / N, rr = Math.sqrt(1 - z * z), a = k * 2.39996;
    grow([0, 0, 0], [rr * Math.cos(a), z, rr * Math.sin(a)], 0.028, 0);
  }
  return t;
}
const WEED_SHAPES = [buildWeed(), buildWeed(), buildWeed()];
let weedTimer = 0;
export function updateWeeds(dt) {
  const wd = norm([0.6 + 0.4 * Math.sin(state.t * 0.05), 0, 0.35]);
  const cp = car.pos;
  weedTimer -= dt;
  if (weedTimer <= 0 && weeds.length < 4) {
    weedTimer = 1.5;
    const a = Math.random() * TAU, r = 30 + Math.random() * 70;
    const x = cp[0] + Math.cos(a) * r, z = cp[2] + Math.sin(a) * r;
    if (desertAt(x, z) > 0.75 && Math.abs(roadSD(x, z)) > ROAD_HW + 1) {
      const R = 0.45 + Math.random() * 0.25;
      weeds.push({ p: [x, api.heightAt(x, z) + R, z], v: [0, 0, 0], q: qAxis(norm([Math.random(), Math.random(), Math.random()]), Math.random() * TAU),
        R, speed: 2.5 + Math.random() * 3, phase: Math.random() * TAU, shape: WEED_SHAPES[weeds.length % WEED_SHAPES.length],
        tint: 0.85 + Math.random() * 0.3 });
    }
  }
  for (let i = weeds.length - 1; i >= 0; i--) {
    const w = weeds[i];
    // wind push with gusts; gravity; bounce off the ground
    const gust = 0.6 + 0.4 * Math.sin(state.t * 1.3 + w.phase) + 0.25 * Math.sin(state.t * 3.1 + w.phase * 2);
    const tgt = scale(wd, w.speed * gust);
    w.v[0] += (tgt[0] - w.v[0]) * Math.min(1, 1.5 * dt);
    w.v[2] += (tgt[2] - w.v[2]) * Math.min(1, 1.5 * dt);
    w.v[1] -= 9.81 * dt;
    w.p = add(w.p, scale(w.v, dt));
    const gy = api.heightAt(w.p[0], w.p[2]) + w.R;
    if (w.p[1] < gy) {
      w.p[1] = gy;
      if (w.v[1] < 0) w.v[1] = -w.v[1] * 0.45;
      if (Math.random() < 1.2 * dt) w.v[1] += 1.5 + Math.random() * 2.5;     // the odd hop
    }
    // the car sends them flying
    const dc = sub(w.p, cp);
    if (len(dc) < w.R + 1.4) {
      const cv = car.vel;
      w.v = add(scale(cv, 1.1), add(scale(norm(dc), 4), [0, 3 + len(cv) * 0.25, 0]));
      w.p = add(cp, scale(norm(dc), w.R + 1.45));
    }
    // roll: spin about the axis across the motion
    const hv = Math.hypot(w.v[0], w.v[2]);
    if (hv > 0.05) {
      const ax = norm([w.v[2], 0, -w.v[0]]);
      w.q = qNorm(qMul(qAxis(ax, hv / w.R * dt), w.q));
    }
    // desert only: one that rolls out of it crumbles away
    w.chk = (w.chk || 0) - dt;
    if (w.chk <= 0) { w.chk = 0.4; if (desertAt(w.p[0], w.p[2]) < 0.45) w.leaving = true; }
    if (w.leaving) { w.R -= dt * 0.35; if (w.R < 0.05) { weeds.splice(i, 1); continue; } }
    if (Math.hypot(w.p[0] - cp[0], w.p[2] - cp[2]) > 140) weeds.splice(i, 1);
  }
}
export function drawWeeds(draws) {
  const off = [0, 0, 0, 0];
  const cp = car.pos;
  for (const w of weeds) {
    const dist = Math.hypot(w.p[0] - cp[0], w.p[2] - cp[2]);
    const step = dist > 60 ? 3 : dist > 30 ? 2 : 1;                 // fewer twigs far away
    const tw = w.shape;
    for (let k = 0; k < tw.length; k += step) {
      const [a0, b0, th, shade] = tw[k];
      const a = add(w.p, qRot(w.q, scale(a0, w.R))), b = add(w.p, qRot(w.q, scale(b0, w.R)));
      const d = sub(b, a), L = len(d); if (L < 1e-4) continue;
      const u = scale(d, 1 / L), ax = [0, -u[2], u[1]], s2 = len(ax);
      const q = s2 < 1e-5 ? Q_ID : qAxis(scale(ax, 1 / s2), Math.atan2(s2, u[0]));
      const sh = shade * w.tint, T = th * w.R * (step > 1 ? 1.4 : 1);
      // sun-bleached straw: pale gold at the tips, warm brown at the core; a touch of light scattered
      // through the dry twigs so the thin stems don't go black on their shaded side
      draws.push({ key: 'cyl', m: trs(scale(add(a, b), 0.5), q, [L * 1.1, T, T]),
        color: [0.6 * sh, 0.46 * sh, 0.28 * sh, 0.95], emit: [0.03 * sh, 0.022 * sh, 0.012 * sh, 0] });
    }
  }
}
