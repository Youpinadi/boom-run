// Keyboard, mouse, game controller and touch controls.
import { api } from './api.js';
import { clamp } from './math.js';
import { keys, state } from './state.js';
import { $, hudEl } from './dom.js';
import { repairCar, resetUpright, start } from './flow.js';

// Game controller (standard layout, Xbox names): RT gas, LT brake, left stick or d-pad steer, A boost,
// B handbrake, X or RB missile, LB slow motion (hold), Y repair, Start start / back on the wheels.
// It writes to the same state as the touch buttons, only when something changes, so it can share with them.
const padWas = {};
let padGp = null;
export function pollPad() {
  const all = navigator.getGamepads ? [...navigator.getGamepads()].filter((p) => p && p.connected && p.axes.length >= 2) : [];
  const gp = all.find((p) => p.mapping === 'standard') || all[0] || null;
  padGp = gp;
  const b = (i) => { const x = gp && gp.buttons[i]; return x ? Math.max(x.value, x.pressed ? 1 : 0) : 0; };
  const edge = (name, on) => { const was = !!padWas[name]; padWas[name] = on; return on === was ? 0 : on ? 1 : -1; };
  const hold = (name, on) => { if (edge(name, on)) touch[name] = on; };
  const inMenu = state.mode !== 'playing';
  // Start / A begins a run; that press of A must not also boost
  const go = edge('start', b(9) > 0.5), a = edge('a', b(0) > 0.5);
  if (inMenu ? go > 0 || a > 0 : go > 0) { api.ensureAudio(); if (inMenu) start(); else resetUpright(); padWas.aLock = inMenu; }
  if (b(0) < 0.5) padWas.aLock = false;
  hold('gas', b(7) > 0.06);
  touch.gasAmt = b(7) > 0.06 ? Math.min(1, b(7) * 1.08) : undefined;      // the trigger doses the throttle
  hold('brake', b(6) > 0.15);
  hold('boost', b(0) > 0.5 && !padWas.aLock);
  hold('hand', b(1) > 0.5);
  hold('fire', b(2) > 0.5 || b(5) > 0.5);
  const x = gp ? gp.axes[0] : 0, m = Math.max(0, (Math.abs(x) - 0.12) / 0.86);     // dead zone, finer near the middle
  const steer = b(15) > 0.5 ? 1 : b(14) > 0.5 ? -1 : Math.sign(x) * Math.min(1, Math.pow(m, 1.5));
  if (steer || padWas.steer) touch.steer = steer;
  padWas.steer = steer !== 0;
  // in flight only: stick (or d-pad) forward / back tips the nose
  const y = gp ? gp.axes[1] : 0;
  touch.pitch = b(12) > 0.5 ? 1 : b(13) > 0.5 ? -1 : Math.abs(y) > 0.25 ? -Math.sign(y) * Math.min(1, (Math.abs(y) - 0.25) / 0.65) : 0;
  const slow = edge('slow', b(4) > 0.5);
  if (slow > 0) { keys.enter = true; if (!inMenu) state.cineReq = state.t; }
  if (slow < 0) { keys.enter = false; state.cineRelease = true; }
  if (edge('fix', b(3) > 0.5) > 0 && state.mode !== 'menu') repairCar();
}
export function rumble(strong, weak, ms) {
  const v = padGp && padGp.vibrationActuator;
  if (!v || !v.playEffect || strong + weak < 0.05) return;
  try { const p = v.playEffect('dual-rumble', { duration: ms, strongMagnitude: clamp(strong, 0, 1), weakMagnitude: clamp(weak, 0, 1) }); if (p && p.catch) p.catch(() => {}); } catch (_) { /* no rumble on this pad */ }
}
const isDrive = (k) => ['arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'w', 'a', 's', 'd', 'z', 'q', ' ', 'shift'].includes(k);
// A key release can get lost: macOS keeps it to itself during a Cmd shortcut (Cmd+Shift+4 for a screenshot...), and
// the key would stay held, the car boosting by itself. So Cmd lets go of everything, and Shift is checked against
// what the browser says of it on every other key or mouse event.
const releaseAll = () => { for (const k in keys) keys[k] = false; };
const checkShift = (e) => { if (keys.shift && !e.shiftKey) keys.shift = false; };
for (const t of ['pointermove', 'pointerdown', 'wheel']) window.addEventListener(t, checkShift, { passive: true });
document.addEventListener('visibilitychange', releaseAll);
window.addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if (e.metaKey || k === 'meta') { releaseAll(); return; }
  if (k !== 'shift') checkShift(e);
  keys[k] = true;
  if (state.mode !== 'menu' && isDrive(k)) e.preventDefault();
  if (k === 'enter') {
    api.ensureAudio();
    if (state.mode !== 'playing') start();
  } else if (k === 'escape') {
    if (state.mode === 'playing') resetUpright(); else start();
  } else if (k === 'r' && (state.mode === 'playing' || state.mode === 'dead' || state.mode === 'over')) {
    repairCar();
  }
  if (k === 'f') e.preventDefault();
  if (k === 'enter' && !e.repeat && state.mode === 'playing') state.cineReq = state.t;   // Enter held in the air: slow-motion replay of the jump
});
window.addEventListener('keyup', (e) => { const k = e.key.toLowerCase(); keys[k] = false; checkShift(e); if (k === 'meta') releaseAll(); if (k === 'enter') state.cineRelease = true; });
window.addEventListener('blur', releaseAll);
$('startBtn').addEventListener('click', () => { api.ensureAudio(); start(); });

