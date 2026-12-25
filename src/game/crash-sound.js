// Crash, glass, scrape and whistle sounds, and their effects bus.
import { api } from './api.js';
import { rand } from './math.js';
import { car } from './state.js';
import { engine } from './engine-sound.js';

export function whoosh() {
  const ctx = api.audio();
  if (!ctx || !api.soundOn()) return;
  const t0 = ctx.currentTime;
  const len2 = Math.floor(ctx.sampleRate * 0.9);
  const buf = ctx.createBuffer(1, len2, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len2; i++) d[i] = Math.random() * 2 - 1;
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.Q.value = 1.6;
  bp.frequency.setValueAtTime(500, t0);
  bp.frequency.exponentialRampToValueAtTime(1500, t0 + 0.25);
  bp.frequency.exponentialRampToValueAtTime(600, t0 + 0.9);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(0.06, t0 + 0.06);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.9);
  src.connect(bp).connect(g).connect((ctx.gameOut || ctx.destination));
  src.start(t0);
}
// Crash audio: recorded metal / sheet / glass impacts (Kenney Impact Sounds, CC0) layered and
// pitched down to car scale, plus a synthesized low-end thump, a bending-metal stress groan made
// from a stretched sheet hit, a rattle of loose bits bouncing after big hits, and grinding chatter
// while the body slides. Everything goes through its own saturation -> compressor -> short-reverb bus.

