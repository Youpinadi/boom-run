// Half loops beside the road (currently none are placed).
import { api } from './api.js';
import { COM_Y, MASS, STATIC, WHEEL_R } from './config.js';
import { cross, dot, norm, qAxis, qMul, qRot, scale, yawQ } from './math.js';
import { ROAD_HW, hashI, roadDX, roadX } from './world.js';
import { SP, slotSide } from './ramps.js';
import { SIM_AI, car, state, wheels } from './state.js';
import { popup } from './dom.js';
import { down, touch } from './input.js';

// Half loops beside the road: a wooden track that curls up past vertical to an upside-down top.
// The terrain is a heightfield (no overhangs), so the loop is a mesh with scripted physics: enter it
// straight and fast, the car follows the curve (losing speed to gravity), and at the top it is thrown
// off upside down and backwards, still rotating, to come down on its wheels. Too slow: it falls off.

const LOOP_R = 6.5, LOOP_W = 5.2, LOOP_T = 0.3;
const isLoopSlot = (k) => false;   // half loops removed
const loopCache = new Map();
export function loopAt(k) {
  if (loopCache.has(k)) return loopCache.get(k);
  let L = null;
  if (isLoopSlot(k)) {
    const zc = k * SP;
    let tx = roadDX(zc), tz = 1; const tl = Math.hypot(tx, tz); tx /= tl; tz /= tl;
    const nx = tz, nz = -tx;
    const side = slotSide(k), fwd = hashI(k, 6103) < 0.75 ? 1 : -1;
    const off = ROAD_HW + LOOP_W * 0.5 + 6;
    const dir = [tx * fwd, 0, tz * fwd];
    const ex = roadX(zc) + nx * side * off - dir[0] * LOOP_R * 0.5, ez = zc + nz * side * off - dir[2] * LOOP_R * 0.5;
    const lat = norm(cross([0, 1, 0], dir));                 // lateral axis
    const axis = norm(cross(dir, [0, 1, 0]));                // pitch axis: rotating dir about it turns it up
    L = { k, dir, lat, axis, E: [ex, 0, ez], y0: null };
  }
  loopCache.set(k, L);
  if (loopCache.size > 64) loopCache.delete(loopCache.keys().next().value);
  return L;
}
function loopBase(L) { if (L.y0 === null) L.y0 = api.heightAt(L.E[0], L.E[2]); return L.y0; }
function nearLoops(x, z) {
  const out = [], k0 = Math.round(z / SP);
  for (let k = k0 - 3; k <= k0 + 3; k++) { const L = loopAt(k); if (L) out.push(L); }
  return out;
}
// point on the track centre line at angle phi (0 = bottom, pi = top), at radius r from the loop centre
function loopPoint(L, phi, r) {
  const y = loopBase(L) + LOOP_R, c = Math.cos(phi), s = Math.sin(phi);
  return [L.E[0] + L.dir[0] * s * r, y - c * r, L.E[2] + L.dir[2] * s * r];
}
const loopTangent = (L, phi) => [L.dir[0] * Math.cos(phi), Math.sin(phi), L.dir[2] * Math.cos(phi)];

export function loopTryEnter() {
  if (car.loop || car.dead) return false;
  const up = qRot(car.q, [0, 1, 0]); if (up[1] < 0.8) return false;
  for (const L of nearLoops(car.pos[0], car.pos[2])) {
    const rx = car.pos[0] - L.E[0], rz = car.pos[2] - L.E[2];
    const along = rx * L.dir[0] + rz * L.dir[2], lat = rx * L.lat[0] + rz * L.lat[2];
    if (Math.abs(lat) > LOOP_W * 0.5 - 0.6 || along < -0.6 || along > 0.9) continue;
    const v = car.vel[0] * L.dir[0] + car.vel[2] * L.dir[2];
    const hd = car.heading[0] * L.dir[0] + car.heading[2] * L.dir[2];
    if (v < 6 || hd < 0.8) continue;
    car.loop = { L, phi: Math.max(0, along) / LOOP_R, v: Math.hypot(car.vel[0], car.vel[2]), lat };
    car.angVel = [0, 0, 0];
    return true;
  }
  return false;
}
function loopRelease(phi, w) {
  const lp = car.loop; car.loop = null;
  const L = lp.L;
  car.vel = scale(loopTangent(L, phi), lp.v);
  car.angVel = scale(L.axis, w);
  car.grounded = false;
  const right = qRot(car.q, [1, 0, 0]);
  car.air = { t: 0, pitch: Math.sign(dot(car.angVel, right)) * phi, yaw: 0, roll: 0, x0: car.pos[0], z0: car.pos[2] };
}
export function loopStep(h) {
  const lp = car.loop, L = lp.L, g = 9.81;
  const Rc = LOOP_R - (COM_Y + STATIC * 0.6);              // the centre of mass rides inside the track
  // gravity along the track, a bit of rolling drag, the boost still pushes
  const boostOn = car.boost > 0 && state.mode === 'playing' && (down('shift') || touch.boost);
  car.boosting = boostOn;
  if (boostOn) car.boost = Math.max(0, car.boost - 32 * h);
  lp.v += (-g * Math.sin(lp.phi) - 0.02 * lp.v * lp.v / 10 + (boostOn ? 9 : 0)) * h;
  lp.phi += lp.v / Rc * h;
  const N = lp.v * lp.v / Rc + g * Math.cos(lp.phi);       // how hard the track pushes on the wheels
  const P = loopPoint(L, lp.phi, Rc);
  car.pos = [P[0] + L.lat[0] * lp.lat, P[1], P[2] + L.lat[2] * lp.lat];
  car.q = qMul(qAxis(L.axis, lp.phi), yawQ(Math.atan2(L.dir[0], L.dir[2])));
  car.vel = scale(loopTangent(L, lp.phi), lp.v);
  car.angVel = scale(L.axis, lp.v / Rc);
  for (const w of wheels) { w.contact = true; w.len = STATIC; w.spinRate = lp.v / WHEEL_R; w.spin += w.spinRate * h; w.load = MASS * 9.81 / 4; }
  if (lp.phi >= Math.PI) {
    // over the top: thrown off upside down, rotating just enough to come down on the wheels
    const tFall = Math.sqrt(2 * Math.max(1, car.pos[1] - COM_Y - api.heightAt(car.pos[0], car.pos[2])) / g);
    loopRelease(Math.PI, Math.min(lp.v / Rc, Math.PI / tFall));
    if (!SIM_AI) popup('HALF LOOP!');
  } else if (lp.v <= 0.3 || (lp.phi > Math.PI / 2 && N < 0)) {
    loopRelease(lp.phi, lp.v / Rc * 0.5);                  // too slow: peels off and falls
  }
}

