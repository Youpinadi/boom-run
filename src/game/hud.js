// Score, jump meter and dashboard updates.
import { clamp, qRot } from './math.js';
import { car, state } from './state.js';
import { $, hudBal, hudBalNeedle, hudBest, hudEl, hudScore, hudTime, odoKm, setOdoKm } from './dom.js';
import { down, touch } from './input.js';
import { countTurns } from './air.js';
import { bestRound } from './flow.js';
import { GEARS, dashGear, setDashGear } from './engine-sound.js';
import { bars } from './camera.js';

const fpsEl = $('fpsMeter');
let fpsN = 0, fpsT = 0;
// Jump meter: live distance from the takeoff point while airborne, frozen result after the landing
export const jumpMeter = { el: null, result: null };
const meterText = (mult, d) => `<span>${d.toFixed(1)}<small> m</small></span>${mult > 0 ? ` <span class="jm-n">×${mult.toFixed(1)}</span>` : ''}`;
try { state.bestJump = +(localStorage.getItem('boomrun.bestJump') || 0); } catch (e) { /* storage blocked */ }
function updateJumpMeter(dt) {
  if (!jumpMeter.el) {
    const el = document.createElement('div');
    el.id = 'jumpMeter';
    el.innerHTML = '<div class="jm-len">0.0<small> m</small></div><div class="jm-sub"></div><div class="jm-best"></div>';
    document.body.appendChild(el);   // outside #hud: stays visible during the slow-motion replay
    jumpMeter.el = el; jumpMeter.len = el.querySelector('.jm-len'); jumpMeter.sub = el.querySelector('.jm-sub'); jumpMeter.best = el.querySelector('.jm-best');
  }
  const a = car.air, el = jumpMeter.el;
  const best = state.bestJump ? `record ${state.bestJump.toFixed(1)} m` : '';
  if (a && a.t > 0.25 && a.landing === undefined && !car.grounded) {
    const d = Math.hypot(car.pos[0] - a.x0, car.pos[2] - a.z0);
    const { mult } = countTurns(a);   // live: "×1.4 31.4 m"
    jumpMeter.len.innerHTML = meterText(mult, d);
    jumpMeter.sub.textContent = `↑ ${(a.hmax || 0).toFixed(1)} m · ${a.t.toFixed(1)} s`;
    jumpMeter.best.textContent = best;
    el.className = 'on' + (state.bestJump && d > state.bestJump ? ' rec' : '');
    jumpMeter.result = null;
  } else if (jumpMeter.result && jumpMeter.result.t > 0) {
    const r = jumpMeter.result;
    r.t -= dt;
    if (r.shown !== true) {
      r.shown = true;
      if (r.ok) jumpMeter.len.innerHTML = meterText(r.mult, r.len);
      else jumpMeter.len.innerHTML = 'X';
      jumpMeter.sub.textContent = r.ok ? 'jump length' : 'not counted';
      jumpMeter.best.textContent = best;
      el.className = 'on ' + (r.ok ? (r.len >= state.bestJump - 1e-3 ? 'rec done' : 'done') : 'fail');
    }
    if (r.t <= 0) el.className = '';
  } else if (el.classList.contains('on') && !(jumpMeter.result && jumpMeter.result.t > 0)) {
    el.className = '';
  }
}
export function updateHud(dt) {
  updateJumpMeter(dt);
  // In slow motion the meter moves to the side, stacked in a column, out of the shot. It stays there
  // until it fades, so it doesn't hop back to the middle on landing.
  if (jumpMeter.el) {
    // (it blinks off for a moment between touchdown and the result: not a real fade)
    jumpMeter.off = jumpMeter.el.classList.contains('on') ? 0 : (jumpMeter.off || 0) + dt;
    if (bars.classList.contains('on')) jumpMeter.side = true;
    else if (jumpMeter.off > 0.6) jumpMeter.side = false;
    jumpMeter.el.classList.toggle('side', !!jumpMeter.side);
  }
  if (hudEl.hidden) return;
  // fps meter: real frames per second, refreshed twice a second
  fpsN++; fpsT += performance.now() - (updateHud.last || performance.now()); updateHud.last = performance.now();
  if (fpsT >= 500) {
    const f = Math.round(fpsN * 1000 / fpsT);
    fpsEl.textContent = f + ' fps';
    fpsEl.className = f >= 55 ? '' : f >= 35 ? 'mid' : 'low';
    fpsN = 0; fpsT = 0;
  }
  hudScore.textContent = Math.floor(state.score);
  const last = state.rounds[state.rounds.length - 1];
  hudBest.textContent = last ? `best ${bestRound()} · last ${last.s}` : 'no score yet';
  const left = Math.max(0, Math.ceil(state.clock));
  hudTime.textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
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
      boosting: car.boosting, hand: down(' ') || !!touch.hand, missile: state.roofOpen > 0,
      air: !car.contacts && !car.dead, odoKm,
    });
  }
  // two-wheel balance meter
  const balShow = !!car.balOn && state.mode === 'playing';
  hudBal.classList.toggle('on', balShow);
  if (balShow) {
    const b = clamp(car.bal, -1, 1);
    hudBalNeedle.style.left = `${50 + b * 50}%`;
    hudBalNeedle.classList.toggle('danger', Math.abs(b) > 0.7);
  }
  if (car.twoFail && car.failT < 0.05 && state.mode === 'playing') hudBal.classList.add('fail');
  else if (!car.twoFail) hudBal.classList.remove('fail');
}
