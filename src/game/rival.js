// The rival car and its driver.
import { rockAhead } from './rocks.js';
import { api } from './api.js';
import { CAR_SCALE, COM_Y, STATIC } from './config.js';
import { Q_ID, add, clamp, cross, dot, len, qAxis, qMul, qRot, rand, scale, sub, trs } from './math.js';
import { ROAD_HW, roadSD } from './world.js';
import { SP, rampInfo } from './ramps.js';
import { AIN, asCar, car, makeWheels } from './state.js';
import { rumble } from './input.js';
import { placeCar, resetUpright } from './flow.js';
import { physicsStep } from './physics.js';
import { petBlast } from './animals.js';
import { ROOT, SQUASH, carMaterial, drawWheel } from './render.js';

// Rival car (CPU): the exact same physics as the player's car (its own wheels and suspension),
// driven by an autopilot pressing virtual keys. Roams near the player without tailing them,
// hunts ramps for stunts, kicks a trick in at takeoff. Invincible; repositioned out of sight
// when stuck, flipped for too long, or left behind.

export const aiCar = {
  pos: [8, 0, -30], vel: [0, 0, 0], q: Q_ID.slice(), angVel: [0, 0, 0],
  grounded: true, steer: 0, steerAngle: 0, flippedTime: 0, contacts: 0,
  braking: false, dead: false, heading: [0, 0, 1], groundH: 0, boost: 100, boosting: false, air: null,
};
export const aiWheels = makeWheels();
export const ai = {
  plan: null, planT: 0, wander: Math.random() * 100, lastRamp: null, goal: null,
  stuckT: 0, revT: 0, lastPos: [8, 0, -30], trick: null, wasGround: true, dustT: 0, flipT: 0,
  get pos() { return aiCar.pos; },
};
const aiH = (x, z) => api.heightAt(x, z);
const withAI = (fn) => asCar(aiCar, aiWheels, fn);
function aiPlace(x, z, yaw, speed) {
  withAI(() => {
    placeCar(x, z, yaw);
    const f = [Math.sin(yaw), 0, Math.cos(yaw)];
    car.vel = [f[0] * speed, 0, f[2] * speed];
    car.boost = 100;
  });
  ai.trick = null; ai.stuckT = 0; ai.revT = 0; ai.flipT = 0; ai.goal = null; ai.plan = null; ai.lastPos = aiCar.pos.slice();
}
// Rival car on / off (settings menu). Off: parked far below the world, not simulated or drawn.
export let rivalOn = true;
export function rivalActive() {
  const want = !api.rival || api.rival();
  if (want !== rivalOn) {
    rivalOn = want;
    if (want) aiTeleport();
    else { aiCar.pos = [1e6, -1e4, 1e6]; aiCar.vel = [0, 0, 0]; aiCar.angVel = [0, 0, 0]; }
  }
  return rivalOn;
}
function aiTeleport() {
  // behind the player and off to one side: the chase camera looks forward, so it pops in unseen
  const h = car.heading, sd = Math.random() < 0.5 ? 1 : -1;
  const x = car.pos[0] - h[0] * 40 + h[2] * sd * 13, z = car.pos[2] - h[2] * 40 - h[0] * sd * 13;
  aiPlace(x, z, Math.atan2(h[0], h[2]), Math.max(10, Math.hypot(car.vel[0], car.vel[2])));
}
function aiPickPlan() {
  const kp = Math.floor(car.pos[2] / SP + 0.5);
  let best = null;
  for (let k = kp - 3; k <= kp + 4; k++) {
    const r = rampInfo(k);
    if (!r) continue;
    for (const dir of [1, -1]) {   // both ends work: approach from the side the rival is on
      const sx = dir > 0 ? r.ox : r.ox + r.dx * r.LT, sz = dir > 0 ? r.oz : r.oz + r.dz * r.LT;
      const ux = r.dx * dir, uz = r.dz * dir;
      const ex = sx - ux * 30, ez = sz - uz * 30;          // run-up start
      const dPlayer = Math.hypot(sx - car.pos[0], sz - car.pos[2]);
      if (dPlayer > 45) continue;
      const dAi = Math.hypot(ex - aiCar.pos[0], ez - aiCar.pos[2]);
      const cost = dAi + 0.5 * dPlayer + (ai.lastRamp === k ? 200 : 0);
      if (!best || cost < best.cost) best = { cost, k, sx, sz, ux, uz, LT: r.LT };
    }
  }
  ai.plan = best && best.cost < 150 ? best : { roam: true };
  ai.planT = 0;
}
function aiBlast(x, z, power) {
  if (!rivalOn) return;
  const dx = aiCar.pos[0] - x, dz = aiCar.pos[2] - z, d = Math.hypot(dx, dz);
  const R = 9 + 3 * Math.min(3, power || 1);
  if (d > R || d < 1e-3) return;
  const k = 1 - d / R;
  // a physical shove: up and away, with a tumble (it's invincible, and the autopilot recovers)
  aiCar.vel = add(aiCar.vel, [dx / d * 7 * k, 5 + 6 * k, dz / d * 7 * k]);
  aiCar.angVel = add(aiCar.angVel, [rand(-3, 3) * k, rand(-1, 1) * k, rand(-3, 3) * k]);
}
// Autopilot: chooses a goal, then steers / throttles / brakes / boosts like a player would
function aiDrive(dt) {
  const P = car.pos, H = car.heading, A = aiCar;
  const dPlayer = Math.hypot(A.pos[0] - P[0], A.pos[2] - P[2]);
  ai.wander += dt; ai.planT += dt;
  if (!ai.plan || (ai.plan.roam && ai.planT > 3) || ai.planT > 14) aiPickPlan();
  let gx, gz, vWant, boost = false;
  const pl = ai.plan;
  const fwd = qRot(A.q, [0, 0, 1]), vf = dot(A.vel, fwd), speed = Math.hypot(A.vel[0], A.vel[2]);
  if (dPlayer > 36) {                              // catching up: aim ahead of the player, not at them
    gx = P[0] + H[0] * 18 + H[2] * 10; gz = P[2] + H[2] * 18 - H[0] * 10;
    vWant = Math.max(30, Math.hypot(car.vel[0], car.vel[2]) * 1.3); boost = dPlayer > 42; ai.catchUp = true;
  } else if (pl && !pl.roam) {
    const rx = A.pos[0] - pl.sx, rz = A.pos[2] - pl.sz;
    const along = rx * pl.ux + rz * pl.uz, lat = rx * pl.uz - rz * pl.ux;
    if (along > pl.LT + 2 || (along > -4 && Math.abs(lat) > 3.5)) { ai.lastRamp = pl.k; ai.plan = null; gx = P[0]; gz = P[2]; vWant = 20; }
    else {
      // pure pursuit along the ramp line, from 30 m out
      const t = along < -30 ? -30 : Math.min(pl.LT + 8, along + 12);
      gx = pl.sx + pl.ux * t; gz = pl.sz + pl.uz * t;
      vWant = 25;
      const aligned = Math.abs(lat) < 1.5 && (fwd[0] * pl.ux + fwd[2] * pl.uz) > 0.97;
      if (along > -22 && aligned) { vWant = 31; boost = along > -14; }
    }
  } else {
    // roam: a point that drifts around the player (alongside / ahead), never right on them
    const a = ai.wander * 0.23, side = Math.sin(a) * 15, f = 12 + 9 * Math.sin(ai.wander * 0.37 + 1);
    gx = P[0] + H[0] * f + H[2] * side; gz = P[2] + H[2] * f - H[0] * side; vWant = 17 + 7 * Math.sin(ai.wander * 0.5);
  }
  if (dPlayer < 7) { const ax = A.pos[0] - P[0], az = A.pos[2] - P[2]; gx = A.pos[0] + ax * 3; gz = A.pos[2] + az * 3; }
  if (dPlayer <= 36) ai.catchUp = false;
  const onRamp = pl && !pl.roam && dPlayer <= 36;
  if (!ai.goal) ai.goal = [gx, gz];
  const gk = 1 - Math.exp(-dt / (onRamp ? 0.15 : 0.7));
  ai.goal[0] += (gx - ai.goal[0]) * gk; ai.goal[1] += (gz - ai.goal[1]) * gk;
  // steering: heading error -> virtual stick (positive = right, the player's D key)
  const yaw = Math.atan2(A.heading[0], A.heading[2]);
  let err = Math.atan2(ai.goal[0] - A.pos[0], ai.goal[1] - A.pos[2]) - yaw;
  err = Math.atan2(Math.sin(err), Math.cos(err));
  // close to the goal: drive through it instead of circling it at full lock
  const dGoal = Math.hypot(ai.goal[0] - A.pos[0], ai.goal[1] - A.pos[2]);
  if (dGoal < 14 && !onRamp) { err *= dGoal / 14; ai.goal[0] += A.heading[0] * 14 * dt; ai.goal[1] += A.heading[2] * 14 * dt; }
  let steer = clamp(-err * 1.5, -1, 1);
  // slow for the turn ahead
  if (Math.abs(err) > 0.3) vWant = Math.min(vWant, Math.max(9, 34 - Math.abs(err) * 18));
  // stuck (against something, nose in a ditch): back out turning the other way
  ai.revT = Math.max(0, ai.revT - dt);
  if (A.grounded && speed < 1.5 && !ai.revT) { ai.stuckT += dt; if (ai.stuckT > 1.2) { ai.revT = 1.3; ai.stuckT = 0; } } else if (speed > 4) ai.stuckT = 0;
  if (ai.revT) {
    AIN.gas = false; AIN.brake = true; AIN.hand = false; AIN.boost = false; AIN.steer = -steer;
  } else {
    AIN.gas = vf < vWant - 0.5;
    AIN.brake = vf > vWant + 4;
    AIN.hand = false;
    AIN.boost = boost && Math.abs(err) < (ai.catchUp ? 0.4 : 0.15);
    AIN.steer = steer;
  }
  return dPlayer;
}
// Trick kicked in at takeoff: a roll or flip sized to the expected airtime; then the spin is caught
// so it comes down on its wheels (no physics cheat on the player, only on the invincible rival)
function aiTrickStep(h) {
  const A = aiCar;
  const airborne = !A.grounded && A.contacts === 0;
  if (ai.wasGround && airborne) ai.lastTakeoff = A.vel[1];
  if (ai.wasGround && airborne && A.vel[1] > 3) {
    const T = 2 * A.vel[1] / 9.81 + 0.25;
    if (T > 1.0 && Math.random() < 0.8) {
      const axes = [[0, 0, 1], [1, 0, 0], [0, 0, 1], [0, 1, 0]];   // barrel roll (twice as likely), flip, flat spin
      const ax = axes[Math.floor(Math.random() * axes.length)];
      const n = T > 2.4 && Math.random() < 0.5 ? 2 : 1, sg = Math.random() < 0.5 ? -1 : 1;
      ai.trick = { ax, total: n * 2 * Math.PI, done: 0, rate: n * 2 * Math.PI / (T * 0.78) * sg };
    }
  }
  ai.wasGround = !airborne;
  if (!airborne) { ai.trick = null; return; }
  const tr = ai.trick;
  if (tr) {
    const axW = qRot(A.q, tr.ax);
    const cur = dot(A.angVel, axW);
    if (tr.done < tr.total - 0.35) {
      // hold the spin rate around the trick axis
      A.angVel = add(A.angVel, scale(axW, (tr.rate - cur) * Math.min(1, 12 * h)));
    } else {
      A.angVel = scale(A.angVel, Math.exp(-6 * h));
    }
    tr.done += Math.abs(cur) * h;
  }
  if (!tr || tr.done >= tr.total - 0.35) {
    // level out for the landing: torque toward upright (yaw left free)
    const up = qRot(A.q, [0, 1, 0]);
    const c = cross(up, [0, 1, 0]);
    A.angVel = add(A.angVel, scale(c, 9 * h));
    const yawW = scale([0, 1, 0], A.angVel[1]);
    A.angVel = add(yawW, scale(sub(A.angVel, yawW), Math.exp(-2.5 * h)));
  }
}
export function updateAI(dt) {
  if (!rivalActive() || dt <= 0) return;
  const dPlayer = aiDrive(dt);
  const round = rockAhead(aiCar);
  if (round && aiCar.contacts) AIN.steer = round;       // steers round the big rocks
  const n = Math.ceil(dt / (1 / 120));
  for (let i = 0; i < n; i++) {
    withAI(() => physicsStep(dt / n));
    aiTrickStep(dt / n);
    // car-to-car contact: equal masses, a soft sphere between the two centers of mass
    if (!car.dead) {
      const d = sub(car.pos, aiCar.pos), dl = len(d);
      if (dl < 2.4 && dl > 1e-3) {
        const nrm = scale(d, 1 / dl), pen = 2.4 - dl;
        car.pos = add(car.pos, scale(nrm, pen * 0.5)); aiCar.pos = sub(aiCar.pos, scale(nrm, pen * 0.5));
        const rel = dot(sub(aiCar.vel, car.vel), nrm);
        if (rel > 0) { const j = scale(nrm, rel * 0.8); car.vel = add(car.vel, j); aiCar.vel = sub(aiCar.vel, j); }
      }
    }
  }
  // dust off-road
  ai.dustT -= dt;
  const sp = Math.hypot(aiCar.vel[0], aiCar.vel[2]);
  if (aiCar.contacts >= 2 && sp > 9 && ai.dustT <= 0 && Math.abs(roadSD(aiCar.pos[0], aiCar.pos[2])) > ROAD_HW + 1) {
    ai.dustT = 0.06;
    const f = aiCar.heading;
    api.spawnDust(aiCar.pos[0] - f[0] * 1.4, aiCar.groundH + 0.2, aiCar.pos[2] - f[2] * 1.4, -f[0] * 2 + rand(-1, 1), rand(0.4, 1.5), -f[2] * 2 + rand(-1, 1), rand(0.5, 1.0));
  }
  // flipped and not recovering, stuck for good, lost, or left behind: reposition out of sight
  const up = qRot(aiCar.q, [0, 1, 0]);
  ai.flipT = up[1] < 0.3 && aiCar.grounded ? ai.flipT + dt : 0;
  if (ai.flipT > 2) { ai.flipT = 0; withAI(() => resetUpright()); }
  ai.farT = (ai.farT || 0) + dt;
  if (ai.farT > 3) {
    if (Math.hypot(aiCar.pos[0] - ai.lastPos[0], aiCar.pos[2] - ai.lastPos[2]) < 5) aiTeleport();
    ai.farT = 0; ai.lastPos = aiCar.pos.slice();
  }
  if (dPlayer > 70 || !isFinite(aiCar.pos[1]) || aiCar.pos[1] < aiH(aiCar.pos[0], aiCar.pos[2]) - 3) aiTeleport();
}
{ const det = api.detonate; api.detonate = (x, z, power, ...rest) => { aiBlast(x, z, power); petBlast(x, z, power); { const q = (power || 1) * 22 / (Math.hypot(x - car.pos[0], z - car.pos[2]) + 14); if (q > 0.15) rumble(q, q * 0.6, 160 + 260 * Math.min(1, q)); } return det(x, z, power, ...rest); }; }
const AI_PAINT = [0.03, 0.16, 0.55, 1.1];
export function drawAI(draws) {
  if (!rivalOn) return;
  const W = M.multiply(M.multiply(trs(aiCar.pos, aiCar.q, [1, 1, 1]), trs([0, -COM_Y, 0], Q_ID, [1, 1, 1])), ROOT);
  const off = [0, 0, 0, 0];
  for (const node of api.carModel) {
    const wh = aiWheels.find((w) => w.name === node.name);
    if (wh) {
      const spin = qAxis([1, 0, 0], -wh.spin);
      const q = qMul(node.r, wh.front ? qMul(qAxis([0, 1, 0], aiCar.steerAngle), spin) : spin);
      const t = [wh.nt[0], wh.nt[1] + (STATIC - wh.len) / CAR_SCALE, wh.nt[2]];
      drawWheel(draws, M.multiply(W, trs(t, q, wh.ns)));
      continue;
    }
    const m = M.multiply(M.multiply(W, SQUASH), trs(node.t, node.r, node.s));
    api.carPrimitives(node.mesh).forEach((prim) => {
      let color, emit = off;
      if (prim.name.startsWith('paint')) color = AI_PAINT;
      else if (prim.name === 'window') color = [0.025, 0.03, 0.035, 1.8];
      else if (prim.name === 'lightFront') { color = [0.9, 0.88, 0.8, 1.2]; emit = [5, 4.5, 3.4, 0]; }
      else if (prim.name === 'lightBack') { color = [0.5, 0.04, 0.03, 1]; emit = aiCar.braking ? [7, 0.3, 0.1, 0] : [1.2, 0.05, 0.03, 0]; }
      else color = carMaterial(prim.name, prim.color, false).color;
      draws.push({ key: prim.key, m, color, emit });
    });
  }
}
