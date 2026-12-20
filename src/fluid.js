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
  const { COMMON, LIGHTING, FULLSCREEN_VS, CLOUDS } = window.SHADERS.lib;

  const SIM_COMMON = /* wgsl */ `
struct Sim {
  dims: vec3f, dt: f32,
  cellSize: f32, time: f32, buoyancy: f32, weight: f32,
  vort: f32, cool: f32, sootDecay: f32, velDecay: f32,
  wind: vec3f, emitterCount: f32,
  domainMin: vec3f, burn: f32,
  em: array<vec4f, 16>,   // per emitter: [pos.xyz, radius], [age, fuel, soot, blastSpeed]
  trailInfo: vec4f,       // x = number of trail segments this frame
  tr: array<vec4f, 32>,   // per segment: [p0.xyz, radius], [p1.xyz, soot amount]
  ex: array<vec4f, 8>,    // per emitter style: [heat, dirt, vertical stretch, ring dust]
  car: array<vec4f, 3>,   // [pos.xyz, active], [vel.xyz, 0], [forward.xz, 0, 0]
  pets: array<vec4f, 16>, // per animal: [pos.xyz, radius], [vel.xyz, active]
};
@group(0) @binding(0) var<uniform> S: Sim;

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
  v.y += dt * (S.buoyancy * s.g - S.weight * (s.r * 0.25 + s.a));

  // Vorticity confinement: re-injects the small swirls numerical diffusion kills.
  // This is what produces the rolling, cauliflower (pyroclastic) billows.
  let eta = vec3f(W(c + vec3i(1, 0, 0)) - W(c - vec3i(1, 0, 0)),
                  W(c + vec3i(0, 1, 0)) - W(c - vec3i(0, 1, 0)),
                  W(c + vec3i(0, 0, 1)) - W(c - vec3i(0, 0, 1)));
  let len = length(eta);
  if (len > 1e-5) {
    let w = textureLoad(curlTex, c, 0).xyz;
    let presence = saturate((s.r + s.a) * 2.0 + s.g);
    v += dt * S.vort * S.cellSize * cross(eta / len, w) * (0.35 + presence);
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
        let jitter = vec3f(vnoise3(q), vnoise3(q + 13.1), vnoise3(q + 27.3)) - 0.5;
        let dir = d / max(dist, 1e-3);
        let blastVel = (dir + jitter * 1.2) * e1.w * (1.0 - age / blastDur);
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

  v *= exp(-S.velDecay * dt);
  if (c.y == 0) { v.y = max(v.y, 0.0); }
  textureStore(outVel, c, vec4f(v, 0.0));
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

  const divergence = SIM_COMMON + /* wgsl */ `
@group(0) @binding(1) var vel: texture_3d<f32>;
@group(0) @binding(2) var outDiv: texture_storage_3d<r32float, write>;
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

  const scalars = SIM_COMMON + /* wgsl */ `
@group(0) @binding(1) var vel: texture_3d<f32>;
@group(0) @binding(2) var src: texture_3d<f32>;
@group(0) @binding(3) var samp: sampler;
@group(0) @binding(4) var dst: texture_storage_3d<rgba16float, write>;
@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let c = vec3i(id);
  if (outside(c)) { return; }
  let p = worldOf(c);
  let dt = S.dt;
  let v = textureLoad(vel, c, 0).xyz;
  let back = (vec3f(c) + 0.5) - dt * v / S.cellSize;
  let s = textureSampleLevel(src, samp, back / S.dims, 0.0);
  var soot = s.r;
  var temp = s.g;
  var fuel = s.b;
  var dust = s.a;

  // Combustion: hot fuel burns, releasing heat and soot
  let burn = min(fuel, S.burn * dt * smoothstep(0.15, 0.45, temp));
  fuel -= burn;
  temp += burn * 2.2;
  soot += burn * 1.5;

  // Cooling (convective + a radiative-like term that bites hard when very hot)
  temp *= exp(-S.cool * dt * (0.5 + 0.6 * temp));
  soot *= exp(-S.sootDecay * dt);
  dust *= exp(-S.sootDecay * 1.8 * dt);
  fuel *= exp(-0.4 * dt);

  // Missile exhaust: soot + a little heat deposited along each missile's path this frame
  let tn = i32(S.trailInfo.x);
  for (var i = 0; i < 16; i++) {
    if (i >= tn) { break; }
    let a = S.tr[2 * i];
    let b = S.tr[2 * i + 1];
    let ab = b.xyz - a.xyz;
    let t = saturate(dot(p - a.xyz, ab) / max(dot(ab, ab), 1e-6));
    let d = length(p - (a.xyz + ab * t));
    let r = a.w;
    if (d < r) {
      // fade out near the domain walls so the trail never ends in a hard cut
      let cc = (p - S.domainMin) / S.cellSize;
      let edge = min(min(cc, S.dims - cc), vec3f(1e3, 1e3, 1e3));
      let wall = saturate((min(edge.x, edge.z) - 2.0) / 8.0) * saturate((S.dims.y - cc.y - 2.0) / 6.0);
      let k = (1.0 - smoothstep(r * 0.25, r, d)) * wall;
      soot += b.w * k;
      temp += 0.12 * k;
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
      if (dist < R) {
        let k = (1.0 - smoothstep(R * 0.4, R, dist)) * dt / inject;
        temp += 1.6 * ex.x * k;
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
  const volume = COMMON + LIGHTING + FULLSCREEN_VS + CLOUDS + /* wgsl */ `
