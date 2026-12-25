// HUD elements, messages and overlays.
import { api } from './api.js';
import { state } from './state.js';

export const $ = (id) => document.getElementById(id);
export const hudEl = $('hud'), overlay = $('overlay');
export const hudScore = $('hudScore'), hudBest = $('hudBest');
const hudPopup = $('hudPopup');
$('dashSlot').appendChild(window.Dash.root);
{ const k = document.querySelector('#hud .hud-keys'); if (k) { window.Dash.keys.innerHTML = k.innerHTML.split(' · ').join('<br>'); k.remove(); } }
export let odoKm = 0;
export const setOdoKm = (v) => { odoKm = v; };
export const hudBal = $('hudBal'), hudBalNeedle = $('hudBalNeedle');

export function showOverlay(kind, final = 0, record = false) {
  overlay.hidden = false;
  $('ovTitle').textContent = kind === 'menu' ? 'BOOM RUN' : 'WRECKED';
  $('ovText').innerHTML = kind === 'menu'
    ? 'Drive through a battlefield of <b>explosions</b>.<br>Fire <b>missiles</b> (F / click), hit the <b>ramps</b> at speed<br>for airtime and stunt points.'
    : `Score <b>${final}</b>${record ? ' · <span class="rec">new record!</span>' : ''}<br>Best ${state.best} · survived ${state.t.toFixed(1)} s`;
  $('startBtn').textContent = api.mobile ? (kind === 'menu' ? 'Tap to start' : 'Retry') : (kind === 'menu' ? 'Start (Enter)' : 'Retry (Enter)');
}

export function popup(text) {
  hudPopup.textContent = text;
  hudPopup.classList.remove('show');
  void hudPopup.offsetWidth; // restart the CSS animation
  hudPopup.classList.add('show');
}
