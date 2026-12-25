// Random explosions around the car.
import { api } from './api.js';
import { add, clamp, norm, rand, scale } from './math.js';
import { car, state } from './state.js';
import { popup } from './dom.js';
import { dentFromWorld } from './damage.js';
import { killCar, shedAt } from './wreck.js';
import { metalCrunch } from './crash-sound.js';

function difficulty() {
  const t = state.t;
  return {
    interval: Math.max(1.1, 3.0 - t * 0.015),
    fuse: Math.max(1.5, 3.1 - t * 0.012),
  };
}

// Random show explosions: varied types, at a comfortable distance, mostly in view (no targets, no damage)
const SHOW_TYPES = [
  ['highExplosive', 0.155, [0.8, 1.3]], ['fireball', 0.135, [0.9, 1.4]], ['thermobaric', 0.07, [0.7, 1.0]],
  ['airburst', 0.07, [0.8, 1.2]], ['cluster', 0.025, [0.8, 1.1]], ['napalm', 0.025, [0.8, 1.2]], ['mushroom', 0.06, [0.6, 0.9]],
  ['dirtGeyser', 0.135, [0.8, 1.3]], ['fireColumn', 0.08, [0.8, 1.2]], ['fuelDepot', 0.08, [0.7, 1.0]],
  ['barrage', 0.025, [0.8, 1.1]], ['shockwave', 0.07, [0.8, 1.1]], ['emberBurst', 0.07, [0.8, 1.2]],
];
export function sceneryExplosion() {
  let type = SHOW_TYPES[0];
  for (let tries = 0; tries < 4; tries++) {
    let r = Math.random();
    for (const t of SHOW_TYPES) { if ((r -= t[1]) <= 0) { type = t; break; } }
    if (type[0] !== state.lastShow) break;
  }
  state.lastShow = type[0];
  const [preset, , pw] = type;
  const power = rand(pw[0], pw[1]);
  const R = api.presets[preset].radius * Math.cbrt(power);
  // Ahead of the car (+-75 deg), far enough to be safe and to see the whole cloud
  const yaw = Math.atan2(car.heading[0], car.heading[2]) + rand(-1.3, 1.3);
  const minD = Math.max(32, R * 3.2);
  let dist = rand(minD, minD + 26);
  let x = car.pos[0] + Math.sin(yaw) * dist, z = car.pos[2] + Math.cos(yaw) * dist;
  // Keep it inside the smoke volume (which sits ahead of the car)
  const c = api.domainCenter();
  const lim = api.domainHalf - R * 1.8 - 2;
  x = clamp(x, c[0] - lim, c[0] + lim);
  z = clamp(z, c[1] - lim, c[1] + lim);
  if (Math.hypot(x - car.pos[0], z - car.pos[2]) < Math.max(26, R * 2.8)) return;   // clamped too close: skip this one
  api.detonate(x, z, power, preset, true);
  state.recentBooms = (state.recentBooms || []).filter((b) => state.t - b.t < 6);
  state.recentBooms.push({ x, z, t: state.t });
}

function spawnBomb() {
  const r = Math.random();
  const preset = r < 0.7 ? 'highExplosive' : r < 0.93 ? 'fireball' : 'thermobaric';
  const power = preset === 'thermobaric' ? 0.7 : rand(0.7, 1.25);
  const radius = api.presets[preset].radius * Math.cbrt(power);
  const { fuse } = difficulty();
  const f = fuse * (preset === 'thermobaric' ? 1.35 : 1);

  let x, z;
  const speed = Math.hypot(car.vel[0], car.vel[2]);
  if (Math.random() < 0.65) {
    // Aim where the player is heading (lead capped so it stays on screen)
    const lead = Math.min(f * rand(0.4, 1.0), 28 / Math.max(speed, 1));
    x = car.pos[0] + car.vel[0] * lead + rand(-3, 3) * (speed > 3 ? 1 : 2);
    z = car.pos[2] + car.vel[2] * lead + rand(-3, 3) * (speed > 3 ? 1 : 2);
  } else {
    const a = rand(0, Math.PI * 2), r = rand(8, 30);
    x = car.pos[0] + Math.cos(a) * r;
    z = car.pos[2] + Math.sin(a) * r;
  }
  // Keep it inside the smoke volume (which follows the car)
  const c = api.domainCenter();
  const lim = api.domainHalf - radius * 1.8 - 2;
  x = clamp(x, c[0] - lim, c[0] + lim);
  z = clamp(z, c[1] - lim, c[1] + lim);
  state.bombs.push({ x, z, radius, power, preset, fuse: f, t: 0, whistled: false });
}

export function explodeBomb(b) {
  api.detonate(b.x, b.z, b.power, b.preset, true);   // exactly where the ring was
  if (car.dead || state.mode !== 'playing') return;

  const dx = car.pos[0] - b.x, dz = car.pos[2] - b.z;
  const dy = Math.max(0, car.pos[1] - api.heightAt(b.x, b.z));
  const d = Math.hypot(dx, dz, dy * 0.5);
  const R = b.radius;
  const killR = R * 0.55, reach = R * 2.6;
  if (d < killR) {
    killCar(b);
  } else if (d < reach) {
    const k = 1 - (d - killR) / (reach - killR);
    if (k > 0.15) { dentFromWorld(b.x, api.heightAt(b.x, b.z) + 0.8, b.z, k); metalCrunch(0.3 + k * 0.6, 0.06); }
    if (k > 0.3) { const tw = norm([b.x - car.pos[0], 0, b.z - car.pos[2]]); shedAt(add(car.pos, scale(tw, 1.2)), k); }
    if (k > 0.5) dentFromWorld(b.x + rand(-3, 3), api.heightAt(b.x, b.z) + 2.5, b.z + rand(-3, 3), k * 0.6);
    state.health -= 75 * k * k;
    const hd = Math.hypot(dx, dz) || 1;
    const s = 24 * k;
    car.vel[0] += (dx / hd) * s * 0.8;
    car.vel[2] += (dz / hd) * s * 0.8;
    car.vel[1] += s * 0.75;
    car.angVel = car.angVel.map((w) => w + rand(-1, 1) * k * 7);
    car.grounded = false;
    if (state.health <= 0) {
      killCar(b);
    } else if (k < 0.6) {
      state.bonus += 50;
      popup('NEAR MISS +50');
    } else {
      popup(`HIT −${Math.round(75 * k * k)}`);
    }
  }
}