@group(0) @binding(0) var<uniform> G: Globals;
@group(0) @binding(1) var scal: texture_3d<f32>;
@group(0) @binding(2) var lowTex: texture_3d<f32>;
@group(0) @binding(3) var noise3: texture_3d<f32>;
@group(0) @binding(4) var samp: sampler;
@group(0) @binding(5) var rsamp: sampler;
@group(1) @binding(0) var sceneDepth: texture_depth_2d;

const EXT = 2.6;   // extinction per unit density per meter

fn lowAt(p: vec3f) -> vec4f {
  return textureSampleLevel(lowTex, samp, (p - G.volMin.xyz) / G.volSize.xyz, 0.0);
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
  let stepLen = G.volMin.w * G.volDims.w;
  var t = tmin + stepLen * jitter;
  let maxSteps = i32(G.volSize.w);
  let noiseDrift = vec3f(G.time * 0.05, -G.time * 0.12, G.time * 0.03);

  for (var i = 0; i < maxSteps; i++) {
    if (t > tmax || trans < 0.01) { break; }
    let p = ro + rd * t;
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
    let np = (p + noiseDrift) * 0.075;
    let n1 = textureSampleLevel(noise3, rsamp, np, 0.0).r;
    let n2 = textureSampleLevel(noise3, rsamp, np * 2.7 + vec3f(0.31, 0.17, 0.53), 0.0).g;
    var nz = n1 * 0.68 + n2 * 0.32;
    // a finer octave close to the camera: crisp cauliflower billows instead of soft blobs
    let nearDetail = 1.0 - smoothstep(25.0, 70.0, t);
    if (nearDetail > 0.0) {
      let n3 = textureSampleLevel(noise3, rsamp, np * 7.3 + vec3f(0.71, 0.43, 0.29), 0.0).r;
      nz = mix(nz, nz * 0.82 + n3 * 0.18, nearDetail);
    }
    // Level-set style remap: noise + coverage above a threshold -> crisp billow surfaces
    let cover = saturate(rawD * 1.6);
    let shapeN = saturate((nz + cover - 0.95) * 4.0);
    // gas right against the lens is thinned out: driving through a fireball no longer fills the view
    let nearF = smoothstep(1.0, 11.0, t);
    // fade out against the walls of the simulation box with a ragged edge: no flat-topped, boxy fireballs
    let e3 = min(uvw, 1.0 - uvw);
    let edgeD = min(min(e3.x, e3.z), e3.y * 0.7) + (nz - 0.5) * 0.06;
    let boxF = smoothstep(0.0, 0.09, edgeD);
    let dens = shapeN * saturate(rawD * 3.0) * 1.3 * nearF * boxF;
    let sigma = dens * EXT;

    // Emission: incandescent gas/soot, hot pockets modulated by the detail noise
    let te = temp * mix(0.55, 1.35, nz);
    let x = saturate(te * 0.5);
    // fire shows through the folds: brighter in the noise valleys, dimmer on the billow tops
    let fold = mix(1.35, 0.7, smoothstep(0.35, 0.8, nz));
    let emis = fireColor(x) * (x * x * x * x) * 38.0 * fold * saturate(0.25 + dens * 3.0) * nearF * boxF;

    // Lighting from the low-res field: sun shadow march, ambient occlusion, fire glow
    let od = low.b;                 // precomputed toward the sun in the low-res pass
    let L_DIR = sunDir();
    // Beer-Lambert sun transmittance + "powder" darkening at the edges of dense cores
    // multiple scattering approximation: light keeps leaking through thick smoke (softer, less flat)
    let sunT = exp(-od * EXT * 0.9) + 0.18 * exp(-od * EXT * 0.25);
    let powder = 1.0 - exp(-dens * 4.0);
    let cosT = dot(rd, L_DIR);
    // two-lobe phase: strong forward scatter (bright silver rim when backlit) plus soft back scatter
    let gF = 0.75; let gB = -0.25;
    let hgF = (1.0 - gF * gF) / pow(1.0 + gF * gF - 2.0 * gF * cosT, 1.5);
    let hgB = (1.0 - gB * gB) / pow(1.0 + gB * gB - 2.0 * gB * cosT, 1.5);
    let phase = 0.55 + 0.18 * hgF + 0.45 * hgB;
    let ao = exp(-low.r * 2.5);
    let glowT = low.g;
    let glow = fireColor(saturate(glowT * 0.45)) * glowT * glowT * 1.6;
    let pointL = explosionLightSoft(p, -rd) * ao * 0.5;

    let dustFrac = (s.a * 0.5) / max(rawD, 1e-4);
    // soot is darker and slightly blue-grey, with uneven patches; dust is warm and bright
    let soot = mix(vec3f(0.09, 0.088, 0.09), vec3f(0.26, 0.245, 0.23), nz);
    let albedo = mix(soot, vec3f(0.55, 0.46, 0.36), dustFrac);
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

  window.SHADERS.fluid = { curl, forces, advectVel, divergence, jacobi, project, scalars, lowres, clear4, clear1, volume };
})();
