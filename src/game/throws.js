// Things sent flying: an animal hit by the car, a wheel torn off. A trick: how far it gets from where it was hit, until
// it comes to rest, multiplied by its top speed. Both only ever go up: slowing down or rolling back costs nothing.
import { len } from './math.js';
import { state } from './state.js';
import { jumpMeter } from './hud.js';

const THROW_MIN = 2;
export const THROW_PTS = 10;   // points per metre thrown
export const throws = [];      // on their way: { o: the thing (pos, vel), name, x, z, d: distance, v: top speed, t, slow }
let now = 0;                   // own clock: the game's restarts after a wreck
export const throwLen = (f) => f.d;
const multOf = (v) => Math.max(1, Math.round(v) / 10);                  // x1 per 10 m/s: in points, metres times metres per second
export const throwMult = (f) => multOf(f.v * Math.min(1, f.t / 0.6));   // (on the counter it climbs to the top speed)
export const throwScore = (f) => f.d * throwMult(f);
try { state.bestThrow = +(localStorage.getItem('boomrun.bestThrow') || 0); } catch (e) { /* storage blocked */ }
export function throwStart(o, name) {
  o.thrown = { o, name: name.toUpperCase(), x: o.pos[0], z: o.pos[2], d: 0, v: len(o.vel), t: 0, slow: 0, at: now };
  throws.push(o.thrown);
}
export function updateThrows(dt) {
  if (dt <= 0) return;
  now += dt;
  for (const f of throws.slice()) {
    const v = len(f.o.vel);
    f.t += dt;
    f.d = Math.max(f.d, Math.hypot(f.o.pos[0] - f.x, f.o.pos[2] - f.z));
    f.v = Math.max(f.v, v);
    f.slow = v < 1.2 ? f.slow + dt : 0;
    if (f.slow > 0.2 || f.t > 12) throwEnd(f.o);
  }
}
export function throwEnd(o) {
  const f = o.thrown, d = f.d, mult = multOf(f.v);
  o.thrown = null;
  throws.splice(throws.indexOf(f), 1);
  if (d < THROW_MIN || (state.mode !== 'playing' && state.mode !== 'dead')) return;      // (a wreck throws its wheels too)
  const pts = Math.round(d * mult * THROW_PTS), record = d > (state.bestThrow || 0);
  state.bonus += pts;
  if (record) {
    state.bestThrow = d;
    try { localStorage.setItem('boomrun.bestThrow', d.toFixed(1)); } catch (e) { /* storage blocked */ }
  }
  // (the result of a jump stays up, and so does a better throw)
  const r = jumpMeter.result;
  if (!r || (r.name && (r.len * r.mult <= d * mult || f.at > r.at))) jumpMeter.result = { name: f.name, len: d, mult, pts, record, t: 2.6, at: now };
}
