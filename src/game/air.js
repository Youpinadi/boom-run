// Flight: tricks given by ramps and craters, air trim, trick scoring.
import { api } from './api.js';
import { COM_Y } from './config.js';
import { TAU, add, clamp, cross, dot, norm, qRot, scale, sub } from './math.js';
import { SP, openRamp, rampInfo } from './ramps.js';
import { SIM_AI, car, state } from './state.js';
import { popup } from './dom.js';
import { dents, setDentsDirty } from './damage.js';
import { down, rumble, touch } from './input.js';
import { groundNormal } from './physics.js';
import { blowOff, engine } from './engine-sound.js';
import { setSpeedFx } from './boost.js';
import { jumpMeter } from './hud.js';

// Full turns made since takeoff (to name the tricks), each kind counted a little before it is quite complete.
// The multiplier follows the rotation continuously and never goes below 1: it climbs from x1 to x2 over
// the first turn, then it is twice the turns (x3 at one and a half, x4 at two...). 0 = no rotation.
// Rotation under ~40 deg is just the car pitching over a jump, not a trick. On landing, a turn that is
// almost exactly complete counts as complete.
const JUMP_PTS = 10;   // points per metre
export function countTurns(a, landed) {
  // while rolling too, a flat spin can only be told from the vertical, not from the car's own axes
  const yaw = a.trick?.spins ? a.psi : a.yaw, pitch = a.trick?.spins ? 0 : a.pitch;
  const flips = Math.floor(Math.abs(pitch) / TAU + 0.18);
  const spins = Math.floor(Math.abs(yaw) / TAU + 0.15);
  const half = spins === 0 && Math.abs(yaw) > Math.PI * 0.85 ? 1 : 0;
  const rolls = Math.floor(Math.abs(a.roll) / TAU + 0.18);
  let turns = 0;
  for (const r of [pitch, yaw, a.roll]) {
    const t = Math.abs(r) / TAU, near = Math.round(t);
    if (t > 0.11) turns += landed && near > 0 && Math.abs(t - near) < 0.12 ? near : t;
  }
  const mult = turns ? Math.round((turns < 1 ? 1 + turns : 2 * turns) * 10) / 10 : 0;
  return { flips, spins, half, rolls, mult };
}

