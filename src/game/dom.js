// HUD elements, messages and overlays.
import { api } from './api.js';

export const $ = (id) => document.getElementById(id);
export const hudEl = $('hud'), overlay = $('overlay');
export const hudScore = $('hudScore'), hudBest = $('hudBest'), hudTime = $('hudTime');
const hudPopup = $('hudPopup');
$('dashSlot').appendChild(window.Dash.root);
{ const k = document.querySelector('#hud .hud-keys'); if (k) { window.Dash.keys.innerHTML = k.innerHTML.split(' · ').join('<br>'); k.remove(); } }
export let odoKm = 0;
export const setOdoKm = (v) => { odoKm = v; };
export const hudBal = $('hudBal'), hudBalNeedle = $('hudBalNeedle');

export function showOverlay() {
  overlay.hidden = false;
  $('ovTitle').textContent = 'BOOM RUN';
  $('ovText').innerHTML = 'Drive through a battlefield of <b>explosions</b>.<br>Fire <b>missiles</b> (F), hit the <b>ramps</b> at speed<br>for airtime and stunt points.';
  $('startBtn').textContent = api.mobile ? 'Tap to start' : 'Start (Enter)';
}

export function popup(text, long = false) {
  hudPopup.textContent = text;
  hudPopup.classList.remove('show');
  hudPopup.classList.toggle('long', long);
  void hudPopup.offsetWidth; // restart the CSS animation
  hudPopup.classList.add('show');
}
