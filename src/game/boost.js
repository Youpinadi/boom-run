// Boost effects and light trails.
import { api } from './api.js';
import { COM_Y, K } from './config.js';
import { add, cross, len, qRot, scale, slerpQ, sub } from './math.js';
import { car, state } from './state.js';
import { HEAL_T, REP_DENT, REP_MARKS, REP_UP } from './damage.js';
import { placeCar } from './flow.js';

// Boost feel: eased screen effect (radial blur, FOV kick) + glowing tail-light and exhaust light trails
export let speedFx = 0;
export const setSpeedFx = (v) => { speedFx = v; };
const TRAIL_LIFE = 0.45;
// twin exhaust tips (car-local): the turbo trails and boost flames come out of these
export const EXH_X = 0.48 * K, EXH_Y = 0.3, EXH_Z = -1.63;
const TRAIL_PTS = [[EXH_X, EXH_Y * K - COM_Y, (EXH_Z - 0.03) * K], [-EXH_X, EXH_Y * K - COM_Y, (EXH_Z - 0.03) * K]];
const trailHist = [[], []];
let trailClock = 0;
export function boostFx(dt) {
  if (car.healT > 0) {
    car.healT = Math.max(0, car.healT - dt);
    const hf = car.healFrom, el = HEAL_T - car.healT;
    if (hf && el < REP_UP) {
      // lift a little, turn upright, set down: physics is held while this plays
      const t = el / REP_UP, e = t * t * (3 - 2 * t);
      const px = hf.p0[0] + hf.v0[0] * el, pz = hf.p0[2] + hf.v0[2] * el;
      const gy = api.heightAt(px, pz) + COM_Y + 0.05;
      car.q = slerpQ(hf.q0, hf.q1, e);
      car.pos = [px, hf.p0[1] + (gy - hf.p0[1]) * e + Math.sin(Math.PI * t) * 0.9, pz];
      car.vel = hf.v0.slice(); car.angVel = [0, 0, 0];
      hf.placed = false;
    } else if (hf && !hf.placed) {
      hf.placed = true;
      const cam = car.camDir;
      placeCar(hf.p0[0] + hf.v0[0] * REP_UP, hf.p0[2] + hf.v0[2] * REP_UP, hf.yaw);
      car.vel = hf.v0.slice(); car.camDir = cam;
      car.healT = Math.min(car.healT, REP_DENT + REP_MARKS);
    }
  }
  const spd = Math.hypot(car.vel[0], car.vel[2]);
  const target = car.dead || state.mode !== 'playing' ? 0 : car.boosting ? Math.min(1, 0.55 + spd / 90) : Math.min(0.25, Math.max(0, (spd - 28) / 60));
  speedFx += (target - speedFx) * Math.min(1, dt * (target > speedFx ? 5 : 2.5));
  // continuous light-trail ribbons from the tail lights (drawn as glowing segments, not particles)
  trailClock += dt;
  const on = car.boosting && !car.dead && spd > 6;
  TRAIL_PTS.forEach((lp, i) => {
    const h = trailHist[i];
    while (h.length && trailClock - h[0].t > TRAIL_LIFE) h.shift();
    if (!on) return;
    const w = add(car.pos, qRot(car.q, lp));
    const last = h[h.length - 1];
    if (!last || Math.hypot(w[0] - last.p[0], w[1] - last.p[1], w[2] - last.p[2]) > 0.35) h.push({ p: w, t: trailClock });
    else if (last) last.head = w;
  });
}
// soft camera-facing glow segment (same additive pass as the turbo trails)
function glowSeg(draws, a, b, wdt, e) {
  const d = sub(b, a), L = len(d);
  if (L < 1e-3) return;
  const u = scale(d, 1 / L), mid = scale(add(a, b), 0.5);
  const eye = car.camEye || add(car.pos, [0, 3, 0]);
  let wv = cross(u, sub(eye, mid)); const wl = len(wv);
  if (wl < 1e-4) return;
  wv = scale(wv, 1 / wl);
  const nv = cross(u, wv);
  draws.push({ key: 'box', glow: true, m: new Float32Array([
    u[0] * L, u[1] * L, u[2] * L, 0, wv[0] * wdt, wv[1] * wdt, wv[2] * wdt, 0,
    nv[0] * 0.002, nv[1] * 0.002, nv[2] * 0.002, 0, mid[0], mid[1], mid[2], 1]), color: [0, 0, 0, 0], emit: e });
}
export function drawTrails(draws) {
  TRAIL_PTS.forEach((lp, i) => {
    const h = trailHist[i];
    if (!h.length) return;
    const pts = h.map((e) => ({ p: e.p, t: e.t }));
    if (car.boosting && !car.dead) pts.push({ p: add(car.pos, qRot(car.q, lp)), t: trailClock });
    for (let k = 1; k < pts.length; k++) {
      const a = pts[k - 1], b = pts[k];
      const d = sub(b.p, a.p), L = len(d);
      if (L < 1e-3) continue;
      const age = Math.min(1, (trailClock - (a.t + b.t) / 2) / TRAIL_LIFE), f = (1 - age) * (1 - age);
      // camera-facing soft ribbon: width axis perpendicular to both the segment and the view ray,
      // a gaussian falloff across it in the shader; additive, so it stays translucent
      const u = scale(d, 1 / L);
      const mid = scale(add(a.p, b.p), 0.5);
      const eye = car.camEye || add(car.pos, [0, 3, 0]);
      let wv = cross(u, sub(eye, mid)); const wl = len(wv);
      if (wl < 1e-4) continue;
      wv = scale(wv, 1 / wl);
      const nv = cross(u, wv);
      const wdt = 0.22 + 0.35 * age;                        // spreads out as it ages
      const tip = Math.min(1, k / 3);                       // eases in at the old end
      const e = f * tip;
      draws.push({ key: 'box', glow: true, m: new Float32Array([
        u[0] * L, u[1] * L, u[2] * L, 0,
        wv[0] * wdt, wv[1] * wdt, wv[2] * wdt, 0,
        nv[0] * 0.002, nv[1] * 0.002, nv[2] * 0.002, 0,
        mid[0], mid[1], mid[2], 1]),
        color: [0, 0, 0, 0], emit: [0.08 * e, 0.3 * e, 0.85 * e, 0] });
    }
  });
}
