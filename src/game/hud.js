// Score, jump meter and dashboard updates.
import { clamp, qRot } from './math.js';
import { car, state } from './state.js';
import { $, hudBest, hudEl, hudScore, hudTime, odoKm, setOdoKm } from './dom.js';
import { down, touch } from './input.js';
import { airPts, countTurns, realJump, styleOf, trickName } from './air.js';
import { bestRound } from './flow.js';
import { GEARS, dashGear, setDashGear } from './engine-sound.js';
import { THROW_PTS, throwLen, throwMult, throwScore, throws } from './throws.js';
import { glassMode, hideGlass, showGlass, smashGlass } from './glass.js';

const fpsEl = $('fpsMeter');
let fpsN = 0, fpsT = 0;
// Jump meter: live distance from the takeoff point while airborne, frozen result after the landing (drawn by glass.js)
export const jumpMeter = { result: null };
// Digits shown on an LCD: padded to a fixed number of places like a real one ('!' is a blank digit)
const places = (v, n) => String(v).padStart(n, '!');
function setLcd(el, t) {
  if (el.textContent === t) return;
  el.textContent = t; el.dataset.off = t.replace(/[\d!]/g, '8');
}
const ORANGE = '#ff8a2a', PALE = '#ffd9b8', GOLD = '#ffd23f', BLUE = '#6fc3ff';
// The counter reads like a bill: what it is on the left, the number on the right, digits and signs lined up in columns.
// Metres first (a point each), then what multiplies them, what is added, and the points under a line.
const row = (label, sign, n, o = {}) => ({ h: o.h || 27, rule: o.rule, label: { t: label, unit: o.unit, size: o.label || 19, color: o.tint || PALE },
  value: { sign, t: n, size: o.size || 24, color: o.color || ORANGE } });