// Tricks: what you take off from throws the car into one. Banked ramps and the side of a crater's rim give
// rolls, hips give flat spins, steep lips give flips. Which one, and how many turns, also depends on the time
// in the air, never twice the same in a row when there is a choice. Each is timed to be just complete at
// touchdown. The suspension eats most of the twist of a ramp, so the spin is given here, over the first
// instants of the flight.
const TRICKS = {   // min. time in the air (s), turns about each axis
  roll: [{ T: 0.8, roll: 1 }, { T: 1.45, roll: 1, yaw: 1 }, { T: 1.9, roll: 2 }, { T: 2.6, roll: 2, yaw: 1 }, { T: 2.9, roll: 3 }],
  spin: [{ T: 0.95, yaw: 1 }, { T: 1.45, roll: 1, yaw: 1 }, { T: 1.9, yaw: 2 }],
  flip: [{ T: 1.1, flip: -1 }, { T: 1.3, flip: 1 }, { T: 2.3, flip: -2 }],
};
let lastTrick = null;
// { kick, dir } of the ramp or crater being left, or null
function takeoffKick() {
  const x = car.pos[0], z = car.pos[2], v = Math.hypot(car.vel[0], car.vel[2]);
  const j = state.jump;
  if (j && j.kind.kick) {
    const rx = x - j.x, rz = z - j.z, u = rx * j.d[0] + rz * j.d[2], w = rx * j.d[2] - rz * j.d[0];
    if (u > -j.r - 6 && u < j.r && Math.abs(w) < j.r) {
      if (j.kind.kick !== 'roll') return { kick: j.kind.kick, dir: 1 };
      if (Math.abs(w) > 0.8) return { kick: 'roll', dir: -Math.sign(w) };   // the rim falls away on that side
    }
  }
  const at = (r) => {
    if (!r || !r.kick || (car.vel[0] * r.dx + car.vel[2] * r.dz) < v * 0.8) return false;
    const px = x - r.ox, pz = z - r.oz, u = px * r.dx + pz * r.dz, w = px * r.dz - pz * r.dx;
    const bend = r.type === 'corkscrew' ? 4.5 : 1;      // that face sweeps sideways
    return u > r.LT - 6 && u < r.LT + 14 && Math.abs(w) < r.W / 2 + bend;
  };
  const k = Math.round(z / SP), cx = Math.round(x / 80), cz = Math.round(z / 80);
  for (let i = -1; i <= 1; i++) { const r = rampInfo(k + i); if (at(r)) return r; }
  for (let q = -1; q <= 1; q++) for (let i = -1; i <= 1; i++) { const r = openRamp(cx + i, cz + q); if (at(r)) return r; }
  return null;
}
// seconds until the wheels reach the ground along the flight path (hills and landing slopes included)
export function flightLeft(max) {
  for (let t = 0.04; t <= max; t += 0.04) {
    if (car.pos[1] + car.vel[1] * t - 4.905 * t * t - COM_Y < api.heightAt(car.pos[0] + car.vel[0] * t, car.pos[2] + car.vel[2] * t)) return t;
  }
  return max;
}
export function rampSpin(h, contacts, up, fwd) {
  const a = car.air;
  if (!a || SIM_AI || contacts || car.dead || a.landing !== undefined || a.t < 0.06 || state.mode !== 'playing') return;
  if (a.trick === undefined) {
    a.trick = null;
    const from = takeoffKick();
    if (from) car.vel[1] = Math.min(car.vel[1], from.kick === 'roll' ? 11 : 13);     // a banked lip can kick a fast car absurdly high
    const T = from ? flightLeft(5) : 0;
    const can = from ? TRICKS[from.kick].filter((t) => T > t.T) : [];
    if (can.length) {
      const fresh = can.filter((t) => t !== lastTrick), pool = fresh.length ? fresh : can;
      const t = lastTrick = pool[Math.floor(Math.random() * pool.length)], dir = from.dir || 1;
      // nose angle now, and the slope it has to match where it lands
      const lx = car.pos[0] + car.vel[0] * T, lz = car.pos[2] + car.vel[2] * T, vh = Math.hypot(car.vel[0], car.vel[2]) || 1;
      const ex = car.vel[0] / vh * 2, ez = car.vel[2] / vh * 2;
      const slope = Math.atan((api.heightAt(lx + ex, lz + ez) - api.heightAt(lx - ex, lz - ez)) / 4);
      const nose = Math.asin(clamp(fwd[1], -1, 1)) - slope;
      a.trick = { roll: (t.roll || 0) * dir * TAU - Math.asin(clamp(qRot(car.q, [1, 0, 0])[1], -1, 1)),   // the ramp has already banked it
        yaw: (t.yaw || 0) * dir * TAU, pitch: (t.flip || 0) * TAU + nose, pure: !t.yaw && !t.flip, spins: !!t.yaw };
      a.end = a.t + T; a.look = 0; a.psi = 0;
    }
  }
  const k = a.trick;
  if (!k) return;
  if ((a.look -= h) <= 0) { a.look = 0.08; a.end = a.t + flightLeft(5); }
  // finish a touch early, then hold it level for the landing
  const left = a.end - a.t - 0.12, e = 1 - Math.exp(-14 * h);
  const rate = (todo) => clamp(left > 0.1 ? todo / left : todo * 9, -11, 11);
  const wr = dot(car.angVel, fwd), other = sub(car.angVel, scale(fwd, wr));
  if (k.pure) {      // barrel roll: no tumbling the other ways
    const roll = wr + (rate(k.roll) - wr) * e;
    k.roll -= roll * h;
    car.angVel = add(scale(fwd, roll), scale(other, a.t < 0.5 ? Math.exp(-6 * h) : 1));
    return;
  }
  // flat spins turn about the vertical, flips about the car's own axle. A spinning car still dips its nose
  // along the way, about whatever is sideways for it at that moment
  const axle = k.spins ? norm(cross([0, 1, 0], fwd)) : qRot(car.q, [1, 0, 0]);
  // (these axes aren't quite square to each other, so the three rates are remembered, not read back)
  if (!k.w) k.w = [wr, 0, dot(other, axle)];
  const w = k.w, goal = [rate(k.roll), rate(k.yaw), rate(k.pitch)];
  for (let i = 0; i < 3; i++) w[i] += (goal[i] - w[i]) * e;
  k.roll -= w[0] * h; k.yaw -= w[1] * h; k.pitch -= w[2] * h; a.psi += w[1] * h;
  car.angVel = add(add(scale(fwd, w[0]), scale(axle, w[2])), [0, w[1], 0]);
}

