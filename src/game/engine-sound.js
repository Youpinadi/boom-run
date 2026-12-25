// Engine, exhaust, turbo and rolling sounds.
import { api } from './api.js';
import { clamp, rand } from './math.js';
import { ROAD_HW, roadSD } from './world.js';
import { car, state } from './state.js';
import { down, touch } from './input.js';
import { loadSfx } from './crash-sound.js';
import { slipAmount } from './tires.js';
import { timeK } from './camera.js';

export let engine = null;
// Engine: a warm, low burble instead of a buzzy saw. Sine + triangle sub + a soft harmonic, gently
// saturated, low-passed, with a slow amplitude wobble (cylinder firing) and simulated gear changes.
// Engine recordings: one car held at steady speeds (firing frequency of each loop, Hz). They are crossfaded and
// pitched by engine speed, as racing games do; played a little low, for a heavier car.
const ENG = { idle: 35.3, mid: 81, midhigh: 132, high: 209.7 }, ENG_PITCH = 0.8;
const engBuf = {};
function loadEngine(ctx) {
  if (engBuf.asked) return;
  engBuf.asked = true;
  const get = (n, tries) => fetch(`assets/sfx/engine/${n}.wav`).then((r) => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
    .then((ab) => ctx.decodeAudioData(ab)).then((b) => { engBuf[n] = b; })
    .catch(() => { if (tries < 3) setTimeout(() => get(n, tries + 1), 400 * (tries + 1)); });
  for (const n of [...Object.keys(ENG), 'gravel']) get(n, 0);
}
// Loops -> tone that opens with the throttle -> warmth -> exhaust resonance -> engine.g
function engineLoops(e) {
  const ctx = e.ctx, names = Object.keys(ENG);
  if (e.loops || !names.every((n) => engBuf[n])) return;
  const sum = ctx.createGain(), lp = ctx.createBiquadFilter(), sh = ctx.createWaveShaper(), body = ctx.createBiquadFilter(), cut = ctx.createGain();
  lp.type = 'lowpass'; lp.frequency.value = 900; lp.Q.value = 0.6;
  const c = new Float32Array(1024);
  for (let k = 0; k < 1024; k++) { const x = k / 511.5 - 1; c[k] = Math.tanh(1.6 * x) / 1.6; }
  sh.curve = c; sh.oversample = '2x';
  body.type = 'peaking'; body.frequency.value = 105; body.Q.value = 0.9; body.gain.value = 5;
  sum.connect(lp).connect(sh).connect(body).connect(cut).connect(e.g);
  e.loops = names.map((n) => {
    const src = ctx.createBufferSource(), g = ctx.createGain();
    src.buffer = engBuf[n]; src.loop = true; g.gain.value = 0;
    src.connect(g).connect(sum); src.start(0, Math.random() * src.buffer.duration);
    return { f: ENG[n], src, g };
  });
  e.tone = lp; e.cut = cut; e.exhaust = body; e.rpm = 0;
}
// Tires rolling on the ground: gravel recording, bright off-road, dull and quiet on asphalt
function rollLoop(e) {
  if (e.roll || !engBuf.gravel) return;
  const ctx = e.ctx, src = ctx.createBufferSource(), lp = ctx.createBiquadFilter(), g = ctx.createGain();
  src.buffer = engBuf.gravel; src.loop = true; lp.type = 'lowpass'; lp.frequency.value = 500; g.gain.value = 0;
  src.connect(lp).connect(g).connect((ctx.gameOut || ctx.destination)); src.start();
  const wind = ctx.createBufferSource(), wf = ctx.createBiquadFilter(), wg = ctx.createGain();
  wind.buffer = e.white.buffer; wind.loop = true; wf.type = 'bandpass'; wf.frequency.value = 500; wf.Q.value = 0.4; wg.gain.value = 0;
  wind.connect(wf).connect(wg).connect((ctx.gameOut || ctx.destination)); wind.start();
  e.roll = { src, lp, g, wind, wf, wg };
}
// Unburnt fuel popping in the exhaust when lifting off at high revs
function exhaustPop(e, t, v) {
  const ctx = e.ctx, src = ctx.createBufferSource(), bp = ctx.createBiquadFilter(), g = ctx.createGain();
  src.buffer = e.white.buffer; bp.type = 'bandpass'; bp.frequency.value = rand(260, 620); bp.Q.value = 0.8;
  g.gain.setValueAtTime(v, t); g.gain.exponentialRampToValueAtTime(0.0001, t + rand(0.035, 0.08));
  src.connect(bp).connect(g).connect(e.exhaust); src.start(t, Math.random() * 0.8); src.stop(t + 0.1);
}
export function startEngine() {
  const ctx = api.audio();
  if (!ctx || engine) return;
  loadEngine(ctx);
  loadSfx(ctx);   // fetch crash samples and prebuild the reverb bus while driving, not on the first hit
  const mk = (type) => { const o = ctx.createOscillator(); o.type = type; return o; };
  const osc = mk('sine'), osc2 = mk('triangle'), osc3 = mk('sine');
  const g1 = ctx.createGain(), g2 = ctx.createGain(), g3 = ctx.createGain();
  g1.gain.value = 0.55; g2.gain.value = 0.7; g3.gain.value = 0.12;
  const shaper = ctx.createWaveShaper();
  const curve = new Float32Array(1024);
  for (let k = 0; k < 1024; k++) { const x = k / 511.5 - 1; curve[k] = Math.tanh(1.8 * x) / Math.tanh(1.8); }
  shaper.curve = curve;
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass'; lp.Q.value = 0.9; lp.frequency.value = 260;
  const burble = ctx.createGain();                     // amplitude wobble from the firing order
  burble.gain.value = 1;
  const lfo = mk('sine');
  const lfoG = ctx.createGain(); lfoG.gain.value = 0.25;
  lfo.connect(lfoG).connect(burble.gain);
  const g = ctx.createGain();
  g.gain.value = 0.0;
  osc.connect(g1).connect(shaper); osc2.connect(g2).connect(shaper); osc3.connect(g3).connect(shaper);
  const syn = ctx.createGain(); syn.gain.value = 0.25;   // synth voice: stands in until the recordings are loaded, then only a low weight
  shaper.connect(lp).connect(burble).connect(syn).connect(g).connect((ctx.gameOut || ctx.destination));
  osc.start(); osc2.start(); osc3.start(); lfo.start();
  // tire noise: soft brown noise, low band: a scrub, not a shriek
  const nbuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  const nd = nbuf.getChannelData(0);
  let last = 0;
  for (let k = 0; k < nd.length; k++) { last = last * 0.9 + (Math.random() * 2 - 1) * 0.35; nd[k] = last; }
  const noise = ctx.createBufferSource();
  noise.buffer = nbuf;
  noise.loop = true;
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass'; bp.frequency.value = 700; bp.Q.value = 1.1;
  const sg = ctx.createGain();
  sg.gain.value = 0;
  noise.connect(bp).connect(sg).connect((ctx.gameOut || ctx.destination));
  noise.start();
  // metal scrape: the body grinding along the ground (roof slides, side slides, a wreck being dragged)
  const sbp = ctx.createBiquadFilter();
  sbp.type = 'bandpass'; sbp.frequency.value = 1700; sbp.Q.value = 3;
  const sbp2 = ctx.createBiquadFilter();
  sbp2.type = 'bandpass'; sbp2.frequency.value = 3100; sbp2.Q.value = 6;
  const scrG = ctx.createGain(); scrG.gain.value = 0;
  const jit = ctx.createOscillator(); jit.type = 'square'; jit.frequency.value = 31;
  const jitG = ctx.createGain(); jitG.gain.value = 0;
  jit.connect(jitG).connect(scrG.gain);
  const white = ctx.createBufferSource();
  const wb = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
  const wd = wb.getChannelData(0);
  for (let k = 0; k < wd.length; k++) wd[k] = Math.random() * 2 - 1;
  white.buffer = wb; white.loop = true;
  white.connect(sbp).connect(scrG); white.connect(sbp2).connect(scrG);
  const scrLp = ctx.createBiquadFilter(); scrLp.type = 'lowpass'; scrLp.frequency.value = 4200;
  scrG.connect(scrLp).connect((ctx.gameOut || ctx.destination));
  white.start(); jit.start();
  // TURBO: a smooth, airy rush. Mostly filtered air, a warm soft tone that glides up with the
  // spool and a faint clean turbine whistle on top; no resonance, wobble or buzz
  const pd1 = mk('sine'), pd2 = mk('triangle'), pdSub = mk('sine');
  pd1.frequency.value = 110; pd2.frequency.value = 110.9; pdSub.frequency.value = 55;
  const pdMix = ctx.createGain(); pdMix.gain.value = 1;
  const subG = ctx.createGain(); subG.gain.value = 0.5;
  pd1.connect(pdMix); pd2.connect(pdMix); pdSub.connect(subG).connect(pdMix);
  const pdF = ctx.createBiquadFilter(); pdF.type = 'lowpass'; pdF.Q.value = 0.5; pdF.frequency.value = 400;
  const wob = mk('sine'); wob.frequency.value = 5.5;
  const wobG = ctx.createGain(); wobG.gain.value = 0;
  wob.connect(wobG).connect(pdF.frequency);
  const twG = ctx.createGain(); twG.gain.value = 0;
  pdMix.connect(pdF).connect(twG);
  const ring = mk('sine'), ringMod = mk('sine');
  ring.frequency.value = 1800; ringMod.frequency.value = 37;
  const ringDepth = ctx.createGain(); ringDepth.gain.value = 0;
  ringMod.connect(ringDepth).connect(ring.frequency);
  const ringG = ctx.createGain(); ringG.gain.value = 0;
  ring.connect(ringG);
  const hissBp = ctx.createBiquadFilter(); hissBp.type = 'bandpass'; hissBp.frequency.value = 1500; hissBp.Q.value = 0.55;
  const hissG = ctx.createGain(); hissG.gain.value = 0;
  white.connect(hissBp).connect(hissG);
  const roarG = ctx.createGain(); roarG.gain.value = 0;   // (kept for the API; the drone covers the low end)
  // a short stereo echo gives it space
  const tOut = ctx.createGain(); tOut.gain.value = 1;
  const tLp = ctx.createBiquadFilter(); tLp.type = 'lowpass'; tLp.frequency.value = 5000;
  const dl = ctx.createDelay(0.5); dl.delayTime.value = 0.11;
  const dlG = ctx.createGain(); dlG.gain.value = 0.14;
  const dlPan = ctx.createStereoPanner(); dlPan.pan.value = 0.5;
  twG.connect(tLp); ringG.connect(tLp); hissG.connect(tLp);
  tLp.connect(tOut).connect((ctx.gameOut || ctx.destination));
  tLp.connect(dl).connect(dlG).connect(dlPan).connect((ctx.gameOut || ctx.destination));
  dlG.connect(dl);
  pd1.start(); pd2.start(); pdSub.start(); wob.start(); ring.start(); ringMod.start();
  const tw1 = pd1, tw2 = pd2;
  engine = { syn, osc, osc2, osc3, lfo, lp, g, ctx, noise, sg, bp, gear: 0, white, jit, scrG, jitG, sbp, sbp2,
    tw1, tw2, twG, hissG, hissBp, roarG, spool: 0, wasBoost: false, pdSub, pdF, wobG, ring, ringDepth, ringG, wob, ringMod };
}
// Blow-off valve: a sharp "pssh" of released air (bandpass noise sweeping down),
// sometimes with a compressor-surge flutter ("stu-tu-tu")
export function roofClunk(v) {
  const ctx = api.audio();
  if (!ctx || !api.soundOn() || ctx.state !== 'running') return;
  const t0 = ctx.currentTime, out = ctx.createGain();
  out.gain.value = 0.18 * v; out.connect((ctx.gameOut || ctx.destination));
  const nb = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.35), ctx.sampleRate), d = nb.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1);
  const n = ctx.createBufferSource(); n.buffer = nb;
  const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 3;
  bp.frequency.setValueAtTime(700, t0); bp.frequency.linearRampToValueAtTime(1300, t0 + 0.25);
  const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t0);
  g.gain.linearRampToValueAtTime(0.25, t0 + 0.03); g.gain.linearRampToValueAtTime(0.12, t0 + 0.24); g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.34);
  n.connect(bp).connect(g).connect(out); n.start(t0);
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 900;
  const n2 = ctx.createBufferSource(); n2.buffer = nb;
  const g2 = ctx.createGain(); g2.gain.setValueAtTime(0.0001, t0 + 0.28);
  g2.gain.exponentialRampToValueAtTime(1.0, t0 + 0.29); g2.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.34);
  n2.connect(lp).connect(g2).connect(out); n2.start(t0);
}
// Engage: a soft swelling whoosh with a gentle upward glide
function boostEngage() {
  const ctx = engine.ctx, t = ctx.currentTime;
  const src = ctx.createBufferSource(); src.buffer = engine.white.buffer;
  const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 0.7;
  bp.frequency.setValueAtTime(400, t); bp.frequency.exponentialRampToValueAtTime(2200, t + 0.45);
  const ng = ctx.createGain();
  ng.gain.setValueAtTime(0.0001, t); ng.gain.linearRampToValueAtTime(0.05, t + 0.25); ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.8);
  src.connect(bp).connect(ng).connect((ctx.gameOut || ctx.destination));
  const o = ctx.createOscillator(); o.type = 'sine';
  o.frequency.setValueAtTime(220, t); o.frequency.exponentialRampToValueAtTime(440, t + 0.5);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.025, t + 0.15); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.7);
  o.connect(g).connect((ctx.gameOut || ctx.destination));
  src.start(t); src.stop(t + 0.85); o.start(t); o.stop(t + 0.75);
}
// Release: a soft exhale, a little air easing out and the tone gliding back down
export function blowOff(pressure) {
  const ctx = engine.ctx, t = ctx.currentTime;
  const peak = 0.035 * (0.5 + 0.5 * pressure);
  const src = ctx.createBufferSource(); src.buffer = engine.white.buffer;
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 0.5;
  lp.frequency.setValueAtTime(2400, t); lp.frequency.exponentialRampToValueAtTime(400, t + 0.6);
  const ng = ctx.createGain();
  ng.gain.setValueAtTime(0.0001, t); ng.gain.linearRampToValueAtTime(peak, t + 0.04); ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.65);
  src.connect(lp).connect(ng);
  const o = ctx.createOscillator(); o.type = 'sine';
  o.frequency.setValueAtTime(420, t); o.frequency.exponentialRampToValueAtTime(180, t + 0.5);
  const g = ctx.createGain();
  g.gain.setValueAtTime(peak * 0.5, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
  o.connect(g);
  const pn = ctx.createStereoPanner(); pn.pan.value = rand(-0.1, 0.1);
  ng.connect(pn); g.connect(pn); pn.connect((ctx.gameOut || ctx.destination));
  src.start(t, Math.random() * 0.5); src.stop(t + 0.7); o.start(t); o.stop(t + 0.55);
}