// Wooden track: 30 segments along the curve, hazard-striped side rails, two posts under the top
export function drawLoops(draws) {
  const wood = [0.42, 0.29, 0.17, 0.08], dark = [0.05, 0.05, 0.05, 0.2], yel = [0.75, 0.6, 0.06, 0.25], post = [0.3, 0.22, 0.15, 0.05];
  const E0 = [0, 0, 0, 0];
  const box = (c, X, Y, Z, sx, sy, sz, color) => draws.push({ key: 'box', m: new Float32Array([
    X[0] * sx, X[1] * sx, X[2] * sx, 0, Y[0] * sy, Y[1] * sy, Y[2] * sy, 0, Z[0] * sz, Z[1] * sz, Z[2] * sz, 0, c[0], c[1], c[2], 1]), color, emit: E0 });
  for (const L of nearLoops(car.pos[0], car.pos[2])) {
    if (Math.hypot(L.E[0] - car.pos[0], L.E[2] - car.pos[2]) > 260) continue;
    const N = 30, A0 = -0.25, A1 = Math.PI + 0.06;
    for (let i = 0; i < N; i++) {
      const a = A0 + (A1 - A0) * (i + 0.5) / N, da = (A1 - A0) / N;
      const T = loopTangent(L, a), up = [-L.dir[0] * Math.sin(a), Math.cos(a), -L.dir[2] * Math.sin(a)];   // track normal (toward the centre)
      let c = loopPoint(L, a, LOOP_R + LOOP_T * 0.5);
      if (a < 0) c = [L.E[0] + L.dir[0] * a * LOOP_R, loopBase(L) - LOOP_T * 0.5 - (-a) * 0.6, L.E[2] + L.dir[2] * a * LOOP_R];   // entry lip on the ground
      const segL = LOOP_R * da * 1.06;
      box(c, L.lat, up, T, LOOP_W, LOOP_T, segL, wood);
      for (const sgn of [-1, 1]) {
        const rc = [c[0] + L.lat[0] * sgn * (LOOP_W * 0.5 + 0.12) + up[0] * 0.3, c[1] + up[1] * 0.3, c[2] + L.lat[2] * sgn * (LOOP_W * 0.5 + 0.12) + up[2] * 0.3];
        box(rc, L.lat, up, T, 0.24, 0.9, segL, i % 2 ? yel : dark);
      }
    }
    const top = loopPoint(L, Math.PI, LOOP_R + LOOP_T), yb = loopBase(L);
    for (const sgn of [-1, 1]) for (const back of [0, 1]) {
      const bx = top[0] - L.dir[0] * back * LOOP_R * 0.7, bz = top[2] - L.dir[2] * back * LOOP_R * 0.7;
      const px = bx + L.lat[0] * sgn * (LOOP_W * 0.5 + 0.3), pz = bz + L.lat[2] * sgn * (LOOP_W * 0.5 + 0.3);
      const gy = api.heightAt(px, pz), ty = back ? loopPoint(L, Math.PI * 0.82, LOOP_R + LOOP_T)[1] : top[1];
      box([px, (gy + ty) / 2, pz], L.lat, [0, 1, 0], L.dir, 0.35, ty - gy, 0.35, post);
    }
  }
}
