// The trick counter: a slab of glass drawn on the graphics card, on its own full-resolution layer above the game.
// It bends the finished picture behind it, catches the sun and the glow of explosions, and breaks into solid pieces.
// Everything here is in CSS pixels: x right, y down, z towards the viewer.
import { clamp, rand } from './math.js';
import { api } from './api.js';
import { glassSmash } from './crash-sound.js';

const PW = 226, PH = 164, LEFT = -10, ROUND = 22;   // the pane; its left edge is off screen
const THICK = 6, EYE = 900;                          // thickness, distance of the viewer
const PAD = { l: 28, r: 14, t: 10, b: 10 };
const FLOATS = 12, MAX_VERTS = 6000;
const still = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---- State: 'off', 'on' (sliding in, then there), 'out' (sliding out), 'broken'
const pane = { mode: 'off', t: 0, x: 0, from: 0, tilt: [0, 0], lines: null, key: '', dirty: false, shards: [] };
const HIDDEN = -(PW + 40);
export const glassMode = () => pane.mode;
export function showGlass(lines) {
  if (pane.mode !== 'on') { pane.from = pane.mode === 'out' ? pane.x : HIDDEN; pane.t = 0; pane.mode = 'on'; pane.shards = []; }
  const key = JSON.stringify(lines);
  if (key !== pane.key) { pane.key = key; pane.lines = lines; pane.dirty = true; }
}
export function hideGlass() {
  if (pane.mode === 'on') { pane.mode = 'out'; pane.t = 0; pane.from = pane.x; }
}
export function smashGlass() {
  if (pane.mode !== 'on' && pane.mode !== 'out') return false;
  pane.mode = still() ? 'off' : 'broken';
  pane.t = 0.025;                                    // the pieces are already apart on the first frame
  pane.shards = fracture(rand(0.3, 0.7) * PW, rand(0.3, 0.7) * PH);
  glassSmash();
  return true;
}

// ---- Shapes
// Outline of the pane, clockwise: square on the left, rounded on the right
const OUTLINE = (() => {
  const p = [[0, 0]], n = 8;
  for (let i = 0; i <= n; i++) { const a = -Math.PI / 2 + i / n * Math.PI / 2; p.push([PW - ROUND + Math.cos(a) * ROUND, ROUND + Math.sin(a) * ROUND]); }
  for (let i = 0; i <= n; i++) { const a = i / n * Math.PI / 2; p.push([PW - ROUND + Math.cos(a) * ROUND, PH - ROUND + Math.sin(a) * ROUND]); }
  p.push([0, PH]);
  return p;
})();
// Convex polygon cut to the outline of the pane
function trim(poly) {
  for (let k = 0; k < OUTLINE.length && poly.length; k++) {
    const a = OUTLINE[k], b = OUTLINE[(k + 1) % OUTLINE.length];
    const side = (p) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);   // >= 0 inside
    const out = [];
    poly.forEach((p, i) => {
      const q = poly[(i + 1) % poly.length], dp = side(p), dq = side(q);
      if (dp >= 0) out.push(p);
      if ((dp >= 0) !== (dq >= 0)) { const t = dp / (dp - dq); out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); }
    });
    poly = out;
  }
  // (points on top of each other would give edges without a direction)
  return poly.filter((p, i) => { const q = poly[(i + 1) % poly.length]; return Math.hypot(p[0] - q[0], p[1] - q[1]) > 0.3; });
}
const middle = (p) => [p.reduce((s, v) => s + v[0], 0) / p.length, p.reduce((s, v) => s + v[1], 0) / p.length];
// The pane cut into pieces: jittered rays and rings around the impact, some cells split in two, each thrown its own way
function fracture(cx, cy) {
  const rays = 10, reach = Math.hypot(Math.max(cx, PW - cx), Math.max(cy, PH - cy)) * 1.3, rings = [0.13, 0.32, 0.58, 1], turn = rand(0, 6.28);
  const pts = rings.map((r, i) => Array.from({ length: rays }, (_, k) => {
    const a = turn + (k + rand(-0.28, 0.28)) * 6.2832 / rays, d = reach * (i === 3 ? 1.15 : r * rand(0.75, 1.25));
    return [cx + Math.cos(a) * d, cy + Math.sin(a) * d];
  }));
  const cells = [];
  for (let k = 0; k < rays; k++) {
    const n = (k + 1) % rays;
    cells.push([[cx, cy], pts[0][k], pts[0][n]]);
    for (let i = 1; i < rings.length; i++) {
      const q = [pts[i - 1][k], pts[i][k], pts[i][n], pts[i - 1][n]];
      if (Math.random() < 0.5) cells.push([q[0], q[1], q[2]], [q[0], q[2], q[3]]);
      else cells.push([q[0], q[1], q[3]], [q[1], q[2], q[3]]);
    }
  }
  return cells.map(trim).filter((p) => p.length > 2).map((poly) => {
    const c = middle(poly), dx = c[0] - cx, dy = c[1] - cy, d = Math.hypot(dx, dy) || 1, push = rand(90, 330) * (1.25 - 0.6 * Math.min(1, d / (PW * 0.6)));
    const axis = [rand(-1, 1), rand(-1, 1), rand(-0.5, 0.5)], l = Math.hypot(...axis) || 1;
    return { poly, c, v: [dx / d * push + rand(-40, 40), dy / d * push * 0.8 - rand(40, 190), rand(-120, 320)],
      axis: axis.map((v) => v / l), spin: rand(3.5, 13) * (Math.random() < 0.5 ? -1 : 1) };
  });
}