export function stopEngine() {
  if (!engine) return;
  const e = engine;
  engine = null;
  if (e.roll) for (const k of ['g', 'wg']) e.roll[k].gain.setTargetAtTime(0, e.ctx.currentTime, 0.05);
  setTimeout(() => { for (const l of e.loops || []) l.src.stop(); if (e.roll) { e.roll.src.stop(); e.roll.wind.stop(); } }, 600);
  e.g.gain.setTargetAtTime(0, e.ctx.currentTime, 0.1);
  e.sg.gain.setTargetAtTime(0, e.ctx.currentTime, 0.05);
  e.scrG.gain.setTargetAtTime(0, e.ctx.currentTime, 0.05);
  e.twG.gain.setTargetAtTime(0, e.ctx.currentTime, 0.05);
  if (e.skid) { e.skid.g.gain.setTargetAtTime(0, e.ctx.currentTime, 0.05); setTimeout(() => e.skid.src.stop(), 500); }
  e.hissG.gain.setTargetAtTime(0, e.ctx.currentTime, 0.05);
  e.roarG.gain.setTargetAtTime(0, e.ctx.currentTime, 0.05);
  setTimeout(() => { e.osc.stop(); e.osc2.stop(); e.osc3.stop(); e.lfo.stop(); e.noise.stop(); e.white.stop(); e.jit.stop(); e.tw1.stop(); e.tw2.stop(); e.pdSub.stop(); e.ring.stop(); e.wob.stop(); e.ringMod.stop(); e.ringG.gain.value = 0; }, 500);
  e.ringG.gain.setTargetAtTime(0, e.ctx.currentTime, 0.05);
}
export const GEARS = [9, 17, 26, 37, 50, 66, 90];   // top speed of each gear, m/s
export let dashGear = 0;
export const setDashGear = (v) => { dashGear = v; };
export function updateEngine() {
  if (!engine && state.mode === 'playing' && api.soundOn() && api.audio()) startEngine();   // sound switched on later
  if (!engine) return;
  const sp = Math.hypot(car.vel[0], car.vel[2]);
  const gas = (down('arrowup', 'w', 'z') || touch.gas) && !car.dead ? 1 : 0;
  // gear: shift up near the top of a gear, down when well below it
  let gi = engine.gear;
  while (gi < GEARS.length - 1 && sp > GEARS[gi] * 0.95) gi++;
  while (gi > 0 && sp < GEARS[gi - 1] * 0.7) gi--;
  const shifted = gi - engine.gear;
  engine.gear = gi;
  const lo = gi ? GEARS[gi - 1] * 0.6 : 0;
  const frac = Math.min(1, Math.max(0, (sp - lo) / (GEARS[gi] - lo)));
  const airborne = !car.contacts;
  const rev = airborne && gas ? 1 : Math.min(1, frac * 0.85 + gas * 0.15);
  const t = engine.ctx.currentTime;
  const on = api.soundOn() && !car.dead;
  engineLoops(engine); rollLoop(engine);
  // crankshaft inertia: revs climb fast under throttle, faster still in the air, and fall more slowly
  const now = performance.now(), dtE = Math.min(0.1, (now - (engine.last || now)) / 1000);
  engine.last = now;
  const want = car.dead ? 0 : rev;
  engine.rpm = (engine.rpm || 0) + (want - (engine.rpm || 0)) * (1 - Math.exp(-dtE * (want > (engine.rpm || 0) ? 7 : shifted ? 30 : 4.5)));
  const slowF = Math.max(0.45, Math.sqrt(timeK));     // drops with slow motion
  const limiter = airborne && gas && engine.rpm > 0.94 ? 0.96 + 0.04 * Math.sign(Math.sin(now * 0.09)) : 1;   // bouncing off the rev limiter
  const f = (30 + Math.pow(engine.rpm, 1.1) * 138) * limiter * slowF;                                   // firing frequency, Hz
  engine.load = (engine.load || 0) + (gas - (engine.load || 0)) * (1 - Math.exp(-dtE * 12));
  const load = engine.load, boostK = car.boosting ? 1 : 0;
  if (engine.loops) {
    const L = engine.loops, x = Math.log(f / ENG_PITCH / slowF);
    L.forEach((l, i) => {
      const a = i ? Math.log(L[i - 1].f) : -9, b = Math.log(l.f), c = i < L.length - 1 ? Math.log(L[i + 1].f) : 99;
      const w = x < b ? (i ? clamp((x - a) / (b - a), 0, 1) : 1) : (i < L.length - 1 ? clamp((c - x) / (c - b), 0, 1) : 1);
      l.g.gain.setTargetAtTime(Math.sin(w * Math.PI / 2), t, 0.03);
      l.src.playbackRate.setTargetAtTime(f / l.f, t, 0.025);
    });
    // throttle opens the sound up; lifting off makes it dull and quiet
    engine.tone.frequency.setTargetAtTime(500 + engine.rpm * 1500 + load * (1400 + engine.rpm * 5200) + boostK * 1500, t, 0.05);
    if (shifted > 0 && gas && on) {        // gear change: the drive cuts for an instant, then bites again
      const c = engine.cut.gain;
      c.cancelScheduledValues(t); c.setTargetAtTime(0.25, t, 0.012); c.setTargetAtTime(1.15, t + 0.09, 0.02); c.setTargetAtTime(1, t + 0.2, 0.08);
    }
    if (engine.wasGas && !gas && engine.rpm > 0.55 && on) {
      const n = 2 + Math.floor(Math.random() * 4);
      for (let k = 0, at = t + 0.08; k < n; k++, at += rand(0.05, 0.16)) exhaustPop(engine, at, rand(0.25, 0.6) * engine.rpm);
    }
    engine.wasGas = gas;
    engine.syn.gain.setTargetAtTime(0.09 + 0.05 * load, t, 0.1);
  }
  engine.osc.frequency.setTargetAtTime(f, t, 0.03);
  engine.osc2.frequency.setTargetAtTime(f * 0.5, t, 0.03);
  engine.osc3.frequency.setTargetAtTime(f * 2.01, t, 0.03);
  engine.lfo.frequency.setTargetAtTime(f / 4, t, 0.06);
  engine.lp.frequency.setTargetAtTime(engine.loops ? 160 : 170 + rev * 380 + gas * 220, t, 0.08);
  if (!(engine.duckUntil > t)) engine.g.gain.setTargetAtTime(on ? 0.3 + 0.12 * engine.rpm + load * (0.22 + 0.16 * engine.rpm) + boostK * 0.08 : 0, t, 0.06);   // not while ducked under a crash
  if (engine.roll) {
    const r = engine.roll, onRoad = Math.abs(roadSD(car.pos[0], car.pos[2])) < ROAD_HW, k = on && car.contacts ? Math.min(1, sp / 28) * car.contacts / 4 : 0;
    r.g.gain.setTargetAtTime(k * (onRoad ? 0.16 : 0.42), t, 0.06);
    r.lp.frequency.setTargetAtTime((onRoad ? 380 : 1800) + sp * (onRoad ? 14 : 130), t, 0.08);
    r.src.playbackRate.setTargetAtTime((0.7 + Math.min(0.55, sp / 80)) * slowF, t, 0.1);
    r.wg.gain.setTargetAtTime(on ? Math.min(0.07, sp * sp / 45000) : 0, t, 0.15);
    r.wf.frequency.setTargetAtTime(300 + sp * 14, t, 0.15);
  }
  const scrub = Math.min(1, slipAmount * slipAmount) * Math.min(1, sp / 6);
  // real tire screech recording, looped on its sustained middle part
  if (!engine.skid && api.rec('skid1')) {
    const ctx = engine.ctx;
    const src = ctx.createBufferSource(); src.buffer = api.rec('skid1'); src.loop = true;
    src.loopStart = 0.35; src.loopEnd = 1.05;
    const g = ctx.createGain(); g.gain.value = 0;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 6000;
    src.connect(lp).connect(g).connect((ctx.gameOut || ctx.destination));
    src.start(0, 0.35);
    engine.skid = { src, g };
  }
  if (engine.skid) {
    engine.skid.g.gain.setTargetAtTime(api.soundOn() ? scrub * 0.32 : 0, t, 0.05);
    engine.skid.src.playbackRate.setTargetAtTime(0.85 + Math.min(0.3, slipAmount * 0.15) + Math.min(0.1, sp / 300), t, 0.1);
    engine.sg.gain.setTargetAtTime(api.soundOn() ? scrub * 0.02 : 0, t, 0.06);   // a little low scrub under it
  } else engine.sg.gain.setTargetAtTime(api.soundOn() ? scrub * 0.06 : 0, t, 0.06);
  engine.bp.frequency.setTargetAtTime(550 + slipAmount * 350, t, 0.1);
  // body scrape follows the sliding speed of whatever part of the body touches the ground
  const sc = api.soundOn() ? Math.min(1, (car.scrapeNow || 0) / 9) : 0;
  engine.scrG.gain.setTargetAtTime(sc * 0.09, t, 0.03);
  engine.jitG.gain.setTargetAtTime(sc * 0.04, t, 0.03);
  engine.jit.frequency.setTargetAtTime(18 + (car.scrapeNow || 0) * 3, t, 0.05);
  // turbo spool: builds over ~0.6 s while boosting, winds down faster when released
  const boosting = car.boosting && !car.dead && on;
  const dtA = 1 / 60;
  engine.spool += ((boosting ? 1 : 0) - engine.spool) * Math.min(1, dtA * (boosting ? 2.2 : 3.5));
  const sp2 = engine.spool;
  const base = 150 + sp2 * 110 + rev * 30;                       // warm tone gliding up with the spool
  engine.tw1.frequency.setTargetAtTime(base, t, 0.12);
  engine.tw2.frequency.setTargetAtTime(base * 1.5, t, 0.12);       // a fifth above: consonant, not buzzy
  engine.pdSub.frequency.setTargetAtTime(base * 0.5, t, 0.12);
  engine.pdF.frequency.setTargetAtTime(700 + sp2 * 700, t, 0.1);
  engine.wobG.gain.setTargetAtTime(0, t, 0.1);
  engine.twG.gain.setTargetAtTime(on ? sp2 * 0.022 : 0, t, 0.12);
  engine.ring.frequency.setTargetAtTime(1100 + sp2 * 500 + rev * 150, t, 0.15);   // faint clean whistle
  engine.ringDepth.gain.setTargetAtTime(0, t, 0.1);
  engine.ringG.gain.setTargetAtTime(on ? sp2 * sp2 * 0.0035 : 0, t, 0.12);
  engine.hissBp.frequency.setTargetAtTime(900 + sp2 * 1300, t, 0.1);   // the airy rush carries it
  engine.hissG.gain.setTargetAtTime(on ? sp2 * 0.045 : 0, t, 0.1);
  if (!engine.wasBoost && boosting && on) boostEngage();
  // blow-off valve when the boost is released with pressure built up
  if (engine.wasBoost && !boosting && sp2 > 0.35 && on) blowOff(sp2);
  engine.wasBoost = boosting;
  engine.sbp.frequency.setTargetAtTime(1300 + (car.scrapeNow || 0) * 60 + Math.random() * 300, t, 0.05);
}