const SFX = { buffers: {}, loading: false, bus: null };
const SFX_SETS = { metalH: 'Metal_heavy', metalM: 'Metal_medium', metalL: 'Metal_light', plateH: 'Plate_heavy', plateM: 'Plate_medium', glassH: 'Glass_heavy', glassM: 'Glass_medium' };
export function loadSfx(ctx) {
  if (SFX.loading) return;
  SFX.loading = true;
  // reverbs take a few ms to synthesize: do it in idle time, not on the first crash
  (window.requestIdleCallback || ((f) => setTimeout(f, 200)))(() => sfxBus(ctx));
  // a few at a time (simple static servers drop bursts of connections), one retry each;
  // the first variant of every set first so each layer has something to play quickly
  const queue = [];
  for (let i = 0; i < 5; i++) for (const [key, name] of Object.entries(SFX_SETS)) queue.push([key, `assets/sfx/impact${name}_00${i}.ogg`, 0]);
  for (const key of Object.keys(SFX_SETS)) SFX.buffers[key] = [];
  const next = () => {
    const job = queue.shift();
    if (!job) return;
    const [key, url, tries] = job;
    fetch(url).then((r) => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
      .then((ab) => ctx.decodeAudioData(ab)).then((buf) => SFX.buffers[key].push(buf))
      .catch(() => { if (tries < 1) queue.push([key, url, tries + 1]); })   // format unsupported: synth layers still play
      .finally(next);
  };
  for (let k = 0; k < 4; k++) next();
}
// Mix bus for crashes: drive (tape-style saturation) -> glue compressor -> limiter, with two reverbs:
// a short bright slap for small knocks and a big cinematic space with early reflections for heavy hits.
function makeIR(ctx, seconds, decay, early) {
  const len = Math.round(ctx.sampleRate * seconds);
  const ir = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = ir.getChannelData(ch);
    let lp = 0, eDark = 1, eAmp = 1;
    const kDark = Math.exp(-1.6 / ctx.sampleRate), kAmp = Math.exp(-decay / ctx.sampleRate), ramp = 1 / (0.02 * ctx.sampleRate);
    for (let k = 0; k < len; k++) {
      lp += ((Math.random() * 2 - 1) - lp) * (0.55 * eDark + 0.06);   // darkens as it decays
      d[k] = lp * eAmp * (k < 1 / ramp ? k * ramp : 1);
      eDark *= kDark; eAmp *= kAmp;
    }
    // discrete early reflections (nearby ground, hills)
    for (const [dt, g] of early) { const k = Math.round((dt + ch * 0.0031) * ctx.sampleRate); if (k < len) d[k] += g * (ch ? 0.9 : 1); }
  }
  return ir;
}
function sfxBus(ctx) {
  if (SFX.bus) return SFX.bus;
  const drive = ctx.createWaveShaper();
  const curve = new Float32Array(4096);
  for (let k = 0; k < 4096; k++) { const x = k / 2047.5 - 1; curve[k] = Math.tanh(2.6 * x) / Math.tanh(2.6); }
  drive.curve = curve; drive.oversample = '4x';
  const glue = ctx.createDynamicsCompressor();
  glue.threshold.value = -18; glue.knee.value = 6; glue.ratio.value = 4; glue.attack.value = 0.008; glue.release.value = 0.3;
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -3; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.001; limiter.release.value = 0.12;
  const out = ctx.createGain(); out.gain.value = 0.85;
  drive.connect(glue).connect(limiter).connect(out).connect((ctx.gameOut || ctx.destination));
  const slap = ctx.createConvolver(); slap.buffer = makeIR(ctx, 0.7, 7, [[0.018, 0.5], [0.041, 0.3]]);
  const hall = ctx.createConvolver(); hall.buffer = makeIR(ctx, 3.2, 1.6, [[0.023, 0.45], [0.057, 0.35], [0.093, 0.25], [0.141, 0.18]]);
  const sg = ctx.createGain(); sg.gain.value = 0.35;
  const hg = ctx.createGain(); hg.gain.value = 0.5;
  slap.connect(sg).connect(glue);
  hall.connect(hg).connect(glue);
  SFX.bus = { in: drive, verb: slap, hall, dry: glue };
  return SFX.bus;
}
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
// one sample voice: pitch, gain, pan, filters, start offset / length (grains), reverb sends
function voice(ctx, bus, key, t, { rate = 1, gain = 1, pan = 0, lp = 18000, hp = 20, send = 0.3, hall = 0, offset = 0, dur = 0 } = {}) {
  const list = SFX.buffers[key];
  if (!list || !list.length) return false;
  const buf = pick(list);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.playbackRate.value = rate;
  const f1 = ctx.createBiquadFilter(); f1.type = 'lowpass'; f1.frequency.value = lp;
  const f2 = ctx.createBiquadFilter(); f2.type = 'highpass'; f2.frequency.value = hp;
  const g = ctx.createGain();
  const p = ctx.createStereoPanner(); p.pan.value = pan;
  src.connect(f1).connect(f2).connect(g).connect(p);
  p.connect(bus.in);
  if (send > 0) { const s1 = ctx.createGain(); s1.gain.value = send; p.connect(s1).connect(bus.verb); }
  if (hall > 0) { const s2 = ctx.createGain(); s2.gain.value = hall; p.connect(s2).connect(bus.hall); }
  const off = Math.min(offset * buf.duration, buf.duration * 0.8);
  if (dur > 0) {   // grain: short window with a click-free envelope
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.003);
    g.gain.setValueAtTime(gain, t + dur * 0.5);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.start(t, off); src.stop(t + dur + 0.01);
  } else {
    g.gain.value = gain;
    src.start(t, off);
  }
  return true;
}
let lastCrunch = 0;
let lastGlass = -1;
export function glassSmash() {
  const ctx = api.audio();
  if (!ctx || !api.soundOn() || ctx.state !== 'running') return;
  loadSfx(ctx);
  if (ctx.currentTime - lastGlass < 0.12) return;
  lastGlass = ctx.currentTime;
  const bus = sfxBus(ctx), t = ctx.currentTime;
  voice(ctx, bus, 'glassH', t, { rate: rand(0.92, 1.08), gain: 0.42, pan: rand(-0.4, 0.4), hp: 700, send: 0.3, hall: 0.2 });
  for (let i = 0; i < 3; i++) voice(ctx, bus, 'glassM', t + rand(0.05, 0.35), { rate: rand(1.1, 1.5), gain: rand(0.08, 0.16), pan: rand(-0.7, 0.7), hp: 2000, send: 0.25 });
}
export function metalCrunch(intensity, delay = 0) {
  const ctx = api.audio();
  if (!ctx || !api.soundOn() || ctx.state !== 'running') return;
  loadSfx(ctx);
  const now = ctx.currentTime;
  if (now - lastCrunch < 0.07) return;
  lastCrunch = now;
  const bus = sfxBus(ctx);
  const t = now + delay;
  const I = Math.min(1, intensity);
  const pan = rand(-0.3, 0.3);
  const big = I > 0.6, mid = I > 0.3;
  const env = (g, peak, att, dec, at = t) => {
    g.gain.setValueAtTime(0.0001, at);
    g.gain.linearRampToValueAtTime(peak, at + att);
    g.gain.exponentialRampToValueAtTime(0.0001, at + dec);
  };

  // 1. PUNCH: click + pitched body, like a film punch / kick, so the hit lands in the chest
  const click = ctx.createOscillator(); click.type = 'triangle';
  click.frequency.setValueAtTime(2400, t); click.frequency.exponentialRampToValueAtTime(300, t + 0.012);
  const cg = ctx.createGain(); env(cg, 0.25 * (0.4 + I), 0.0008, 0.02);
  click.connect(cg).connect(bus.in); click.start(t); click.stop(t + 0.03);
  const body = ctx.createOscillator(); body.type = 'sine';
  body.frequency.setValueAtTime(rand(150, 180), t); body.frequency.exponentialRampToValueAtTime(48, t + 0.07);
  const bg = ctx.createGain(); env(bg, 0.9 * (0.35 + I * 0.8), 0.002, 0.22);
  body.connect(bg).connect(bus.in); body.start(t); body.stop(t + 0.25);
  // 2. SUB: the long low tail that makes big hits feel heavy (only for real impacts)
  if (mid) {
    const sub = ctx.createOscillator(); sub.type = 'sine';
    sub.frequency.setValueAtTime(55, t); sub.frequency.exponentialRampToValueAtTime(29, t + 0.9);
    const sg = ctx.createGain(); env(sg, 0.75 * I, 0.01, 0.4 + I * 0.9);
    sub.connect(sg).connect(bus.dry); sub.start(t); sub.stop(t + 1.4);
  }
  // RECORDED CRASH: real car-crash recordings carry the hit; punch + sub above add weight
  const recs = (names) => names.map((n) => api.rec(n)).filter(Boolean);
  const light = recs(['crash2']), medium = recs(['crash1', 'crash2']), heavy = recs(['crash4', 'crash3']);
  const playRec = (buf, gain, rate, at, offset = 0, lpHz = 16000, hallSend = 0) => {
    const src = ctx.createBufferSource(); src.buffer = buf; src.playbackRate.value = rate;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = lpHz;
    const g = ctx.createGain(); g.gain.value = gain;
    const pn = ctx.createStereoPanner(); pn.pan.value = pan;
    src.connect(lp).connect(g).connect(pn).connect(bus.in);
    const sv = ctx.createGain(); sv.gain.value = 0.2; pn.connect(sv).connect(bus.verb);
    if (hallSend) { const h = ctx.createGain(); h.gain.value = hallSend; pn.connect(h).connect(bus.hall); }
    src.start(at, offset);
  };
  if (heavy.length && medium.length) {
    if (big) {
      const buf = heavy[Math.floor(Math.random() * heavy.length)];
      playRec(buf, 0.55 + 0.45 * I, rand(0.88, 1.02), t, buf === api.rec('crash3') ? 0.36 : 0, 16000, 0.35);
      playRec(medium[0], 0.35 * I, rand(0.68, 0.78), t + 0.012, 0, 6000, 0.2);   // thicker, lower second body
    } else if (mid) {
      playRec(medium[Math.floor(Math.random() * medium.length)], 0.35 + 0.5 * I, rand(0.85, 1.05), t, 0, 12000, 0.1);
    } else {
      playRec(light[0] || medium[0], 0.15 + 0.6 * I, rand(1.05, 1.3), t, 0, 9000);
    }
  } else {
    // shared white-noise buffer for the noise layers
    if (!SFX.noise) {
      SFX.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
      const d = SFX.noise.getChannelData(0);
      for (let k = 0; k < d.length; k++) d[k] = Math.random() * 2 - 1;
    }
    const burst = (at, dur, f, q, gain, panv, toHall = 0, type = 'bandpass') => {
      const src = ctx.createBufferSource(); src.buffer = SFX.noise;
      const bp = ctx.createBiquadFilter(); bp.type = type; bp.frequency.value = f; bp.Q.value = q;
      const g = ctx.createGain(); env(g, gain, Math.min(0.002, dur * 0.2), dur, at);
      const pn = ctx.createStereoPanner(); pn.pan.value = Math.max(-1, Math.min(1, panv));
      src.connect(bp).connect(g).connect(pn).connect(bus.in);
      if (toHall) { const h = ctx.createGain(); h.gain.value = toHall; pn.connect(h).connect(bus.hall); }
      src.start(at, Math.random() * 1.5); src.stop(at + dur + 0.02);
    };
    // 3. CRUMPLE: a dense crackle of tiny broadband noise bursts = sheet metal folding (no pitch)
    const crackles = Math.round(10 + I * 40);
    const spread = 0.06 + I * 0.22;
    for (let k = 0; k < crackles; k++) {
      const at = t + Math.pow(Math.random(), 1.7) * spread;
      burst(at, rand(0.003, 0.012), rand(900, 5500), 0.7, (0.25 + 0.45 * I) * rand(0.4, 1), pan + rand(-0.4, 0.4), big ? 0.15 : 0);
    }
    // 4. GRIND: a mid-low noise body chopped by a fast flutter = metal tearing / scraping on impact
    {
      const src = ctx.createBufferSource(); src.buffer = SFX.noise;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1400 + I * 1200; lp.Q.value = 0.5;
      const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 90;
      const g = ctx.createGain(); env(g, 0.5 * (0.3 + I), 0.004, 0.12 + I * 0.35);
      const flut = ctx.createOscillator(); flut.type = 'square'; flut.frequency.value = rand(35, 70);
      const fg = ctx.createGain(); fg.gain.value = 0.25 * (0.3 + I);
      flut.connect(fg).connect(g.gain);
      src.connect(lp).connect(hp).connect(g).connect(bus.in);
      const h = ctx.createGain(); h.gain.value = big ? 0.35 : 0.1; g.connect(h).connect(bus.hall);
      src.start(t, Math.random()); src.stop(t + 0.6); flut.start(t); flut.stop(t + 0.6);
    }
    // 5. THUD: low noise burst (the mass of the car hitting the ground)
    burst(t, 0.12 + I * 0.15, 180, 0.6, 0.9 * (0.3 + I), pan * 0.3, big ? 0.3 : 0.05, 'lowpass');
    // 6. METAL TEXTURE: one sheet hit, slowed way down, dark and cut short so it never rings as a note
    if (mid) voice(ctx, bus, big ? 'plateH' : 'plateM', t + 0.003,
      { rate: rand(0.3, 0.4), gain: 0.3 + 0.5 * I, pan, lp: 2200, hp: 80, dur: 0.18 + I * 0.25, send: 0.15, hall: big ? 0.35 : 0.05 });
    // 7. GLASS on heavy hits: shatter (noisy, high) and a few shards
    if (I > 0.72 && Math.random() < 0.55) {
      voice(ctx, bus, 'glassH', t + rand(0.01, 0.04), { rate: rand(0.95, 1.05), gain: 0.32, pan: rand(-0.5, 0.5), hp: 900, send: 0.3, hall: 0.25 });
      for (let k = 0; k < 8; k++) burst(t + 0.12 + k * rand(0.04, 0.12), rand(0.004, 0.01), rand(4000, 9000), 1.2, 0.18 * Math.pow(0.82, k), rand(-0.9, 0.9));
    }
    // 8. DEBRIS: gravel and small bits as short noise ticks, thinning out (no tones)
    if (mid) {
      const n = Math.round(6 + I * 18);
      for (let k = 0; k < n; k++) {
        const dt = 0.08 + Math.pow(k / n, 1.4) * (0.5 + I * 1.0) + rand(0, 0.03);
        burst(t + dt, rand(0.004, 0.02), rand(600, 3500), 0.9, (0.14 + 0.2 * I) * Math.pow(0.9, k), rand(-0.95, 0.95), 0.1);
      }
    }
  }
  // 9. MIX: duck the engine under the hit, like a film mix
  if (engine && mid) {
    const eg = engine.g.gain, base = eg.value;
    eg.cancelScheduledValues(t); eg.setValueAtTime(base, t);
    eg.linearRampToValueAtTime(base * 0.25, t + 0.02);
    eg.linearRampToValueAtTime(base, t + 0.5 + I * 0.6);
    engine.duckUntil = t + 0.5 + I * 0.6;
  }
}
// grinding chatter while the body slides (layered on the continuous scrape noise)
let chatterAcc = 0;
export function scrapeChatter(dt) {
  const ctx = api.audio();
  const sp = car.scrapeNow || 0;
  if (!ctx || !api.soundOn() || ctx.state !== 'running' || sp < 2) { chatterAcc = 0; return; }
  loadSfx(ctx);
  chatterAcc += dt * (6 + sp * 1.2);
  while (chatterAcc > 1) {
    chatterAcc -= 1;
    // grinding grit: tiny noise ticks (no pitched samples, which sounded like a xylophone)
    const bus = sfxBus(ctx);
    if (!SFX.noise) return;
    const at = ctx.currentTime + rand(0, 0.03);
    const src = ctx.createBufferSource(); src.buffer = SFX.noise;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = rand(1200, 4500); bp.Q.value = 0.8;
    const g = ctx.createGain(); const gv = Math.min(0.3, 0.05 + sp * 0.012);
    g.gain.setValueAtTime(gv, at); g.gain.exponentialRampToValueAtTime(0.0001, at + rand(0.006, 0.02));
    src.connect(bp).connect(g).connect(bus.in); src.start(at, Math.random()); src.stop(at + 0.03);
  }
}

export function whistle(b, duration) {
  const ctx = api.audio();
  if (!ctx || !api.soundOn()) return;
  const d = Math.hypot(car.pos[0] - b.x, car.pos[2] - b.z);
  const t0 = ctx.currentTime;
  const osc = ctx.createOscillator();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(1700, t0);
  osc.frequency.exponentialRampToValueAtTime(420, t0 + duration);
  const g = ctx.createGain();
  const vol = 0.06 * Math.min(1, 25 / (d + 10));
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(vol, t0 + duration * 0.7);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
  osc.connect(g).connect((ctx.gameOut || ctx.destination));
  osc.start(t0);
  osc.stop(t0 + duration + 0.05);
}