// Trimming the car in flight, very gently, to line up the landing: up / down tips the nose down / up,
// left / right rolls it to that side. It is a slow turn that stops on release, not
// a spin that builds up. A key already held at takeoff does nothing until pressed again, so keeping your
// foot down over a jump doesn't dip the nose.
const TRIM = 0.42;   // rad/s (24 degrees per second)
export function airTrim(h, contacts, fwd) {
  const a = car.air;
  if (!a || SIM_AI || contacts || car.dead || a.landing !== undefined || state.mode !== 'playing') return;
  const want = { p: (down('arrowup', 'w', 'z') ? 1 : 0) - (down('arrowdown', 's') ? 1 : 0) || touch.pitch || 0,
    s: (down('arrowright', 'd') ? 1 : 0) - (down('arrowleft', 'a', 'q') ? 1 : 0) || touch.steer };
  if (!a.trim) a.trim = { held: { p: Math.sign(want.p), s: Math.sign(want.s) }, w: [0, 0] };
  const { held, w } = a.trim;
  for (const k of ['p', 's']) {
    if (held[k] && Math.sign(want[k]) !== held[k]) held[k] = 0;
    if (held[k]) want[k] = 0;
  }
  // (a timed trick is left alone)
  const goal = [a.trick && !a.trick.pure ? 0 : want.p * TRIM, a.trick ? 0 : want.s * TRIM], e = 1 - Math.exp(-7 * h);
  const axes = [qRot(car.q, [1, 0, 0]), fwd];
  for (let i = 0; i < 2; i++) {
    const d = (goal[i] - w[i]) * e;
    w[i] += d;
    if (d) car.angVel = add(car.angVel, scale(axes[i], d));
  }
}