// ---- Triangles. A piece is a prism: its two faces and its cut sides, only those turned towards the viewer
const verts = new Float32Array(MAX_VERTS * FLOATS);
let nVerts = 0;
const view = { w: 1, h: 1, cx: 0, cy: 0 };   // the layer's size, and the point the perspective is centred on
function turnBy(v, a, ang) {   // rotation about a unit axis
  const c = Math.cos(ang), s = Math.sin(ang), k = (a[0] * v[0] + a[1] * v[1] + a[2] * v[2]) * (1 - c);
  return [v[0] * c + (a[1] * v[2] - a[2] * v[1]) * s + a[0] * k, v[1] * c + (a[2] * v[0] - a[0] * v[2]) * s + a[1] * k, v[2] * c + (a[0] * v[1] - a[1] * v[0]) * s + a[2] * k];
}
const project = (p) => { const w = Math.max(0.15, (EYE - p[2]) / EYE); return [view.cx + (p[0] - view.cx) / w, view.cy + (p[1] - view.cy) / w, w]; };
function tri(ps, n, uvs, es, kind) {
  const q = ps.map(project);
  if ((q[1][0] - q[0][0]) * (q[2][1] - q[0][1]) - (q[1][1] - q[0][1]) * (q[2][0] - q[0][0]) <= 0) return;   // seen from behind
  if (nVerts + 3 > MAX_VERTS) return;
  for (let i = 0; i < 3; i++) {
    const w = q[i][2];
    verts.set([(q[i][0] / view.w * 2 - 1) * w, (1 - q[i][1] / view.h * 2) * w, 0, w, n[0], n[1], n[2], uvs[i][0] / PW, uvs[i][1] / PH, es[i], kind, 0], nVerts++ * FLOATS);
  }
}
// place: point of the piece (pane coordinates + depth) -> layer; spin: direction -> direction
function prism(poly, place, spin) {
  const c = middle(poly), F = spin([0, 0, 1]), B = spin([0, 0, -1]), cf = place([c[0], c[1], 0]), cb = place([c[0], c[1], -THICK]);
  const f = poly.map((p) => place([p[0], p[1], 0])), b = poly.map((p) => place([p[0], p[1], -THICK]));
  poly.forEach((p, i) => {
    const j = (i + 1) % poly.length, q = poly[j], len = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1, out = [(q[1] - p[1]) / len, -(q[0] - p[0]) / len];
    const e = (p[0] - c[0]) * out[0] + (p[1] - c[1]) * out[1];     // from the middle to this edge
    tri([cf, f[i], f[j]], F, [c, p, q], [e, 0, 0], 0);
    tri([cb, b[j], b[i]], B, [c, q, p], [e, 0, 0], 2);
    const N = spin([out[0], out[1], 0]);
    tri([f[i], b[i], b[j]], N, [p, p, q], [0, THICK, THICK], 1);
    tri([f[i], b[j], f[j]], N, [p, q, q], [0, THICK, 0], 1);
  });
}

