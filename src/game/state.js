// Shared state of the run: the car, its wheels, the score, the collision hull.
import { api } from './api.js';
import { BODY_SY, BODY_UP, CAR_SCALE, COM_Y, K, STATIC, TRACK, WHEEL_R, WS } from './config.js';
import { Q_ID } from './math.js';

export const keys = {};
export const state = {
  mode: 'menu',           // menu | playing | dead
  t: 0,
  score: 0,
  bonus: 0,
  clock: 0,            // seconds left in the round
  rounds: (() => { try { const r = JSON.parse(localStorage.getItem('boomrun.rounds')); return Array.isArray(r) ? r : []; } catch (_) { return []; } })(),   // finished rounds, oldest first: { s: score, at: ms }
  health: 100,
  bombs: [],
  spawnTimer: 2,
  farTimer: 3,
  missiles: [],
  fireCooldown: 0,
  ammo: 3, reload: 0,       // missiles left in the launcher; seconds until the next one is back
  launcher: 1,
  deadTimer: 0,
  attractTimer: 1.5,
};
export let car = {
  pos: [0, 0, -12], vel: [0, 0, 0], q: Q_ID.slice(), angVel: [0, 0, 0],
  grounded: true, steer: 0, steerAngle: 0, flippedTime: 0, contacts: 0,
  braking: false, dead: false, heading: [0, 0, 1], groundH: 0,
  camEye: null, camTarget: null, camDist: 7.5, camDir: [0, 0, 1],
  boost: 100, boosting: false,
  air: null,           // current jump: { t, pitch, yaw, roll }
};

// Wheels and collision hull, derived from the model's wheel nodes (model faces -Z, rotated 180°)
export const makeWheels = () => api.carModel.filter((n) => n.name.startsWith('wheel')).map((n) => {
  const nt = [n.t[0] + Math.sign(n.t[0]) * TRACK, n.t[1], n.t[2]];
  const ns = [n.s[0] * WS, n.s[1] * WS, n.s[2] * WS];
  const cx = nt[0] + ns[0] * 0.2, cy = nt[1], cz = nt[2];   // wheel mesh spans x 0.1..0.3 in its node
  const center = [-cx * CAR_SCALE, cy * CAR_SCALE - COM_Y, -cz * CAR_SCALE];
  return {
    name: n.name, front: n.name.includes('front'), left: center[0] > 0, nt, ns,
    hard: [center[0], center[1] + STATIC, center[2]],          // suspension top mount
    len: STATIC, contact: false, spin: 0, load: 0,
  };
});
export let wheels = makeWheels();
// physicsStep runs on `car`/`wheels`; the CPU rival swaps its own in (SIM_AI) and drives with AIN
export let SIM_AI = false;
// Run fn with another car in place of the player's: the rival goes through the same physics code
export function asCar(c, w, fn) {
  const pc = car, pw = wheels;
  car = c; wheels = w; SIM_AI = true;
  try { return fn(); } finally { car = pc; wheels = pw; SIM_AI = false; }
}
export const AIN = { gas: false, brake: false, hand: false, steer: 0, boost: false };
export const HULL = [];
const sqY = (y) => (y > 0.36 ? 0.36 + BODY_SY * (y - 0.36) : y) + BODY_UP * 1.2;   // the squashed, raised body's heights
for (const x of [-0.82, 0.82]) for (const z of [-1.62, 1.62]) for (const y of [0.32, 1.5]) HULL.push([x * K, sqY(y) * K - COM_Y, z * K]);
HULL.push([0, sqY(1.55) * K - COM_Y, 0], [0, 0.3 * K - COM_Y, 1.7 * K], [0, 0.3 * K - COM_Y, -1.7 * K], [0.85 * K, sqY(0.9) * K - COM_Y, 0], [-0.85 * K, sqY(0.9) * K - COM_Y, 0]);
export const HULL_BODY = HULL.length;             // body points; the rest are wheel bump stops (gone once the wheels tear off)
for (const w of wheels) HULL.push([w.hard[0], w.hard[1] - 0.06 - WHEEL_R, w.hard[2]]);   // bump stops
