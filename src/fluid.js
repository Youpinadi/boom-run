// 3D Eulerian fluid solver (smoke / fire) + volumetric ray-marcher, in WGSL.
//
// Grid fields (3D textures):
//   velocity  rgba16float  xyz = m/s
//   scalars   rgba16float  r = soot, g = temperature, b = fuel, a = dust
//   pressure / divergence  r32float
//
// Per frame: curl -> forces (buoyancy, vorticity confinement, blast) -> self-advect velocity
//            -> divergence -> Jacobi pressure -> project -> advect scalars + combustion -> low-res copy
(() => {
  const { COMMON, LIGHTING, FULLSCREEN_VS, CLOUDS, HEIGHT } = window.SHADERS.lib;

  // Explosion model: five techniques, each switchable while playing (bit mask, see BOOM_LOOKS in main.js;
  // `?boom=classic` starts with none of them).
  const ALGO = {
    sharp: 1,    // MacCormack advection (Selle et al. 2008): second order, keeps the billows sharp
    fire: 2,     // burning gas expands (Feldman et al. 2003), burns slower where oxygen is short, soot burns off in
                 // hot lean gas (after Nielsen et al. 2022), radiative cooling in T^4
    detail: 4,   // detail noise carried by the gas (Neyret 2003, "Advected Textures")
    light: 8,    // fire light diffusing through the smoke (Stam 1995), sun light in scattering octaves (Wrenninge et al. 2013)
    colour: 16,  // flame colour from Planck's law
    crust: 32,   // several bursting lobes, their cooled crust cracked open over the white-hot gas underneath
    sheets: 64,  // fuel burns only where it meets oxygen, in thin sheets around a starved, sooty core (after Nielsen et al. 2019 / 2022);
                 // turbulence fed into the gas at several scales (Kim et al. 2008, Edholm et al. 2023)
  };
  const SIM_COMMON = /* wgsl */ `
struct Sim {
  dims: vec3f, dt: f32,
  cellSize: f32, time: f32, buoyancy: f32, weight: f32,
  vort: f32, cool: f32, sootDecay: f32, velDecay: f32,
  wind: vec3f, emitterCount: f32,
  domainMin: vec3f, burn: f32,
  em: array<vec4f, 16>,   // per emitter: [pos.xyz, radius], [age, fuel, soot, blastSpeed]
  trailInfo: vec4f,       // x = number of trail segments this frame, yz = restart carried noise coordinates A / B, w = techniques in use (bit mask)
  tr: array<vec4f, 32>,   // per segment: [p0.xyz, radius], [p1.xyz, soot amount]
  ex: array<vec4f, 8>,    // per emitter style: [heat, dirt, vertical stretch, ring dust]
  car: array<vec4f, 3>,   // [pos.xyz, active], [vel.xyz, 0], [forward.xz, 0, 0]
  pets: array<vec4f, 16>, // per animal: [pos.xyz, radius], [vel.xyz, active]
};
@group(0) @binding(0) var<uniform> S: Sim;

fn algo(bit: u32) -> bool { return (u32(S.trailInfo.w + 0.5) & bit) != 0u; }
fn dimsI() -> vec3i { return vec3i(S.dims); }
fn clampC(c: vec3i) -> vec3i { return clamp(c, vec3i(0), dimsI() - vec3i(1)); }
fn outside(c: vec3i) -> bool { return any(c < vec3i(0)) || any(c >= dimsI()); }
fn worldOf(c: vec3i) -> vec3f { return S.domainMin + (vec3f(c) + 0.5) * S.cellSize; }

fn hash3(p: vec3f) -> f32 { return fract(sin(dot(p, vec3f(127.1, 311.7, 74.7))) * 43758.5453); }
fn vnoise3(x: vec3f) -> f32 {
  let i = floor(x);
  let f = fract(x);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash3(i), hash3(i + vec3f(1.0, 0.0, 0.0)), u.x),
        mix(hash3(i + vec3f(0.0, 1.0, 0.0)), hash3(i + vec3f(1.0, 1.0, 0.0)), u.x), u.y),
    mix(mix(hash3(i + vec3f(0.0, 0.0, 1.0)), hash3(i + vec3f(1.0, 0.0, 1.0)), u.x),
        mix(hash3(i + vec3f(0.0, 1.0, 1.0)), hash3(i + vec3f(1.0, 1.0, 1.0)), u.x), u.y), u.z);
}
`;

  // Colour from Planck's law at 610 / 550 / 465 nm, relative to red at 2400 K (green and blue slightly
  // lowered, to suit the tone mapping): deep red, orange, then yellow-white. The brightness range is compressed (the real one spans far more than a screen can show).
  const BLACKBODY = /* wgsl */ `
fn blackbody(temp: f32) -> vec3f {
  let T = min(850.0 + temp * 680.0, 2900.0);
  let x = 1.0 / T - 1.0 / 2400.0;
  let chroma = vec3f(1.0, 0.47 * exp(-2573.0 * x), 0.12 * exp(-7355.0 * x));
  return chroma * exp(-23587.0 * 0.6 * x) * smoothstep(0.12, 0.6, temp);
}
`;

  const curl = SIM_COMMON + /* wgsl */ `
@group(0) @binding(1) var vel: texture_3d<f32>;
@group(0) @binding(2) var outCurl: texture_storage_3d<rgba16float, write>;
fn V(c: vec3i) -> vec3f { return textureLoad(vel, clampC(c), 0).xyz; }
@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let c = vec3i(id);
  if (outside(c)) { return; }
  let l = V(c - vec3i(1, 0, 0)); let r = V(c + vec3i(1, 0, 0));
  let d = V(c - vec3i(0, 1, 0)); let u = V(c + vec3i(0, 1, 0));
  let b = V(c - vec3i(0, 0, 1)); let f = V(c + vec3i(0, 0, 1));
  let w = vec3f((u.z - d.z) - (f.y - b.y), (f.x - b.x) - (r.z - l.z), (r.y - l.y) - (u.x - d.x)) / (2.0 * S.cellSize);
  textureStore(outCurl, c, vec4f(w, length(w)));
}
`;

  const forces = SIM_COMMON + /* wgsl */ `
@group(0) @binding(1) var vel: texture_3d<f32>;
@group(0) @binding(2) var curlTex: texture_3d<f32>;
@group(0) @binding(3) var scal: texture_3d<f32>;
@group(0) @binding(4) var outVel: texture_storage_3d<rgba16float, write>;
fn W(c: vec3i) -> f32 { return textureLoad(curlTex, clampC(c), 0).w; }
@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let c = vec3i(id);
  if (outside(c)) { return; }
  let p = worldOf(c);
  let dt = S.dt;
  var v = textureLoad(vel, c, 0).xyz;
  let s = textureLoad(scal, c, 0);

  // Buoyancy: hot gas rises, soot and dust weigh it down
  v.y += dt * (S.buoyancy * select(1.0, 1.5, algo(2u)) * s.g - S.weight * (s.r * 0.25 + s.a));

  // Vorticity confinement: re-injects the small swirls numerical diffusion kills.
  // This is what produces the rolling, cauliflower (pyroclastic) billows.
  let eta = vec3f(W(c + vec3i(1, 0, 0)) - W(c - vec3i(1, 0, 0)),
                  W(c + vec3i(0, 1, 0)) - W(c - vec3i(0, 1, 0)),
                  W(c + vec3i(0, 0, 1)) - W(c - vec3i(0, 0, 1)));
  let len = length(eta);
  if (len > 1e-5) {
    let w = textureLoad(curlTex, c, 0).xyz;
    let presence = saturate((s.r + s.a) * 2.0 + s.g);
    v += dt * S.vort * select(1.0, 0.6, algo(1u)) * S.cellSize * cross(eta / len, w) * (0.35 + presence);
  }

  // Turbulence below what the grid produces by itself: swirling flows (divergence-free) at three scales, each finer
  // one weaker, as strong as the hot gas is fast
  if (algo(64u) && s.g > 0.15) {
    var f = vec3f(0.0);
    var q = p * 0.9 + vec3f(0.0, -S.time * 1.7, S.time * 0.6);
    var amp = 1.0;
    for (var o = 0; o < 3; o++) {
      f += amp * vec3f(sin(q.z + 1.3 * sin(q.x * 0.31)) + cos(q.y * 0.83), sin(q.x) + cos(q.z * 0.83), sin(q.y) + cos(q.x * 0.83));
      q = q.zxy * 1.93 + vec3f(1.7, 4.1, 2.9) + S.time * 0.8;
      amp *= 0.62;
    }
    v += dt * f * min(length(v), 14.0) * 1.1 * smoothstep(0.15, 0.8, s.g);
  }

  // Ambient wind (horizontal relaxation)
  let k = 1.0 - exp(-0.3 * dt);
  v.x += (S.wind.x - v.x) * k;
  v.z += (S.wind.z - v.z) * k;

  // Blast: impose a noisy radial outflow inside each fresh emitter
  let n = i32(S.emitterCount);
  for (var i = 0; i < 8; i++) {
    if (i >= n) { break; }
    let e0 = S.em[2 * i];
    let e1 = S.em[2 * i + 1];
    let age = e1.x;
    let blastDur = 0.06;
    if (age < blastDur) {
      let d = p - e0.xyz;
      let dist = length(d);
      let R = e0.w * 1.7;
      if (dist < R) {
        let fall = 1.0 - smoothstep(R * 0.25, R, dist);
        let q = p * 0.45 + e0.xyz;
        // some directions burst out much faster than others: that is what drives the lobes apart
        let jet = select(1.0, 0.35 + 1.5 * smoothstep(0.3, 0.72, vnoise3(d / max(dist, 0.01) * 1.7 + e0.xyz * 0.61)), algo(32u));
        let jitter = vec3f(vnoise3(q), vnoise3(q + 13.1), vnoise3(q + 27.3)) - 0.5;
        let dir = d / max(dist, 1e-3);
        let blastVel = (dir + jitter * 1.2) * e1.w * jet * (1.0 - age / blastDur);
        v = mix(v, blastVel, fall);
      }
    }
  }

  // The car is a moving obstacle: gas inside its (stretched) body moves with it, gets shoved aside
  // around the nose and dragged along in a wake behind it, so driving through smoke stirs it up.
  if (S.car[0].w > 0.5) {
    let cv = S.car[1].xyz;
    let spd = length(cv);
    let d = p - S.car[0].xyz;
    let fw = S.car[2].xy;
    let along = dot(d.xz, fw);
    let side = d.x * fw.y - d.z * fw.x;
    let lenA = select(2.4, 2.4 + spd * 0.18, along < 0.0);      // longer wake behind at speed
    let q = vec3f(along / lenA, d.y / 1.3, side / (1.4 + spd * 0.02));
    let r = length(q);
    if (r < 1.7) {
      let inside = 1.0 - smoothstep(0.6, 1.7, r);
      v = mix(v, cv, inside * 0.85);
      // bow wave: push outward and a little up around the body
      let outDir = normalize(vec3f(d.x, max(d.y, 0.0) + 0.4, d.z) + vec3f(1e-3));
      v += outDir * spd * 0.4 * inside * smoothstep(-0.5, 0.8, along / 2.4 + 0.5);
    }
  }

  // Animals are small moving obstacles too: gas around them is carried along and pushed aside
  for (var k = 0; k < 8; k++) {
    let pa = S.pets[2 * k];
    let pb = S.pets[2 * k + 1];
    if (pb.w < 0.5) { continue; }
    let d = p - pa.xyz;
    let r = length(d) / pa.w;
    if (r < 1.8) {
      let inside = 1.0 - smoothstep(0.5, 1.8, r);
      v = mix(v, pb.xyz, inside * 0.8);
      v += normalize(d + vec3f(0.0, 0.3, 0.0) * pa.w) * (length(pb.xyz) * 0.35 + 0.6) * inside;
    }
  }

  // A missile tearing through a fireball (amount < 0: its speed): the gas in its way is thrown aside, the rest is
  // dragged along behind it
  let tn = i32(S.trailInfo.x);
  for (var i = 0; i < 16; i++) {
    if (i >= tn) { break; }
    let a = S.tr[2 * i];
    let b = S.tr[2 * i + 1];
    if (b.w >= 0.0) { continue; }
    let ab = b.xyz - a.xyz;
    let L = length(ab);
    if (L < 1e-4) { continue; }
    let d = p - (a.xyz + ab * saturate(dot(p - a.xyz, ab) / (L * L)));
    let r = length(d);
    if (r < a.w * 1.8) {
      let k = 1.0 - smoothstep(a.w * 0.5, a.w * 1.8, r);
      v = mix(v, ab / L * -b.w * 0.75, k * 0.85);
      v += d / max(r, 0.3) * -b.w * 0.45 * k * smoothstep(0.0, a.w * 0.5, r);
    }
  }

  v *= exp(-S.velDecay * dt);
  if (c.y == 0) { v.y = max(v.y, 0.0); }
  textureStore(outVel, c, vec4f(v, 0.0));
}
`;

  // Second half of MacCormack: go back along the flow from the first-order result, compare with the
  // original, add half the error, and stay within the range of the cells the value came from.
  const MACCORMACK_FN = /* wgsl */ `
fn macCormack(src: texture_3d<f32>, hat: texture_3d<f32>, samp: sampler, c: vec3i, v: vec3f) -> vec4f {
  let h = textureLoad(hat, c, 0);
  let shift = S.dt * v / S.cellSize;
  let here = vec3f(c) + 0.5;
  let back = here - shift;
  let fwd = here + shift;
  // near the walls the round trip leaves the grid: keep the first-order value
  if (any(back < vec3f(1.0)) || any(back > S.dims - 1.0) || any(fwd < vec3f(1.0)) || any(fwd > S.dims - 1.0)) { return h; }
  let r = h + 0.5 * (textureLoad(src, c, 0) - textureSampleLevel(hat, samp, fwd / S.dims, 0.0));
  let b = vec3i(floor(back - 0.5));
  var lo = vec4f(1e9);
  var hi = vec4f(-1e9);
  for (var i = 0; i < 8; i++) {
    let q = textureLoad(src, clampC(b + vec3i(i & 1, (i >> 1) & 1, i >> 2)), 0);
    lo = min(lo, q);
    hi = max(hi, q);
  }
  return clamp(r, lo, hi);
}
`;

  const correctVel = SIM_COMMON + MACCORMACK_FN + /* wgsl */ `
@group(0) @binding(1) var src: texture_3d<f32>;
@group(0) @binding(2) var hat: texture_3d<f32>;
@group(0) @binding(3) var samp: sampler;
@group(0) @binding(4) var dst: texture_storage_3d<rgba16float, write>;
@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let c = vec3i(id);
  if (outside(c)) { return; }
  var q = macCormack(src, hat, samp, c, textureLoad(src, c, 0).xyz);
  if (c.y == 0) { q.y = max(q.y, 0.0); }
  textureStore(dst, c, q);
}
`;

  const COMBUSTION_FN = /* wgsl */ `
const SWELL = 0.22;   // volume gained per unit of fuel burnt
// Fuel burnt per second. The fuel-rich core lacks oxygen, so it burns from the outside in.
fn burnRate(fuel: f32, temp: f32) -> f32 {
  let air = mix(1.0, 0.3, saturate(fuel * 0.8));
  return min(fuel / max(S.dt, 1e-3), S.burn * air * smoothstep(0.15, 0.45, temp));
}
// Oxygen left in a cell: fuel, and the soot of what already burnt, take the place of the air
fn oxygen(fuel: f32, soot: f32) -> f32 { return saturate(1.0 - 0.62 * fuel - 0.12 * soot); }
fn flameRate(fuel: f32, temp: f32, soot: f32) -> f32 {
  return min(fuel / max(S.dt, 1e-3), S.burn * 0.8 * (0.06 + oxygen(fuel, soot)) * smoothstep(0.12, 0.4, temp));
}
`;

  // Noise coordinates carried by the gas, on the half-resolution grid: displacement of each parcel since the
  // last restart. Two sets restart in turn, each while the other one is showing.
  const carry = SIM_COMMON + /* wgsl */ `
@group(0) @binding(1) var vel: texture_3d<f32>;
@group(0) @binding(2) var srcA: texture_3d<f32>;
@group(0) @binding(3) var srcB: texture_3d<f32>;
@group(0) @binding(4) var samp: sampler;
@group(0) @binding(5) var dstA: texture_storage_3d<rgba16float, write>;
@group(0) @binding(6) var dstB: texture_storage_3d<rgba16float, write>;
@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let dims = vec3f(textureDimensions(dstA));
  if (any(vec3f(id) >= dims)) { return; }
  let uvw = (vec3f(id) * 2.0 + 1.0) / S.dims;
  let step = S.dt * textureSampleLevel(vel, samp, uvw, 0.0).xyz;
  let hs = S.cellSize * 2.0;
  let back = (vec3f(id) + 0.5 - step / hs) / dims;
  var a = textureSampleLevel(srcA, samp, back, 0.0).xyz * (1.0 - S.trailInfo.y) - step;
  var b = textureSampleLevel(srcB, samp, back, 0.0).xyz * (1.0 - S.trailInfo.z) - step;
  a *= min(1.0, 7.0 / max(length(a), 1e-3));
  b *= min(1.0, 7.0 / max(length(b), 1e-3));
  textureStore(dstA, id, vec4f(a, 0.0));
  textureStore(dstB, id, vec4f(b, 0.0));
}
`;

  // Fire light diffusing from cell to cell through the smoke, on the half-resolution grid
  const radiance = SIM_COMMON + BLACKBODY + /* wgsl */ `
@group(0) @binding(1) var low: texture_3d<f32>;
@group(0) @binding(2) var src: texture_3d<f32>;
@group(0) @binding(3) var dst: texture_storage_3d<rgba16float, write>;
fn R(c: vec3i, d: vec3i) -> vec3f {
  if (c.y < 0) { return textureLoad(src, vec3i(c.x, 0, c.z), 0).rgb * 0.3; }   // the ground gives some back
  if (any(c >= d) || any(c < vec3i(0))) { return vec3f(0.0); }
  return textureLoad(src, c, 0).rgb;
}
@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let c = vec3i(id);
  let d = vec3i(textureDimensions(dst));
  if (any(c >= d)) { return; }
  let l = textureLoad(low, c, 0);
  let sum = R(c - vec3i(1, 0, 0), d) + R(c + vec3i(1, 0, 0), d) + R(c - vec3i(0, 1, 0), d)
          + R(c + vec3i(0, 1, 0), d) + R(c - vec3i(0, 0, 1), d) + R(c + vec3i(0, 0, 1), d);
  let cell = S.cellSize * 2.0;
  let keep = exp(-cell * (0.05 + l.r * 0.35));
  let r = sum / 6.0 * keep + blackbody(l.g) * saturate(0.1 + l.r * 2.0) * (1.0 - exp(-cell)) * 2.2;
  textureStore(dst, c, vec4f(min(r, vec3f(60.0)), 0.0));
}
`;

  const advectVel = SIM_COMMON + /* wgsl */ `
@group(0) @binding(1) var velField: texture_3d<f32>;
@group(0) @binding(2) var src: texture_3d<f32>;
@group(0) @binding(3) var samp: sampler;
@group(0) @binding(4) var dst: texture_storage_3d<rgba16float, write>;
@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let c = vec3i(id);
  if (outside(c)) { return; }
  let v = textureLoad(velField, c, 0).xyz;
  let back = (vec3f(c) + 0.5) - S.dt * v / S.cellSize;
  var q = textureSampleLevel(src, samp, back / S.dims, 0.0);
  if (c.y == 0) { q.y = max(q.y, 0.0); }
  textureStore(dst, c, q);
}
`;

  const divergence = SIM_COMMON + COMBUSTION_FN + /* wgsl */ `
@group(0) @binding(1) var vel: texture_3d<f32>;
@group(0) @binding(2) var outDiv: texture_storage_3d<r32float, write>;
@group(0) @binding(3) var scal: texture_3d<f32>;
fn Vb(c: vec3i, center: vec3f) -> vec3f {
  if (c.y < 0) { return vec3f(center.x, -center.y, center.z); } // solid ground
  if (outside(c)) { return center; }                               // open boundary
  return textureLoad(vel, c, 0).xyz;
}
@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let c = vec3i(id);
  if (outside(c)) { return; }
  let v = textureLoad(vel, c, 0).xyz;
  let l = Vb(c - vec3i(1, 0, 0), v); let r = Vb(c + vec3i(1, 0, 0), v);
  let d = Vb(c - vec3i(0, 1, 0), v); let u = Vb(c + vec3i(0, 1, 0), v);
  let b = Vb(c - vec3i(0, 0, 1), v); let f = Vb(c + vec3i(0, 0, 1), v);
  var div = ((r.x - l.x) + (u.y - d.y) + (f.z - b.z)) / (2.0 * S.cellSize);

  // Burning gas heats up and swells: the flames push the fireball outward from within
  let sc = textureLoad(scal, c, 0);
  if (algo(64u)) { div -= SWELL * 1.3 * flameRate(sc.b, sc.g, sc.r); }
  else if (algo(2u)) { div -= SWELL * burnRate(sc.b, sc.g); }

  // Divergence source: expanding detonation gases (Feldman et al. 2003).
  // The pressure solve turns this into a physically consistent outward blast.
  let p = worldOf(c);
  let n = i32(S.emitterCount);
  for (var i = 0; i < 8; i++) {
    if (i >= n) { break; }
    let e0 = S.em[2 * i];
    let e1 = S.em[2 * i + 1];
    let age = e1.x;
    let dur = 0.35;
    if (age < dur) {
      let dist = length(p - e0.xyz);
      let R = e0.w;
      if (dist < R) {
        let fall = 1.0 - smoothstep(R * 0.3, R, dist);
        let k = 1.0 - age / dur;
        div -= 3.0 * e1.w / R * fall * k * k;
      }
    }
  }
  textureStore(outDiv, c, vec4f(div, 0.0, 0.0, 0.0));
}
`;

  const PRESSURE_FN = /* wgsl */ `
fn Pb(c: vec3i, center: f32) -> f32 {
  if (c.y < 0) { return center; }   // ground: zero normal gradient
  if (outside(c)) { return 0.0; }   // sides/top: open (p = 0)
  return textureLoad(pres, c, 0).x;
}
`;

  const jacobi = SIM_COMMON + /* wgsl */ `
@group(0) @binding(1) var pres: texture_3d<f32>;
@group(0) @binding(2) var divTex: texture_3d<f32>;
@group(0) @binding(3) var outP: texture_storage_3d<r32float, write>;
` + PRESSURE_FN + /* wgsl */ `
@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let c = vec3i(id);
  if (outside(c)) { return; }
  let pc = textureLoad(pres, c, 0).x;
  let sum = Pb(c - vec3i(1, 0, 0), pc) + Pb(c + vec3i(1, 0, 0), pc)
          + Pb(c - vec3i(0, 1, 0), pc) + Pb(c + vec3i(0, 1, 0), pc)
          + Pb(c - vec3i(0, 0, 1), pc) + Pb(c + vec3i(0, 0, 1), pc);
  let div = textureLoad(divTex, c, 0).x;
  let p = (sum - S.cellSize * S.cellSize * div) / 6.0;
  textureStore(outP, c, vec4f(p, 0.0, 0.0, 0.0));
}
`;

  const project = SIM_COMMON + /* wgsl */ `
@group(0) @binding(1) var vel: texture_3d<f32>;
@group(0) @binding(2) var pres: texture_3d<f32>;
@group(0) @binding(3) var outVel: texture_storage_3d<rgba16float, write>;
` + PRESSURE_FN + /* wgsl */ `
@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let c = vec3i(id);
  if (outside(c)) { return; }
  let pc = textureLoad(pres, c, 0).x;
  let grad = vec3f(Pb(c + vec3i(1, 0, 0), pc) - Pb(c - vec3i(1, 0, 0), pc),
                   Pb(c + vec3i(0, 1, 0), pc) - Pb(c - vec3i(0, 1, 0), pc),
                   Pb(c + vec3i(0, 0, 1), pc) - Pb(c - vec3i(0, 0, 1), pc)) / (2.0 * S.cellSize);
  var v = textureLoad(vel, c, 0).xyz - grad;
  if (c.y == 0) { v.y = max(v.y, 0.0); }
  v = clamp(v, vec3f(-120.0), vec3f(120.0));
  textureStore(outVel, c, vec4f(v, 0.0));
}
`;

  const scalars = SIM_COMMON + MACCORMACK_FN + COMBUSTION_FN + /* wgsl */ `
@group(0) @binding(1) var vel: texture_3d<f32>;
@group(0) @binding(2) var src: texture_3d<f32>;
@group(0) @binding(3) var samp: sampler;
@group(0) @binding(4) var dst: texture_storage_3d<rgba16float, write>;
@group(0) @binding(5) var hat: texture_3d<f32>;
@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let c = vec3i(id);
  if (outside(c)) { return; }
  let p = worldOf(c);
  let dt = S.dt;
  let v = textureLoad(vel, c, 0).xyz;
  let back = (vec3f(c) + 0.5) - dt * v / S.cellSize;
  var s = textureSampleLevel(src, samp, back / S.dims, 0.0);
  if (algo(1u)) { s = macCormack(src, hat, samp, c, v); }
  var soot = s.r;
  var temp = s.g;
  var fuel = s.b;
  var dust = s.a;

  if (algo(64u)) {
    let ox = oxygen(fuel, soot);
    let burn = min(fuel, flameRate(fuel, temp, soot) * dt);
    fuel -= burn;
    temp += burn * 2.3;
    // hot fuel without air cracks into soot; hot soot with air burns away
    soot += burn * 0.7 + fuel * (1.0 - ox) * smoothstep(0.5, 1.4, temp) * 0.8 * dt;
    let thin = exp(-SWELL * burn);
    soot *= thin; fuel *= thin; dust *= thin;
    soot *= exp(-0.8 * dt * ox * smoothstep(1.1, 2.0, temp));
    temp *= exp(-0.32 * dt);
    temp /= pow(1.0 + 0.16 * temp * temp * temp * dt, 1.0 / 3.0);
  } else if (algo(2u)) {
    let burn = min(fuel, burnRate(fuel, temp) * dt);
    let rich = saturate(fuel * 0.8);
    fuel -= burn;
    temp += burn * 2.2;
    soot += burn * mix(0.8, 1.9, rich);   // starved flames smoke more
    // swelling gas thins out: the same soot and dust fill a larger volume
    let thin = exp(-SWELL * burn);
    soot *= thin; fuel *= thin; dust *= thin;
    // soot burns off where the gas is hot and has air: clean bright flame edges
    soot *= exp(-0.6 * dt * smoothstep(1.1, 2.0, temp) * (1.0 - rich));
    // cooling: mixing with air, plus radiation in T^4 (exact solution, stable for any time step)
    temp *= exp(-0.3 * dt);
    temp /= pow(1.0 + 3.0 * 0.05 * temp * temp * temp * dt, 1.0 / 3.0);
  } else {
    // hot fuel burns, releasing heat and soot
    let burn = min(fuel, S.burn * dt * smoothstep(0.15, 0.45, temp));
    fuel -= burn;
    temp += burn * 2.2;
    soot += burn * 1.5;
    // Cooling (convective + a radiative-like term that bites hard when very hot)
    temp *= exp(-S.cool * dt * (0.5 + 0.6 * temp));
  }
  // Once cool, smoke clears within seconds. The constant part finishes off the thin leftovers, and the
  // rate rises with density, so several clouds on top of each other don't linger much longer than one.
  let cold = 1.0 - smoothstep(0.3, 1.0, temp);
  let keep = exp(-(0.06 + cold * (0.5 + 0.25 * min(soot + dust, 4.0))) * dt);
  soot = max(soot * keep - 0.12 * cold * dt, 0.0);
  dust = max(dust * keep - 0.12 * cold * dt, 0.0);
  fuel *= exp(-0.4 * dt);

  // Along each missile's path this frame. amount < 0: it bores a tunnel through the fireball; > 10: it comes out of it
  // trailing flames; otherwise exhaust, soot and a little heat
  let tn = i32(S.trailInfo.x);
  for (var i = 0; i < 16; i++) {
    if (i >= tn) { break; }
    let a = S.tr[2 * i];
    let b = S.tr[2 * i + 1];
    let ab = b.xyz - a.xyz;
    let t = saturate(dot(p - a.xyz, ab) / max(dot(ab, ab), 1e-6));
    let d = length(p - (a.xyz + ab * t));
    let r = a.w;
    if (b.w < 0.0 && d < r * 2.2) {
      // the air it lets in sets the gas around the tunnel alight again
      let q = (d / r - 1.25) / 0.6;
      let ring = exp(-q * q) * smoothstep(0.15, 0.6, soot + dust * 0.5 + temp * 0.3);
      temp = max(temp, 2.1 * ring); fuel = max(fuel, 0.55 * ring);
    }
    if (d < r) {
      // fade out near the domain walls so the trail never ends in a hard cut
      let cc = (p - S.domainMin) / S.cellSize;
      let edge = min(min(cc, S.dims - cc), vec3f(1e3, 1e3, 1e3));
      let wall = saturate((min(edge.x, edge.z) - 2.0) / 8.0) * saturate((S.dims.y - cc.y - 2.0) / 6.0);
      let k = (1.0 - smoothstep(r * 0.25, r, d)) * wall;
      if (b.w < 0.0) {
        let hole = exp(-k * 30.0 * dt);
        soot *= hole; fuel *= hole; dust *= hole; temp *= mix(1.0, hole, 0.75);
      } else if (b.w > 10.0) {
        let h = (b.w - 10.0) * k;
        temp = max(temp, 1.9 * h); fuel = max(fuel, 0.5 * h); soot = max(soot, 0.55 * h);
      } else {
        soot += b.w * k;
        temp += 0.12 * k;
      }
    }
  }

  // Emitters: irregular fireball of fuel + heat, plus dust kicked up at ground level
  let n = i32(S.emitterCount);
  for (var i = 0; i < 8; i++) {
    if (i >= n) { break; }
    let e0 = S.em[2 * i];
    let e1 = S.em[2 * i + 1];
    let ex = S.ex[i];
    let age = e1.x;
    let inject = 0.3;
    if (age < inject) {
      // stretched emitters (columns, jets) are tall ellipsoids sitting on their base
      let st = max(ex.z, 1.0);
      let ctr = e0.xyz + vec3f(0.0, e0.w * (st - 1.0) * 0.8, 0.0);
      let d = (p - ctr) / vec3f(1.0, st, 1.0);
      let dist = length(d);
      let lump = vnoise3(p * 0.35 + e0.xyz * 0.1) * 0.6 + vnoise3(p * 0.9 + 7.0) * 0.4;
      let R = e0.w * (0.7 + 0.6 * lump);
      var body = 1.0 - smoothstep(R * 0.4, R, dist);
      if (algo(32u)) {
        // a core with lobes bursting out of it, each its own ball: no two blasts have the same outline
        body = 1.0 - smoothstep(0.34, 0.56, dist / e0.w + (0.5 - lump) * 0.3);
        for (var j = 0; j < 7; j++) {
          let q = e0.xyz * 0.37 + vec3f(f32(j) * 17.3, f32(j) * 5.1, f32(j) * 9.7);
          let az = (f32(j) + hash3(q) * 0.8) * 2.39996;
          let up = hash3(q + 3.1) * 1.15 - 0.2;
          let dir = vec3f(cos(az) * sqrt(max(1.0 - up * up, 0.0)), up, sin(az) * sqrt(max(1.0 - up * up, 0.0)));
          let lr = 0.26 + 0.24 * hash3(q + 7.7);
          let ld = length(d / e0.w - dir * (0.6 + 0.38 * hash3(q + 1.9)));
          body = max(body, 1.0 - smoothstep(lr * 0.6, lr * 1.1, ld + (0.5 - lump) * 0.22));
        }
      }
      if (body > 0.0) {
        let k = body * dt / inject;
        temp += 1.6 * ex.x * k;
        if (algo(32u)) { temp = max(temp, 1.7 * ex.x * smoothstep(0.05, 0.6, body) * (1.0 - age / inject)); }     // white-hot from the very first instant
        fuel += e1.y * k;
        soot += e1.z * 0.9 * k;
        dust += ex.y * k;
      }
      let ringR = e0.w * 2.2;
      let dr = length((p - e0.xyz).xz);
      if (p.y < e0.y - 0.6 * e0.w + 2.5 && dr < ringR) {   // e0.y = ground + 0.6 R
        dust += (e1.w / 40.0) * 1.2 * ex.w * (1.0 - smoothstep(ringR * 0.5, ringR, dr)) * dt / inject * lump;
      }
    }
  }

  // Fade near the domain walls so nothing piles up against them
  let g = (vec3f(c) + 0.5) / S.dims;
  let edge = smoothstep(0.0, 0.07, g.x) * smoothstep(1.0, 0.93, g.x)
           * smoothstep(0.0, 0.07, g.z) * smoothstep(1.0, 0.93, g.z)
           * smoothstep(1.0, 0.92, g.y);
  let out = clamp(vec4f(soot, temp, fuel, dust) * vec4f(edge, 1.0, edge, edge), vec4f(0.0), vec4f(8.0, 4.0, 8.0, 8.0));
  textureStore(dst, c, out);
}
`;

  const lowres = SIM_COMMON + /* wgsl */ `
@group(0) @binding(1) var scal: texture_3d<f32>;
@group(0) @binding(2) var outLow: texture_storage_3d<rgba16float, write>;
@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let c = vec3i(id);
  if (any(c >= vec3i(textureDimensions(outLow)))) { return; }
  var acc = vec4f(0.0);
  for (var z = 0; z < 2; z++) {
    for (var y = 0; y < 2; y++) {
      for (var x = 0; x < 2; x++) {
        acc += textureLoad(scal, clampC(c * 2 + vec3i(x, y, z)), 0);
      }
    }
  }
  acc /= 8.0;
  // Sun optical depth from this cell, computed once here instead of per ray-march sample:
  // 4 growing steps toward the sun through the full-res field (b channel)
  let SUN = normalize(vec3f(${window.SKY.sun.map((v) => v.toFixed(5)).join(', ')}));
  var od = 0.0;
  var sl = 1.5;
  var sp = S.domainMin + (vec3f(c * 2) + 1.0) * S.cellSize;
  for (var k = 0; k < 4; k++) {
    sp += SUN * sl;
    let g = vec3i(floor((sp - S.domainMin) / S.cellSize));
    if (!outside(g)) { let v = textureLoad(scal, g, 0); od += (v.r * 0.6 + v.a * 0.5) * sl; }
    sl *= 1.9;
  }
  textureStore(outLow, c, vec4f(acc.r * 0.6 + acc.a * 0.5, acc.g, od, 0.0));
}
`;

  const clear4 = /* wgsl */ `
@group(0) @binding(0) var outT: texture_storage_3d<rgba16float, write>;
@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (any(id >= textureDimensions(outT))) { return; }
  textureStore(outT, vec3i(id), vec4f(0.0));
}
`;
  const clear1 = clear4.replace('rgba16float', 'r32float');

  // ---------------------------------------------------------------------------
  // Volumetric ray-marcher (rendered at half resolution, then composited)
  // ---------------------------------------------------------------------------
  const volume = COMMON + LIGHTING + FULLSCREEN_VS + HEIGHT + CLOUDS + BLACKBODY + /* wgsl */ `
@group(0) @binding(0) var<uniform> G: Globals;
fn algo(bit: u32) -> bool { return (u32(G.smoke.y + 0.5) & bit) != 0u; }
@group(0) @binding(1) var scal: texture_3d<f32>;
@group(0) @binding(2) var lowTex: texture_3d<f32>;
@group(0) @binding(3) var noise3: texture_3d<f32>;
@group(0) @binding(4) var samp: sampler;
@group(0) @binding(5) var rsamp: sampler;
@group(0) @binding(6) var carryA: texture_3d<f32>;
@group(0) @binding(7) var carryB: texture_3d<f32>;
@group(0) @binding(8) var radTex: texture_3d<f32>;
@group(0) @binding(9) var<storage, read> H: array<f32>;   // terrain: craters, base heights
@group(0) @binding(10) var<storage, read> B: array<f32>;
@group(1) @binding(0) var sceneDepth: texture_depth_2d;

const EXT = 2.6;   // extinction per unit density per meter

fn lowAt(p: vec3f) -> vec4f {
  return textureSampleLevel(lowTex, samp, (p - G.volMin.xyz) / G.volSize.xyz, 0.0);
}

// Billow noise at a (carried) position
fn billow(q: vec3f, near: f32) -> f32 {
  let np = q * 0.075;
  let n1 = textureSampleLevel(noise3, rsamp, np, 0.0).r;
  let n2 = textureSampleLevel(noise3, rsamp, np * 2.7 + vec3f(0.31, 0.17, 0.53), 0.0).g;
  let nz = n1 * 0.68 + n2 * 0.32;
  if (near <= 0.0) { return nz; }
  // a finer octave close to the camera: crisp cauliflower billows instead of soft blobs
  let n3 = textureSampleLevel(noise3, rsamp, np * 7.3 + vec3f(0.71, 0.43, 0.29), 0.0).r;
  return mix(nz, nz * 0.82 + n3 * 0.18, near);
}
// Swirls too small for the grid, as a displacement (m) of where the gas is looked up: folds the flame sheets
fn swirl(q: vec3f, near: f32) -> vec3f {
  let a = q * 0.075;
  let n1 = textureSampleLevel(noise3, rsamp, a * 1.1 + vec3f(0.07, 0.41, 0.23), 0.0).rg;
  let n2 = textureSampleLevel(noise3, rsamp, a * 1.7 + vec3f(0.57, 0.11, 0.83), 0.0).rg;
  var d = (vec3f(n1.x, n2.x, n1.y) - 0.5) * vec3f(2.6, 2.6, 1.5);
  if (near > 0.0) { let m = textureSampleLevel(noise3, rsamp, a * 4.3 + vec3f(0.33, 0.77, 0.19), 0.0).rg; d += near * (vec3f(m.x, m.y, 1.0 - m.x) - 0.5) * 1.0; }
  return d;
}
// Cauliflower: big knobs carrying smaller ones, down to about ten centimetres. 1 = top of a knob, 0 = bottom of a crease
fn knobs(q: vec3f, near: f32) -> f32 {
  let np = q * 0.075;
  let n1 = textureSampleLevel(noise3, rsamp, np * 0.8, 0.0).r;
  let n2 = textureSampleLevel(noise3, rsamp, np * 2.3 + vec3f(0.31, 0.17, 0.53), 0.0).r;
  let n3 = textureSampleLevel(noise3, rsamp, np * 5.6 + vec3f(0.71, 0.43, 0.29), 0.0).r;
  var n = n1 * 0.44 + n2 * 0.38 + n3 * 0.18;
  if (near > 0.0) { n += near * 0.16 * (textureSampleLevel(noise3, rsamp, np * 13.0 + vec3f(0.13, 0.67, 0.41), 0.0).g - 0.5); }
  return saturate((n - 0.5) * 1.7 + 0.5);
}
fn hg(c: f32, g: f32) -> f32 { return (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * c, 1.5); }

// Dust torn off the ground by the blast waves: a layer that follows the terrain, thrown up as the front goes by,
// then billowing, slowing down and settling. Density at p, h metres above the ground.
const DUST_TOP = 4.6;
fn dustAt(p: vec3f, h: f32, fine: bool) -> f32 {
  var sum = 0.0;
  for (var i = 0; i < 4; i++) {
    let g = G.gust[i];
    if (g <= 0.0) { continue; }
    let d = p.xz - G.shocks[i].xz;
    let r = length(d);
    if (r > 72.0 || r > G.shocks[i].w + 4.0) { continue; }
    let out = d / max(r, 0.5);
    let a0 = max((G.shocks[i].w - r) / 95.0, 0.0);       // seconds since the front went by
    // the billows roll outward with the dust and rise a little
    let q = p - vec3f(out.x, 0.0, out.y) * 4.5 * (1.0 - exp(-2.2 * a0)) - vec3f(0.0, 1.1 * a0, 0.0) + vec3f(f32(i) * 7.3, 0.0, 0.0);
    let big = textureSampleLevel(noise3, rsamp, q * 0.045, 0.0).r;
    var n = big * 0.55 + textureSampleLevel(noise3, rsamp, q * 0.13 + vec3f(0.31, 0.17, 0.53), 0.0).r * 0.45;
    if (fine) { n = n * 0.75 + textureSampleLevel(noise3, rsamp, q * 0.42 + vec3f(0.71, 0.43, 0.29), 0.0).r * 0.25; }
    n = saturate((n - 0.5) * 1.8 + 0.5);
    let a = max((G.shocks[i].w - r + (big - 0.5) * 7.0) / 95.0, 0.0);   // ragged front
    let k = min(g, 1.7) * (26.0 / (26.0 + r)) * (1.0 - smoothstep(50.0, 70.0, r)) * smoothstep(2.0, 7.0, r);
    let top = min((0.5 + 2.4 * (1.0 - exp(-2.6 * a))) * (0.45 + 1.0 * n) * (0.35 + 0.75 * k), DUST_TOP);
    let y = h / max(top, 0.1);
    let body = saturate((1.0 - y + (n - 0.55) * 0.9) * 2.6) * saturate((n - 0.12 - 0.22 * a) * 3.0);
    sum += body * k * smoothstep(0.0, 0.05, a) * exp(-1.7 * a);
  }
  // smooth landing: low clouds bursting out from under the car
  for (var i = 0; i < 6; i++) {
    let u = G.puffs[i];
    if (u.w <= 0.0) { continue; }
    let d = p.xz - u.xy;
    let r = length(d);
    let R = 1.5 + 1.5 * (1.0 - exp(-3.2 * u.z));
    if (r > R * 1.3) { continue; }
    let q = p - vec3f(u.x, 0.0, u.y) * 1.0 - vec3f(d.x, 0.0, d.y) / max(r, 0.4) * 1.1 * (1.0 - exp(-3.2 * u.z)) - vec3f(0.0, 0.7 * u.z, 0.0) + vec3f(f32(i) * 5.7);
    var n = textureSampleLevel(noise3, rsamp, q * 0.11, 0.0).r * 0.55 + textureSampleLevel(noise3, rsamp, q * 0.29 + vec3f(0.31, 0.17, 0.53), 0.0).r * 0.45;
    n = saturate((n - 0.5) * 1.8 + 0.5);
    // highest around the edge, where it rolls up; low in the middle, so the car stays visible
    let top = (0.4 + 0.85 * (1.0 - exp(-3.0 * u.z))) * (0.5 + 0.9 * n) * mix(0.5, 1.0, smoothstep(0.3, 0.8, r / R));
    let body = saturate((1.0 - h / top + (n - 0.55) * 0.8) * 2.4) * (1.0 - smoothstep(0.55, 1.0, r / R + (0.5 - n) * 0.5));
    sum += body * u.w * 4.6 * smoothstep(0.0, 0.05, u.z) * exp(-2.0 * u.z);
  }
  return sum;
}
// Marches the dust layer: rgb (premultiplied), a, distance of the dust (60000 = none)
struct Dust { c: vec4f, dist: f32 };
fn marchDust(ro: vec3f, rd: vec3f, tEnd: f32, jitter: f32) -> Dust {
  var o = Dust(vec4f(0.0), 60000.0);
  // stretch of the ray that can meet any of the rings
  var t = 1e9; var t1 = 0.0;
  let A = max(dot(rd.xz, rd.xz), 1e-6);
  for (var i = 0; i < 4; i++) {
    if (G.gust[i] <= 0.0) { continue; }
    let oc = ro.xz - G.shocks[i].xz;
    let R = min(G.shocks[i].w + 4.0, 72.0);
    let b = dot(oc, rd.xz);
    let disc = b * b - A * (dot(oc, oc) - R * R);
    if (disc <= 0.0) { continue; }
    let sq = sqrt(disc);
    t = min(t, max((-b - sq) / A, 0.0)); t1 = max(t1, (-b + sq) / A);
  }
  for (var i = 0; i < 6; i++) {
    if (G.puffs[i].w <= 0.0) { continue; }
    let oc = ro.xz - G.puffs[i].xy;
    let b = dot(oc, rd.xz);
    let disc = b * b - A * (dot(oc, oc) - 49.0);
    if (disc <= 0.0) { continue; }
    let sq = sqrt(disc);
    t = min(t, max((-b - sq) / A, 0.0)); t1 = max(t1, (-b + sq) / A);
  }
  t1 = min(t1, tEnd);
  if (t >= t1) { return o; }
  let e = ro.xz + rd.xz * t1;
  // the colour of the ground it's lifted from: soil, sand, red clay, white salt...
  let tint = dustTint(e);
  let sun = sunDir();
  let cosT = dot(rd, sun);
  let ph = 0.6 + 0.16 * hg(cosT, 0.7) + 0.4 * hg(cosT, -0.25);
  var trans = 1.0;
  var L = vec3f(0.0);
  t += (0.4 + t * 0.02) * jitter;
  for (var i = 0; i < 44; i++) {
    if (t >= t1 || trans < 0.03) { break; }
    let p = ro + rd * t;
    let h = p.y - heightAt(p.xz);
    if (h > DUST_TOP) {                                   // above the layer: jump down to it
      if (rd.y > 0.1) { break; }
      t += max(0.5, (h - DUST_TOP) * 0.8); continue;
    }
    let near = t < 60.0;
    let st = 0.4 + t * 0.022;
    var d = dustAt(p, max(h, 0.0), near);
    if (d > 0.004) {
      d *= mix(0.45, 1.0, smoothstep(ROAD_HW - 0.5, ROAD_HW + 2.0, abs(roadSD(p.xz)))) * 0.34;    // little to lift off the asphalt
      let od = dustAt(p + sun * 0.7, max(h, 0.0) + sun.y * 0.7, false) * 1.1 + d * 0.5;
      let lit = 0.7 * ph * exp(-od * 1.6) + 0.22 * exp(-od * 0.5);
      let ao = 0.5 + 0.5 * saturate(h / 2.5);
      let col = tint * (G.sky1.xyz * lit + G.sky2.xyz * ao + explosionLightSoft(p, -rd) * 0.6);
      let k = exp(-d * st);
      L += trans * col * (1.0 - k);
      trans *= k;
      if (o.dist > 59999.0 && trans < 0.85) { o.dist = t; }
    }
    t += st;
  }
  o.c = vec4f(L, 1.0 - trans);
  return o;
}

struct VolOut { @location(0) color: vec4f, @location(1) front: vec4f };
@fragment fn fs(in: FSOut) -> VolOut {
  let ndc = vec2f(in.uv.x * 2.0 - 1.0, 1.0 - in.uv.y * 2.0);
  let far = G.invViewProj * vec4f(ndc, 1.0, 1.0);
  let ro = G.camPos;
  let rd = normalize(far.xyz / far.w - ro);

  let bmin = G.volMin.xyz;
  let bmax = bmin + G.volSize.xyz;
  let rds = select(rd, vec3f(1e-6), abs(rd) < vec3f(1e-6));
  let inv = 1.0 / rds;
  let ta = (bmin - ro) * inv;
  let tb = (bmax - ro) * inv;
  let tn = min(ta, tb);
  let tf = max(ta, tb);
  let tmin = max(max(max(tn.x, tn.y), tn.z), 0.0);
  var tmax = min(min(tf.x, tf.y), tf.z);
  // Stop at opaque scene geometry (terrain, crater walls, hills)
  let dDims = vec2f(textureDimensions(sceneDepth));
  let px = vec2i(clamp(in.uv * dDims, vec2f(0.0), dDims - 1.0));
  let dz = textureLoad(sceneDepth, px, 0);
  if (dz < 1.0) {
    let wp = G.invViewProj * vec4f(ndc, dz, 1.0);
    tmax = min(tmax, length(wp.xyz / wp.w - ro));
  }
  let jitter = fract(sin(dot(in.pos.xy + fract(G.time * 7.31) * 97.0, vec2f(12.9898, 78.233))) * 43758.5453);
  var trans = 1.0;
  var front = 60000.0;   // distance where the smoke becomes noticeably opaque (for particle sorting)
  var L = vec3f(0.0);
  if (tmax > tmin) {
  let crust = algo(32u);
  let baseStep = G.volMin.w * G.volDims.w;
  var stepLen = baseStep;
  var t = tmin + stepLen * jitter;
  let maxSteps = i32(G.volSize.w);
  let noiseDrift = vec3f(G.time * 0.05, -G.time * 0.12, G.time * 0.03);

  for (var i = 0; i < maxSteps; i++) {
    if (t > tmax || trans < 0.01) { break; }
    let p = ro + rd * t;
    stepLen = baseStep;
    let uvw = (p - bmin) / G.volSize.xyz;
    // Empty-space skip on the 2x downsampled field (cheap, cache friendly)
    let low = textureSampleLevel(lowTex, samp, uvw, 0.0);
    if (low.r < 0.0015 && low.a < 0.002 && low.g < 0.02) { t += stepLen * 2.5; continue; }
    let s = textureSampleLevel(scal, samp, uvw, 0.0);
    let rawD = s.r * 0.6 + s.a * 0.5;
    let temp = s.g;
    if (rawD < 0.004 && temp < 0.03) { t += stepLen * 1.6; continue; }

    // Sub-grid pyroclastic detail: billowy Worley noise erodes the thin edges,
    // dense cores stay solid.
    let nearDetail = 1.0 - smoothstep(25.0, 70.0, t);
    var nz = 0.0;
    if (crust) {
      stepLen = baseStep * 0.6;   // thin steps inside the gas: the small knobs stay crisp
      if (algo(4u)) {
        let wa = G.smoke.x;
        var m = 0.0;
        if (wa > 0.03) { m += wa * (knobs(p + textureSampleLevel(carryA, samp, uvw, 0.0).xyz, nearDetail) - 0.5); }
        if (wa < 0.97) { m += (1.0 - wa) * (knobs(p + textureSampleLevel(carryB, samp, uvw, 0.0).xyz + vec3f(5.3, 2.1, 8.7), nearDetail) - 0.5); }
        nz = saturate(0.5 + m / sqrt(wa * wa + (1.0 - wa) * (1.0 - wa)));
      } else { nz = knobs(p + noiseDrift, nearDetail); }
    } else if (algo(4u)) {
      let wa = G.smoke.x; let wb = 1.0 - wa;
      var m = 0.0;
      if (wa > 0.03) { m += wa * (billow(p + textureSampleLevel(carryA, samp, uvw, 0.0).xyz, nearDetail) - 0.5); }
      if (wb > 0.03) { m += wb * (billow(p + textureSampleLevel(carryB, samp, uvw, 0.0).xyz + vec3f(5.3, 2.1, 8.7), nearDetail) - 0.5); }
      nz = saturate(0.5 + 0.85 * m / sqrt(wa * wa + wb * wb));   // same contrast all through the crossfade
    } else { nz = billow(p + noiseDrift, nearDetail); }
    // Level-set style remap: noise + coverage above a threshold -> crisp billow surfaces
    let cover = saturate(rawD * 1.6);
    let shapeN = saturate((nz + cover - 0.95) * select(4.0, 7.0, crust));
    // gas right against the lens is thinned out: driving through a fireball no longer fills the view
    let nearF = smoothstep(1.0, 11.0, t);
    // fade out against the walls of the simulation box with a ragged edge: no flat-topped, boxy fireballs
    let e3 = min(uvw, 1.0 - uvw);
    let edgeD = min(min(e3.x, e3.z), e3.y * 0.7) + (nz - 0.5) * 0.06;
    let boxF = smoothstep(0.0, 0.09, edgeD);
    let dens = shapeN * saturate(rawD * 3.0) * select(1.3, 2.4, crust) * nearF * boxF;
    let sigma = dens * EXT;

    // Emission: incandescent gas/soot, hot pockets modulated by the detail noise
    let te = temp * mix(0.55, 1.35, nz);
    let x = saturate(te * 0.5);
    // fire shows through the folds: brighter in the noise valleys, dimmer on the billow tops
    let fold = mix(1.35, 0.7, smoothstep(0.35, 0.8, nz));
    var emis = fireColor(x) * (x * x * x * x) * 38.0 * fold * saturate(0.25 + dens * 3.0) * nearF * boxF;
    if (algo(16u)) { emis = blackbody(te) * 7.5 * fold * saturate(0.12 + dens * 3.0) * nearF * boxF; }

    if (crust) {
      // the knobs have cooled into a dull crust; between them the cracks open onto the hot gas inside
      let crack = 1.0 - smoothstep(0.3, 0.68, nz);
      let deep = smoothstep(0.1, 0.9, low.r);              // the outer skin mixes with air and cools first
      let tc = temp * mix(0.36, 1.22, crack) * mix(0.66, 1.05, deep);
      emis = blackbody(tc) * vec3f(1.0, 0.92, 0.6) * 3.4 * sigma;
      if (algo(64u)) {
        // the flame itself: a thin sheet where the mixture of fuel and air is right, wrinkled by the small swirls
        let cq = p + select(noiseDrift, textureSampleLevel(carryA, samp, uvw, 0.0).xyz * G.smoke.x + textureSampleLevel(carryB, samp, uvw, 0.0).xyz * (1.0 - G.smoke.x), algo(4u));
        let g = textureSampleLevel(scal, samp, uvw + swirl(cq, nearDetail) / G.volSize.xyz, 0.0);
        let m = log2(max(g.b, 1e-3) / 0.3);
        let sheet = exp(-m * m * 2.0) * smoothstep(0.25, 0.8, g.g);
        let starved = smoothstep(0.5, 1.3, g.b);                    // no air in there: hot but sooty and dull
        let tf = g.g * mix(0.32, 0.95, crack) * mix(1.0, 0.5, starved) + sheet * (0.2 + 0.85 * crack);
        emis = blackbody(tf) * vec3f(1.0, 0.92, 0.6) * 2.9 * sigma;
      }
    }

    // Lighting from the low-res field: sun shadow march, ambient occlusion, fire glow
    let od = low.b;                 // precomputed toward the sun in the low-res pass
    let L_DIR = sunDir();
    // Beer-Lambert sun transmittance + "powder" darkening at the edges of dense cores
    // multiple scattering approximation: light keeps leaking through thick smoke (softer, less flat)
    var sunT = exp(-od * EXT * 0.9) + 0.18 * exp(-od * EXT * 0.25);
    let powder = 1.0 - exp(-dens * 4.0);
    let cosT = dot(rd, L_DIR);
    // two-lobe phase: strong forward scatter (bright silver rim when backlit) plus soft back scatter
    var phase = 0.55 + 0.18 * hg(cosT, 0.75) + 0.45 * hg(cosT, -0.25);
    if (algo(8u)) {
      // each octave of scattering is dimmer, reaches deeper and forgets the light's direction a little more
      sunT = 0.0;
      var amp = 0.42; var reach = 1.0; var g = 1.0;
      for (var k = 0; k < 3; k++) {
        sunT += amp * exp(-od * EXT * reach) * (0.55 + 0.18 * hg(cosT, 0.75 * g) + 0.45 * hg(cosT, -0.25 * g));
        amp *= 0.5; reach *= 0.4; g *= 0.55;
      }
      phase = 1.0;
    }
    let ao = exp(-low.r * 2.5);
    let glowT = low.g;
    var glow = fireColor(saturate(glowT * 0.45)) * glowT * glowT * 1.6;
    if (algo(8u)) { glow = textureSampleLevel(radTex, samp, uvw, 0.0).rgb * 1.5; }
    var pointL = explosionLightSoft(p, -rd) * ao * 0.5;
    if (crust) { glow *= vec3f(0.42, 0.3, 0.22); pointL *= vec3f(0.12, 0.08, 0.05); }   // the crust stays dark against its cracks

    let dustFrac = (s.a * 0.5) / max(rawD, 1e-4);
    // soot is darker and slightly blue-grey, with uneven patches; dust is warm and bright
    let soot = mix(vec3f(0.09, 0.088, 0.09), vec3f(0.26, 0.245, 0.23), nz);
    let albedo = mix(select(soot, mix(vec3f(0.13, 0.1, 0.085), vec3f(0.42, 0.335, 0.27), nz), crust), vec3f(0.55, 0.46, 0.36), dustFrac);
    let ambient = G.sky2.xyz * (0.35 + 0.65 * ao) * (0.6 + 0.4 * uvw.y);
    let scat = albedo * (G.sky1.xyz * sunT * phase * mix(0.6, 1.0, powder) + ambient + glow + pointL);

    let ext = exp(-sigma * stepLen);
    let Sint = scat * sigma + emis;
    if (sigma > 1e-4) {
      L += trans * (Sint - Sint * ext) / sigma;
    } else {
      L += trans * Sint * stepLen;
    }
    trans *= ext;
    if (front > 59999.0 && trans < 0.75) { front = t; }
    t += stepLen;
  }
  }
  // Dust of the blast waves, in front of or behind the explosion's smoke
  if (any(G.gust > vec4f(0.0)) || G.puffs[0].w > 0.0) {
    var tEnd = 170.0;
    if (dz < 1.0) { let wp = G.invViewProj * vec4f(ndc, dz, 1.0); tEnd = min(tEnd, length(wp.xyz / wp.w - ro)); }
    let du = marchDust(ro, rd, tEnd, jitter);
    if (du.dist < front) { L = du.c.rgb + L * (1.0 - du.c.a); front = du.dist; } else { L += trans * du.c.rgb; }
    trans *= 1.0 - du.c.a;
  }
  // Sky pixels: volumetric cumulus behind the smoke
  if (dz >= 1.0 && rd.y > 0.012) {
    let c = marchClouds(ro, rd, jitter);
    L += trans * c.rgb;
    trans *= 1.0 - c.a;
  }
  // seen from inside a fireball the light adds up over many meters: cap it so bloom doesn't white out the screen
  let lum = dot(L, vec3f(0.2126, 0.7152, 0.0722));
  let capV = mix(12.0, 90.0, smoothstep(4.0, 22.0, front));   // only when the gas is right around the camera
  L *= min(1.0, capV / max(lum, 1e-4));
  var o: VolOut;
  o.color = vec4f(L, 1.0 - trans);
  o.front = vec4f(front, 0.0, 0.0, 1.0);
  return o;
}
`;

  window.SHADERS.fluid = { ALGO, correctVel, carry, radiance, curl, forces, advectVel, divergence, jacobi, project, scalars, lowres, clear4, clear1, volume };
})();
