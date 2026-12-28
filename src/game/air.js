// Flight and trick scoring. Tricks come from the shape of what the car takes off from and from the keys held right at takeoff.
import { api } from './api.js';
import { COM_Y } from './config.js';
import { TAU, add, dot, norm, qRot, scale, sub } from './math.js';
import { SIM_AI, car, state } from './state.js';
import { popup } from './dom.js';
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
const JUMP_PTS = 10;   // points per metre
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

// Style multipliers of a jump, on top of the turns: flying through fire (+1 per second in the flames) and
// animals caught in the shot (+0.5 each) and flying petals passed through (+0.1 each) during the slow motion.
// Each goes up to x3.
export function styleOf(a) {
  const animals = a.filmedPets ? a.filmedPets.size : 0;
  const fire = Math.round(Math.min(3, 1 + (a.fire || 0)) * 10) / 10, pet = Math.min(3, 1 + 0.5 * animals);
  const petals = a.petals || 0, petal = Math.min(3, 1 + 0.1 * petals);
  return { fire, pet, animals, petal, petals, k: fire * pet * petal };
}
// The petals are counted on the graphics card (they only exist there), a few frames late
export const countPetals = () => !!car.air && car.air.landing === undefined && !car.grounded && timeK < 0.7;
export function addPetals(n) { if (car.air) car.air.petals = (car.air.petals || 0) + n; }

// seconds until the wheels reach the ground along the flight path (hills and landing slopes included)
export function flightLeft(max) {
  for (let t = 0.04; t <= max; t += 0.04) {
    if (car.pos[1] + car.vel[1] * t - 4.905 * t * t - COM_Y < api.heightAt(car.pos[0] + car.vel[0] * t, car.pos[2] + car.vel[2] * t)) return t;
  }
  return max;
}
// The only say the player has over a jump, right at its start: down = backflip, left / right = barrel roll to
// that side. The spin builds up for as long as the key is held during that short window: how long you hold it
// decides how far the car turns. After that nothing steers the car any more, its own inertia does the rest.
// (Up does nothing: it is the gas pedal.)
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

const LAND_YAW = Math.cos(20 * Math.PI / 180), LAND_TILT = Math.cos(35 * Math.PI / 180);
export function landJump(upright, fourWheels) {
  const a = car.air;
  if (a.t >= 0.55 && state.mode === 'dead') breakMeter();   // the landing wrecked the car
  if (a.t < 0.55 || state.mode !== 'playing') return;
  if (state.twoPending || state.t - (state.twoEnd ?? -9) < 1.5) return;   // a bounce off two wheels isn't a jump
  // Not back on the wheels: nothing is scored
  const onWheels = upright > 0.8 && (fourWheels || (a.touchUp ?? 0) > LAND_TILT);
  if (!onWheels) { popup(upright < 0.35 ? 'WIPEOUT' : 'MISSED'); breakMeter(); return; }
  // jump length: takeoff to first touchdown, only for a landing on all four wheels
  const jumpLen = Math.hypot((a.xl ?? car.pos[0]) - a.x0, (a.zl ?? car.pos[2]) - a.z0);
  const { flips, spins, half, rolls, mult: turnMult } = countTurns(a, true);
  const style = styleOf(a), mult = turnMult || style.k > 1 ? Math.round((turnMult || 1) * style.k * 10) / 10 : 0;
  const names = [];
  if (flips) names.push((flips > 1 ? flips + 'x ' : '') + (a.pitch > 0 ? 'FRONTFLIP' : 'BACKFLIP'));
  if (rolls) names.push((rolls > 1 ? rolls + 'x ' : '') + 'BARREL ROLL');
  if (spins) names.push(spins * 360 + '°');
  if (half) names.push('180°');
  const tricks = flips + rolls + spins + half;
  const parts = [];
  let pts = Math.round(a.t * 40);
  const spun = turnMult > 0;
  if (spun) {
    if (!names.length) names.push('SPIN');
    // the longer the jump, the more each turn is worth: multiplier x distance
    pts += Math.round(mult * jumpLen * JUMP_PTS);
    parts.push(`${names.join(' + ')}: ${jumpLen.toFixed(1)} m ×${mult.toFixed(1)}`);
  } else parts.push(a.t > 1.6 ? 'BIG AIR' : 'AIR');
  if (style.fire > 1) parts.push(`FIRE ×${style.fire.toFixed(1)}`);
  if (style.animals) parts.push(`${style.animals} ANIMAL${style.animals > 1 ? 'S' : ''} ×${style.pet.toFixed(1)}`);
  if (style.petals) parts.push(`${style.petals} PETAL${style.petals > 1 ? 'S' : ''} ×${style.petal.toFixed(1)}`);
  // Smooth landing: roughly facing the way you're going and roughly level when the first wheels touch, back on
  // the wheels right after, and the body never hits. Nothing straightens the car for you in the air, so the
  // limits are generous
  const fw = qRot(car.q, [0, 0, 1]), lv = a.v || car.vel;
  const fl = Math.hypot(fw[0], fw[2]), vl = Math.hypot(lv[0], lv[2]);
  const straight = fl > 1e-3 && vl > 2 && (fw[0] * lv[0] + fw[2] * lv[2]) / (fl * vl) > LAND_YAW;
  const smooth = straight && !a.shell;
  window.__lastLand = { mult, style, ang: +(Math.acos(Math.min(1, Math.max(-1, (fw[0] * lv[0] + fw[2] * lv[2]) / (fl * vl || 1)))) * 180 / Math.PI).toFixed(1), fourWheels, upright: +upright.toFixed(2), rearFirst: a.rearFirst, touchUp: +(a.touchUp ?? 0).toFixed(2), shell: a.shell, touched: a.touched, landing: +(a.landing ?? -1).toFixed(2), t: +a.t.toFixed(2), len: +jumpLen.toFixed(1) };
  if (tricks && smooth) pts = Math.round(pts * 1.25);
  if (jumpLen > 4) {
    if (!spun) { pts += Math.round(jumpLen * (mult || 1) * JUMP_PTS); parts.unshift(`${jumpLen.toFixed(1)} m JUMP${mult ? ` ×${mult.toFixed(1)}` : ''}`); }
    if (jumpLen > (state.bestJump || 0)) {
      if (state.bestJump) parts.push('RECORD');
      state.bestJump = jumpLen;
      try { localStorage.setItem('boomrun.bestJump', jumpLen.toFixed(1)); } catch (e) { /* storage blocked */ }
    }
    jumpMeter.result = { len: jumpLen, mult, style, t: 2.6 };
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