// ---- Text: drawn on a small canvas, copied to a texture whenever it changes
const page = document.createElement('canvas'), ink = page.getContext('2d');
const TEXT_K = Math.min(3, Math.max(2, window.devicePixelRatio * 1.5));
page.width = Math.round(PW * TEXT_K); page.height = Math.round(PH * TEXT_K);
// One font for the whole HUD
const letters = (px) => `400 ${px * 0.74}px LCD, ui-monospace, monospace`, digits = (px) => `400 ${px}px LCD, ui-monospace, monospace`;
const wide = (font, t) => { ink.font = font; return ink.measureText(t).width; };
// lines: [{ h, rule, label: { t, unit, size, color }, value: { sign, t, size, color } }]. Labels start at the left edge, numbers
// end at the right one. Sized for five lines, so that nothing moves until there are more
function drawText(lines) {
  ink.setTransform(1, 0, 0, 1, 0, 0);
  ink.clearRect(0, 0, page.width, page.height);
  const H = lines.reduce((s, l) => s + l.h, 0), w = PW - PAD.l - PAD.r, h = PH - PAD.t - PAD.b, k = Math.min(1.08, h / H), right = w / k;
  ink.setTransform(TEXT_K * k, 0, 0, TEXT_K * k, TEXT_K * PAD.l, TEXT_K * (PAD.t + (h - H * k) / 2));
  const put = (font, t, x, y, color, alpha) => {
    ink.font = font; ink.fillStyle = color; ink.globalAlpha = alpha;
    ink.shadowColor = 'rgba(0,0,0,0.55)'; ink.shadowBlur = 4 * TEXT_K; ink.shadowOffsetY = TEXT_K;
    ink.fillText(t, x, y);
    ink.shadowColor = 'transparent';
  };
  let y = 0;
  for (const { h: tall, rule, label: a, value: b } of lines) {
    const base = y + (tall + b.size) / 2 + (rule ? 2 : 0), num = digits(b.size), x = right - wide(num, b.t);
    if (rule) { ink.globalAlpha = 0.45; ink.fillStyle = b.color; ink.fillRect(0, y + 2, right, 1.2); }
    ink.font = num; ink.fillStyle = b.color; ink.globalAlpha = 0.1;
    ink.fillText(b.t.replace(/[\d!]/g, '8'), x, base);                  // the unlit segments
    put(num, b.t, x, base, b.color, 1);
    let end = x;
    if (b.sign) { const f = letters(b.size), sw = wide(f, b.sign); end = x - sw - 5; put(f, b.sign, end, base, b.color, 0.8); }
    // a long name is written smaller, never over the number
    const unit = a.unit ? ' ' + a.unit : '', room = end - 10, need = wide(letters(a.size), a.t + unit), f = letters(a.size * Math.min(1, room / need));
    put(f, a.t, 0, base, a.color, 0.95);
    if (unit) { const at = wide(f, a.t); put(f, unit, at, base, a.color, 0.55); }
    y += tall;
  }
  ink.globalAlpha = 1;
}
Promise.all(['0', 'M', '×', 'm'].map((c) => document.fonts.load('400 36px LCD', c))).then(() => { pane.dirty = true; }).catch(() => { /* the fallback font will do */ });