const LAND_YAW = Math.cos(20 * Math.PI / 180), LAND_TILT = Math.cos(35 * Math.PI / 180);
export function landJump(upright, fourWheels) {
  const a = car.air;
  if (a.t < 0.55 || state.mode !== 'playing') return;
  if (state.twoPending || state.t - (state.twoEnd ?? -9) < 1.5) return;   // a bounce off two wheels isn't a jump
  if (upright < 0.35) { popup('WIPEOUT'); jumpMeter.result = { len: 0, ok: false, t: 1.6 }; return; }
  // jump length: takeoff to first touchdown, only for a landing on all four wheels
  const jumpLen = Math.hypot((a.xl ?? car.pos[0]) - a.x0, (a.zl ?? car.pos[2]) - a.z0);
  const { flips, spins, half, rolls, mult } = countTurns(a, true);
  const names = [];
  if (flips) names.push((flips > 1 ? flips + 'x ' : '') + (a.pitch > 0 ? 'FRONTFLIP' : 'BACKFLIP'));
  if (rolls) names.push((rolls > 1 ? rolls + 'x ' : '') + 'BARREL ROLL');
  if (spins) names.push(spins * 360 + '°');
  if (half) names.push('180°');
  const tricks = flips + rolls + spins + half;
  const parts = [];
  let pts = Math.round(a.t * 40);
  const spun = mult > 0;
  if (spun) {
    if (!names.length) names.push('SPIN');
    // the longer the jump, the more each turn is worth: multiplier x distance
    pts += Math.round(mult * jumpLen * JUMP_PTS);
    parts.push(`${names.join(' + ')}: ${jumpLen.toFixed(1)} m ×${mult.toFixed(1)}`);
  } else parts.push(a.t > 1.6 ? 'BIG AIR' : 'AIR');
  // Smooth landing: roughly facing the way you're going and roughly level when the first wheels touch, back on
  // the wheels right after, and the body never hits. Nothing straightens the car for you in the air, so the
  // limits are generous
  const fw = qRot(car.q, [0, 0, 1]), lv = a.v || car.vel;
  const fl = Math.hypot(fw[0], fw[2]), vl = Math.hypot(lv[0], lv[2]);
  const straight = fl > 1e-3 && vl > 2 && (fw[0] * lv[0] + fw[2] * lv[2]) / (fl * vl) > LAND_YAW;
  const onWheels = upright > 0.8 && (fourWheels || (a.touchUp ?? 0) > LAND_TILT);
  const smooth = straight && onWheels && !a.shell;
  window.__lastLand = { ang: +(Math.acos(Math.min(1, Math.max(-1, (fw[0] * lv[0] + fw[2] * lv[2]) / (fl * vl || 1)))) * 180 / Math.PI).toFixed(1), fourWheels, upright: +upright.toFixed(2), rearFirst: a.rearFirst, touchUp: +(a.touchUp ?? 0).toFixed(2), shell: a.shell, touched: a.touched, landing: +(a.landing ?? -1).toFixed(2), t: +a.t.toFixed(2), len: +jumpLen.toFixed(1) };
  if (tricks && smooth) pts = Math.round(pts * 1.25);
  if (onWheels && jumpLen > 4) {
    if (!spun) { pts += Math.round(jumpLen * JUMP_PTS); parts.unshift(`${jumpLen.toFixed(1)} m JUMP`); }
    if (jumpLen > (state.bestJump || 0)) {
      if (state.bestJump) parts.push('RECORD');
      state.bestJump = jumpLen;
      try { localStorage.setItem('boomrun.bestJump', jumpLen.toFixed(1)); } catch (e) { /* storage blocked */ }
    }
    jumpMeter.result = { len: jumpLen, mult, ok: true, t: 2.6 };
  }
  // Perfect landing: all four wheels down together, level with the ground -> soak up the bounce,
  // bonus points and a short turbo kick
  const bigJump = a.t >= 1.1 || jumpLen >= 15;
  if (smooth && (bigJump || tricks)) {
    parts.push('SMOOTH LANDING');
    pts += 150;
    // a perfect landing patches the car up a bit: some health back and the dents ease out
    if (state.health < 100) {
      state.health = Math.min(100, state.health + 15);
      for (const d of dents) d.k = scale(d.k, 0.7);
      setDentsDirty(true);
      parts.push('REPAIR');
    }
    car.landSoft = 0.5;
    api.landDust(car);
    rumble(0.35, 0.3, 140);
    car.padT = Math.max(car.padT || 0, 1.4);
    car.boost = 100;
    setSpeedFx(1);
    // keep all the speed you flew with, then kick forward: no slowdown from the impact
    const v0 = a.v || car.vel;
    const sp0 = Math.hypot(v0[0], v0[2]), spNow = Math.hypot(car.vel[0], car.vel[2]);
    // (along the flight path, so landing a little sideways doesn't change where you're going)
    const f = [v0[0], 0, v0[2]], gn = groundNormal(car.pos[0], car.pos[2]);
    const dir = norm(sub(f, scale(gn, dot(f, gn))));
    const target = Math.max(sp0, spNow) + 8;
    car.vel = add(scale(gn, Math.min(0, dot(car.vel, gn)) * 0.2), scale(dir, target));
    if (engine) blowOff(1);
  }
  state.bonus += pts;
  car.boost = Math.min(100, car.boost + 25 + tricks * 20);
  popup(`${parts.join(' + ')}  +${pts}`);
}