export const down = (...ks) => ks.some((k) => keys[k]);

export const touch = { steer: 0, gas: false, brake: false, hand: false, boost: false, fire: false };
if (api.mobile) {
  document.body.classList.add('touch');
  const ui = document.createElement('div');
  ui.id = 'touchUI';
  ui.innerHTML = `
    <div class="t-steer" id="tSteer"><div class="t-base"><div class="t-knob"></div></div><span>STEER</span></div>
    <button class="t-btn t-brake" data-k="brake">BRAKE</button>
    <button class="t-btn t-gas" data-k="gas">GAS</button>
    <button class="t-btn t-drift" data-k="hand">DRIFT</button>
    <button class="t-btn t-boost" data-k="boost">BOOST</button>
    <button class="t-btn t-fire" data-k="fire">FIRE</button>
    <button class="t-small t-menu" id="tMenu">☰</button>
    <button class="t-small t-reset" id="tReset">⟲</button>`;
  hudEl.appendChild(ui);

  const pad = ui.querySelector('#tSteer'), base = pad.querySelector('.t-base'), knob = pad.querySelector('.t-knob');
  let pid = null, x0 = 0;
  const R = 64;
  pad.addEventListener('pointerdown', (e) => {
    pid = e.pointerId; x0 = e.clientX;
    try { pad.setPointerCapture(pid); } catch (_) { /* synthetic or already released pointer */ }
    const r = pad.getBoundingClientRect();
    base.style.left = (e.clientX - r.left) + 'px';
    base.style.top = (e.clientY - r.top) + 'px';
    pad.classList.add('on');
    e.preventDefault();
  });
  pad.addEventListener('pointermove', (e) => {
    if (e.pointerId !== pid) return;
    const dx = clamp(e.clientX - x0, -R, R);
    knob.style.transform = `translate(${dx}px, 0)`;
    const v = dx / R;
    touch.steer = Math.sign(v) * Math.min(1, Math.abs(v) * 1.15);
  });
  const endSteer = (e) => {
    if (e.pointerId !== pid) return;
    pid = null; touch.steer = 0;
    knob.style.transform = 'translate(0, 0)';
    pad.classList.remove('on');
  };
  pad.addEventListener('pointerup', endSteer);
  pad.addEventListener('pointercancel', endSteer);

  ui.querySelectorAll('.t-btn').forEach((b) => {
    const k = b.dataset.k;
    const on = (e) => { if (k === 'hand') state.cineReq = state.t; touch[k] = true; b.classList.add('on'); try { b.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ } e.preventDefault(); };
    const off = () => { if (k === 'hand' && touch[k]) state.cineRelease = true; touch[k] = false; b.classList.remove('on'); };
    b.addEventListener('pointerdown', on);
    b.addEventListener('pointerup', off);
    b.addEventListener('pointercancel', off);
    b.addEventListener('lostpointercapture', off);
  });
  ui.querySelector('#tMenu').addEventListener('click', () => { if (state.mode === 'playing') resetUpright(); else start(); });
  ui.querySelector('#tReset').addEventListener('click', () => { if (state.mode !== 'menu') repairCar(); });
  // Long-press / double-tap zoom and context menus off
  document.addEventListener('contextmenu', (e) => e.preventDefault());
  document.addEventListener('dblclick', (e) => e.preventDefault(), { passive: false });
  document.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });
}