// ---- Drawing
const SHADER = /* wgsl */ `
struct U { size: vec4f, sun: vec4f, k: vec4f };   // size: window (css px), device px per css px. sun: direction in view, strength. k: opacity, exposure, whole pane
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var scene: texture_2d<f32>;
@group(0) @binding(2) var glow: texture_2d<f32>;
@group(0) @binding(3) var words: texture_2d<f32>;
@group(0) @binding(4) var samp: sampler;
struct V { @builtin(position) pos: vec4f, @location(0) n: vec3f, @location(1) uv: vec2f, @location(2) e: vec2f };
@vertex fn vs(@location(0) p: vec4f, @location(1) n: vec3f, @location(2) uv: vec2f, @location(3) e: vec3f) -> V { return V(p, n, uv, e.xy); }
@fragment fn fs(in: V) -> @location(0) vec4f {
  let words4 = textureSample(words, samp, in.uv);
  let g = vec2f(dpdx(in.e.x), dpdy(in.e.x));           // towards the inside of the piece
  let gl = length(g);
  let face = in.e.y < 0.5 || in.e.y > 1.5;
  // the pane is dark right up to its edge, a fine bright line. The broken pieces have a flat polished bevel
  let aa = max(gl, 1e-3);
  let cut = 2.2;
  let bevel = select(0.0, (1.0 - u.k.z) * (1.0 - smoothstep(cut - aa * 0.5, cut + aa * 0.5, in.e.x)), face);
  let out2 = select(vec2f(0.0), -g / aa, gl > 1e-5);
  let lit = 0.3 + 0.7 * saturate(0.35 - 0.65 * out2.y + 0.5 * dot(out2, u.sun.xy) * u.sun.w);     // sides turned to the sky and the sun shine more
  var n = normalize(in.n);
  if (gl > 1e-5) { n = normalize(n - vec3f(g / gl, 0.0) * bevel * 0.8); }
  // light coming through is bent, blue a little more than red; the whole pane is very slightly domed
  let px = -n.xy * select(34.0, 26.0, face) - (in.uv - 0.5) * vec2f(9.0, 7.0) * u.k.z;
  let at = in.pos.xy / u.size.z / u.size.xy;
  let d = px / u.size.xy;
  var c = vec3f(textureSampleLevel(scene, samp, at + d * 0.95, 0.0).r, textureSampleLevel(scene, samp, at + d, 0.0).g, textureSampleLevel(scene, samp, at + d * 1.05, 0.0).b);
  // what the glass catches from around: the sky, the fire of explosions (the blurred picture)
  let around = 1.0 - exp(-textureSampleLevel(glow, samp, clamp(at + n.xy * vec2f(0.22, 0.3), vec2f(0.01), vec2f(0.99)), 0.0).rgb * u.k.y);
  let graze = pow(1.0 - saturate(abs(n.z)), 2.5);
  let hv = normalize(u.sun.xyz + vec3f(0.0, 0.0, 1.0));
  let glint = pow(saturate(dot(n, hv)), 70.0) * u.sun.w;
  let line = 1.0 - smoothstep(0.5 - aa * 0.5, 0.5 + aa * 0.5, in.e.x);                    // the outer edge
  let fold = (1.0 - u.k.z) * (1.0 - smoothstep(0.0, aa * 0.5 + 0.25, abs(in.e.x - cut) - 0.05));             // where the bevel meets the face
  let mirror = textureSampleLevel(scene, samp, clamp(at + n.xy * vec2f(0.12, 0.2), vec2f(0.01), vec2f(0.99)), 0.0).rgb;
  if (face) {
    // (the whole pane is a little smoked, to read the figures; the pieces are clear)
    c = c * mix(vec3f(0.92, 0.95, 0.96), vec3f(0.72, 0.745, 0.76), u.k.z) + around * (0.05 + 0.5 * graze)
      + mirror * bevel * 0.38 * lit + (0.16 + 0.75 * around) * line * lit + (0.05 + 0.32 * around) * fold * lit;
    c *= mix(1.0, 1.0 / (1.0 + 0.75 * dot(c, vec3f(0.3, 0.55, 0.15))), u.k.z * (1.0 - bevel));    // bright ground behind: smoked a little more
    let ink = words4 * select(1.0, 0.65, in.e.y > 1.5);   // (seen through the glass from behind)
    c = c * (1.0 - ink.a) + ink.rgb;
  } else {
    // the sides are clear glass, not smoked like the face
    c = c * mix(vec3f(0.86, 0.92, 0.92), vec3f(0.95, 0.98, 0.98), u.k.z) + (around * (0.34 + 0.35 * graze) + vec3f(0.05, 0.062, 0.062) + 0.16 * line) * mix(1.0, 0.45, u.k.z);
  }
  // (on the pane, the sun only shows in the edge line: across the face it would hide the figures)
  c += vec3f(1.0, 0.86, 0.66) * glint * select(0.5, 0.35, face) * (1.0 - u.k.z * (1.0 - 0.8 * line));
  return vec4f(saturate(c), 1.0) * u.k.x;
}`;
let gpu = null;
function setup(device, format) {
  const canvas = document.createElement('canvas'), ctx = canvas.getContext('webgpu');
  canvas.id = 'glassLayer';
  document.body.appendChild(canvas);
  ctx.configure({ device, format, alphaMode: 'premultiplied' });
  const module = device.createShaderModule({ label: 'glass', code: SHADER });
  const add = { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' };
  const SAMPLES = 4;                                  // smooth outlines
  const at = (shaderLocation, offset, n) => ({ shaderLocation, offset: offset * 4, format: 'float32x' + n });
  const pipeline = device.createRenderPipeline({
    label: 'glass', layout: 'auto', multisample: { count: SAMPLES },
    vertex: { module, entryPoint: 'vs', buffers: [{ arrayStride: FLOATS * 4, attributes: [at(0, 0, 4), at(1, 4, 3), at(2, 7, 2), at(3, 9, 3)] }] },
    fragment: { module, entryPoint: 'fs', targets: [{ format, blend: { color: add, alpha: add } }] },
  });
  const words = device.createTexture({ size: [page.width, page.height], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT });
  gpu = { format, SAMPLES, msaa: null, canvas, ctx, pipeline, words, wordsView: words.createView(), samp: device.createSampler({ magFilter: 'linear', minFilter: 'linear' }),
    ub: device.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
    vb: device.createBuffer({ size: verts.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST }), shown: false, last: 0 };
}
const ease = (t) => 1 - (1 - t) ** 4;

// Called by the engine once the picture is finished. f: { enc, scene, glow, exposure, right, up, sun, sunK }
export function drawGlass(f) {
  if (pane.mode === 'off') {
    if (gpu && gpu.shown) { gpu.shown = false; gpu.canvas.style.display = 'none'; }
    return;
  }
  const { device, canvasFormat } = api;
  if (!gpu) setup(device, canvasFormat);
  const now = performance.now(), dt = gpu.shown ? Math.min(0.05, (now - gpu.last) / 1000) : 0;
  gpu.last = now;
  if (!gpu.shown) { gpu.shown = true; gpu.canvas.style.display = 'block'; }
  const { canvas } = gpu, dpr = Math.min(3, window.devicePixelRatio), W = Math.min(window.innerWidth, 900), H = window.innerHeight;
  const cw = Math.round(W * dpr), ch = Math.round(H * dpr);
  if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; canvas.style.width = W + 'px'; canvas.style.height = H + 'px'; }
  if (!gpu.msaa || gpu.msaa.width !== cw || gpu.msaa.height !== ch) {
    if (gpu.msaa) gpu.msaa.destroy();
    gpu.msaa = device.createTexture({ size: [cw, ch], sampleCount: gpu.SAMPLES, format: gpu.format, usage: GPUTextureUsage.RENDER_ATTACHMENT });
  }

  // slide in and out; the pane swings a little with the slide and with the camera
  pane.t += dt;
  const quick = still() ? 100 : 1;
  if (pane.mode === 'on') pane.x = pane.from * (1 - ease(Math.min(1, pane.t * quick / 0.55)));
  if (pane.mode === 'out') {
    const t = Math.min(1, pane.t * quick / 0.3);
    pane.x = pane.from + (HIDDEN - pane.from) * t * t;
    if (t >= 1) pane.mode = 'off';
  }
  if (pane.mode === 'broken' && pane.t > 1.5) pane.mode = 'off';
  const yaw = pane.right ? Math.asin(clamp(f.right[0] * pane.right[2] - f.right[2] * pane.right[0], -1, 1)) / Math.max(dt, 0.008) : 0;
  pane.right = f.right.slice();
  const want = clamp(yaw * 0.05, -0.1, 0.1) + clamp(-pane.x / 260, 0, 1) * 0.55, s = 1 - Math.exp(-dt * 9);
  pane.tilt[0] += (want - pane.tilt[0]) * s;

  view.w = W; view.h = H;
  const x0 = LEFT + pane.x, y0 = H / 2 - PH / 2;
  view.cx = x0 + PW / 2; view.cy = H / 2;
  nVerts = 0;
  if (pane.mode === 'broken') {
    const t = pane.t, list = pane.shards.map((k) => ({ k, z: k.v[2] * t })).sort((a, b) => a.z - b.z);
    for (const { k } of list) {
      const spin = (v) => turnBy(v, k.axis, k.spin * t), o = [x0 + k.c[0] + k.v[0] * t, y0 + k.c[1] + k.v[1] * t + 620 * t * t, k.v[2] * t];
      prism(k.poly, (p) => { const r = spin([p[0] - k.c[0], p[1] - k.c[1], p[2] + THICK / 2]); return [o[0] + r[0], o[1] + r[1], o[2] + r[2]]; }, spin);
    }
  } else {
    // seen slightly from the lower right, so that its thickness shows
    const spin = (v) => turnBy(v, [0, 1, 0], pane.tilt[0]);
    prism(OUTLINE, (p) => { const r = spin([p[0] - PW / 2, p[1] - PH / 2, p[2]]); return [x0 + PW / 2 + r[0] - p[2] * 0.8, H / 2 + r[1] - p[2] * 0.8, r[2]]; }, spin);
  }
  if (pane.dirty && pane.lines) {
    pane.dirty = false;
    drawText(pane.lines);
    device.queue.copyExternalImageToTexture({ source: page }, { texture: gpu.words, premultipliedAlpha: true }, [page.width, page.height]);
  }
  const up = f.up, dir = f.sun, fwd = [f.right[1] * up[2] - f.right[2] * up[1], f.right[2] * up[0] - f.right[0] * up[2], f.right[0] * up[1] - f.right[1] * up[0]];
  const on = (a) => a[0] * dir[0] + a[1] * dir[1] + a[2] * dir[2];
  const fade = pane.mode === 'broken' ? clamp((1.5 - pane.t) / 0.6, 0, 1) : 1;
  // (right x up points back at the viewer: a sun in front of the camera is mirrored back by the bevels)
  device.queue.writeBuffer(gpu.ub, 0, new Float32Array([window.innerWidth, window.innerHeight, dpr, 0, on(f.right), -on(up), Math.abs(on(fwd)), f.sunK, fade, f.exposure, pane.mode === 'broken' ? 0 : 1, 0]));
  if (nVerts) device.queue.writeBuffer(gpu.vb, 0, verts, 0, nVerts * FLOATS);
  const pass = f.enc.beginRenderPass({ colorAttachments: [{ view: gpu.msaa.createView(), resolveTarget: gpu.ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'discard', clearValue: [0, 0, 0, 0] }] });
  if (nVerts) {
    pass.setPipeline(gpu.pipeline);
    pass.setBindGroup(0, device.createBindGroup({ layout: gpu.pipeline.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: gpu.ub } }, { binding: 1, resource: f.scene.createView() }, { binding: 2, resource: f.glow }, { binding: 3, resource: gpu.wordsView }, { binding: 4, resource: gpu.samp }] }));
    pass.setVertexBuffer(0, gpu.vb);
    pass.draw(nVerts);
  }
  pass.end();
}
window.__glass = { pane, showGlass, hideGlass, smashGlass, count: () => nVerts };   // debug handle
