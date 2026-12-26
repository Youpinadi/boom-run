// The sound of stone: a short dry crack, a few resonances set by the rock's size, and a thud for the big ones.
import { api } from './api.js';
import { clamp, rand } from './math.js';
import { car } from './state.js';

let last = 0, noise = null;
export function stoneHit(p, k, r) {
  const ctx = api.audio();
  if (!ctx || !api.soundOn() || ctx.state !== 'running') return;
  const t = ctx.currentTime;
  if (t - last < 0.025) return;
  const d = Math.hypot(p[0] - car.pos[0], p[1] - car.pos[1], p[2] - car.pos[2]);
  const vol = 0.5 * k * clamp(0.35 + r, 0.35, 1.2) * 12 / (12 + d);
  if (vol < 0.012) return;
  last = t;
  if (!noise) {
    noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const a = noise.getChannelData(0);
    for (let i = 0; i < a.length; i++) a[i] = Math.random() * 2 - 1;
  }
  const out = ctx.createGain(), far = ctx.createBiquadFilter();
  far.type = 'lowpass'; far.frequency.value = clamp(14000 * 14 / (14 + d), 900, 14000);
  out.gain.value = vol;
  const pan = ctx.createStereoPanner(), h = car.camDir || [0, 0, 1];
  pan.pan.value = clamp(((p[2] - car.pos[2]) * h[0] - (p[0] - car.pos[0]) * h[2]) / (d + 6), -0.8, 0.8);
  out.connect(far).connect(pan).connect(ctx.gameOut || ctx.destination);
  const burst = (type, f, q, g, dec, at = 0) => {
    const s = ctx.createBufferSource(), b = ctx.createBiquadFilter(), a = ctx.createGain();
    s.buffer = noise; b.type = type; b.frequency.value = f; b.Q.value = q;
    a.gain.setValueAtTime(g, t + at); a.gain.exponentialRampToValueAtTime(0.0001, t + at + dec);
    s.connect(b).connect(a).connect(out);
    s.start(t + at, Math.random() * 0.6); s.stop(t + at + dec + 0.02);
  };
  const f0 = clamp(420 / (r + 0.12), 260, 2600) * rand(0.88, 1.12);
  burst('highpass', 2500, 0.7, 0.9, 0.018);
  for (const [m, g] of [[1, 5], [1.73, 3], [2.61, 1.8]]) burst('bandpass', f0 * m, 14, g, 0.05 + 0.08 * Math.min(1, r));
  // grit falling back
  for (let i = 0; i < 2 + 4 * k; i++) burst('bandpass', rand(1800, 5200), 6, rand(0.2, 0.7) * k, 0.03, rand(0.04, 0.28));
  if (r > 0.22) {
    const o = ctx.createOscillator(), a = ctx.createGain();
    o.frequency.setValueAtTime(clamp(60 / r, 50, 150), t); o.frequency.exponentialRampToValueAtTime(34, t + 0.16);
    a.gain.setValueAtTime(1.6 * k, t); a.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);
    o.connect(a).connect(out); o.start(t); o.stop(t + 0.26);
  }
}
