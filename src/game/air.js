// Flight and trick scoring. Tricks come from the shape of what the car takes off from and from the keys held right at takeoff;
// in flight the keys push the turning both ways, more easily with the movement than against it.
import { api } from './api.js';
import { COM_Y } from './config.js';
import { TAU, add, dot, norm, qRot, scale, sub } from './math.js';
import { SIM_AI, car, state } from './state.js';
import { dents, setDentsDirty } from './damage.js';
import { down, rumble, touch } from './input.js';
import { groundNormal } from './physics.js';
import { blowOff, engine } from './engine-sound.js';
import { setSpeedFx } from './boost.js';
import { breakMeter, jumpMeter } from './hud.js';
import { timeK } from './camera.js';

// Full turns made since takeoff (to name the tricks), each kind counted a little before it is quite complete.
// The multiplier follows the rotation continuously and never goes below 1: it climbs from x1 to x2 over
// the first turn, then it is twice the turns (x3 at one and a half, x4 at two...). 0 = no rotation.
// Rotation under ~40 deg is just the car pitching over a jump, not a trick. On landing, a turn that is
// almost exactly complete counts as complete.
export function countTurns(a, landed) {
  const { yaw, pitch } = a;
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

// What the turns are called ('' = none complete yet)
export function trickName(a, { flips, spins, half, rolls }) {
  const names = [];
  if (flips) names.push((flips > 1 ? flips + 'x ' : '') + (a.pitch > 0 ? 'FRONTFLIP' : 'BACKFLIP'));
  if (rolls) names.push((rolls > 1 ? rolls + 'x ' : '') + 'BARREL ROLL');
  if (spins) names.push(spins * 360 + '°');
  if (half) names.push('180°');
  return names.join(' + ');
}
export const airPts = (t) => Math.round(t * 40);

// Style multipliers of a jump, on top of the turns: height (the metres climbed above the takeoff point,
// as they are: 8.6 m up = x8.6, no limit), flying through fire (+1 per second in the flames) and
// animals caught in the shot (+0.5 each) and flying petals passed through (+0.1 each) during the slow motion.
// Each of these last three goes up to x3.
export function styleOf(a) {
  const animals = a.filmedPets ? a.filmedPets.size : 0;
  const fire = Math.round(Math.min(3, 1 + (a.fire || 0)) * 10) / 10, pet = Math.min(3, 1 + 0.5 * animals);
  const petals = a.petals || 0, petal = Math.min(3, 1 + 0.1 * petals);
  const top = Math.round((a.top || 0) * 10) / 10, high = Math.max(1, top);
  return { top, high, fire, pet, animals, petal, petals, k: high * fire * pet * petal };
}
// The petals are counted on the graphics card (they only exist there), a few frames late
export const countPetals = () => !!car.air && car.air.landing === undefined && !car.grounded && timeK < 0.7;
export function addPetals(n) { if (car.air) car.air.petals = (car.air.petals || 0) + n; }

// A jump worth a counter: clearly in the air for a while, and not one of the bounces of a crash
export const TUMBLE_T = 0.7;   // time back on the wheels before jumps count again (s)
export function realJump(a) {
  if (a.tumble) return false;
  if (a.t > 0.8) a.real = true;
  else if (a.real === undefined && a.t > 0.25) a.real = a.t + flightLeft(2) > 0.8;
  return !!a.real;
}

// seconds until the wheels reach the ground along the flight path (hills and landing slopes included)
export function flightLeft(max) {
  for (let t = 0.04; t <= max; t += 0.04) {
    if (car.pos[1] + car.vel[1] * t - 4.905 * t * t - COM_Y < api.heightAt(car.pos[0] + car.vel[0] * t, car.pos[2] + car.vel[2] * t)) return t;
  }
  return max;
}
// The start of a jump is where the player decides on a trick: down = backflip, left / right = barrel roll to
// that side. The spin builds up for as long as the key is held during that short window: how long you hold it
// decides how far the car turns. After that airTrim below takes over. (Up does nothing here: it is the gas pedal.)
const KICK_T = 0.4, KICK_MAX = 4.6, KICK_MIN_AIR = 0.75;   // window (s), full spin (rad/s), shortest flight that allows it (s)
export function airKick(h, contacts, fwd) {
  const a = car.air;
  if (!a || a.t >= KICK_T || !a.arc || SIM_AI || contacts || car.dead || a.landing !== undefined || state.mode !== 'playing') return;
  if (a.kick === undefined) a.kick = flightLeft(2) > KICK_MIN_AIR;   // not on the small hops of rough ground
  if (!a.kick) return;
  const back = down('arrowdown', 's') ? 1 : Math.max(0, -(touch.pitch || 0));
  const side = (down('arrowright', 'd') ? 1 : 0) - (down('arrowleft', 'a', 'q') ? 1 : 0) || touch.steer || 0;
  const w = KICK_MAX / (KICK_T - 0.05) * h / Math.max(1, Math.hypot(back, side));   // both at once: one turn on the diagonal
  car.angVel = add(car.angVel, add(scale(qRot(car.q, [1, 0, 0]), -back * w), scale(fwd, side * w)));
}

// Then, for the rest of the flight, the keys push the turning both ways: leaning with the movement speeds it up
// quickly, leaning against it slows it down, stops it and ends up reversing it, with about a third of the strength.
const TRIM_WITH = 4, TRIM_AGAINST = 1.5;       // push with / against the current spin (rad/s2)
const TRIM_BLEND = 0.8, TRIM_TOP = 5;          // spin over which one fades into the other, fastest spin reached by leaning (rad/s)
export function airTrim(h, contacts, fwd) {
  const a = car.air;
  if (!a || a.t < KICK_T || SIM_AI || contacts || car.grounded || car.dead || a.landing !== undefined || state.mode !== 'playing') return;
  // up is also the gas, usually still held from the run-up: it only counts once let go and pressed again
  const up = down('arrowup', 'w', 'z');
  if (!up) a.gasOff = true;
  if (a.trim === undefined) a.trim = a.kick || flightLeft(2) > KICK_MIN_AIR - KICK_T;   // not on the small hops of rough ground
  if (!a.trim) return;
  const lean = touch.pitch || (up && a.gasOff ? 1 : 0) - (down('arrowdown', 's') ? 1 : 0);
  const side = (down('arrowright', 'd') ? 1 : 0) - (down('arrowleft', 'a', 'q') ? 1 : 0) || touch.steer || 0;
  for (const [input, axis] of [[lean, qRot(car.q, [1, 0, 0])], [side, fwd]]) {
    if (!input) continue;
    const dir = Math.sign(input), rate = dot(car.angVel, axis) * dir;   // > 0: already turning that way
    const ease = Math.min(1, Math.max(0, rate / TRIM_BLEND));
    const push = (TRIM_AGAINST + (TRIM_WITH - TRIM_AGAINST) * ease) * Math.abs(input) * h;
    car.angVel = add(car.angVel, scale(axis, dir * Math.min(push, Math.max(0, TRIM_TOP - rate))));
  }
}

const LAND_YAW = Math.cos(20 * Math.PI / 180), LAND_TILT = Math.cos(35 * Math.PI / 180);
export function landJump(upright, fourWheels) {
  const a = car.air;
  if (a.tumble) return;
  if (a.real && state.mode === 'dead') breakMeter();   // the landing wrecked the car
  if (a.t < 0.55 || state.mode !== 'playing') return;
  // Not back on the wheels: nothing is scored
  const onWheels = upright > 0.8 && (fourWheels || (a.touchUp ?? 0) > LAND_TILT);
  if (!onWheels) { if (a.real) breakMeter(); car.tumble = TUMBLE_T; return; }
  // jump length: takeoff to first touchdown, only for a landing on all four wheels
  const jumpLen = Math.hypot((a.xl ?? car.pos[0]) - a.x0, (a.zl ?? car.pos[2]) - a.z0);
  const turned = countTurns(a, true), { flips, spins, half, rolls, mult: turnMult } = turned;
  const style = styleOf(a), mult = turnMult || style.k > 1 ? Math.round((turnMult || 1) * style.k * 10) / 10 : 0;
  const tricks = flips + rolls + spins + half;
  // the points: distance x multiplier, plus the time in the air (every step is shown on the counter)
  const calc = { name: trickName(a, turned), turns: turnMult, air: airPts(a.t) };
  let pts = calc.air;
  const spun = turnMult > 0;
  if (spun || jumpLen > 4) pts += Math.round(jumpLen * (mult || 1));
  // Smooth landing: roughly facing the way you're going and roughly level when the first wheels touch, back on
  // the wheels right after, and the body never hits. The game never straightens the car for you in the air, so the
  // limits are generous
  const fw = qRot(car.q, [0, 0, 1]), lv = a.v || car.vel;
  const fl = Math.hypot(fw[0], fw[2]), vl = Math.hypot(lv[0], lv[2]);
  const straight = fl > 1e-3 && vl > 2 && (fw[0] * lv[0] + fw[2] * lv[2]) / (fl * vl) > LAND_YAW;
  const smooth = straight && !a.shell;
  window.__lastLand = { mult, style, ang: +(Math.acos(Math.min(1, Math.max(-1, (fw[0] * lv[0] + fw[2] * lv[2]) / (fl * vl || 1)))) * 180 / Math.PI).toFixed(1), fourWheels, upright: +upright.toFixed(2), rearFirst: a.rearFirst, touchUp: +(a.touchUp ?? 0).toFixed(2), shell: a.shell, touched: a.touched, landing: +(a.landing ?? -1).toFixed(2), t: +a.t.toFixed(2), len: +jumpLen.toFixed(1) };
  if (tricks && smooth) { calc.clean = 1.25; pts = Math.round(pts * calc.clean); }
  if (jumpLen > 4) {
    if (jumpLen > (state.bestJump || 0)) {
      state.bestJump = jumpLen;
      try { localStorage.setItem('boomrun.bestJump', jumpLen.toFixed(1)); } catch (e) { /* storage blocked */ }
    }
    if (a.real) jumpMeter.result = { len: jumpLen, mult, style, calc, t: 3.5 };
  }
  // Perfect landing: all four wheels down together, level with the ground -> soak up the bounce,
  // bonus points and a short turbo kick
  const bigJump = a.t >= 1.1 || jumpLen >= 15;
  if (smooth && (bigJump || tricks)) {
    calc.landing = 150;
    pts += calc.landing;
    // a perfect landing patches the car up a bit: some health back and the dents ease out
    if (state.health < 100) {
      state.health = Math.min(100, state.health + 15);
      for (const d of dents) d.k = scale(d.k, 0.7);
      setDentsDirty(true);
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
  if (jumpMeter.result && jumpMeter.result.len === jumpLen) jumpMeter.result.pts = pts;    // exactly what was paid, landing bonus included
  car.boost = Math.min(100, car.boost + 25 + tricks * 20);
}