const times = (label, k, unit) => row(label, '×', places(k.toFixed(1), 4), { unit });
const metres = (label, d, color) => row(label, '', places(d.toFixed(1), 5), { unit: 'm', h: 38, size: 34, label: 21, color });
const total = (pts) => row('POINTS', '', places(Math.round(pts), 4), { h: 48, size: 40, label: 21, color: BLUE, tint: BLUE, rule: true });
const count = (n, what) => `${n} ${what}${n > 1 ? 'S' : ''}`;
function jumpLines(d, s, color, pts, turns, name) {
  const lines = [metres('LENGTH', d, color)];
  if (s.high > 1) lines.push(times('HEIGHT', s.high, 'm'));
  if (turns > 0 && turns.toFixed(1) !== '1.0') lines.push(times(name || 'SPIN', turns));
  if (s.fire > 1) lines.push(times('FIRE', s.fire));
  if (s.animals) lines.push(times(count(s.animals, 'ANIMAL'), s.pet));
  if (s.petals) lines.push(times(count(s.petals, 'FLOWER'), s.petal));
  const bonus = Math.round(pts) - Math.round(d * (turns || 1) * s.k);      // time in the air, clean trick, smooth landing
  if (bonus > 0) lines.push(row('BONUS', '+', places(bonus, 3)));
  lines.push(total(pts));
  return lines;
}
// An animal or a wheel in the air: how far it has flown, times its speed at the start
const throwLines = (name, d, mult, color, pts) => [metres(name, d, color), times('SPEED', mult), row('THROW', '×', places(THROW_PTS, 3)), total(pts)];
// The jump didn't end on the wheels: the counter breaks like glass
export function breakMeter() {
  jumpMeter.result = null;
  smashGlass();
}
try { state.bestJump = +(localStorage.getItem('boomrun.bestJump') || 0); } catch (e) { /* storage blocked */ }
function updateJumpMeter(dt) {
  const a = car.air, r = jumpMeter.result;
  // (it stays the same one until it stops, unless another beats both its numbers: the counter never goes down)
  let far = throws.includes(updateJumpMeter.f) ? updateJumpMeter.f : null;                                    // the thing flying the furthest
  for (const f of throws) if (throwLen(f) > 2 && (!far || (throwLen(f) > throwLen(far) && throwMult(f) >= throwMult(far)))) far = f;
  updateJumpMeter.f = far;
  if (a && a.landing === undefined && !car.grounded && realJump(a)) {
    const d = Math.hypot(car.pos[0] - a.x0, car.pos[2] - a.z0);
    const turned = countTurns(a), turns = turned.mult, style = styleOf(a);
    const mult = turns || style.k > 1 ? (turns || 1) * style.k : 0;   // live: turns, height, fire and animals together
    showGlass(jumpLines(d, style, state.bestJump && d > state.bestJump ? GOLD : '#ffffff', airPts(a.t) + d * (mult || 1), turns, trickName(a, turned)));
    jumpMeter.result = null;
  } else if (a && a.real && a.landing !== undefined) {
    // wheels touching down: the counter holds until the landing is judged
  } else if (glassMode() === 'broken' && (far || (r && r.name))) {
    // a crash has just broken the glass: let the pieces fall before showing the wheel it tore off
  } else if (far && (!r || (r.name && (far.at > r.at || throwScore(far) >= r.len * r.mult)))) {
    const d = throwLen(far);
    showGlass(throwLines(far.name, d, throwMult(far), state.bestThrow && d > state.bestThrow ? GOLD : '#ffffff', throwScore(far) * THROW_PTS));
    jumpMeter.result = null;
  } else if (r && r.t > 0) {
    if (!r.shown) { r.shown = true; showGlass(r.name ? throwLines(r.name, r.len, r.mult, r.record ? GOLD : '#ffffff', r.pts) : jumpLines(r.len, r.style, r.len >= state.bestJump - 1e-3 ? GOLD : '#ffffff', r.pts, r.calc.turns, r.calc.name)); }
    r.t -= dt;
    if (r.t <= 0) hideGlass();
  } else hideGlass();
}
export function updateHud(dt) {
  updateJumpMeter(dt);
  if (hudEl.hidden) return;
  // fps meter: real frames per second, refreshed twice a second
  fpsN++; fpsT += performance.now() - (updateHud.last || performance.now()); updateHud.last = performance.now();
  if (fpsT >= 500) {
    const f = Math.round(fpsN * 1000 / fpsT);
    fpsEl.textContent = f + ' fps';
    fpsEl.className = f >= 55 ? '' : f >= 35 ? 'mid' : 'low';
    fpsN = 0; fpsT = 0;
  }
  setLcd(hudScore, places(Math.floor(state.score), 5));
  const last = state.rounds[state.rounds.length - 1];
  hudBest.textContent = last ? `best ${bestRound()} · last ${last.s}` : 'no score yet';
  const left = Math.max(0, Math.ceil(state.clock));
  setLcd(hudTime, `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`);
  hudTime.classList.toggle('low', left <= 10);
  const hp = clamp(state.health, 0, 100);
  {
    const sp = Math.hypot(car.vel[0], car.vel[2]);
    setOdoKm(odoKm + sp * dt / 1000);
    // rev counter: same gear model as the engine sound (works muted too)
    let gi = dashGear;
    while (gi < GEARS.length - 1 && sp > GEARS[gi] * 0.95) gi++;
    while (gi > 0 && sp < GEARS[gi - 1] * 0.7) gi--;
    setDashGear(gi);
    const lo = gi ? GEARS[gi - 1] * 0.6 : 0;
    const frac = Math.min(1, Math.max(0, (sp - lo) / (GEARS[gi] - lo)));
    const gas = (down('arrowup', 'w', 'z') || touch.gas) && !car.dead ? 1 : 0;
    const rev = car.dead ? 0 : !car.contacts && gas ? 6.6 : 0.8 + 5.2 * Math.min(1, frac * 0.9 + gas * 0.1);
    const fwd = qRot(car.q, [0, 0, 1]);
    const backing = fwd[0] * car.vel[0] + fwd[2] * car.vel[2] < -0.5;
    window.Dash.update(dt, {
      kmh: sp * 3.6, rpm: rev, boost: car.boost / 100, energy: hp / 100,
      gear: car.dead ? '-' : backing ? 'R' : sp < 0.3 && !gas ? 'N' : String(gi + 1),
      boosting: car.boosting, hand: down(' ') || !!touch.hand, missile: state.roofOpen > 0, ammo: state.ammo, reload: state.reload,
      air: !car.contacts && !car.dead, odoKm,
    });
  }
}
