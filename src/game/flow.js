// Start, repair, game over, putting the car back on its wheels.
import { api } from './api.js';
import { COM_Y, STATIC } from './config.js';
import { qAxis, qRot } from './math.js';
import { car, state, wheels } from './state.js';
import { hudEl, overlay, popup, showOverlay } from './dom.js';
import { HEAL_T, REP_DENT, REP_MARKS, clearDents, dents } from './damage.js';
import { loose } from './wreck.js';
import { startEngine, stopEngine } from './engine-sound.js';

export function placeCar(x, z, yaw) {
  car.pos = [x, api.heightAt(x, z) + COM_Y + 0.05, z];
  for (const w of wheels) { w.len = STATIC; w.contact = false; }
  car.vel = [0, 0, 0];
  car.angVel = [0, 0, 0];
  car.q = qAxis([0, 1, 0], yaw);
  car.dead = false;
  car.flippedTime = 0;
  car.steer = 0;
  car.air = null;
  car.loop = null;
  car.heading = [Math.sin(yaw), 0, Math.cos(yaw)];
  car.camDir = car.heading.slice();
}

export function start() {
  api.clearScene();
  state.mode = 'playing';
  state.t = 0;
  state.score = 0;
  state.bonus = 0;
  state.health = 100;
  state.bombs = [];
  state.missiles = [];
  state.jump = null;
  clearDents();
  loose.length = 0;
  state.recentBooms = [];
  car.wheelsOff = false; car.detachQ = null; car.offWheels = null; car.ubOff = null; car.shed = null;
  state.spawnTimer = 1.2;
  car.boost = 100;
  placeCar(car.pos[0], car.pos[2], Math.atan2(car.heading[0], car.heading[2]));
  car.camEye = null;
  overlay.hidden = true;
  hudEl.hidden = false;
  startEngine();
}

// R: put the car back on its wheels and fully repair it (also brings a wreck back, keeping the run going).
// It never changes the car's speed: upright or in mid-air, only the bodywork is repaired and the driving
// goes on; overturned, it turns back onto its wheels while still moving along.
export function repairCar() {
  if (car.healT > 0) return;
  car.healFrom = { dents: dents.map((e) => ({ c: e.c.slice(), r: e.r, k: e.k.slice() })), health: Math.max(0, state.health),
    q0: car.q.slice(), p0: car.pos.slice(), v0: [car.vel[0], 0, car.vel[2]] };
  const high = car.pos[1] - COM_Y - api.heightAt(car.pos[0], car.pos[2]) > 1.2;
  const poseOk = !car.dead && (high || qRot(car.q, [0, 1, 0])[1] > 0.6);
  state.health = 100;
  loose.length = 0;
  car.wheelsOff = false; car.detachQ = null; car.offWheels = null; car.ubOff = null; car.shed = null;
  car.landSoft = 0;
  if (state.mode !== 'playing') {
    state.mode = 'playing';
    overlay.hidden = true;
    hudEl.hidden = false;
    startEngine();
  }
  // target pose: upright, same heading, resting on the ground
  const f = car.heading, yaw = Math.atan2(f[0], f[2]);
  car.healFrom.q1 = qAxis([0, 1, 0], yaw);
  car.healFrom.yaw = yaw;
  car.healFrom.placed = poseOk;
  car.healT = poseOk ? REP_DENT + REP_MARKS : HEAL_T;
  popup('REPAIRING');
}

function toMenu() {
  state.mode = 'menu';
  state.bombs = [];
  hudEl.hidden = true;
  stopEngine();
  showOverlay('menu');
}

export function gameOver() {
  const final = Math.floor(state.score);
  const record = final > state.best;
  if (record) {
    state.best = final;
    try { localStorage.setItem('boomrun-best', String(final)); } catch (_) { /* storage unavailable */ }
  }
  popup(record ? `NEW RECORD  ${final}` : `SCORE ${final}`);
}

export function resetUpright() {
  const f = car.heading;
  placeCar(car.pos[0], car.pos[2], Math.atan2(f[0], f[2]));
  car.pos[1] += 0.8;
}
