// WGSL shaders for the explosion sim.
(() => {
  // ---- Terrain seed: ?seed=N in the URL, otherwise a new random world every load.
  // Drives the road's path, the land's noise offset and every hashed placement (ramps, pads, puddles).
  const urlSeed = parseInt(new URLSearchParams(location.search).get('seed'), 10);
  const TSEED = Number.isFinite(urlSeed) ? urlSeed : 1 + Math.floor(Math.random() * 999999);
  const srng = (() => { let a = TSEED >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })();
  const TERRAIN = { seed: TSEED, ph: [srng() * 6.2832, srng() * 6.2832, srng() * 6.2832], off: [(srng() - 0.5) * 4000, (srng() - 0.5) * 4000],
    hseed: Math.floor(srng() * 4294967295) >>> 0 };
  TERRAIN.x0 = 140 * Math.sin(TERRAIN.ph[0]) + 45 * Math.sin(TERRAIN.ph[1]) + 12 * Math.sin(TERRAIN.ph[2]);
  window.TERRAIN = TERRAIN;
  // ---- Random sky for this visit: sun position, cloud cover, cloud field, wind, haze.
  const R = (a, b) => a + Math.random() * (b - a);
  const f = (v) => v.toFixed(4);
  // the road heads along +z: the sun stays to the side or a little behind, never in the driver's eyes
  const sunAz = Math.PI / 2 + (Math.random() < 0.5 ? -1 : 1) * R(1.2, 2.3), sunEl = R(0.2, 0.34);      // radians above the horizon: late afternoon
  const warm = 1 - (sunEl - 0.2) / 0.14;                       // lower sun = warmer light
  const cover = Math.random() < 0.2 ? R(0.4, 0.46) : Math.random() < 0.25 ? R(0.18, 0.28) : R(0.28, 0.4);  // fair / overcast-ish / normal (never cloudless)
  const haze = R(0, 0.45);
  const windA = R(0, Math.PI * 2), windS = R(2, 9);
  // Cloud style for this visit: different shapes, sizes and structure each reload
  //   map: weather-map frequency (bigger = smaller, more numerous clouds), shape: billow noise frequency,
  //   tower: how tall dense clouds grow, erode: edge wispiness, stretch: wind-streaked elongation,
  //   flat: flat-topped sheets, coverAdj: shifts the cover
  const STYLES = [
    { name: 'cumulus', map: 1.0, shape: 1.0, tower: 1.0, erode: 1.0, stretch: 1.0, flat: 0.0, coverAdj: 0.0, base: [1000, 1600], thick: [1800, 3000] },
    { name: 'towering', map: 0.6, shape: 0.75, tower: 1.0, erode: 0.8, stretch: 1.0, flat: 0.0, coverAdj: 0.06, base: [900, 1300], thick: [3500, 5000] },
    { name: 'popcorn', map: 2.6, shape: 1.8, tower: 0.55, erode: 1.2, stretch: 1.0, flat: 0.0, coverAdj: 0.02, base: [1100, 1500], thick: [900, 1500] },
    { name: 'stratocumulus', map: 1.4, shape: 1.3, tower: 0.35, erode: 0.7, stretch: 1.6, flat: 1.0, coverAdj: -0.1, base: [1200, 1800], thick: [500, 900] },
    { name: 'streaks', map: 1.2, shape: 1.6, tower: 0.4, erode: 1.6, stretch: 4.5, flat: 0.6, coverAdj: 0.04, base: [2200, 3200], thick: [500, 900] },
    { name: 'scattered giants', map: 0.45, shape: 0.6, tower: 0.9, erode: 1.1, stretch: 1.2, flat: 0.0, coverAdj: 0.1, base: [1000, 1400], thick: [2500, 4000] },
  ];
  const QS = new URLSearchParams(location.search);   // debug: ?clouds=<style>&cover=<0.14..0.47>
  const ST = STYLES.find((t) => t.name === QS.get('clouds')) || STYLES[Math.floor(Math.random() * STYLES.length)];
  const jit = (v) => v * R(0.8, 1.25);
  const coverOf = (t) => Math.min(0.47, Math.max(0.14, QS.has('cover') ? +QS.get('cover') : cover + t.coverAdj));
  const CS = { map: jit(ST.map), shape: jit(ST.shape), tower: ST.tower, erode: jit(ST.erode), stretch: ST.stretch, flat: ST.flat,
    rot: R(0, Math.PI * 2), name: ST.name };
  const SKY = {
    sun: [Math.cos(sunAz) * Math.cos(sunEl), Math.sin(sunEl), Math.sin(sunAz) * Math.cos(sunEl)],
    sunCol: [2.5 - warm * 0.1, 1.85 - warm * 0.25, 1.2 - warm * 0.3],
    horizon: [0.64 + haze * 0.08 + warm * 0.05, 0.53 + haze * 0.06, 0.45 + haze * 0.02 - warm * 0.05],
    zenith: [0.15 + haze * 0.08, 0.24 + haze * 0.06, 0.44 - haze * 0.04],
    cover: coverOf(ST), seed: [R(-5, 5), R(-5, 5)], wind: [Math.cos(windA) * windS, Math.sin(windA) * windS],
    base: R(ST.base[0], ST.base[1]), thick: R(ST.thick[0], ST.thick[1]), style: CS,
  };
  // ---- The sky follows the regions of the ground: each has its own kind of clouds (plain soil: this visit's own), and
  // one kind morphs into the next. The pattern sizes can't slide from one value to another (the whole sky would rush
  // past), so the two patterns are blended; everything else (height, thickness, towers, wisps, cover) simply glides.
  {
    const kind = (name, o) => { const t = Object.assign({}, STYLES.find((q) => q.name === name), o);
      return { name: t.name, map: 0.00006 * jit(t.map), shape: 0.00024 * jit(t.shape), stretch: t.stretch, base: R(t.base[0], t.base[1]), thick: R(t.thick[0], t.thick[1]),
        tower: t.tower, flat: t.flat, erode: jit(t.erode), cover: coverOf(t), bg: t.bg ?? 1 }; };
    const own = { name: CS.name, map: 0.00006 * CS.map, shape: 0.00024 * CS.shape, stretch: CS.stretch, base: SKY.base, thick: SKY.thick, tower: CS.tower, flat: CS.flat, erode: CS.erode, cover: SKY.cover, bg: 1 };
    // same order as the regions: plain, red clay, salt, volcanic, meadow, savanna, badlands, mossy stone, dunes
    const KINDS = QS.has('clouds') ? [own] : [own, kind('cumulus'), kind('streaks'), kind('stratocumulus', { coverAdj: -0.16, thick: [900, 1300] }), kind('popcorn'),
      kind('towering'), kind('scattered giants'), kind('stratocumulus'), kind('streaks', { coverAdj: 0.1, stretch: 6, bg: 0.45, erode: 1.9 })];
    const MORPH = 12;      // seconds from one sky to the next
    const m = SKY.morph = { a: own, b: own, k: 1, want: 0, kinds: KINDS };
    SKY.stepClouds = (dt) => {
      const goal = KINDS[m.want] || own;
      if (m.k >= 1 && goal !== m.b) { m.a = m.b; m.b = goal; m.k = 0; }
      else if (m.k < 1 && goal === m.a) { [m.a, m.b] = [m.b, m.a]; m.k = 1 - m.k; }     // turned back halfway
      m.k = Math.min(1, m.k + dt / MORPH);
      const { a, b } = m, t = ramp(0, 1, m.k), at = (c) => a[c] + (b[c] - a[c]) * t;
      SKY.dayL.cover = at('cover'); SKY.nightL.cover = Math.max(SKY.dayL.cover + 0.2, 0.66);
      return [a.map, a.shape, a.stretch, t, b.map, b.shape, b.stretch, at('bg'), at('base'), at('base') + at('thick'), at('tower'), at('flat'), at('erode'), 0, 0, 0];
    };
  }
  // ---- Night mode (remembered, or ?night=1/0): the sun becomes a big moon, cool dim light, stars
  let NIGHT = false;
  try { NIGHT = localStorage.getItem('boomrun.night') === '1'; } catch (e) { /* storage blocked */ }
  if (QS.has('night')) NIGHT = QS.get('night') === '1';
  SKY.night = NIGHT;
  // Both lighting sets are kept; the shaders read a blend of them (uniforms), so day <-> night can
  // change gradually without recompiling anything. nightK: 0 day, 1 night.
  {
    // the moon: low over the horizon and ahead of where you drive (the road heads along +z)
    const mEl = R(0.09, 0.13), mAz = Math.PI / 2 + R(-0.3, 0.3);
    SKY.dayL = { sun: SKY.sun.slice(), sunCol: SKY.sunCol.slice(), horizon: SKY.horizon.slice(), zenith: SKY.zenith.slice(), ambient: [0.17, 0.22, 0.32] };
    SKY.nightL = { sun: [Math.cos(mAz) * Math.cos(mEl), Math.sin(mEl), Math.sin(mAz) * Math.cos(mEl)], sunCol: [0.34, 0.42, 0.6],
      horizon: [0.028, 0.04, 0.075], zenith: [0.004, 0.008, 0.024], ambient: [0.028, 0.038, 0.065] };
    SKY.nightK = NIGHT ? 1 : 0;
    SKY.nightTarget = SKY.nightK;
    // cloud threshold (higher = fewer clouds): the night sky is mostly clear, for the moon and stars
    SKY.dayL.cover = SKY.cover;
    SKY.nightL.cover = Math.max(SKY.cover + 0.2, 0.66);
    if (NIGHT) SKY.sun = SKY.nightL.sun.slice();     // smoke self-shadow direction (baked in the fluid pass)
  }
  // current lighting, written into the uniforms every frame. nightK runs evenly from 0 (day) to 1 (night):
  // the sun sinks and reddens, sets a little before the middle, and the moon rises over the second half
  const DUSK = [
    [0.36, { horizon: [0.66, 0.31, 0.16], zenith: [0.10, 0.13, 0.27], ambient: [0.125, 0.115, 0.17] }],      // sun on the horizon
    [0.62, { horizon: [0.15, 0.10, 0.13], zenith: [0.018, 0.028, 0.075], ambient: [0.05, 0.055, 0.095] }],   // last light
  ];
  const mix3 = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
  const ramp = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  SKY.lit = () => {
    const k = SKY.nightK, D = SKY.dayL, N = SKY.nightL, keys = [[0, D], ...DUSK, [1, N]];
    let i = 0; while (i < keys.length - 2 && k > keys[i + 1][0]) i++;
    const [k0, A] = keys[i], [k1, B] = keys[i + 1], t = (k - k0) / (k1 - k0), at = (c) => mix3(A[c], B[c], t);
    const moon = k > 0.5, S = moon ? N.sun : D.sun, top = Math.asin(S[1]), az = Math.atan2(S[2], S[0]);
    const el = moon ? top + (-0.1 - top) * (1 - ramp(0.5, 1, k)) : top + (-0.09 - top) * (1 - Math.pow(1 - k / 0.5, 1.15));
    const night = ramp(0.52, 0.95, k);
    // no direct light while neither is up: that hides the switch from the sun's direction to the moon's
    const sunCol = moon ? N.sunCol.map((v) => v * night) : mix3(D.sunCol, [1.5, 0.55, 0.16], ramp(top, 0.02, el)).map((v) => v * ramp(-0.06, 0.05, el));
    return { cover: D.cover + (N.cover - D.cover) * ramp(0, 1, k), sun: [Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el)],
      sunCol, horizon: at('horizon'), zenith: at('zenith'), ambient: at('ambient'), k: night };
  };
  window.SKY = SKY;
  const v3 = (a) => `vec3f(${f(a[0])}, ${f(a[1])}, ${f(a[2])})`;

  // Shared structs and pure helpers. Float layout must match writeUniforms() in main.js.
  const COMMON = /* wgsl */ `
struct Globals {
  viewProj: mat4x4f,
  invViewProj: mat4x4f,
  camPos: vec3f, time: f32,
  camRight: vec3f, dt: f32,
  camUp: vec3f, gravity: f32,
  wind: vec3f, lightCount: f32,
  params: vec4f,                 // exposure, bloom strength, unused, scorch count
  lights: array<vec4f, 8>,       // xyz position, w intensity
  scorches: array<vec4f, 16>,    // x, z, radius, strength
  volMin: vec4f,                 // xyz domain min, w cell size
  volSize: vec4f,                // xyz domain size, w max ray steps
  volDims: vec4f,                // xyz grid dims, w step scale
  warn: array<vec4f, 8>,         // bomb warnings: x, z, radius, countdown progress 0..1
  carShadow: vec4f,              // x, z, yaw, strength
  game: vec4f,                   // arena half-size (0 = none), warning count, terrain mesh center xz
  carShadow2: vec4f,             // rival car: x, z, yaw, strength
  pets: array<vec4f, 8>,         // animal blob shadows: x, z, radius, strength
  sky0: vec4f,                   // sun/moon direction, w = night amount (0 day .. 1 night)
  sky1: vec4f,                   // sun/moon colour
  sky2: vec4f,                   // ambient, w = car height above the ground
  sky3: vec4f,                   // horizon colour
  sky4: vec4f,                   // zenith colour
  shocks: array<vec4f, 4>,       // blast waves: center, radius (0 = none)
  shockK: vec4f,                 // strength of each
  smoke: vec4f,                  // x = blend between the two sets of carried smoke noise, y = explosion techniques in use (bit mask)
  gust: vec4f,                   // how hard each blast wave hits the grass
  pads: array<vec4f, 20>,        // nearest turbo pads: centre xz, direction xz
  puffs: array<vec4f, 6>,        // dust under the car after a smooth landing: x, z, age, strength (0 = none)
  partsB: vec4f,                 // torn-off car parts: circle around all their shadows (x, z, radius), count
  parts: array<vec4f, 64>,       // two per part: shadow centre x, z, strength, softness; inverse shape matrix (xx, xz, zz)
  cloudA: vec4f,                 // clouds of the region being left: map frequency, billow frequency, stretch; w = blend towards cloudB
  cloudB: vec4f,                 // clouds of the region being entered: same; w = amount of background clouds
  cloudH: vec4f,                 // bottom and top of the layer (m), how tall they tower, flat tops
  cloudE: vec4f,                 // x = wispy edges
};

// 64 bytes. kind: 0 fire, 1 smoke, 2 spark, 3 debris, 4 dust, 5 flash
struct Particle {
  pos: vec3f, life: f32,
  vel: vec3f, maxLife: f32,
  kind: f32, size: f32, temp: f32, seed: f32,
  cool: f32, buoy: f32, drag: f32, grow: f32,
};

const LIGHT_COLOR = vec3f(1.0, 0.55, 0.24);
// Daylight: low afternoon sun gives strong shading across the billows
// day/night lighting is live (uniforms), so it can blend smoothly between the two
fn sunDir() -> vec3f { return normalize(G.sky0.xyz); }
fn nightK() -> f32 { return G.sky0.w; }

// Normalized temperature -> emission color (deep red -> orange -> yellow -> white-hot)
fn fireColor(t: f32) -> vec3f {
  let x = saturate(t);
  let c0 = vec3f(0.55, 0.05, 0.01);
  let c1 = vec3f(1.0, 0.24, 0.03);
  let c2 = vec3f(1.0, 0.58, 0.16);
  let c3 = vec3f(1.0, 0.9, 0.72);
  if (x < 0.33) { return mix(c0, c1, x / 0.33); }
  if (x < 0.66) { return mix(c1, c2, (x - 0.33) / 0.33); }
  return mix(c2, c3, (x - 0.66) / 0.34);
}
`;

  // Terrain heightmap: HM_N x HM_N floats covering HM_EXT meters, centered on the origin.
  // Needs `H: array<f32>` declared in the module.
  const HEIGHT = /* wgsl */ `
const HM_N = 512u;
const HM_EXT = 160.0;

// Integer hash (PCG-style): no sin() artifacts, no visible repetition at any scale
fn hashI(p: vec2i) -> f32 {
  var h = ((u32(p.x) * 1597334673u) ^ (u32(p.y) * 3812015801u)) ^ ${TERRAIN.hseed}u;
  h = h * 747796405u + 2891336453u;
  h = ((h >> ((h >> 28u) + 4u)) ^ h) * 277803737u;
  h = (h >> 22u) ^ h;
  return f32(h) / 4294967295.0;
}
// Value noise, quintic interpolation, range 0..1
fn gnoise(p: vec2f) -> f32 {
  let i = vec2i(floor(p));
  let f = fract(p);
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  // hashI of the four corners at once: they share the multiplications of their coordinates
  let x = u32(i.x) * 1597334673u; let x1 = x + 1597334673u;
  let y = u32(i.y) * 3812015801u; let y1 = y + 3812015801u;
  var h = (vec4u(x, x1, x, x1) ^ vec4u(y, y, y1, y1)) ^ vec4u(${TERRAIN.hseed}u);
  h = h * 747796405u + 2891336453u;
  h = ((h >> ((h >> vec4u(28u)) + 4u)) ^ h) * 277803737u;
  h = (h >> vec4u(22u)) ^ h;
  let c = vec4f(h) / 4294967295.0;
  return mix(mix(c.x, c.y, u.x), mix(c.z, c.w, u.x), u.y);
}
// fBm with a rotation between octaves so no grid alignment survives
fn fbm(p: vec2f, octaves: i32) -> f32 {
  let rot = mat2x2f(0.8, 0.6, -0.6, 0.8);
  var q = p;
  var a = 0.5;
  var sum = 0.0;
  var norm = 0.0;
  for (var i = 0; i < octaves; i++) {
    sum += a * gnoise(q);
    norm += a;
    q = rot * q * 2.03 + vec2f(1.7, 9.2);
    a *= 0.5;
  }
  return sum / norm;
}

// Natural terrain: almost flat around the blast site, rolling ground around it,
// hills and then hazy mountains in the distance. Evaluated once at startup by the bake pass.
// ---- Stunt ramps. Big features on an 80 m grid (kicker, big ramp, gap jump, quarter-pipe,
// banked curve), plus small kickers and rollers on a denser 34 m grid.
struct Ramp { h: f32, mask: f32, u: f32, lip: f32, v: f32 };   // u: metres along, v: metres across
// ---- Road: an endless two-lane road winding along +z through the hills
const ROAD_HW = 3.6;                       // asphalt half width (m)
const ROAD_X0 = ${TERRAIN.x0.toFixed(5)};   // makes the road pass through the origin
const TOFF = vec2f(${TERRAIN.off[0].toFixed(2)}, ${TERRAIN.off[1].toFixed(2)});   // per-world offset of the land noise
fn roadX(z: f32) -> f32 {
  return 140.0 * sin(z * 0.0021 + ${TERRAIN.ph[0].toFixed(5)}) + 45.0 * sin(z * 0.0067 + ${TERRAIN.ph[1].toFixed(5)}) + 12.0 * sin(z * 0.019 + ${TERRAIN.ph[2].toFixed(5)}) - ROAD_X0;
}
fn roadDX(z: f32) -> f32 {
  return 0.294 * cos(z * 0.0021 + ${TERRAIN.ph[0].toFixed(5)}) + 0.3015 * cos(z * 0.0067 + ${TERRAIN.ph[1].toFixed(5)}) + 0.228 * cos(z * 0.019 + ${TERRAIN.ph[2].toFixed(5)});
}
// Side roads: two more winding roads running roughly alongside the main one, ~430 m to each side
// (their wiggles are smaller than the spacing, so the three never cross). Ramps stay on the main road.
fn roadXi(z: f32, i: i32) -> f32 {
  if (i == 0) { return roadX(z); }
  if (i == 1) { return 430.0 + 95.0 * sin(z * 0.0026 + ${(TERRAIN.ph[0] * 1.7 + 1.3).toFixed(5)}) + 30.0 * sin(z * 0.0081 + ${(TERRAIN.ph[1] * 2.3 + 0.7).toFixed(5)}) - ROAD_X0; }
  return -430.0 + 95.0 * sin(z * 0.0024 + ${(TERRAIN.ph[2] * 1.3 + 4.2).toFixed(5)}) + 30.0 * sin(z * 0.0077 + ${(TERRAIN.ph[0] * 0.9 + 2.1).toFixed(5)}) - ROAD_X0;
}
fn roadDXi(z: f32, i: i32) -> f32 {
  if (i == 0) { return roadDX(z); }
  if (i == 1) { return 0.247 * cos(z * 0.0026 + ${(TERRAIN.ph[0] * 1.7 + 1.3).toFixed(5)}) + 0.243 * cos(z * 0.0081 + ${(TERRAIN.ph[1] * 2.3 + 0.7).toFixed(5)}); }
  return 0.228 * cos(z * 0.0024 + ${(TERRAIN.ph[2] * 1.3 + 4.2).toFixed(5)}) + 0.231 * cos(z * 0.0077 + ${(TERRAIN.ph[0] * 0.9 + 2.1).toFixed(5)});
}
fn nearestRoad(xz: vec2f) -> i32 {
  let d0 = abs(xz.x - roadX(xz.y));
  if (d0 < 45.0) { return 0; }        // the roads are always further apart than twice this
  let i = select(2, 1, xz.x > roadX(xz.y));
  return select(0, i, abs(xz.x - roadXi(xz.y, i)) < d0);
}
// Signed distance across the nearest road (good near it, rough far away)
fn roadSD(xz: vec2f) -> f32 {
  let i = nearestRoad(xz);
  let d = roadDXi(xz.y, i);
  let sd = (xz.x - roadXi(xz.y, i)) * inverseSqrt(1.0 + d * d);
  if (i == 0) { return sd; }
  // between two roads: whichever is closer
  let d0 = roadDX(xz.y);
  let s0 = (xz.x - roadX(xz.y)) * inverseSqrt(1.0 + d0 * d0);
  return select(sd, s0, abs(s0) < abs(sd));
}
// Signed distance to the main road only (the ramps line it)
fn mainRoadSD(xz: vec2f) -> f32 {
  let d = roadDX(xz.y);
  return (xz.x - roadX(xz.y)) * inverseSqrt(1.0 + d * d);
}
// Road profile: only the broad hills, so grades stay drivable
fn roadHeightI(z: f32, i: i32) -> f32 {
  let c = vec2f(roadXi(z, i), z);
  let h = (fbm((c + TOFF) * 0.0042 + vec2f(3.1, 7.7), 2) - 0.5) * 36.0 * 0.8;
  return h * mix(0.45, 1.0, smoothstep(20.0, 80.0, length(c)));
}
fn roadHeight(z: f32) -> f32 {
  let c = vec2f(roadX(z), z);
  let h = (fbm((c + TOFF) * 0.0042 + vec2f(3.1, 7.7), 2) - 0.5) * 36.0 * 0.8;
  return h * mix(0.45, 1.0, smoothstep(20.0, 80.0, length(c)));
}
// Where grass grows (shared by the ground colors and the 3D blades): (coverage, lushness)
// Surface regions (a few hundred meters across, different per world): red clay with dried-mud cracks,
// white salt/chalk flats, black volcanic gravel, lush meadow, golden savanna, badlands striped with coloured
// layers, mossy stone, orange dunes
fn fn_biomeType(c: vec2i) -> i32 {
  // now and then, a sand desert about a kilometre wide
  if (hashI(vec2i(floor(vec2f(c) / 3.0)) + vec2i(91, 517)) < 0.12) { return 8; }
  let r = hashI(c + vec2i(7, 733));
  if (r < 0.16) { return 0; }
  if (r < 0.28) { return 1; }
  if (r < 0.37) { return 2; }
  if (r < 0.46) { return 3; }
  if (r < 0.57) { return 4; }
  if (r < 0.70) { return 5; }
  if (r < 0.81) { return 6; }
  if (r < 0.91) { return 7; }
  return 8;
}
// a: x clay, y salt, z volcanic, w meadow; b: x savanna, y striped badlands, z mossy stone, w dunes
struct Bio { a: vec4f, b: vec4f };
// One surface per area: large irregular regions (~300 m, Voronoi with warped borders), each a single
// type, with a narrow blend at the border. 0 = plain soil, 1..8 as above.
const BIOME_CELL = 320.0;
fn biome(xz: vec2f) -> Bio {
  let w = xz + TOFF * 0.7 + (vec2f(gnoise(xz * 0.005 + vec2f(3.0, 7.0)), gnoise(xz * 0.005 + vec2f(11.0, 2.0))) - 0.5) * 150.0
        + (vec2f(gnoise(xz * 0.02 + vec2f(5.0, 1.0)), gnoise(xz * 0.02 + vec2f(2.0, 9.0))) - 0.5) * 30.0
        + (vec2f(gnoise(xz * 0.07 + vec2f(8.0, 3.0)), gnoise(xz * 0.07 + vec2f(1.0, 6.0))) - 0.5) * 14.0;
  let g = w / BIOME_CELL;
  let c = floor(g);
  // soft Voronoi: every neighbouring region weighs in by how far it is behind the nearest one, so
  // the blend never jumps when the second-nearest region changes (no straight seams near corners)
  var ds: array<f32, 9>;
  var d1 = 99.0;
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      let cc = vec2i(c) + vec2i(i, j);
      let o = vec2f(hashI(cc + vec2i(401, 17)), hashI(cc + vec2i(23, 409)));
      let d = length(g - vec2f(cc) - o);
      ds[(j + 1) * 3 + i + 1] = d;
      d1 = min(d1, d);
    }
  }
  var acc = array<f32, 9>(); var ws = 0.0;
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      let e = (ds[(j + 1) * 3 + i + 1] - d1) * BIOME_CELL * 0.5;  // meters behind the nearest border
      let wt = exp(-e / 14.0);
      acc[fn_biomeType(vec2i(c) + vec2i(i, j))] += wt;
      ws += wt;
    }
  }
  let road = smoothstep(ROAD_HW + 2.0, ROAD_HW + 14.0, abs(roadSD(xz)));
  let k = mix(0.35, 1.0, road) / ws;
  return Bio(vec4f(acc[1], acc[2], acc[3], acc[4]) * k, vec4f(acc[5], acc[6], acc[7], acc[8]) * k);
}
// Desert (0..1): red clay, salt flats, badlands, dunes and sand drifts. No puddles, no grass.
fn sandAt(xz: vec2f) -> f32 { return smoothstep(0.48, 0.72, fbm(xz * 0.018 + vec2f(40.0, 2.0), 4)); }
fn desertAt(xz: vec2f) -> f32 {
  let bm = biome(xz);
  return saturate(max(bm.a.x + bm.a.y + bm.b.y + bm.b.w, sandAt(xz)));
}
// Colour of the dust lifted from the ground (mirrored by groundTint() in world.js)
fn dustTint(xz: vec2f) -> vec3f {
  let bm = biome(xz);
  var t = mix(vec3f(0.36, 0.235, 0.15), vec3f(0.44, 0.345, 0.24), sandAt(xz));
  t = mix(t, vec3f(0.42, 0.2, 0.115), saturate(bm.a.x));
  t = mix(t, vec3f(0.56, 0.52, 0.45), saturate(bm.a.y));
  t = mix(t, vec3f(0.13, 0.12, 0.115), saturate(bm.a.z));
  t = mix(t, vec3f(0.4, 0.29, 0.15), saturate(bm.b.x));
  t = mix(t, vec3f(0.46, 0.28, 0.19), saturate(bm.b.y));
  t = mix(t, vec3f(0.2, 0.185, 0.14), saturate(bm.b.z));
  return mix(t, vec3f(0.52, 0.31, 0.15), saturate(bm.b.w));
}
fn grassCover(xz: vec2f, slope: f32, o: i32) -> vec2f {
  return grassCoverS(xz, slope, o, smoothstep(0.48, 0.72, fbm(xz * 0.018 + vec2f(40.0, 2.0), min(o, 4))));
}
fn grassCoverS(xz: vec2f, slope: f32, o: i32, mSand: f32) -> vec2f { return grassCoverB(xz, slope, o, mSand, biome(xz)); }
fn grassCoverB(xz: vec2f, slope: f32, o: i32, mSand: f32, bm: Bio) -> vec2f { return grassCoverR(xz, slope, o, mSand, bm, abs(roadSD(xz))); }
fn grassCoverR(xz: vec2f, slope: f32, o: i32, mSand: f32, bm: Bio, rd: f32) -> vec2f {
  // smaller, denser patches: higher frequency, sharper edge
  let grassN = fbm(xz * 0.21 + vec2f(90.0, 15.0), o);
  let thr = 0.5 - bm.a.w * 0.12 - bm.b.x * 0.17 + bm.b.z * 0.06;     // meadows and savanna: bigger patches
  let m = smoothstep(thr, thr + 0.08, grassN) * (1.0 - smoothstep(0.2, 0.5, mSand)) * (1.0 - smoothstep(0.15, 0.35, slope))
        * smoothstep(ROAD_HW + 1.0, ROAD_HW + 3.0, rd)
        * (1.0 - 0.9 * bm.a.z) * (1.0 - saturate(bm.a.x + bm.a.y + bm.b.y + bm.b.w));    // none on bare desert, little on lava gravel
  return vec2f(m, smoothstep(0.55, 0.78, grassN) * (1.0 - bm.b.x));        // savanna grass is all straw
}

const RAMP_CELL = 80.0;
const SMALL_CELL = 34.0;

// Double-sided ramp: curved face (t^p profile), a short flat deck, then the same face mirrored,
// so it launches you whichever way you hit it. twist > 0 banks the face more and more toward the lip
// (a twisted ramp that throws the car into a roll); the bank keeps its sense on both faces.
// Ramp flanks: instead of a near-vertical wall, the sides slope down over about the ramp's height
// (~45-50 deg): steep, but you can drive up or off them sideways
fn rampSide(h: f32, v: f32, W: f32) -> f32 {
  let core = W * 0.5 - 0.2;
  let a = clamp(h * 2.3, 1.2, 6.0);           // gentle flanks (<= ~28 deg): drivable from the side
  let x = (abs(v) - core) / a;
  if (x <= 0.0) { return h; }
  if (x >= 1.0) { return 0.0; }
  let sl = 1.0 - x;
  return h * mix(sl, sl * sl * (3.0 - 2.0 * sl), 0.5);
}
fn ramp2(u: f32, v: f32, L: f32, Hh: f32, W: f32, curve: f32, twist: f32) -> Ramp {
  let deck = max(1.2, L * 0.12);
  let LT = 2.0 * L + deck;
  var out = Ramp(0.0, 0.0, u, 0.0, v);
  if (u <= 0.0 || u >= LT || abs(v) > W * 0.5 + 6.2) { return out; }
  var t = 1.0;
  if (u < L) { t = u / L; } else if (u > L + deck) { t = (LT - u) / L; }
  let cv = min(curve, max(0.0, 0.4 * L / Hh - 1.0));            // lip slope = H/L*(1+cv) <= 0.4
  let tw = clamp(twist, -0.42, 0.42);
  var h = Hh * mix(t, t * t, cv);
  if (tw != 0.0) { h += v * tan(tw * t * t) * smoothstep(0.0, 0.25, t); }
  h = max(h, 0.0);
  // hazard stripes on both lips
  out.lip = max(smoothstep(L - 1.2, L - 0.7, u) * step(u, L), smoothstep(L + deck + 1.2, L + deck + 0.7, u) * step(L + deck, u));
  out.h = rampSide(h, v, W);
  out.mask = step(0.02, out.h);
  return out;
}
fn wedge(u: f32, v: f32, L: f32, Hh: f32, W: f32, curve: f32) -> Ramp { return ramp2(u, v, L, Hh, W, curve, 0.0); }

// Table-top for chained jumps: curved launch face, a flat table, then a long gentle landing slope.
// Fly off the lip, land on the slope, roll straight into the next one.
fn tableTop(u: f32, v: f32, L: f32, Hh: f32, W: f32, curve: f32, D: f32, Ld: f32) -> Ramp {
  let LT = L + D + Ld;
  var out = Ramp(0.0, 0.0, u, 0.0, v);
  if (u <= 0.0 || u >= LT || abs(v) > W * 0.5 + 6.2) { return out; }
  var h = Hh;
  let cv = min(curve, max(0.0, 0.4 * L / Hh - 1.0));
  if (u < L) { let t = u / L; h = Hh * mix(t, t * t, cv); }
  else if (u > L + D) { let t = (LT - u) / Ld; h = Hh * mix(t, 1.0 - (1.0 - t) * (1.0 - t), 0.35); }
  out.lip = smoothstep(L - 1.2, L - 0.7, u) * step(u, L);
  out.h = rampSide(h, v, W);
  out.mask = step(0.02, out.h);
  return out;
}
// Chained table-tops along the road: groups of 3 consecutive roadside slots, same side, aligned.
// returns (isChain, index in chain, side)
fn chainOf(k: i32) -> vec3f {
  let kc = i32(floor(f32(k) / 3.0));
  if (k < 3 && k > -6) { return vec3f(0.0); }
  if (hashI(vec2i(kc, 7001)) > 0.15) { return vec3f(0.0); }
  return vec3f(1.0, f32(k - kc * 3), select(-1.0, 1.0, hashI(vec2i(kc, 7003)) < 0.5));
}
const CH_L = 10.0; const CH_H = 2.6; const CH_W = 7.0; const CH_CV = 0.7; const CH_D = 3.5; const CH_LD = 38.0;

fn pick(a: Ramp, b: Ramp) -> Ramp {
  if (b.h > a.h) { return b; }
  return a;
}

// Spiral twist: drive into a half circle that climbs and banks harder and harder toward the outside,
// then leaves you off a tilted lip into a corkscrew. d = offset from the circle's centre, ang = direction
// of the middle of the arc, cw = +1 / -1 picks which end is the entry.
fn spiralRamp(d: vec2f, ang: f32, cw: f32) -> Ramp {
  var out = Ramp(0.0, 0.0, 0.0, 0.0, 0.0);
  let Rs = 15.0; let Ws = 7.0; let Hs = 3.4;
  let r = length(d);
  let vv = r - Rs;
  if (abs(vv) > Ws * 0.5 + 7.0) { return out; }
  var th = (atan2(d.x, d.y) - ang) * cw;
  th = th - 6.2831853 * floor((th + 3.14159265) / 6.2831853);
  let half = 1.5707963;                               // 180 degrees of arc
  let back = 0.55;                                    // gentle back slope after the lip
  if (th < -half || th > half + back) { return out; }
  let t = (th + half) / (2.0 * half);                 // 0 at the entry, 1 at the lip
  var base = 0.0; var tb = 0.0;
  if (t <= 1.0) {
    base = Hs * mix(t, t * t, 0.45);
    tb = tan(0.62 * t * t) * smoothstep(0.0, 0.2, t);   // bank: flat at the entry, ~32 deg at the lip
  } else {
    let k = 1.0 - (th - half) / back;                  // behind the lip: slope back down
    base = Hs * k * k; tb = tan(0.62) * k;
  }
  let hc = base + clamp(vv, -Ws * 0.5, Ws * 0.5) * tb;  // outer edge high, inner edge low
  out.h = rampSide(max(hc, 0.0), vv, Ws);
  out.mask = step(0.02, out.h);
  out.u = (th + half) * Rs; out.v = vv;
  out.lip = smoothstep(0.93, 0.97, t) * (1.0 - step(1.0, t));
  return out;
}
// Roadside spirals: some slots get one instead of a normal ramp. Its arc swings away from the road, so you
// peel off the road into it and get launched back over the road.
const SPIRAL_D = 18.0;
fn isSpiralSlot(k: i32) -> bool { return false; }   // half loops removed

// No two ramps alike: each kit gets its own face length, lip slope and bank (a, b: hashes in 0..1).
// The total length stays the same, so nothing moves. Mirrored in game/ramps.js (varyKit).
fn varyKit(K0: Kit, a: f32, b: f32) -> Kit {
  var K = K0;
  if (K.LH > 2.5 && K.LH < 3.5) { K.H *= mix(0.75, 1.35, a); return K; }   // rollers: just the height
  if (K.LH > 3.5 && K.LH < 4.5) { return K; }
  K.L = K0.L * mix(0.8, 1.12, a);
  K.gap = K0.gap + K0.L - K.L;
  let banked = abs(K.tw) > 0.01;
  K.cv = min(select(mix(0.19, 0.4, b), mix(0.31, 0.38, b), banked), 4.6 / (0.7 * K.L));
  K.H = K.cv * 0.7 * K.L;
  if (banked) { K.tw = sign(K.tw) * atan(0.0123 * K.L / K.cv); }   // about a full roll at 32 m/s: the less time in the air, the more bank
  return K;
}

// ---- No built ramps in the sand desert: a crescent dune stands there instead, and launches the car just as well.
// inDunes: is this spot in it? Mirrored in game/world.js, so it leaves out the finest wobble of biome()'s borders.
fn inDunes(xz: vec2f) -> bool {
  let w = xz + TOFF * 0.7 + (vec2f(gnoise(xz * 0.005 + vec2f(3.0, 7.0)), gnoise(xz * 0.005 + vec2f(11.0, 2.0))) - 0.5) * 150.0
        + (vec2f(gnoise(xz * 0.02 + vec2f(5.0, 1.0)), gnoise(xz * 0.02 + vec2f(2.0, 9.0))) - 0.5) * 30.0;
  let g = w / BIOME_CELL;
  let c = vec2i(floor(g));
  var best = 99.0; var kind = 0;
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      let cc = c + vec2i(i, j);
      let d = length(g - vec2f(cc) - vec2f(hashI(cc + vec2i(401, 17)), hashI(cc + vec2i(23, 409))));
      if (d < best) { best = d; kind = fn_biomeType(cc); }
    }
  }
  return kind == 8;
}
// d: offset from the dune's middle, hw: half width, a, b: hashes that vary its height and steepness.
// A long slope that steepens up to a sharp crest, then the slip face. Its ends are lower and run ahead (crescent)
fn sandKicker(d: vec2f, dir: vec2f, hw: f32, a: f32, b: f32) -> Ramp {
  var out = Ramp(0.0, 0.0, 0.0, 0.0, 0.0);
  let v = dot(d, vec2f(dir.y, -dir.x)) / hw;
  if (abs(v) >= 1.0) { return out; }
  let H = hw * mix(0.3, 0.4, a);
  let L = H * 1.7 / mix(0.27, 0.38, b);                // length of the climb, from the slope at the crest
  let S = H / 0.55;                                    // ...and of the slip face
  let e = 1.0 - v * v;
  let hv = H * e * sqrt(e);
  let u = dot(d, dir) + 0.5 * (L + S) - 0.35 * hw * v * v;
  if (u <= 0.0) { return out; }
  if (u < L) { let t = u / L; out.h = hv * t * (0.3 + 0.7 * t); }
  else { let t = saturate(1.0 - (u - L) / S); out.h = hv * t * mix(1.0, t, 0.35); }
  return out;
}

fn bigRamp(xz: vec2f) -> Ramp {
  var out = Ramp(0.0, 0.0, 0.0, 0.0, 0.0);
  let cell = floor(xz / RAMP_CELL + 0.5);
  let ci = vec2i(cell);
  if (hashI(ci + vec2i(211, 97)) > 0.3) { return out; }   // fewer, bigger set pieces
  let r0 = hashI(ci + vec2i(101, 7));
  var kind = 0;
  if (r0 < 0.92) { kind = 6; }   // twisted ramp (no quarter-pipes or banked curves any more)
  if (r0 < 0.38) { kind = 1; }   // kicker
  if (r0 < 0.28) { kind = 2; }   // big ramp
  if (r0 < 0.16) { kind = 3; }   // gap jump
  var ang = hashI(ci + vec2i(3, 55)) * 6.2831853;
  var org = (cell + (vec2f(hashI(ci + vec2i(9, 1)), hashI(ci + vec2i(4, 8))) - 0.5) * 0.3) * RAMP_CELL;
  if (kind == 0) { return out; }
  let dir = vec2f(sin(ang), cos(ang));
  let side = vec2f(dir.y, -dir.x);
  let d = xz - org;
  if (dot(d, d) > 60.0 * 60.0) { return out; }
  if (abs(roadSD(org)) < 42.0) { return out; }
  let u = dot(d, dir);
  let v = dot(d, side);
  if (inDunes(org)) { return sandKicker(d, dir, 15.0, hashI(ci + vec2i(131, 59)), hashI(ci + vec2i(61, 173))); }

  // launch + landing kits, centred on the cell point so they never cross into a neighbour cell
  if (kind == 1 || kind == 2 || kind == 3 || kind == 6) {
    let sdF = select(-1.0, 1.0, hashI(ci + vec2i(77, 3)) < 0.5);
    let rv = hashI(ci + vec2i(91, 41));
    var K = Kit(10.0, 2.2, 6.0, 0.32, 0.0, 10.0, 0.0, 0.0, 20.0, 9.0);                     // kicker table
    if (kind == 2) { K = Kit(14.0, 3.2, 7.0, 0.3, 0.0, 14.0, 0.0, 0.0, 22.0, 11.0); }     // big air
    if (kind == 3) {
      if (rv < 0.5) { K = Kit(0.0, 1.2, 7.0, 0.0, 0.0, 9.0, 3.0, 0.0, 0.0, 7.0); }      // rollers
      else { K = Kit(15.0, 2.6, 10.0, 0.3, -0.5 * sdF, 12.0, 0.0, 0.0, 22.0, 13.0); }               // spine
    }
    if (kind == 6) {
      if (rv < 0.35) { K = Kit(11.0, 2.4, 7.0, 0.32, 0.0, 10.0, 1.0, sdF, 22.0, 11.0); }   // hip
      else { K = Kit(15.0, 2.6, 10.0, 0.3, 0.5 * sdF, 12.0, 0.0, 0.0, 22.0, 13.0); }      // twisted
    }
    K = varyKit(K, hashI(ci + vec2i(131, 59)), hashI(ci + vec2i(61, 173)));
    return jumpKit(u + kitLen(K) * 0.5, v, K);
  }
  if (kind == 4) {
    // Quarter-pipe: circular face that ends near 60 degrees, then a short deck and back
    let Rq = 9.0;
    let W = 7.0;
    let Uq = Rq * 0.64;                                   // face ends at ~40 deg
    if (u <= 0.0 || u > Uq + 9.6 || abs(v) > W * 0.5 + 6.2) { return out; }
    let uf = min(u, Uq);
    var h = Rq - sqrt(Rq * Rq - uf * uf);
    if (u > Uq + 0.6) { let tb = 1.0 - (u - Uq - 0.6) / 9.0; h *= mix(tb, tb * tb, 0.6); }   // long back ramp: launches from behind too
    out.h = rampSide(h, v, W);
    out.mask = step(0.02, out.h);
    out.u = u;
    out.lip = smoothstep(Uq - 0.6, Uq - 0.2, u) * (1.0 - step(Uq + 0.6, u));
    return out;
  }
  // kind 5: banked curve, an arc whose surface rises toward the outside (carve around it)
  let Ra = 17.0;
  let Wb = 7.5;
  let Hb = 2.2;                                       // bank tops out ~30 deg
  let r = length(d);
  let rin = Ra - Wb * 0.5;
  if (r < rin || r > rin + Wb + 8.0) { return out; }
  var th = atan2(d.x, d.y) - ang;
  th = th - 6.2831853 * floor((th + 3.14159265) / 6.2831853);
  let half = 1.25;                                    // ~145 degrees of arc
  if (abs(th) > half) { return out; }
  let endF = 1.0 - smoothstep(half - 0.45, half, abs(th));   // ramps down at both ends
  let t = (r - rin) / Wb;
  var h = 0.0;
  if (t <= 1.0) { h = Hb * t * t; } else { h = Hb * (1.0 - (t - 1.0) * Wb / 8.0); }   // drivable outer slope
  out.h = max(h, 0.0) * endF;
  out.mask = step(0.02, out.h) * step(0.15, endF);
  out.u = th * Ra;
  out.lip = smoothstep(0.88, 0.95, t) * (1.0 - step(1.0, t));
  return out;
}

fn smallRamp(xz: vec2f) -> Ramp {
  var out = Ramp(0.0, 0.0, 0.0, 0.0, 0.0);
  let off = vec2f(17.0, 9.0);
  let cell = floor((xz + off) / SMALL_CELL + 0.5);
  let ci = vec2i(cell);
  let r0 = hashI(ci + vec2i(57, 211));
  if (r0 > 0.05) { return out; }
  let ang = hashI(ci + vec2i(13, 77)) * 6.2831853;
  let org = (cell + (vec2f(hashI(ci + vec2i(5, 19)), hashI(ci + vec2i(31, 2))) - 0.5) * 0.35) * SMALL_CELL - off;
  if (abs(roadSD(org)) < 13.0) { return out; }
  let d = xz - org;
  if (dot(d, d) > 17.0 * 17.0) { return out; }
  if (inDunes(org)) { return out; }
  let dir = vec2f(sin(ang), cos(ang));
  let u = dot(d, dir) + 6.2;                 // centered on its cell point so it never crosses into a neighbour cell
  let v = dot(d, vec2f(dir.y, -dir.x));
  if (r0 < 0.035) { return ramp2(u, v, 6.5, 1.3, 4.4, 0.6, select(-0.6, 0.6, hashI(ci + vec2i(8, 88)) < 0.5)); }   // small twisted kicker
  if (r0 < 0.05) { return wedge(u, v, 5.5, 1.1, 4.0, 0.8); }   // small kicker
  // roller: a smooth hump you can pre-jump
  let L = 6.0;
  if (u <= 0.0 || u >= L || abs(v) > 3.0) { return out; }
  let sideF = 1.0 - smoothstep(1.8, 3.0, abs(v));
  let hb = 0.75 * (0.5 - 0.5 * cos(6.2831853 * u / L));
  out.h = hb * sideF;
  out.mask = step(0.03, hb) * smoothstep(2.3, 1.9, abs(v));
  out.u = u; out.v = v;
  return out;
}

// ---- Roadside ramps: one every ROADSIDE_SP m along the road, on the shoulder just past the asphalt,
// facing along the road (either way) and angled slightly outward so you can swerve off and launch.
const ROADSIDE_SP = 60.0;
// ---- Jump kits: a launch face (curved, lip <= ~22 deg, optional twist), a table that steps down a
// little, then a long rounded downslope. Short jumps land on the table, long ones on the downslope;
// there is no gap to case into. Fields: gap = table length, Ld = downslope length, LW = table width.
struct Kit { L: f32, H: f32, W: f32, cv: f32, tw: f32, gap: f32, LH: f32, Lb: f32, Ld: f32, LW: f32 };
// LH = style: 0 kicker/table, 1 hip (the landing bends off to side Lb = +-1), 3 rollers, 4 spine,
// 5 corkscrew (the face curves toward side Lb and banks hard to the outside: big barrel rolls)
fn kitLaunchLen(K: Kit) -> f32 {
  if (K.LH > 3.5 && K.LH < 4.5) { return 2.0 * K.L + 1.2; }
  if (K.LH > 2.5 && K.LH < 3.5) { return K.gap * 4.0; }
  return K.L;
}
fn kitLen(K: Kit) -> f32 {
  if (K.LH > 2.5 && K.LH < 4.5) { return kitLaunchLen(K); }
  return K.L + K.gap + K.Ld;
}
// smooth twist cross-section: linear in the middle, flattening to zero slope at the edges
fn bankProfile(v: f32, W: f32) -> f32 {
  let s = clamp(v / (W * 0.5), -1.0, 1.0);
  return W * 0.5 * s * (1.5 - 0.5 * s * s);
}
fn jumpKit(u: f32, v0: f32, K: Kit) -> Ramp {
  var out = Ramp(0.0, 0.0, u, 0.0, v0);
  let KT = kitLen(K);
  if (u <= 0.0 || u >= KT) { return out; }
  if (K.LH > 3.5 && K.LH < 4.5) { out = ramp2(u, v0, K.L, K.H, K.W, 0.7, 0.0); return out; }   // spine: up and over, either way
  if (K.LH > 2.5 && K.LH < 3.5) {
    // rollers: a rhythm section of four humps you can pump, double or skim
    if (abs(v0) > K.W * 0.5 + 6.2) { return out; }
    let ph = u / K.gap;
    let bump = sin(3.14159265 * fract(ph));
    let hb = K.H * (0.8 + 0.4 * hashI(vec2i(i32(floor(ph)), 17))) * bump * bump;
    out.h = rampSide(hb, v0, K.W);
    out.mask = step(0.02, out.h);
    out.lip = (1.0 - smoothstep(0.03, 0.06, abs(fract(ph) - 0.5))) * 0.7;   // a thin stripe along each crest
    return out;
  }
  // hip: past the lip the landing swings off to one side, so you turn in the air to land straight
  var v = v0;
  let cork = K.LH > 4.5;
  if (K.LH > 0.5 && K.LH < 1.5 && u > K.L) { let e = u - K.L; v = v0 - K.Lb * e * 0.22; }
  // corkscrew: the face sweeps 3.5 m sideways (a curve, like a banked turn) and keeps going straight
  // along that heading after the lip, so the table and landing line up with where the car flies
  if (cork) {
    let t = min(u / K.L, 1.0);
    v = v0 - K.Lb * (3.5 * t * t + max(u - K.L, 0.0) * 7.0 / K.L);
  }
  if (abs(v) > max(K.W, K.LW) * 0.5 + 6.2) { return out; }
  var h = 0.0;
  // face: a curved transition over the first 60%, then straight to the lip, so the car leaves level
  // with the lip instead of being kicked into a backflip (lip slope <= 0.4, ~22 deg)
  let Lt = 0.6 * K.L;
  let S = min(K.cv, K.H / (K.L - Lt * 0.5));                   // cv = lip slope (tan of the lip angle)
  let Hh = S * (K.L - Lt * 0.5);
  if (u < K.L) {
    if (u < Lt) { h = S * u * u / (2.0 * Lt); } else { h = S * Lt * 0.5 + S * (u - Lt); }
    // the bank comes in late and fast: it's the roll rate at the lip that rolls the car in the air
    // (built up gently along the face, the suspension soaks it all up)
    if (K.tw != 0.0) { h += bankProfile(v, K.W) * tan(K.tw) * 0.67 * pow(u / K.L, 10.0); }
  } else if (u < K.L + K.gap) {
    h = Hh * (1.0 - 0.14 * (u - K.L) / K.gap);
    // carry the twist past the lip and ease it out over the table: no cliff edge along the lip
    if (K.tw != 0.0) { h += bankProfile(v, K.W) * tan(K.tw) * 0.67 * (1.0 - smoothstep(0.0, 8.0, u - K.L)); }
  } else {
    let t = (u - K.L - K.gap) / K.Ld;
    h = Hh * 0.86 * (1.0 - t) * (1.0 - t);                       // steepest just past the knuckle, flat at the end
  }
  out.v = v;
  let Wc = mix(K.W, K.LW, smoothstep(K.L, K.L + 6.0, u));
  out.h = rampSide(max(h, 0.0), v, Wc);
  out.mask = step(0.02, out.h);
  out.lip = max(smoothstep(K.L - 1.2, K.L - 0.7, u) * step(u, K.L),
                (1.0 - smoothstep(0.3, 0.7, abs(u - K.L - K.gap))) * 0.8);   // lip, and the knuckle to aim past
  return out;
}
// Roadside kit for slot k. Types: 0 kicker + landing, 1 big air + big landing, 2 twisted kicker + wide
// landing, 3 steep launcher (free air). Sides alternate with the slot parity so long kits never overlap.
fn roadKit(k: i32) -> Kit {
  let rk = hashI(vec2i(k, 6047));
  let sd = select(-1.0, 1.0, hashI(vec2i(k, 6067)) < 0.5);
  var K = Kit(12.0, 2.6, 6.0, 0.32, 0.0, 14.0, 0.0, 0.0, 24.0, 10.0);                         // kicker table
  if (rk >= 0.16 && rk < 0.30) { K = Kit(16.0, 3.6, 7.0, 0.3, 0.0, 22.0, 0.0, 0.0, 30.0, 12.0); }     // big air
  if ((rk >= 0.30 && rk < 0.50) || k == 1 || k == -1) {
    K = Kit(16.0, 2.8, 10.0, 0.3, 0.5 * sd, 16.0, 0.0, 0.0, 26.0, 14.0);                           // twisted
  }
  if (rk >= 0.50 && rk < 0.64 && abs(k) > 1) {
    // hip: the landing bends away from the road (side * travel direction), never across it
    let away = slotSide(k) * select(-1.0, 1.0, hashI(vec2i(k, 6043)) < 0.75);
    K = Kit(12.0, 2.6, 7.0, 0.32, 0.0, 12.0, 1.0, away, 26.0, 12.0);
  }
  if (rk >= 0.64 && rk < 0.72 && abs(k) > 1) { K = Kit(0.0, 1.3, 7.0, 0.0, 0.0, 10.0, 3.0, 0.0, 0.0, 7.0); }      // rollers
  if ((rk >= 0.72 && abs(k) > 1) || k == 2) {
    // corkscrew: a longer twisted face, which rolls the car toward the road
    let away = slotSide(k) * select(-1.0, 1.0, hashI(vec2i(k, 6043)) < 0.75);
    K = Kit(18.0, 2.6, 10.0, 0.3, -0.5 * away, 18.0, 0.0, away, 28.0, 15.0);
  }
  if (k == 0) { K = Kit(16.0, 3.6, 7.0, 0.3, 0.0, 22.0, 0.0, 0.0, 30.0, 12.0); }   // a big one just ahead of the start
  return varyKit(K, hashI(vec2i(k, 6101)), hashI(vec2i(k, 6103)));
}
fn slotSide(k: i32) -> f32 { return select(-1.0, 1.0, ((k + i32(TOFF.x)) & 1) == 0); }
// slot has a kit? (not a chain, a loop, or right next to a chain)
fn kitSlot(k: i32) -> bool {
  if (chainOf(k).x > 0.0 || isSpiralSlot(k)) { return false; }
  if (chainOf(k - 1).x > 0.0 || chainOf(k + 1).x > 0.0) { return false; }
  return hashI(vec2i(k, 6011)) < 0.38 || abs(k) <= 1;
}
// start point (u = 0) and direction of slot k's kit
fn kitFrame(k: i32, K: Kit) -> vec4f {
  let zc = (f32(k) + (hashI(vec2i(k, 6029)) - 0.5) * 0.06) * ROADSIDE_SP;
  let t = normalize(vec2f(roadDX(zc), 1.0));
  let n = vec2f(t.y, -t.x);
  let side = slotSide(k);
  var fwd = select(-1.0, 1.0, hashI(vec2i(k, 6043)) < 0.75);
  if (k == 0) { fwd = 1.0; }
  let off = ROAD_HW + max(K.W, K.LW) * 0.5 + 4.0 + 2.0 * hashI(vec2i(k, 6053));
  let dir = normalize(t * fwd + n * side * 0.08);
  let org = vec2f(roadX(zc), zc) + n * side * off - dir * (kitLen(K) * 0.5);
  return vec4f(org, dir);
}

fn roadsideSlot(xz: vec2f, k: i32) -> Ramp {
  var out = Ramp(0.0, 0.0, 0.0, 0.0, 0.0);
  if (abs(xz.y - f32(k) * ROADSIDE_SP) > 60.0) { return out; }   // no kit or chain reaches that far from its slot
  let ch = chainOf(k);
  if (ch.x > 0.0) {
    let zc = f32(k) * ROADSIDE_SP;
    let t = normalize(vec2f(roadDX(zc), 1.0));
    let n = vec2f(t.y, -t.x);
    let LT = CH_L + CH_D + CH_LD;
    let org = vec2f(roadX(zc), zc) + n * ch.z * (ROAD_HW + CH_W * 0.5 + 5.6) - t * (LT * 0.5);
    let d = xz - org;
    if (dot(d, d) > (LT + 4.0) * (LT + 4.0)) { return out; }
    let zm = (f32(i32(floor(f32(k) / 3.0)) * 3) + 1.0) * ROADSIDE_SP;
    if (inDunes(vec2f(roadX(zm), zm))) { return out; }       // (the three go together)
    return tableTop(dot(d, t), dot(d, vec2f(t.y, -t.x)), CH_L, CH_H, CH_W, CH_CV, CH_D, CH_LD);
  }
  if (!kitSlot(k)) { return out; }
  let K = roadKit(k);
  let F = kitFrame(k, K);
  let d = xz - F.xy;
  let KT = kitLen(K);
  let u = dot(d, F.zw);
  if (u < -4.0 || u > KT + 4.0 || abs(dot(d, vec2f(F.w, -F.z))) > 22.0) { return out; }
  let mid = F.xy + F.zw * (KT * 0.5);
  if (inDunes(mid)) { return sandKicker(xz - mid, F.zw, max(K.W, K.LW) * 0.5 + 3.5, hashI(vec2i(k, 6101)), hashI(vec2i(k, 6103))); }
  return jumpKit(u, dot(d, vec2f(F.w, -F.z)), K);
}
fn roadsideRamp(xz: vec2f, rsd: f32) -> Ramp {
  // cheap reject: only within ~20 m of the road
  if (abs(rsd) > 46.0) { return Ramp(0.0, 0.0, 0.0, 0.0, 0.0); }   // must cover the widest flank (and the spirals)
  let k = i32(floor(xz.y / ROADSIDE_SP + 0.5));
  return pick(pick(roadsideSlot(xz, k - 1), roadsideSlot(xz, k)), roadsideSlot(xz, k + 1));
}

fn rampAt(xz: vec2f) -> Ramp { return rampAtR(xz, roadSD(xz)); }
fn rampAtR(xz: vec2f, rsd: f32) -> Ramp {   // rsd: roadSD(xz)
  return pick(pick(bigRamp(xz), smallRamp(xz)), roadsideRamp(xz, rsd));
}

// Sand dunes, blown by a steady wind: a long windward slope that steepens up to a sharp crest (the takeoff), then a steep slip face at the angle sand
// holds. Where a dune is low it moves faster, so its ends run ahead and it bends into a crescent
fn duneField(p: vec2f) -> f32 {
  let s = dot(p, vec2f(0.8, 0.6));
  let t = dot(p, vec2f(-0.6, 0.8));
  let a = gnoise(vec2f(s * 0.009, t * 0.018) + vec2f(4.0, 21.0));                    // strength of the dune here
  let u = fract(s / 78.0 + (gnoise(p * 0.008 + vec2f(6.0, 2.0)) - 0.5) * 0.6 + (a - 0.5) * 0.4);
  let x = u / 0.79;
  let y = (1.0 - u) / 0.21;
  let big = select(pow(max(y, 0.0), 1.2), x * x * mix(2.0 - x, 1.0, 0.75), u < 0.79) * (0.8 + 8.0 * smoothstep(0.2, 0.75, a));
  // smaller ones in the hollows
  let v = fract(dot(p, vec2f(0.9, 0.436)) / 23.0 + (gnoise(p * 0.025 + vec2f(3.0, 8.0)) - 0.5) * 0.7);
  let z = v / 0.72;
  let small = select((1.0 - v) / 0.28, z * z, v < 0.72) * 0.95 * smoothstep(0.4, 0.75, gnoise(p * 0.019 + vec2f(17.0, 5.0)))
            * (1.0 - smoothstep(0.35, 0.6, u)) * smoothstep(0.0, 0.1, u);
  // and a few great ones carrying the others
  let great = gnoise(p * 0.0032 + vec2f(9.0, 14.0));
  return big + small + great * great * 18.0 - 7.0;
}

fn baseHeightRaw(xz: vec2f, far: bool) -> f32 {
  let rsd = roadSD(xz);
  let rd = abs(rsd);
  let roadNear = select(nearestRoad(xz), 0, abs(mainRoadSD(xz)) <= rd + 0.001);
  // Big rolling hills (~250 m) and medium undulations (~60 m) everywhere: no flat plain, no special origin
  let xo = xz + TOFF;
  var h = (fbm(xo * 0.0042 + vec2f(3.1, 7.7), 4) - 0.5) * 36.0;
  let dune = smoothstep(0.02, 0.95, biome(xz).b.w) * smoothstep(16.0, 70.0, rd);
  h += (fbm(xo * 0.017 + vec2f(9.0, 1.0), 3) - 0.5) * 5.0 * (1.0 - 0.8 * dune);
  // Ridged mountain ranges in some regions (the road goes around them). Broad and smooth enough for the car to
  // climb: a higher frequency, more octaves or more height quickly turns them into walls
  let region = smoothstep(0.55, 0.75, fbm(xo * 0.0006 + vec2f(41.0, 13.0), 3)) * smoothstep(30.0, 160.0, rd);
  if (region > 0.0) {
    let ridge = 1.0 - abs(fbm(xo * 0.0015 + vec2f(5.0, 11.0), 3) * 2.0 - 1.0);
    h += ridge * ridge * 62.0 * region;
  }
  if (dune > 0.0) { h += duneField(xo) * dune; }
  // Slightly calmer right at the start so the first jump is clean
  h *= mix(0.45, 1.0, smoothstep(20.0, 80.0, length(xz)));
  if (!far) {
    // Bumps and ruts you feel in the suspension (only in the fine near grid)
    h += ((gnoise(xz * 0.16 + vec2f(2.0, 5.0)) - 0.5) * 0.42 + (gnoise(xz * 0.55 + vec2f(7.0, 3.0)) - 0.5) * 0.06)
         * smoothstep(ROAD_HW + 0.3, ROAD_HW + 4.0, rd) * (1.0 - 0.85 * dune);
  }
  // The road: flat across, following its smooth profile; cuts and embankments blend back into the land
  let w = 1.0 - smoothstep(ROAD_HW + 1.2, ROAD_HW + 32.0, rd);   // wide, gentle cuts and embankments
  if (w > 0.0) { h = mix(h, roadHeightI(xz.y, roadNear), w); }
  if (!far && rd < ROAD_HW + 1.5) {
    // old road: gentle swells, slight sag in the wheel paths, sunk edges
    let lc = abs(rd - ROAD_HW * 0.5);
    h += ((gnoise(xz * vec2f(0.25, 0.08) + vec2f(1.0, 7.0)) - 0.5) * 0.09 - 0.018 * (1.0 - smoothstep(0.1, 0.5, abs(lc - 0.85)))
          - 0.05 * smoothstep(ROAD_HW - 0.6, ROAD_HW + 0.6, rd)) * (1.0 - smoothstep(ROAD_HW + 0.6, ROAD_HW + 1.5, rd));
  }
  if (far) { return h; }        // the coarse far grid holds no ramps: they're added exactly in baseHeight()
  return h + rampAtR(xz, rsd).h;
}

// ---- Puddles (baked into the fine grid): carved basins holding water at a flat level
struct Pud { c: vec2f, rad: vec2f, dir: vec2f, depth: f32, ok: f32 };   // ok: 0 none, 1 puddle, 2 pond
const PUD_CELL = 30.0;
fn roadPuddle(k: i32) -> Pud {
  var p = Pud(vec2f(0.0), vec2f(1.0), vec2f(0.0, 1.0), 0.0, 0.0);
  if (hashI(vec2i(k, 913)) > 0.7) { return p; }
  let z = (f32(k) + (hashI(vec2i(k, 17)) - 0.5) * 0.5) * 38.0;
  let t = normalize(vec2f(roadDX(z), 1.0));
  p.c = vec2f(roadX(z), z) + vec2f(t.y, -t.x) * (hashI(vec2i(k, 29)) - 0.5) * 5.5;
  if (desertAt(p.c + vec2f(16.0, 0.0)) > 0.4 || desertAt(p.c - vec2f(16.0, 0.0)) > 0.4) { return p; }
  p.rad = vec2f(1.4 + 1.6 * hashI(vec2i(k, 41)), 2.2 + 3.0 * hashI(vec2i(k, 53)));   // across, along
  p.dir = t;
  p.depth = 0.09;
  p.ok = 1.0;
  return p;
}
fn fieldPuddle(ci: vec2i) -> Pud {
  var p = Pud(vec2f(0.0), vec2f(1.0), vec2f(0.0, 1.0), 0.0, 0.0);
  if (hashI(ci + vec2i(401, 77)) > 0.42) { return p; }
  p.c = (vec2f(ci) + 0.2 + 0.6 * vec2f(hashI(ci + vec2i(5, 91)), hashI(ci + vec2i(63, 8)))) * PUD_CELL;
  if (abs(roadSD(p.c)) < 14.0 || rampAt(p.c).h > 0.01 || desertAt(p.c) > 0.25) { return p; }
  let a = hashI(ci + vec2i(12, 34)) * 6.2831853;
  p.dir = vec2f(sin(a), cos(a));
  p.rad = vec2f(1.8 + 2.4 * hashI(ci + vec2i(7, 7)), 2.4 + 3.2 * hashI(ci + vec2i(9, 2)));
  p.depth = 0.18;
  p.ok = 1.0;
  // about a third are ponds, kept further from the road (any wider and they'd outgrow the cells looked up in bakeNearHeight)
  if (hashI(ci + vec2i(218, 55)) < 0.35) {
    p.rad = vec2f(5.0 + 3.0 * hashI(ci + vec2i(7, 7)), 6.5 + 4.0 * hashI(ci + vec2i(9, 2)));
    p.depth = 0.35;
    p.ok = select(0.0, 2.0, abs(roadSD(p.c)) > 7.0 + 1.6 * p.rad.y);
  }
  return p;
}
// hw = (terrain height, water level): carve a smooth basin whose water level never tops its rim
fn applyPuddle(xz: vec2f, p: Pud, hw: vec2f, isRoad: bool) -> vec2f {
  if (p.ok < 0.5) { return hw; }
  let d = xz - p.c;
  let side = vec2f(p.dir.y, -p.dir.x);
  let u = dot(d, p.dir);
  let v = dot(d, side);
  // Irregular outline: lobes, bays and a wobbly edge (no perfect ovals)
  let e0 = length(vec2f(v / p.rad.x, u / p.rad.y));
  let e1 = length(vec2f((v - p.rad.x * 0.55) / (p.rad.x * 0.6), (u + p.rad.y * 0.35) / (p.rad.y * 0.55)));
  let e = min(e0, e1 * 1.1) * (0.78 + 0.44 * gnoise(xz * 0.55 + p.c)) + (gnoise(xz * 1.9 + p.c * 1.3) - 0.5) * 0.22;
  if (e > 1.3) { return hw; }
  // Only on (nearly) flat ground, away from ramps
  let c0 = baseHeightRaw(p.c, false);
  let ax = p.dir * p.rad.y;
  let sx = side * p.rad.x;
  let r0 = baseHeightRaw(p.c + ax, false);
  let r1 = baseHeightRaw(p.c - ax, false);
  let r2 = baseHeightRaw(p.c + sx, false);
  let r3 = baseHeightRaw(p.c - sx, false);
  var lo = min(min(r0, r1), min(r2, r3));
  var hi = max(max(r0, r1), max(r2, r3));
  let pond = p.ok > 1.5;
  if (pond) {      // wide: check the diagonals too, and that no ramp stands on the banks
    for (var i = 0; i < 4; i++) {
      let q = ax * select(-1.0, 1.0, (i & 1) == 0) + sx * select(-1.0, 1.0, (i & 2) == 0);
      let r = baseHeightRaw(p.c + q * 0.71, false);
      lo = min(lo, r);
      hi = max(hi, r);
      if (rampAt(p.c + q * 1.2).h + rampAt(p.c + q * 0.71).h > 0.01) { return hw; }
    }
    if (rampAt(p.c + ax * 1.6).h + rampAt(p.c - ax * 1.6).h + rampAt(p.c + sx * 1.6).h + rampAt(p.c - sx * 1.6).h > 0.01) { return hw; }
  }
  if (hi - lo > select(select(0.4, 0.45, isRoad), 1.0, pond)) { return hw; }
  if (rampAt(p.c + ax).h + rampAt(p.c - ax).h + rampAt(p.c + sx).h + rampAt(p.c - sx).h + rampAt(p.c).h > 0.01) { return hw; }
  let level = min(lo, c0) - 0.015;
  // Basin: dips below the level inside, then rises gently back to the land around it
  var floorH = level + (e - 1.0) * select(max(0.6, (hi - lo + 0.1) / 0.3), 0.6, isRoad);   // the bank reaches the land around it
  if (e < 1.0) { floorH = level - p.depth * pow(1.0 - e * e, 0.6); }
  let h = min(hw.x, floorH);
  var w = hw.y;
  // Continuous level that drops away past the edge: smooth shoreline, no spilling onto lower ground
  if (e < 1.3) { w = max(w, level - max(0.0, e - 0.96) * 4.0); }
  return vec2f(h, w);
}
fn bakeNearHeight(xz: vec2f) -> vec2f {
  var hw = vec2f(baseHeightRaw(xz, false), -1e4);
  let k = i32(round(xz.y / 38.0));
  for (var i = -1; i <= 1; i++) { hw = applyPuddle(xz, roadPuddle(k + i), hw, true); }
  let ci = vec2i(floor(xz / PUD_CELL - 0.5));
  for (var j = 0; j < 4; j++) { hw = applyPuddle(xz, fieldPuddle(ci + vec2i(j % 2, j / 2)), hw, false); }
  return hw;
}

// B layout: [nearCenter.xz, farCenter.xz, midCenter.xz, -] header, then the near grid, the far grid, two water layers and the mid grid.
// The grids (and the crater map H) follow the player, so the world is unbounded.
const HDR = 8u;
fn nearCenter() -> vec2f { return vec2f(B[0], B[1]); }
fn farCenter() -> vec2f { return vec2f(B[2], B[3]); }
fn midCenter() -> vec2f { return vec2f(B[4], B[5]); }

fn hmFetch(ix: i32, iz: i32) -> f32 {
  let x = clamp(ix, 0, i32(HM_N) - 1);
  let z = clamp(iz, 0, i32(HM_N) - 1);
  return H[u32(z) * HM_N + u32(x)];
}
// Crater displacement stored in the GPU heightmap (relative to the base terrain)
fn craterDelta(xzw: vec2f) -> f32 {
  let xz = xzw - nearCenter();
  let g = (xz / HM_EXT + 0.5) * f32(HM_N) - 0.5;
  if (any(g < vec2f(0.0)) || any(g > vec2f(f32(HM_N) - 1.0))) { return 0.0; }
  let i = vec2i(floor(g));
  let f = g - floor(g);
  let a = hmFetch(i.x, i.y);
  let b = hmFetch(i.x + 1, i.y);
  let c = hmFetch(i.x, i.y + 1);
  let d = hmFetch(i.x + 1, i.y + 1);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
// Baked base terrain (needs B: array<f32> in the module):
// [0, HM_N^2) fine grid over the central HM_EXT meters, then a FAR_N^2 coarse grid over FAR_EXT meters.
const FAR_N = 1024u;
const FAR_EXT = 6400.0;
fn sampleGrid(off: u32, n: u32, ext: f32, xz: vec2f) -> f32 {
  let g = clamp((xz / ext + 0.5) * f32(n) - 0.5, vec2f(0.0), vec2f(f32(n) - 1.001));
  let i = vec2u(floor(g));
  let f = g - floor(g);
  let i1 = min(i + 1u, vec2u(n - 1u));
  let a = B[off + i.y * n + i.x];
  let b = B[off + i.y * n + i1.x];
  let c = B[off + i1.y * n + i.x];
  let d = B[off + i1.y * n + i1.x];
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
// Land without the ramps, past the near grid: 1.25 m grid around the car (dune crests stay sharp), then the 6 m one
const MID_N = 512u;
const MID_EXT = 640.0;
const MOFF = HDR + 3u * HM_N * HM_N + FAR_N * FAR_N;
fn landAt(xzw: vec2f) -> f32 {
  let q = abs(xzw - midCenter());
  let k = smoothstep(MID_EXT * 0.5 - 40.0, MID_EXT * 0.5 - 2.0, max(q.x, q.y));
  var h = 0.0;
  if (k < 1.0) { h = sampleGrid(MOFF, MID_N, MID_EXT, xzw - midCenter()) * (1.0 - k); }
  if (k > 0.0) { h += sampleGrid(HDR + HM_N * HM_N, FAR_N, FAR_EXT, xzw - farCenter()) * k; }
  return h;
}
fn baseHeight(xzw: vec2f) -> f32 {
  let xz = xzw - nearCenter();
  let m = max(abs(xz.x), abs(xz.y));
  let edge = HM_EXT * 0.5;
  if (m < edge - 12.0) { return sampleGrid(HDR, HM_N, HM_EXT, xz); }
  // ramps evaluated exactly (not from the 6 m far grid), so distant ramps keep their shape and don't
  // morph as the grids re-center; past ~700 m they're below a pixel anyway
  var rh = 0.0;
  if (m < 700.0) { rh = rampAt(xzw).h; }
  let far = landAt(xzw) + rh;
  if (m >= edge - 1.0) { return far; }
  return mix(sampleGrid(HDR, HM_N, HM_EXT, xz), far, smoothstep(edge - 12.0, edge - 1.0, m));
}
fn heightAt(xz: vec2f) -> f32 { return baseHeight(xz) + craterDelta(xz); }
// Water surface level baked with the fine grid (-1e4 = no water)
const WOFF = HDR + HM_N * HM_N + FAR_N * FAR_N;
fn waterLevelAt(xzw: vec2f) -> f32 {
  let xz = xzw - nearCenter();
  if (max(abs(xz.x), abs(xz.y)) > HM_EXT * 0.5 - 2.0) { return -1e4; }
  return sampleGrid(WOFF, HM_N, HM_EXT, xz);
}
// The same as it was baked, without what the tires did to it
const WOFF0 = WOFF + HM_N * HM_N;
fn waterBakedAt(xzw: vec2f) -> f32 {
  let xz = xzw - nearCenter();
  if (max(abs(xz.x), abs(xz.y)) > HM_EXT * 0.5 - 2.0) { return -1e4; }
  return sampleGrid(WOFF0, HM_N, HM_EXT, xz);
}
fn terrainNormal(xz: vec2f, e: f32) -> vec3f {
  // 3 taps around the point (triangle), cheaper than 4 central differences and still centered
  let h0 = heightAt(xz + vec2f(-0.5 * e, -0.2887 * e));
  let h1 = heightAt(xz + vec2f(0.5 * e, -0.2887 * e));
  let h2 = heightAt(xz + vec2f(0.0, 0.5774 * e));
  let dx = (h1 - h0) / e;
  let dz = (h2 - 0.5 * (h0 + h1)) / (0.866 * e);
  return normalize(vec3f(-dx, 1.0, -dz));
}
`;

  const bake = HEIGHT + /* wgsl */ `
@group(0) @binding(0) var<storage, read_write> B: array<f32>;
@group(0) @binding(1) var<storage, read> H: array<f32>;   // declared for the shared helpers; unused here
@compute @workgroup_size(16, 16)
fn bakeNear(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= HM_N || id.y >= HM_N) { return; }
  let xz = nearCenter() + ((vec2f(id.xy) + 0.5) / f32(HM_N) - 0.5) * HM_EXT;
  let hw = bakeNearHeight(xz);
  B[HDR + id.y * HM_N + id.x] = hw.x;
  B[WOFF + id.y * HM_N + id.x] = hw.y;
  B[WOFF0 + id.y * HM_N + id.x] = hw.y;
}
@compute @workgroup_size(16, 16)
fn bakeMid(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= MID_N || id.y >= MID_N) { return; }
  let xz = midCenter() + ((vec2f(id.xy) + 0.5) / f32(MID_N) - 0.5) * MID_EXT;
  B[MOFF + id.y * MID_N + id.x] = baseHeightRaw(xz, true);
}
@compute @workgroup_size(16, 16)
fn bakeFar(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= FAR_N || id.y >= FAR_N) { return; }
  let xz = farCenter() + ((vec2f(id.xy) + 0.5) / f32(FAR_N) - 0.5) * FAR_EXT;
  B[HDR + HM_N * HM_N + id.y * FAR_N + id.x] = baseHeightRaw(xz, true);
}
`;

  // Water ripples: [hdr: center.xz][A: current][B: previous], WAVE_N^2 each, 2 steps per frame (A is current after both)
  const WAVE = /* wgsl */ `
const WAVE_N = 256u;
const WAVE_EXT = 64.0;
const WAVE_HDR = 4u;
`;
  const waves = HEIGHT + WAVE + /* wgsl */ `
struct WaveU { info: vec4f, prm: vec4f, drops: array<vec4f, 16> };   // info: drops, src is A (1/0), c^2, damping
@group(0) @binding(0) var<uniform> U: WaveU;
@group(0) @binding(1) var<storage, read_write> W: array<f32>;
@group(0) @binding(2) var<storage, read> B: array<f32>;
@group(0) @binding(3) var<storage, read> H: array<f32>;
@compute @workgroup_size(16, 16)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= WAVE_N || id.y >= WAVE_N) { return; }
  let srcA = U.info.y > 0.5;
  let layer = WAVE_N * WAVE_N;
  let cur = select(WAVE_HDR + layer, WAVE_HDR, srcA);
  let prv = select(WAVE_HDR, WAVE_HDR + layer, srcA);
  let i = id.y * WAVE_N + id.x;
  let xz = vec2f(W[0], W[1]) + ((vec2f(id.xy) + 0.5) / f32(WAVE_N) - 0.5) * WAVE_EXT;
  if (waterLevelAt(xz) <= heightAt(xz) + 0.004) { W[prv + i] = 0.0; return; }   // dry: waves reflect off the shore
  let n = WAVE_N - 1u;
  let c = W[cur + i];
  let l = W[cur + id.y * WAVE_N + select(id.x - 1u, 0u, id.x == 0u)];
  let r = W[cur + id.y * WAVE_N + min(id.x + 1u, n)];
  let d = W[cur + select(id.y - 1u, 0u, id.y == 0u) * WAVE_N + id.x];
  let u = W[cur + min(id.y + 1u, n) * WAVE_N + id.x];
  var v = (2.0 * c - W[prv + i] + U.info.z * (l + r + d + u - 4.0 * c)) * U.info.w;
  let dc = i32(U.info.x);
  for (var k = 0; k < 16; k++) {
    if (k >= dc) { break; }
    let D = U.drops[k];
    let dd = xz - D.xy;
    v += D.w * exp(-dot(dd, dd) / (D.z * D.z));
  }
  W[prv + i] = clamp(v, -0.25, 0.25);
}
`;
  const shiftW = WAVE + /* wgsl */ `
struct Off { o: vec4f };
@group(0) @binding(0) var<uniform> U: Off;
@group(0) @binding(1) var<storage, read> src: array<f32>;
@group(0) @binding(2) var<storage, read_write> dst: array<f32>;
@compute @workgroup_size(16, 16)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= WAVE_N || id.y >= WAVE_N) { return; }
  let sx = i32(id.x) + i32(U.o.x);
  let sz = i32(id.y) + i32(U.o.y);
  let inside = sx >= 0 && sz >= 0 && sx < i32(WAVE_N) && sz < i32(WAVE_N);
  for (var k = 0u; k < 2u; k++) {
    let off = WAVE_HDR + k * WAVE_N * WAVE_N;
    var v = 0.0;
    if (inside) { v = src[off + u32(sz) * WAVE_N + u32(sx)]; }
    dst[off + id.y * WAVE_N + id.x] = v;
  }
}
`;

  // Shift the crater map by whole texels when the near grid re-centers (new texels start flat)
  const shiftH = /* wgsl */ `
struct Off { o: vec4f };
@group(0) @binding(0) var<uniform> U: Off;
@group(0) @binding(1) var<storage, read> src: array<f32>;
@group(0) @binding(2) var<storage, read_write> dst: array<f32>;
const N = 512;
@compute @workgroup_size(16, 16)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= u32(N) || id.y >= u32(N)) { return; }
  let s = vec2i(id.xy) + vec2i(U.o.xy);
  var v = 0.0;
  if (all(s >= vec2i(0)) && all(s < vec2i(N))) { v = src[s.y * N + s.x]; }
  dst[id.y * u32(N) + id.x] = v;
}
`;

  // Shift a 3D fluid field by whole cells when the smoke domain follows the player
  const shift3D = /* wgsl */ `
struct Off { o: vec4f };
@group(0) @binding(0) var<uniform> U: Off;
@group(0) @binding(1) var src: texture_3d<f32>;
@group(0) @binding(2) var dst: texture_storage_3d<rgba16float, write>;
@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let d = vec3i(textureDimensions(dst));
  let c = vec3i(id);
  if (any(c >= d)) { return; }
  let s = c + vec3i(U.o.xyz);
  var v = vec4f(0.0);
  if (all(s >= vec3i(0)) && all(s < d)) { v = textureLoad(src, s, 0); }
  textureStore(dst, c, v);
}
`;

  // Crater carving: one dispatch per frame over the heightmap, for every crater still forming.
  const crater = HEIGHT + /* wgsl */ `
struct Craters {
  count: vec4f,
  c: array<vec4f, 8>,   // x, z, radius of the rim's crest, current rim height (grows while forming)
  k: array<vec4f, 8>,   // bowl depth / rim height, width of the outer slope, twist, curl
  d: array<vec4f, 8>,   // direction the car comes from (that side of the rim is shaped), how rounded the crest is (sand)
};
@group(0) @binding(0) var<uniform> C: Craters;
@group(0) @binding(1) var<storage, read_write> H: array<f32>;
@group(0) @binding(2) var<storage, read> B: array<f32>;   // declared for the shared helpers; unused here

fn hash2(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453); }
fn vnoise2(x: vec2f) -> f32 {
  let i = floor(x);
  let f = fract(x);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash2(i), hash2(i + vec2f(1.0, 0.0)), u.x),
             mix(hash2(i + vec2f(0.0, 1.0)), hash2(i + vec2f(1.0, 1.0)), u.x), u.y);
}

@compute @workgroup_size(16, 16)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= HM_N || id.y >= HM_N) { return; }
  let idx = id.y * HM_N + id.x;
  let xz = nearCenter() + (vec2f(id.xy) + 0.5) / f32(HM_N) * HM_EXT - HM_EXT * 0.5;
  var h = H[idx];
  let n = i32(C.count.x);
  for (var i = 0; i < 8; i++) {
    if (i >= n) { break; }
    let cr = C.c[i];
    // A round bowl whose raised rim slopes away smoothly on the outside, all the way around: from any
    // direction, that slope is a takeoff ramp. Size, depth and steepness depend on the explosion.
    let k = C.k[i];
    let q = xz - cr.xy;
    let n = vnoise2(normalize(q + vec2f(1e-4, 0.0)) * 2.3 + cr.xy) - 0.5;   // varies around the rim only: slopes stay clean
    let r = length(q) / (1.0 + 0.06 * n);
    var p = 0.0;
    if (r < cr.z) { let u = r / cr.z; p = -k.x + (1.0 + k.x) * u * u; }
    else { p = pow(saturate(1.0 - (r - cr.z) / k.y), 1.7); }        // steepest at the crest
    let soft = C.d[i].z;
    if (soft > 0.0) {   // loose sand can't hold an edge: the bowl rolls over into the outer slope
      let u = r / cr.z;
      let a = -k.x + (1.0 + k.x) * u * u;
      let b = pow(max(1.0 - (r - cr.z) / k.y, 0.0), 1.7);
      let t = max(soft - abs(a - b), 0.0) / soft;
      p = max(min(a, b) - t * t * soft * 0.25, select(-9.0, 0.0, r > cr.z));
    }
    p *= 1.0 + 0.16 * n * (1.0 - min(soft, 1.0));
    // The side facing the car has its own shape. Twisted: one side of the takeoff climbs higher than the
    // other near the crest, which rolls the car. Curled: a lip that steepens at the very end, for height.
    if (k.z != 0.0 || k.w != 0.0) {
      let d = C.d[i].xy;
      let lat = dot(q, vec2f(d.y, -d.x));
      let face = smoothstep(0.0, 0.5, -dot(q, d) / max(length(q), 0.01)) * saturate(1.0 - (abs(lat) - 4.0) / 5.0);
      var t = saturate(1.0 - (r - cr.z) / k.y);
      t = pow(t, 6.0) * saturate(1.0 - (cr.z - r) / 1.5);
      p += face * t * (k.z * clamp(lat, -4.0, 4.0) + k.w);
    }
    h = mix(h, p * cr.w, 1.0 - smoothstep(cr.z + k.y * 0.64, cr.z + k.y, r));
  }
  H[idx] = clamp(h, -15.0, 6.0);
}
`;

  // Needs G declared in the module.
  const rut = HEIGHT + /* wgsl */ `
struct Ruts { count: vec4f, seg: array<vec4f, 16>, prm: array<vec4f, 16> };   // seg: x0 z0 x1 z1, prm: half width, depth
@group(0) @binding(0) var<uniform> R: Ruts;
@group(0) @binding(1) var<storage, read_write> H: array<f32>;
@group(0) @binding(2) var<storage, read> B: array<f32>;
@compute @workgroup_size(16, 16)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= HM_N || id.y >= HM_N) { return; }
  let idx = id.y * HM_N + id.x;
  let xz = nearCenter() + (vec2f(id.xy) + 0.5) / f32(HM_N) * HM_EXT - HM_EXT * 0.5;
  var h = H[idx];
  let n = i32(R.count.x);
  for (var i = 0; i < 16; i++) {
    if (i >= n) { break; }
    let sg = R.seg[i];
    let a = sg.xy; let b = sg.zw;
    let ab = b - a;
    let t = saturate(dot(xz - a, ab) / max(dot(ab, ab), 1e-6));
    let d = length(xz - (a + ab * t));
    let hw = R.prm[i].x;
    let depth = R.prm[i].y;
    if (d > hw * 2.2) { continue; }
    // Groove floor (idempotent: driving over it again doesn't dig deeper)
    let groove = -depth * (1.0 - smoothstep(hw * 0.35, hw, d));
    // The groove is measured from the original ground, so it only applies near that level: on a crater's raised
    // rim it would cut a trench right down through it. That packed earth holds, and only takes tread prints.
    h = mix(min(h, groove), h, smoothstep(0.06, 0.16, h));
    // Pushed-up soil on both sides, only on undisturbed ground
    let berm = depth * 0.35 * smoothstep(hw * 0.9, hw * 1.3, d) * (1.0 - smoothstep(hw * 1.5, hw * 2.2, d));
    if (h > -0.005) { h = max(h, berm); }
  }
  H[idx] = h;
}
`;

  // Skid marks: dark rubber strips laid on the terrain (darkening blend)
  const skid = COMMON + /* wgsl */ `
@group(0) @binding(0) var<uniform> G: Globals;
struct VO { @builtin(position) pos: vec4f, @location(0) a: f32, @location(1) side: f32, @location(2) dist: f32, @location(3) xz: vec2f };
@vertex fn vs(@location(0) p: vec3f, @location(1) a: f32, @location(2) side: f32) -> VO {
  let dist = length(p - G.camPos);
  var o: VO;
  o.pos = G.viewProj * vec4f(p + vec3f(0.0, 0.025 + dist * 0.0025, 0.0), 1.0);
  o.a = a;
  o.side = side;
  o.dist = dist;
  o.xz = p.xz;
  return o;
}
fn sh(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453); }
fn sn(p: vec2f) -> f32 {
  let i = floor(p); let f = fract(p); let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(sh(i), sh(i + vec2f(1.0, 0.0)), u.x), mix(sh(i + vec2f(0.0, 1.0)), sh(i + vec2f(1.0, 1.0)), u.x), u.y);
}
@fragment fn fs(in: VO) -> @location(0) vec4f {
  let edge = 1.0 - smoothstep(0.72, 1.0, abs(in.side));
  let near = 1.0 - smoothstep(12.0, 35.0, in.dist);
  let ribs = mix(1.0, 0.7 + 0.3 * smoothstep(-0.5, 0.3, cos(in.side * 14.0)), near);   // tread grooves
  let grain = mix(0.85, 0.6 + 0.5 * sn(in.xz * 38.0), near) * (0.8 + 0.3 * sn(in.xz * 5.0));   // rubber caught on the grit
  let a = in.a * edge * ribs * grain * (1.0 - smoothstep(90.0, 160.0, in.dist)) * 0.82;
  return vec4f(0.004, 0.004, 0.004, saturate(a));
}
`;

  const LIGHTING = /* wgsl */ `
// Volumetric variant: large softening radius so particles inside the fireball aren't blown out.
fn explosionLightSoft(p: vec3f, n: vec3f) -> vec3f {
  var acc = 0.0;
  let count = i32(G.lightCount);
  for (var i = 0; i < 8; i++) {
    if (i >= count) { break; }
    let L = G.lights[i];
    let d = L.xyz - p;
    let d2 = dot(d, d);
    let ndl = 0.35 + 0.65 * saturate(dot(n, d * inverseSqrt(d2 + 1e-4)) * 0.5 + 0.5);
    acc += L.w * ndl / (d2 + 60.0);
  }
  return acc * 0.35 * LIGHT_COLOR;
}
// Car headlights at night: two soft warm cones thrown on the ground ahead of a car (cs = x, z, yaw, strength)
fn headlight(p: vec3f, n: vec3f, cs: vec4f) -> vec3f {
  if (cs.w <= 0.0) { return vec3f(0.0); }
  let f = vec2f(sin(cs.z), cos(cs.z));
  let r = vec2f(f.y, -f.x);
  let d = p.xz - cs.xy - f * 1.9;                   // from the front bumper
  let along = dot(d, f);
  if (along < 0.0 || along > 60.0) { return vec3f(0.0); }
  let lat = dot(d, r);
  var cone = 0.0;
  for (var s = -1; s <= 1; s += 2) {
    let lx = lat - f32(s) * 0.65;
    let w = 0.6 + along * 0.24;
    cone += exp(-(lx * lx) / (w * w));
  }
  let near = smoothstep(0.0, 3.0, along);            // the beam hits the ground a little ahead
  let fall = 1.0 / (1.0 + along * along * 0.006);
  let L = normalize(vec3f(-d.x, 1.0 + 4.0 / (1.0 + along * 0.3), -d.y));
  let ndl = saturate(dot(n, L) * 1.3);
  return vec3f(1.0, 0.92, 0.78) * 2.2 * cone * near * fall * ndl * min(1.0, cs.w * 1.4);
}

fn explosionLight(p: vec3f, n: vec3f, wrap: f32) -> vec3f {
  var acc = 0.0;
  let count = i32(G.lightCount);
  for (var i = 0; i < 8; i++) {
    if (i >= count) { break; }
    let L = G.lights[i];
    let d = L.xyz - p;
    let d2 = dot(d, d);
    let ndl = saturate((dot(n, d * inverseSqrt(d2 + 1e-4)) + wrap) / (1.0 + wrap));
    acc += L.w * ndl / (d2 + 9.0);
  }
  return acc * LIGHT_COLOR;
}

// Light from everything but the sun: blue from above, the warm glow of the horizon on the sun's side, and the
// sunlit ground shining back up. Same overall level as a flat ambient, but it depends on where a face looks
fn ambientLight(n: vec3f) -> vec3f {
  let L = sunDir();
  let s = dot(n.xz, normalize(L.xz + vec2f(1e-5, 0.0)));
  let up = 0.5 + 0.5 * n.y;
  let glow = G.sky3.xyz * 0.16 * (1.0 - abs(n.y) * 0.6) * (0.55 + 0.45 * s);
  let ground = (G.sky1.xyz * max(L.y, 0.0) + G.sky2.xyz) * vec3f(0.24, 0.17, 0.105) * (1.0 - up);
  return G.sky2.xyz * mix(0.2, 0.95, up) + glow + ground;
}
// Haze: thicker low down, blue is scattered sooner than red, and it glows toward the sun like the sky does
fn aerial(c: vec3f, p: vec3f, dist: f32) -> vec3f {
  let sd = max(dot((p - G.camPos) / max(dist, 1e-3), sunDir()), 0.0);
  let air = G.sky3.xyz * 0.92 + G.sky1.xyz * (pow(sd, 60.0) * 0.12 + pow(sd, 6.0) * 0.07) * (1.0 - nightK());
  let f = 1.0 - exp(-dist * 0.0007 * (1.0 + 0.3 * exp(-max(p.y, 0.0) * 0.02)) * vec3f(0.88, 1.0, 1.2));
  return mix(c, air, f);
}
`;

  // Sun shadows, shared by the ground, the grass, the rocks and the cars.
  //  shadeTex: how much sun (x) and open sky (y) each spot of the terrain gets, worked out from the heightmap;
  //            layer 0 is fine and close, layer 1 coarse and wide
  //  objTex:   the scene seen from the sun around the car (cars, animals, loose parts)
  const SUN = /* wgsl */ `
struct SunMaps { vp: mat4x4f, near: vec4f, far: vec4f, obj: vec4f, mask: array<vec4u, 32> };   // near / far: centre xz, extent; obj: extent, depth range, 1 / size
@group(1) @binding(0) var<uniform> SM: SunMaps;
@group(1) @binding(1) var shadeTex: texture_2d_array<f32>;
@group(1) @binding(2) var shadeSamp: sampler;
@group(1) @binding(3) var objTex: texture_depth_2d;
@group(1) @binding(4) var objSamp: sampler_comparison;
fn terrainShade(xz: vec2f) -> vec2f {
  let a = (xz - SM.near.xy) / SM.near.z;
  let b = (xz - SM.far.xy) / SM.far.z;
  let ea = max(abs(a.x), abs(a.y));
  let eb = max(abs(b.x), abs(b.y));
  var s = mix(textureSampleLevel(shadeTex, shadeSamp, b + 0.5, 1, 0.0).xy, vec2f(1.0), smoothstep(0.42, 0.49, eb));
  if (ea < 0.495) { s = mix(textureSampleLevel(shadeTex, shadeSamp, a + 0.5, 0, 0.0).xy, s, smoothstep(0.44, 0.49, ea)); }
  return s;
}
fn objUV(p: vec3f) -> vec3f { let q = SM.vp * vec4f(p, 1.0); return vec3f(q.x * 0.5 + 0.5, 0.5 - q.y * 0.5, q.z); }
// The map is mostly empty: main.js marks (64 x 64 bits) every cell an object could shade, blur included.
// Nothing marked = nothing to find there, so the lookups below can be skipped
fn objEmpty(uv: vec2f) -> bool {
  let c = vec2u(clamp(uv * 64.0, vec2f(0.0), vec2f(63.0)));
  let w = c.y * 2u + (c.x >> 5u);
  return ((SM.mask[w >> 2u][w & 3u] >> (c.x & 31u)) & 1u) == 0u;
}
// how much of the area around p the object shadow map covers (0..1)
fn objCover(p: vec3f) -> f32 { let q = abs(objUV(p).xy - 0.5); return 1.0 - smoothstep(0.44, 0.49, max(q.x, q.y)); }
// Sharp where the object touches the ground, softer the further the shadow falls (the sun is a disc, not a point)
fn objShadow(p: vec3f, n: vec3f) -> f32 {
  let q = objUV(p + n * 0.03);
  if (any(abs(q.xy - 0.5) > vec2f(0.495)) || objEmpty(q.xy)) { return 1.0; }
  let z = q.z - 0.00012;
  let rot = fract(52.9829189 * fract(dot(floor(p.xz * 160.0), vec2f(0.06711056, 0.00583715)))) * 6.2831853;
  let size = 1.0 / SM.obj.z;
  var zb = 0.0; var nb = 0.0;
  for (var i = 0; i < 10; i++) {
    let r = sqrt((f32(i) + 0.5) / 10.0) * 0.42 / SM.obj.x;
    let a = f32(i) * 2.39996 + rot;
    let d = textureLoad(objTex, vec2i(clamp(q.xy + vec2f(cos(a), sin(a)) * r, vec2f(0.0), vec2f(0.999)) * size), 0);
    if (d < z) { zb += d; nb += 1.0; }
  }
  if (nb < 0.5) { return 1.0; }
  let soft = clamp((z - zb / nb) * SM.obj.y * 0.014, 0.018, 0.45) / SM.obj.x;
  var s = 0.0;
  for (var i = 0; i < 14; i++) {
    let r = sqrt((f32(i) + 0.5) / 14.0) * soft;
    let a = f32(i) * 2.39996 + rot;
    s += textureSampleCompareLevel(objTex, objSamp, q.xy + vec2f(cos(a), sin(a)) * r, z);
  }
  return mix(1.0, s / 14.0, objCover(p));
}
// cheap version for grass blades
fn objShadowFast(p: vec3f) -> f32 {
  let q = objUV(p);
  if (any(abs(q.xy - 0.5) > vec2f(0.49)) || objEmpty(q.xy)) { return 1.0; }
  let e = 0.05 / SM.obj.x;
  return 0.25 * (textureSampleCompareLevel(objTex, objSamp, q.xy + vec2f(e, e), q.z - 0.0002) + textureSampleCompareLevel(objTex, objSamp, q.xy + vec2f(-e, e), q.z - 0.0002)
    + textureSampleCompareLevel(objTex, objSamp, q.xy + vec2f(e, -e), q.z - 0.0002) + textureSampleCompareLevel(objTex, objSamp, q.xy - vec2f(e, e), q.z - 0.0002));
}
`;
  // Works out shadeTex: marches from every spot toward the sun, and looks how high the land rises all around
  const sunShade = HEIGHT + /* wgsl */ `
struct Shade { c: vec4f, sun: vec4f };   // centre xz, extent, layer
@group(0) @binding(0) var<uniform> U: Shade;
@group(0) @binding(1) var<storage, read> H: array<f32>;
@group(0) @binding(2) var<storage, read> B: array<f32>;
@group(0) @binding(3) var outTex: texture_storage_2d_array<rgba8unorm, write>;
fn land(xz: vec2f) -> f32 {
  let q = xz - nearCenter();
  if (U.c.w < 0.5 && max(abs(q.x), abs(q.y)) < HM_EXT * 0.5 - 1.0) { return sampleGrid(HDR, HM_N, HM_EXT, q) + craterDelta(xz); }
  return sampleGrid(HDR + HM_N * HM_N, FAR_N, FAR_EXT, xz - farCenter());
}
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let n = textureDimensions(outTex).xy;
  if (any(id.xy >= n)) { return; }
  let far = U.c.w > 0.5;
  let xz = U.c.xy + ((vec2f(id.xy) + 0.5) / vec2f(n) - 0.5) * U.c.z;
  let y = land(xz);
  let L = U.sun.xyz;
  let h = max(length(L.xz), 1e-4);
  let d = L.xz / h;
  let rise = L.y / h;
  var sun = 1.0;
  var t = select(0.4, 7.0, far);
  let y0 = y + select(0.05, 0.6, far);
  for (var i = 0; i < 38; i++) {
    let gap = y0 + rise * t - land(xz + d * t);
    sun = min(sun, saturate(gap / (0.035 * t + 0.02) + 0.5));      // the sun's disc sinks gradually behind the crest
    if (sun <= 0.0) { break; }
    t *= select(1.17, 1.12, far);
  }
  var sky = 0.0;
  for (var a = 0; a < 8; a++) {
    let dir = vec2f(cos(f32(a) * 0.7854 + 0.3), sin(f32(a) * 0.7854 + 0.3));
    var up = 0.0;
    var r = select(0.6, 8.0, far);
    for (var i = 0; i < 5; i++) { up = max(up, (land(xz + dir * r) - y) / r); r *= 2.1; }
    sky += 1.0 - up / sqrt(1.0 + up * up);
  }
  textureStore(outTex, vec2i(id.xy), i32(U.c.w), vec4f(sun, sky / 8.0, 0.0, 1.0));
}
`;

  const FULLSCREEN_VS = /* wgsl */ `
struct FSOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> FSOut {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var o: FSOut;
  o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2f(p.x, 1.0 - p.y);
  return o;
}
`;

  // ---------------------------------------------------------------------------
  const simulate = COMMON + HEIGHT + /* wgsl */ `
@group(0) @binding(0) var<uniform> G: Globals;
@group(0) @binding(1) var<storage, read_write> P: array<Particle>;
@group(0) @binding(2) var<storage, read> H: array<f32>;
@group(0) @binding(3) var<storage, read> B: array<f32>;

// Divergence-free flow field (each component ignores its own axis), 3 octaves.
fn flow(p: vec3f, t: f32) -> vec3f {
  var f = vec3f(0.0);
  var q = p;
  var amp = 1.0;
  for (var i = 0; i < 3; i++) {
    f += amp * vec3f(
      sin(q.y * 1.3 + t * 0.6) + cos(q.z * 1.7 - t * 0.4),
      sin(q.z * 1.5 + t * 0.5) + cos(q.x * 1.1 + t * 0.7),
      sin(q.x * 1.6 - t * 0.6) + cos(q.y * 1.9 + t * 0.3));
    q = q * 2.03 + vec3f(1.7, 9.2, 3.1);
    amp *= 0.5;
  }
  return f;
}

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= arrayLength(&P)) { return; }
  var p = P[i];
  if (p.life <= 0.0) { return; }

  let dt = G.dt;
  p.life -= dt;
  let age = p.maxLife - p.life;
  if (p.life <= 0.0) { p.life = 0.0; P[i] = p; return; }
  if (age < 0.0) { P[i] = p; return; } // delayed spawn: not born yet

  let kind = i32(p.kind + 0.5);
  p.temp = max(p.temp - p.cool * dt, 0.0);

  if (kind == 2 || kind == 3 || kind == 6 || kind == 9) {
    // Ballistic: sparks, debris, water droplets, glass shards
    p.vel.y -= G.gravity * dt;
    p.vel = p.vel * exp(-p.drag * dt);
    p.pos += p.vel * dt;
    let gh = heightAt(p.pos.xz);
    if (kind == 6) {
      p.size += p.grow * dt;
      if (p.pos.y < max(gh, waterLevelAt(p.pos.xz))) { p.life = 0.0; P[i] = p; return; }
    }
    if (p.pos.y < gh) {
      p.pos.y = gh;
      p.vel.y = -p.vel.y * 0.3;
      p.vel.x *= 0.55;
      p.vel.z *= 0.55;
      if (p.vel.y < 0.6) { p.vel.y = 0.0; }
    }
  } else if (kind == 5) {
    p.size += p.size * 2.5 * dt;
  } else {
    // Gases: buoyancy from heat, drag toward the wind, turbulent flow, expansion
    let early = 1.0 + 4.0 * exp(-age * 3.0);
    let drag = p.drag * select(1.0, early, kind == 0);
    let lift = p.buoy * (0.25 + p.temp);
    var v = p.vel + vec3f(0.0, lift * dt, 0.0);
    v = G.wind + (v - G.wind) * exp(-drag * dt);
    let turb = (1.5 + 3.5 * p.temp) * min(age * 2.0, 1.0);
    v += flow(p.pos * 0.12 + vec3f(p.seed * 0.5), G.time * 0.6) * turb * dt;
    // a blast wave passing by shoves dust and smoke outward
    for (var j = 0; j < 4; j++) {
      let k = G.shockK[j];
      if (k <= 0.0) { continue; }
      let d = p.pos - G.shocks[j].xyz;
      let r = length(d.xz);
      let x = (r - G.shocks[j].w) / 4.0;
      let shove = exp(-x * x) * min(k, 3.0) * exp(-max(d.y, 0.0) * 0.08);
      v += vec3f(d.x / max(r, 0.1), 0.12, d.z / max(r, 0.1)) * shove * 110.0 * dt;
    }
    p.vel = v;
    p.pos += v * dt;
    p.size += p.grow * dt * exp(-age * 0.18);
    let minY = heightAt(p.pos.xz) + p.size * 0.3;
    if (p.pos.y < minY) {
      p.pos.y = minY;
      if (p.vel.y < 0.0) { p.vel.y = -p.vel.y * 0.2; }
    }
  }
  P[i] = p;
}
`;

  // ---------------------------------------------------------------------------
  const sky = COMMON + /* wgsl */ `
@group(0) @binding(0) var<uniform> G: Globals;

struct VO { @builtin(position) pos: vec4f, @location(0) ndc: vec2f };

@vertex fn vs(@builtin(vertex_index) i: u32) -> VO {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
  var o: VO;
  o.pos = vec4f(p, 0.0, 1.0);
  o.ndc = p;
  return o;
}

// ---- Night sky: a large detailed moon with a soft halo, a star field and a faint milky way
fn h3(p: vec3f) -> f32 { return fract(sin(dot(p, vec3f(127.1, 311.7, 74.7))) * 43758.5453); }
fn vnoise3(p: vec3f) -> f32 {
  let i = floor(p); let f = fract(p); let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(h3(i), h3(i + vec3f(1, 0, 0)), u.x), mix(h3(i + vec3f(0, 1, 0)), h3(i + vec3f(1, 1, 0)), u.x), u.y),
             mix(mix(h3(i + vec3f(0, 0, 1)), h3(i + vec3f(1, 0, 1)), u.x), mix(h3(i + vec3f(0, 1, 1)), h3(i + vec3f(1, 1, 1)), u.x), u.y), u.z);
}
// Moon surface at unit-sphere point n: x = height (crater bowls, rims), y = albedo
fn moonCraters(n: vec3f, s: f32, density: f32, seed: f32) -> vec2f {
  let g = n * s; let cc = floor(g); let fc = fract(g) - 0.5;
  let rr = h3(cc + seed);
  if (rr < 1.0 - density) { return vec2f(0.0, 0.0); }
  let off = (vec3f(h3(cc + seed + 1.0), h3(cc + seed + 2.0), h3(cc + seed + 3.0)) - 0.5) * 0.35;
  let rad = 0.16 + 0.22 * h3(cc + seed + 4.0);
  let x = length(fc - off) / rad;
  if (x > 1.6) { return vec2f(0.0, 0.0); }
  let bowl = -(1.0 - x * x) * step(x, 1.0) * 0.9;
  let rim = exp(-pow((x - 1.0) / 0.16, 2.0)) * 0.35;
  let floorFlat = select(0.0, 0.25, x < 0.35 && rad > 0.3);        // big craters get a flat floor
  let h = (bowl + rim + floorFlat) * rad / s;
  let bright = exp(-pow((x - 1.0) / 0.35, 2.0)) * 0.12;           // fresh ejecta round the rim
  return vec2f(h, bright);
}
fn moonSurf(n: vec3f) -> vec2f {
  let p = n * 2.0 + vec3f(3.1, 1.7, 0.4);
  // maria: large dark smooth basins
  let mv = vnoise3(p * 1.1) * 0.6 + vnoise3(p * 2.7) * 0.3 + vnoise3(p * 7.0) * 0.1;
  let maria = smoothstep(0.47, 0.58, mv);
  var h = -maria * 0.012;
  var alb = mix(0.92, 0.5, maria);
  // craters at five scales, fewer in the maria (they are younger, smoother lava plains)
  // (no scale finer than a few pixels on screen: anything smaller just sparkles)
  let cs = array<vec3f, 4>(vec3f(2.6, 0.45, 11.0), vec3f(4.5, 0.5, 23.0), vec3f(7.5, 0.45, 37.0), vec3f(11.0, 0.35, 51.0));
  for (var k = 0; k < 4; k++) {
    let cr = moonCraters(n, cs[k].x, cs[k].y * (1.0 - maria * 0.55), cs[k].z);
    h += cr.x;
    alb += cr.y * (1.0 - f32(k) * 0.2);
  }
  // one young crater with long bright rays (like Tycho)
  let tc = normalize(vec3f(-0.22, -0.48, 0.85));
  let td = acos(clamp(dot(n, tc), -1.0, 1.0));
  let ray = pow(vnoise3(normalize(n - tc * dot(n, tc)) * 9.0 + 2.0), 6.0) * 3.0 * exp(-td * 2.2) * step(0.06, td);
  alb += ray * 0.25 + exp(-td * td * 900.0) * 0.25;
  h += -exp(-td * td * 2500.0) * 0.012 + exp(-pow((td - 0.035) / 0.01, 2.0)) * 0.005;
  alb *= 0.93 + 0.14 * vnoise3(n * 22.0);
  return vec2f(h, saturate(alb));
}
fn nightSky(dir: vec3f) -> vec3f {
  var c = vec3f(0.0);
  let up = saturate(dir.y);
  // stars: a hashed grid on the sky sphere, a few coloured, twinkling a little
  for (var lv = 0; lv < 2; lv++) {
    let sc = select(260.0, 520.0, lv == 1);
    let q = dir * sc;
    let cell = floor(q);
    let r = h3(cell);
    if (r > select(0.965, 0.985, lv == 1)) {
      let ctr = cell + vec3f(h3(cell + 1.3), h3(cell + 2.7), h3(cell + 4.1)) * 0.8 + 0.1;
      let d = length(q - ctr);
      let mag = pow(h3(cell + 7.9), 6.0) * 3.0 + 0.15;
      let tw = 0.75 + 0.25 * sin(G.time * (2.0 + 5.0 * h3(cell + 9.1)) + r * 40.0);
      let tint = mix(vec3f(0.75, 0.85, 1.0), vec3f(1.0, 0.85, 0.65), h3(cell + 5.5));
      c += tint * mag * tw * exp(-d * d * 9.0) * smoothstep(0.0, 0.12, dir.y);
    }
  }
  // milky way: a soft noisy band across the sky
  let band = normalize(vec3f(0.35, 0.55, -0.76));
  let bd = abs(dot(dir, band));
  let mw = exp(-bd * bd * 30.0) * (0.5 + 0.8 * vnoise3(dir * 9.0) * vnoise3(dir * 23.0 + 3.0));
  c += vec3f(0.035, 0.04, 0.06) * mw * smoothstep(0.0, 0.25, dir.y);
  // the moon
  let md = sunDir();
  let ang = acos(clamp(dot(dir, md), -1.0, 1.0));
  let MR = 0.085;                                    // angular radius (drawn larger than life)
  if (ang < MR * 1.15) {
    // local disc coords
    let ax = normalize(cross(md, vec3f(0.0, 1.0, 0.0)));
    let ay = cross(ax, md);
    let uv = vec2f(dot(dir, ax), dot(dir, ay)) / MR;
    let r2 = dot(uv, uv);
    if (r2 < 1.0) {
      let n = vec3f(uv, sqrt(1.0 - r2));
      // relief from the surface height field: three taps for the slope
      let e = 0.012;
      let h0 = moonSurf(n);
      let tx = normalize(vec3f(uv.x + e, uv.y, sqrt(max(0.0, 1.0 - (uv.x + e) * (uv.x + e) - uv.y * uv.y))));
      let ty = normalize(vec3f(uv.x, uv.y + e, sqrt(max(0.0, 1.0 - uv.x * uv.x - (uv.y + e) * (uv.y + e)))));
      let gx = (moonSurf(tx).x - h0.x) / e;
      let gy = (moonSurf(ty).x - h0.x) / e;
      let Nn = normalize(n - (vec3f(1.0, 0.0, 0.0) - n * n.x) * gx * 1.6 - (vec3f(0.0, 1.0, 0.0) - n * n.y) * gy * 1.6);
      // waxing gibbous: the sun comes from the side, so the craters near the terminator cast shadows
      let L = normalize(vec3f(0.82, 0.22, 0.52));
      let mu0 = dot(Nn, L);
      let mu = max(n.z, 0.05);
      // Lommel-Seeliger (the flat, bright look of the real moon) blended with Lambert for relief
      let ls = max(mu0, 0.0) / (max(mu0, 0.0) + mu) * 2.0;
      let lit = mix(ls, max(mu0, 0.0) * 1.6, 0.35) * smoothstep(-0.12, 0.22, dot(n, L));
      let earthshine = 0.025;
      let col = mix(vec3f(0.62, 0.6, 0.57), vec3f(1.0, 0.97, 0.91), h0.y);   // grey maria .. bright highlands
      let edge = 1.0 - smoothstep(0.985, 1.0, r2);
      c = mix(c, col * h0.y * (lit + earthshine) * 0.42, edge);
    }
  }
  // halo / glow in the haze around it
  c += vec3f(0.5, 0.6, 0.85) * (exp(-ang * 9.0) * 0.12 + exp(-ang * 30.0) * 0.25) * (1.0 - smoothstep(MR * 0.98, MR, ang) * 0.0);
  return c;
}

@fragment fn fs(in: VO) -> @location(0) vec4f {
  let far = G.invViewProj * vec4f(in.ndc, 1.0, 1.0);
  let dir = normalize(far.xyz / far.w - G.camPos);
  var c = mix(G.sky3.xyz, G.sky4.xyz, pow(saturate(dir.y), 0.5));
  c = mix(c, G.sky3.xyz * 0.55, saturate(-dir.y * 4.0));
  let sd = max(dot(dir, sunDir()), 0.0);
  let nk = nightK();
  if (nk > 0.0) { c += nightSky(dir) * nk; }
  if (nk < 1.0) { c += G.sky1.xyz * (pow(sd, 2000.0) * 40.0 + pow(sd, 60.0) * 0.12 + pow(sd, 6.0) * 0.05) * pow(1.0 - nk, 6.0); }

  // Explosion light scattered in the air
  let count = i32(G.lightCount);
  for (var i = 0; i < 8; i++) {
    if (i >= count) { break; }
    let L = G.lights[i];
    let toL = L.xyz - G.camPos;
    let dist = length(toL);
    let cosA = max(dot(dir, toL / dist), 0.0);
    c += LIGHT_COLOR * L.w * (pow(cosA, 6.0) * 0.5 + pow(cosA, 80.0) * 2.0) / (dist * dist + 100.0) * 0.5;
  }
  return vec4f(c, 1.0);
}
`;



  // ---------------------------------------------------------------------------
  // Tire-print displacement map: a fine heightfield (2048^2 over 56 m, ~2.7 cm texels) that follows
  // the car. T[0..1] = center (world xz), data from T[4]. Values: displacement in meters (<0 = pressed).
  // ---------------------------------------------------------------------------
  const TRACK = /* wgsl */ `
const TRK_N = 2048u;
const TRK_EXT = 56.0;
const TRK_HDR = 4u;
fn trkCenter() -> vec2f { return vec2f(T[0], T[1]); }
fn trkFetch(ix: i32, iz: i32) -> f32 {
  let x = clamp(ix, 0, i32(TRK_N) - 1);
  let z = clamp(iz, 0, i32(TRK_N) - 1);
  return T[TRK_HDR + u32(z) * TRK_N + u32(x)];
}
fn trkAt(xz: vec2f) -> f32 {
  let g = ((xz - trkCenter()) / TRK_EXT + 0.5) * f32(TRK_N) - 0.5;
  let i = vec2i(floor(g));
  let f = g - floor(g);
  return mix(mix(trkFetch(i.x, i.y), trkFetch(i.x + 1, i.y), f.x),
             mix(trkFetch(i.x, i.y + 1), trkFetch(i.x + 1, i.y + 1), f.x), f.y);
}
fn trkInside(xz: vec2f) -> bool {
  return all(abs(xz - trkCenter()) < vec2f(TRK_EXT * 0.5 - 0.3));
}
`;

  // Stamp tire prints (tread lugs, center groove, side berms) along this frame's wheel paths
  const print = TRACK + /* wgsl */ `
struct Prints { info: vec4f, a: array<vec4f, 16>, b: array<vec4f, 16>, c: array<vec4f, 16> };
// info: count, first texel x, first texel z. a: x0 z0 x1 z1. b: s0 s1 halfWidth baseDepth. c: lugDepth, smear
@group(0) @binding(0) var<uniform> P: Prints;
@group(0) @binding(1) var<storage, read_write> T: array<f32>;

// 1 on the tread lugs (they press deeper), 0 in the grooves between them
fn tread(v: f32, s: f32, hw: f32) -> f32 {
  let a = abs(v) / hw;
  let ph = fract((s + abs(v) * 0.6 + select(0.0, 0.055, v > 0.0)) / 0.11);   // staggered chevrons
  let lug = smoothstep(0.06, 0.14, ph) * (1.0 - smoothstep(0.52, 0.6, ph));
  let center = smoothstep(0.07, 0.13, a);                                      // circumferential groove
  let shoulder = 1.0 - smoothstep(0.82, 0.95, a) * 0.6;
  return lug * center * shoulder;
}

@compute @workgroup_size(16, 16)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let tx = i32(P.info.y) + i32(id.x);
  let tz = i32(P.info.z) + i32(id.y);
  if (tx < 0 || tz < 0 || tx >= i32(TRK_N) || tz >= i32(TRK_N)) { return; }
  let idx = TRK_HDR + u32(tz) * TRK_N + u32(tx);
  let xz = trkCenter() + ((vec2f(f32(tx), f32(tz)) + 0.5) / f32(TRK_N) - 0.5) * TRK_EXT;
  var h = T[idx];
  let n = i32(P.info.x);
  for (var i = 0; i < 16; i++) {
    if (i >= n) { break; }
    let p0 = P.a[i].xy; let p1 = P.a[i].zw;
    let ab = p1 - p0;
    let L2 = max(dot(ab, ab), 1e-8);
    let t = saturate(dot(xz - p0, ab) / L2);
    let dir = ab / sqrt(L2);
    let perp = vec2f(dir.y, -dir.x);
    let q = xz - (p0 + ab * t);
    let v = dot(q, perp);
    let hw = P.b[i].z;
    if (abs(v) > hw * 1.8 || abs(dot(q, dir)) > hw * 0.6) { continue; }
    let s = mix(P.b[i].x, P.b[i].y, t);
    let base = P.b[i].w;
    let lugD = P.c[i].x;
    let prof = 1.0 - smoothstep(hw * 0.86, hw * 1.04, abs(v));
    let imprint = -(base + lugD * tread(v, s, hw)) * prof;
    h = min(h, imprint);
    // soil squeezed out to both sides of the print
    let berm = base * 0.5 * smoothstep(hw * 1.0, hw * 1.15, abs(v)) * (1.0 - smoothstep(hw * 1.3, hw * 1.8, abs(v)));
    if (h > -0.002) { h = max(h, berm); }
  }
  T[idx] = h;
}
`;

  // Slide the print map by whole texels when it re-centers (new area starts untouched)
  const shiftT = TRACK + /* wgsl */ `
struct Off { o: vec4f };
@group(0) @binding(0) var<uniform> U: Off;
@group(0) @binding(1) var<storage, read> T: array<f32>;
@group(0) @binding(2) var<storage, read_write> dst: array<f32>;
@compute @workgroup_size(16, 16)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= TRK_N || id.y >= TRK_N) { return; }
  let s = vec2i(id.xy) + vec2i(U.o.xy);
  var v = 0.0;
  if (all(s >= vec2i(0)) && all(s < vec2i(i32(TRK_N)))) { v = T[TRK_HDR + u32(s.y) * TRK_N + u32(s.x)]; }
  dst[TRK_HDR + id.y * TRK_N + id.x] = v;
}
`;

  // ---------------------------------------------------------------------------
  // Volumetric cumulus layer (sky). Needs \`noise3\` (tiling Worley fBm, r: coarse, g: fine) and \`rsamp\`.
  // ---------------------------------------------------------------------------
  const CLOUDS = /* wgsl */ `
fn clBot() -> f32 { return G.cloudH.x; }
fn clTop() -> f32 { return G.cloudH.y; }
const CL_SIGMA = 0.045;        // extinction per meter at density 1

fn cloudWind() -> vec3f { return vec3f(G.time * ${f(SKY.wind[0])}, 0.0, G.time * ${f(SKY.wind[1])}); }

// Weather map: where clouds are, and how tall they grow
// rotate into the style frame and squash along one axis (wind-streaked styles)
fn cloudRot(xz: vec2f) -> vec2f {
  let c = ${f(Math.cos(CS.rot))}; let s = ${f(Math.sin(CS.rot))};
  return vec2f(c * xz.x - s * xz.y, s * xz.x + c * xz.y);
}
// two noise patterns blended, without the loss of contrast of a plain average
fn cloudMix(a: f32, b: f32, k: f32) -> f32 { return 0.5 + (mix(a, b, k) - 0.5) / sqrt(k * k + (1.0 - k) * (1.0 - k)); }
// x: main clouds, y: background layer of scattered clouds at a fixed medium scale, so no region of the sky is ever empty
fn cloudMap(r: vec2f, st: vec4f) -> vec2f {
  let q = vec2f(r.x / st.z, r.y);
  let w = q * st.x + vec2f(${f(SKY.seed[0])}, ${f(SKY.seed[1])});
  let a = textureSampleLevel(noise3, rsamp, vec3f(w, 0.37), 0.0).r;
  let b = textureSampleLevel(noise3, rsamp, vec3f(w * 3.1 + vec2f(0.3, 0.6), 0.71), 0.0).g;
  let c = textureSampleLevel(noise3, rsamp, vec3f(q * 0.00013 + vec2f(${f(SKY.seed[1])}, ${f(SKY.seed[0])}), 0.53), 0.0).r;
  return vec2f(a * 0.7 + b * 0.3, c);
}
fn cloudCoverage(xz: vec2f) -> f32 {
  let r = cloudRot(xz + cloudWind().xz);
  let k = G.cloudA.w;
  var m: vec2f;
  if (k >= 1.0) { m = cloudMap(r, G.cloudB); }
  else {
    let a = cloudMap(r, G.cloudA); let b = cloudMap(r, G.cloudB);
    m = vec2f(cloudMix(a.x, b.x, k), cloudMix(a.y, b.y, k));
  }
  return max(saturate((m.x - G.sky1.w) * 2.6), saturate((m.y - 0.5) * 2.4) * 0.75 * G.cloudB.w);   // cover blends with day/night
}
fn cloudBillow(r: vec2f, y: f32, hf: f32, st: vec4f) -> f32 {
  let q = vec3f(r.x / st.z, y, r.y) * st.y + vec3f(${f(SKY.seed[1])}, hf * 0.15, ${f(SKY.seed[0])});
  return textureSampleLevel(noise3, rsamp, q, 0.0).r;
}

fn cloudDensity(p: vec3f, detail: bool) -> f32 {
  let hf = (p.y - clBot()) / (clTop() - clBot());
  if (hf <= 0.0 || hf >= 1.0) { return 0.0; }
  let cov = cloudCoverage(p.xz);
  if (cov < 0.02) { return 0.0; }
  // Cumulus profile: flat base, rounded tops that tower higher where coverage is dense
  let top = mix(0.2 + 0.8 * cov * cov, 0.75 + 0.2 * cov, G.cloudH.w) * G.cloudH.z + (1.0 - G.cloudH.z) * 0.35;
  let prof = smoothstep(0.0, 0.06, hf) * (1.0 - smoothstep(top * mix(0.55, 0.85, G.cloudH.w), top, hf));
  if (prof <= 0.0) { return 0.0; }
  let pw = p + cloudWind();
  let pr = cloudRot(pw.xz);
  let k = G.cloudA.w;
  var n = cloudBillow(pr, pw.y, hf, G.cloudB);
  if (k < 1.0) { n = cloudMix(cloudBillow(pr, pw.y, hf, G.cloudA), n, k); }
  let thr = 1.0 - cov * prof;
  var d = saturate((n - thr) / max(1.0 - thr, 0.05));
  if (detail && d > 0.0) {
    // Billowy erosion of the edges (stronger near the base)
    let dn = textureSampleLevel(noise3, rsamp, (p + cloudWind() * 1.6) * 0.0017, 0.0).g;
    d = saturate((d - (1.0 - dn) * mix(0.32, 0.16, hf) * G.cloudE.x) * 1.7);
  }
  return d;
}

fn hgPhase(c: f32, g: f32) -> f32 {
  let g2 = g * g;
  return (1.0 - g2) / pow(1.0 + g2 - 2.0 * g * c, 1.5);   // x 4pi: isotropic = 1
}

// Returns premultiplied cloud color + alpha along a sky ray
fn marchClouds(ro: vec3f, rd: vec3f, jitter: f32) -> vec4f {
  let t0 = max((clBot() - ro.y) / rd.y, 0.0);
  if (t0 > 45000.0) { return vec4f(0.0); }
  let t1 = min((clTop() - ro.y) / rd.y, t0 + 12000.0);
  let N = 56;
  let dt = (t1 - t0) / f32(N);
  var t = t0 + dt * jitter;
  var trans = 1.0;
  var L = vec3f(0.0);
  let sd = sunDir();
  let cosT = dot(rd, sd);
  let phase = mix(hgPhase(cosT, 0.65), hgPhase(cosT, -0.2), 0.4) * 0.6 + 0.2;
  for (var i = 0; i < N; i++) {
    if (trans < 0.02) { break; }
    let p = ro + rd * t;
    let d = cloudDensity(p, true);
    if (d > 0.002) {
      var od = 0.0;
      var sl = 70.0;
      var sp = p;
      for (var k = 0; k < 5; k++) {
        sp += sd * sl;
        od += cloudDensity(sp, false) * sl;
        sl *= 1.6;
      }
      let sunT = exp(-od * CL_SIGMA * 0.9);
      let multi = exp(-od * CL_SIGMA * 0.2) * 0.35;          // cheap multiple-scattering term
      let powder = 1.0 - exp(-d * 6.0);
      let hf = (p.y - clBot()) / (clTop() - clBot());
      let amb = mix(G.sky2.xyz * 1.2, G.sky4.xyz * 1.5 + mix(vec3f(0.15), vec3f(0.006, 0.008, 0.014), nightK()), hf);
      let Ls = G.sky1.xyz * (sunT * phase + multi) * mix(0.5, 1.0, powder) * mix(1.0, 0.45, nightK()) + amb;
      let ext = exp(-d * CL_SIGMA * dt);
      L += trans * Ls * (1.0 - ext);
      trans *= ext;
    }
    t += dt;
  }
  // Aerial perspective: distant clouds melt into the horizon haze
  let haze = 1.0 - exp(-t0 * 0.000022);
  let a = 1.0 - trans;
  let col = mix(L, G.sky3.xyz * a, haze * 0.7);
  let fade = 1.0 - haze * 0.3;
  return vec4f(col * fade, a * fade);
}

// Soft shadow of the cloud layer on the ground
fn skyCloudShadow(p: vec3f) -> f32 {
  let sd = sunDir();
  let pc = p + sd * ((clBot() + 350.0 - p.y) / max(sd.y, 0.03));
  let d = cloudDensity(pc, false) + cloudDensity(pc + sd * 450.0, false);
  return mix(1.0, 0.3, saturate(d * 1.1));
}
`;

  // ---------------------------------------------------------------------------
  const SMOKE_SHADOW = /* wgsl */ `
@group(0) @binding(3) var lowTex: texture_3d<f32>;   // low-res smoke density (for cloud shadows)
@group(0) @binding(4) var clampSamp: sampler;
@group(0) @binding(5) var<storage, read> H: array<f32>;
@group(0) @binding(6) var<storage, read> B: array<f32>;
fn cloudShadow(p: vec3f) -> f32 {
  let lo = G.volMin.xz - vec2f(40.0);
  let hi = G.volMin.xz + G.volSize.xz + vec2f(40.0);
  if (any(p.xz < lo) || any(p.xz > hi)) { return 1.0; }
  let L = sunDir();
  var od = 0.0;
  for (var i = 1; i <= 8; i++) {
    let q = p + L * (f32(i) * 4.0);
    let uvw = (q - G.volMin.xyz) / G.volSize.xyz;
    od += textureSampleLevel(lowTex, clampSamp, uvw, 0.0).r * 4.0;
  }
  return exp(-od * 2.3);
}
`;
  // Turbo pads: placed by game/pads.js (updatePads). Returns (mask, along -0.5..0.5, across -0.5..0.5, 0)
  const PADS = /* wgsl */ `
const PAD_LEN = 8.0;
const PAD_W = 5.0;
fn padAt(xz: vec2f) -> vec4f {
  for (var i = 0; i < 20; i++) {
    let P = G.pads[i];
    let d = xz - P.xy;
    if (dot(d, d) > 23.0) { continue; }
    let u = dot(d, P.zw) / PAD_LEN;
    let v = dot(d, vec2f(P.w, -P.z)) / PAD_W;
    if (abs(u) <= 0.5 && abs(v) <= 0.5) { return vec4f(1.0, u, v, 0.0); }
  }
  return vec4f(0.0);
}
`;
  const ground = COMMON + LIGHTING + SUN + HEIGHT + CLOUDS + TRACK + WAVE + SMOKE_SHADOW + PADS + /* wgsl */ `
@group(0) @binding(0) var<uniform> G: Globals;
@group(0) @binding(7) var noise3: texture_3d<f32>;
@group(0) @binding(8) var rsamp: sampler;
@group(0) @binding(9) var<storage, read> T: array<f32>;   // tire-print displacement map
@group(0) @binding(10) var<storage, read> Wv: array<f32>; // water ripples
@group(0) @binding(11) var matA: texture_2d_array<f32>;   // photoscanned ground: albedo
@group(0) @binding(12) var matN: texture_2d_array<f32>;   // normal x, y, height
@group(0) @binding(13) var matSamp: sampler;

// ---- Photoscanned materials. Layers: soil, sand, turf, rock, clay, salt, gravel, asphalt, wood (ramps), moss, slab, ripple.
// The large-scale colour still comes from the masks below; a texture is divided by its own mean, so it
// brings the grain, stones, cracks and colour variation without shifting the palette.
const MAT_SIZE = array<f32, 12>(3.4, 2.6, 1.9, 5.0, 2.7, 4.6, 2.3, 2.4, 2.6, 3.0, 3.6, 7.0);        // metres per tile
const MAT_DEEP = array<f32, 12>(0.045, 0.02, 0.025, 0.09, 0.05, 0.025, 0.05, 0.006, 0.012, 0.06, 0.06, 0.03);   // relief depth (m)
const MAT_ROUGH = array<f32, 12>(0.82, 0.8, 0.9, 0.7, 0.74, 0.62, 0.68, 0.6, 0.7, 0.82, 0.74, 0.8);
const MAT_MEAN = array<vec3f, 12>(vec3f(0.322, 0.189, 0.088), vec3f(0.292, 0.162, 0.076), vec3f(0.180, 0.144, 0.079), vec3f(0.233, 0.146, 0.084),
  vec3f(0.645, 0.411, 0.232), vec3f(0.246, 0.206, 0.152), vec3f(0.306, 0.230, 0.157), vec3f(0.052, 0.046, 0.038), vec3f(0.121, 0.075, 0.045),
  vec3f(0.165, 0.158, 0.103), vec3f(0.560, 0.342, 0.191), vec3f(0.283, 0.237, 0.196));

// No visible tiling: every spot blends two copies of the texture, shifted by offsets that change from
// patch to patch (after Inigo Quilez's texture repetition trick)
struct Tile { a: vec2f, b: vec2f, f: f32 };
fn tileAt(xz: vec2f) -> Tile {
  let l = (gnoise(xz * 0.17 + vec2f(13.0, 71.0)) * 0.7 + gnoise(xz * 0.41 + vec2f(3.0, 27.0)) * 0.3) * 12.0;
  let i = floor(l);
  return Tile(fract(sin(vec2f(3.0, 7.0) * i) * 17.31), fract(sin(vec2f(3.0, 7.0) * (i + 1.0)) * 17.31), smoothstep(0.3, 0.7, l - i));
}
const SEE_FAR = 1.0;   // how far the costly relief reaches (phones: main.js lowers it)
struct Mat { c: vec3f, h: f32, s: vec2f };   // colour ratio (mean 1), height 0..1, slope
fn matHeight(k: i32, xz: vec2f, dx: vec2f, dy: vec2f, t: Tile) -> f32 {
  let q = 1.0 / MAT_SIZE[k];
  var a = 0.0; var b = 0.0;
  if (t.f < 1.0) { a = textureSampleGrad(matN, matSamp, xz * q + t.a, k, dx * q, dy * q).z; }
  if (t.f <= 0.0) { return a; }   // most of the ground shows only one of the two copies
  b = textureSampleGrad(matN, matSamp, xz * q + t.b, k, dx * q, dy * q).z;
  return mix(a, b, t.f);
}
fn matAt(k: i32, xz: vec2f, dx: vec2f, dy: vec2f, t: Tile) -> Mat {
  let q = 1.0 / MAT_SIZE[k];
  let ua = xz * q + t.a; let ub = xz * q + t.b;
  let gx = dx * q; let gy = dy * q;
  if (t.f <= 0.0 || t.f >= 1.0) {   // only one copy shows here
    let u1 = select(ua, ub, t.f >= 1.0);
    let n1 = textureSampleGrad(matN, matSamp, u1, k, gx, gy).xyz;
    let m1 = n1.xy * 2.0 - 1.0;
    return Mat(textureSampleGrad(matA, matSamp, u1, k, gx, gy).rgb / MAT_MEAN[k], n1.z, vec2f(m1.x, -m1.y) / sqrt(max(1.0 - dot(m1, m1), 0.15)));
  }
  let na = textureSampleGrad(matN, matSamp, ua, k, gx, gy).xyz;
  let nb = textureSampleGrad(matN, matSamp, ub, k, gx, gy).xyz;
  let f = smoothstep(0.0, 1.0, saturate(t.f + (nb.z - na.z) * 2.0 * t.f * (1.0 - t.f) * 2.0));   // the higher stones win
  let c = mix(textureSampleGrad(matA, matSamp, ua, k, gx, gy).rgb, textureSampleGrad(matA, matSamp, ub, k, gx, gy).rgb, f);
  let n = mix(na, nb, f);
  let nxy = n.xy * 2.0 - 1.0;
  return Mat(c / MAT_MEAN[k], n.z, vec2f(nxy.x, -nxy.y) / sqrt(max(1.0 - dot(nxy, nxy), 0.15)));
}

fn waveAt(xzw: vec2f) -> f32 {
  let g = ((xzw - vec2f(Wv[0], Wv[1])) / WAVE_EXT + 0.5) * f32(WAVE_N) - 0.5;
  if (any(g < vec2f(0.0)) || any(g > vec2f(f32(WAVE_N) - 1.001))) { return 0.0; }
  let i = vec2u(floor(g));
  let f = g - floor(g);
  let o = WAVE_HDR + i.y * WAVE_N + i.x;
  return mix(mix(Wv[o], Wv[o + 1u], f.x), mix(Wv[o + WAVE_N], Wv[o + WAVE_N + 1u], f.x), f.y);
}
// Smooth (Catmull-Rom, 4x4 taps) version for the water normals: round ripples instead of grid diamonds
fn crW(t: f32) -> vec4f {
  let t2 = t * t; let t3 = t2 * t;
  return vec4f(-0.5 * t3 + t2 - 0.5 * t, 1.5 * t3 - 2.5 * t2 + 1.0, -1.5 * t3 + 2.0 * t2 + 0.5 * t, 0.5 * t3 - 0.5 * t2);
}
fn waveSmooth(xzw: vec2f) -> f32 {
  let g = ((xzw - vec2f(Wv[0], Wv[1])) / WAVE_EXT + 0.5) * f32(WAVE_N) - 0.5;
  if (any(g < vec2f(1.0)) || any(g > vec2f(f32(WAVE_N) - 2.001))) { return 0.0; }
  let i = vec2u(floor(g)) - vec2u(1u);
  let f = g - floor(g);
  let wx = crW(f.x); let wy = crW(f.y);
  var acc = 0.0;
  for (var y = 0u; y < 4u; y++) {
    let o = WAVE_HDR + (i.y + y) * WAVE_N + i.x;
    let row = Wv[o] * wx.x + Wv[o + 1u] * wx.y + Wv[o + 2u] * wx.z + Wv[o + 3u] * wx.w;
    acc += row * wy[y];
  }
  return acc;
}

// Parallax occlusion mapping into the tire-print heightfield. Returns (displaced xz, height, sun visibility).
const POM_DEPTH = 0.055;
const POM_STEPS = 14;
fn tirePrints(xz: vec2f, V: vec3f) -> vec4f {
  let into = -V.xz / max(V.y, 0.18);            // horizontal travel per meter of depth into the surface
  // Quick reject: nothing printed around here
  let t0 = trkAt(xz);
  if (t0 > -0.001 && trkAt(xz + into * POM_DEPTH) > -0.001 && trkAt(xz + into * POM_DEPTH * 0.5) > -0.001) {
    return vec4f(xz, t0, 1.0);
  }
  var prevD = 0.0;
  var prevGap = -min(t0, 0.0);            // surface depth minus ray depth (>0: still above)
  var uv = xz;
  for (var i = 1; i <= POM_STEPS; i++) {
    let d = POM_DEPTH * f32(i) / f32(POM_STEPS);
    let q = xz + into * d;
    let gap = -min(trkAt(q), 0.0) - d;
    if (gap <= 0.0) {
      let w = prevGap / max(prevGap - gap, 1e-5);          // linear refinement between the two layers
      uv = xz + into * mix(prevD, d, w);
      break;
    }
    prevD = d; prevGap = gap; uv = q;
  }
  let hgt = trkAt(uv);
  // Short shadow ray toward the sun inside the print
  let sd = sunDir();
  let up = sd.xz / max(sd.y, 0.2);
  var vis = 1.0;
  for (var k = 1; k <= 5; k++) {
    let dd = f32(k) * 0.012;
    let rayH = min(hgt, 0.0) + dd;
    if (trkAt(uv - up * -dd) > rayH + 0.001) { vis = min(vis, 0.45); }
  }
  return vec4f(uv, hgt, vis);
}

const TER_N = 512u;          // mesh quads per side
const INNER = 0.55;          // fraction of the mesh spent on the detailed central area
const INNER_HALF = 90.0;     // meters covered by the dense part
const OUTER_HALF = 2600.0;   // meters to the mesh edge

struct VO {
  @builtin(position) pos: vec4f,
  @location(0) world: vec3f,
  // large-scale terms computed per vertex instead of per pixel (they vary over tens of metres):
  @location(1) biomeV: vec4f,      // surface region weights
  @location(3) biomeW: vec4f,
  @location(2) bigV: vec4f,        // x: cloud shadow from the sky, y: sand mask, z: dark-soil mask, w: rock-mask noise
};

// Dense near the blast site, geometrically sparser towards the horizon (one continuous mesh, no cracks)
fn warp(u: f32) -> f32 {
  let a = abs(u);
  var m = 0.0;
  if (a < INNER) {
    m = a / INNER * INNER_HALF;
  } else {
    let t = (a - INNER) / (1.0 - INNER);
    let k = 5.0;
    m = INNER_HALF + (exp(t * k) - 1.0) / (exp(k) - 1.0) * (OUTER_HALF - INNER_HALF);
  }
  return sign(u) * m;
}

// metres between neighbouring vertices at this point of the mesh (derivative of warp)
fn warpSpacing(u: f32) -> f32 {
  let a = abs(u);
  let du = 2.0 / f32(TER_N);
  if (a < INNER) { return INNER_HALF / INNER * du; }
  let t = (a - INNER) / (1.0 - INNER);
  let k = 5.0;
  return (OUTER_HALF - INNER_HALF) * k * exp(t * k) / (exp(k) - 1.0) / (1.0 - INNER) * du;
}

// Sun transmittance through the smoke volume

@vertex fn vsTerrain(@builtin(vertex_index) vi: u32) -> VO {
  // Indexed grid: one vertex per grid point (TER_N+1)^2, shared through the post-transform cache
  let cell = vec2u(vi % (TER_N + 1u), vi / (TER_N + 1u));
  let uv = vec2f(cell) / f32(TER_N) * 2.0 - 1.0;
  var xz = G.game.zw + vec2f(warp(uv.x), warp(uv.y));
  // Far out the vertices are metres apart: snap each one to a fixed world grid as coarse as its
  // spacing (power of two), so distant terrain and ramps are always sampled at the same spots
  // instead of swimming as the mesh follows the car
  let ds = vec2f(warpSpacing(uv.x), warpSpacing(uv.y));
  let dm = max(ds.x, ds.y);
  var y = 0.0;
  if (dm <= 1.5) { y = heightAt(xz); }
  else {
    let lev = log2(max(ds, vec2f(1.0)));
    let st = exp2(ceil(lev));
    let snap = ds > vec2f(1.5);
    let ip = round(xz / st);
    xz = select(xz, ip * st, snap);
    // Before the spacing doubles, the points about to go slide onto the line between their neighbours: the
    // land changes shape gradually instead of jumping from one level of detail to the next
    let odd = abs(ip - 2.0 * floor(ip * 0.5)) > vec2f(0.5);
    let m = select(vec2f(0.0), smoothstep(vec2f(0.35), vec2f(1.0), 1.0 - (ceil(lev) - lev)) * 0.5, snap & odd);
    for (var j = -1; j <= 1; j++) {
      let wz = select(m.y, 1.0 - 2.0 * m.y, j == 0);
      if (wz <= 0.0) { continue; }
      for (var i = -1; i <= 1; i++) {
        let wx = select(m.x, 1.0 - 2.0 * m.x, i == 0);
        if (wx <= 0.0) { continue; }
        y += wx * wz * landAt(xz + vec2f(f32(i), f32(j)) * st);
      }
    }
    // ...and the ramps are blurred to that resolution (a 5-tap box), so a narrow lip can't spike or vanish
    let q = abs(xz - G.game.zw);
    if (max(q.x, q.y) < 700.0) {
      let f = dm * 0.4;
      y += (rampAt(xz).h + rampAt(xz + vec2f(f, 0.0)).h + rampAt(xz - vec2f(f, 0.0)).h + rampAt(xz + vec2f(0.0, f)).h + rampAt(xz - vec2f(0.0, f)).h) * 0.2;
    }
  }
  let w = vec3f(xz.x, y, xz.y);
  var o: VO;
  o.pos = G.viewProj * vec4f(w, 1.0);
  o.world = w;
  let vd = length(w - G.camPos);
  let o4 = select(select(2, 3, vd < 220.0), 4, vd < 70.0);
  let bio = biome(xz);
  o.biomeV = bio.a;
  o.biomeW = bio.b;
  o.bigV = vec4f(skyCloudShadow(w),
                 smoothstep(0.48, 0.72, fbm(xz * 0.018 + vec2f(40.0, 2.0), o4)),
                 smoothstep(0.5, 0.75, fbm(xz * 0.05 + vec2f(7.0, 70.0), o4)),
                 (fbm(xz * 0.03, select(2, 3, vd < 150.0)) - 0.5) * 0.25);
  return o;
}

// Colours of the badlands' layers
fn strata(i: i32) -> vec3f {
  let r = hashI(vec2i(i, 6151));
  if (r < 0.28) { return vec3f(0.30, 0.125, 0.07); }     // rust
  if (r < 0.5) { return vec3f(0.42, 0.315, 0.215); }     // cream
  if (r < 0.7) { return vec3f(0.37, 0.215, 0.105); }     // ochre
  if (r < 0.86) { return vec3f(0.235, 0.135, 0.1); }     // brown
  return vec3f(0.33, 0.27, 0.215);                        // pale
}
// Scattered pebbles: one random stone per jittered cell
fn pebbles(xz: vec2f, cellSize: f32) -> f32 {
  let g = xz / cellSize;
  let id = vec2i(floor(g));
  let f = fract(g);
  let r = hashI(id + vec2i(71, 13));
  let c = vec2f(hashI(id + vec2i(3, 5)), hashI(id + vec2i(11, 29))) * 0.6 + 0.2;
  let rad = 0.05 + 0.13 * r * r;
  let d = length((f - c) * vec2f(1.0, 0.75 + 0.5 * hashI(id + vec2i(17, 2))));   // slightly elongated
  return (1.0 - smoothstep(rad * 0.55, rad, d)) * step(0.72, r);
}

@fragment fn fs(in: VO) -> @location(0) vec4f {
  let p = in.world;
  let xz = p.xz;
  let dist = length(p - G.camPos);
  let dxW = dpdx(xz) * 0.8;      // (a touch sharper than neutral: the edge smoothing pass takes care of the rest)
  let dyW = dpdy(xz) * 0.8;
  let rsd = roadSD(xz);
  let ramp = rampAtR(xz, rsd);
  let rampX = dpdx(vec2f(ramp.v, ramp.u));
  let rampY = dpdy(vec2f(ramp.v, ramp.u));
  // Fade out high frequencies with distance (pixel footprint) to avoid shimmering
  let fp = dist * 0.0009;
  let detail = 1.0 - smoothstep(0.02, 0.12, fp);
  let midDetail = 1.0 - smoothstep(0.15, 0.8, fp);

  let rad = abs(rsd);
  // Crumbling, irregular asphalt edge: wobbles along the road, bitten into by small broken chunks
  // Jagged, chipped edge: multi-scale bites with a hard transition, plus loose chunks just outside
  var edgeW = ROAD_HW;
  var onRoad = 0.0;
  if (rad < ROAD_HW + 2.0) {   // the edge noise only matters near the road
    let j1 = gnoise(xz * 3.3) - 0.5;
    let j2 = gnoise(xz * 8.5 + vec2f(5.0, 2.0)) - 0.5;
    let j3 = gnoise(xz * 19.0 + vec2f(1.0, 7.0)) - 0.5;
    edgeW = ROAD_HW + (gnoise(xz * 0.45 + vec2f(3.0, 9.0)) - 0.5) * 0.45 + j1 * 0.28 + j2 * 0.14 + j3 * 0.07
              - 0.4 * smoothstep(0.6, 0.7, gnoise(xz * 1.1 + vec2f(21.0, 4.0)));
    onRoad = 1.0 - smoothstep(edgeW - 0.008 - dist * 0.0008, edgeW + 0.008 + dist * 0.0008, rad);
    let chunk = step(0.68, gnoise(xz * 6.5 + vec2f(9.0, 13.0))) * (1.0 - smoothstep(edgeW + 0.1, edgeW + 0.6, rad)) * step(edgeW, rad);
    onRoad = max(onRoad, chunk);
  }

  // Normal: terrain shape + procedural micro relief (asphalt stays smooth)
  // wider taps far out: no sparkle on distant ramps, and no light finer than the mesh there (dashed dune crests)
  var N = terrainNormal(xz, max(max(0.3, dist * 0.009), (dist - 73.0) * 0.03));
  let Ng = N;                                          // the ground itself, without the small bumps
  let slope = 1.0 - N.y;
  if (detail > 0.0) {
    let mx = (gnoise(xz * 2.3) - 0.5) * detail;
    let mz = (gnoise(xz * 2.3 + vec2f(37.0, 11.0)) - 0.5) * detail;
    N = normalize(N + vec3f(mx, 0.0, mz) * 0.22 * (1.0 - 0.85 * onRoad));   // the finer relief comes from the textures
  }

  // ---- Materials, blended by large-scale masks: palette here, detail from the photoscans further down
  let soil = vec3f(0.185, 0.128, 0.078);
  let soilDark = vec3f(0.108, 0.08, 0.054);
  let sand = vec3f(0.28, 0.21, 0.132);
  let grass = vec3f(0.06, 0.085, 0.032);
  let grassDry = vec3f(0.13, 0.12, 0.062);
  let rock = vec3f(0.17, 0.142, 0.115);

  // fewer octaves further away: the fine ones are sub-pixel there anyway
  let o4 = select(select(2, 3, dist < 220.0), 4, dist < 70.0);
  let o5 = select(select(2, 3, dist < 220.0), 5, dist < 70.0);
  let mSand = in.bigV.y;
  let mDark = in.bigV.z;
  let bm = in.biomeV;
  let bw = in.biomeW;
  var gcov = vec2f(0.0);
  // (skipped where no grass can grow: the lushness doesn't show there)
  if (rad > ROAD_HW + 1.0 && mSand < 0.5 && slope < 0.35) { gcov = grassCoverR(xz, slope, o5, mSand, Bio(bm, bw), rad); }
  // same curve as the blade density in grassBuild (full blades from ~0.16 cover), so wherever grass
  // grows the ground under it is grassy soil too: patches sit on their own footprint, also in the desert
  let mGrass = smoothstep(0.0, 0.16, gcov.x);
  let mRock = smoothstep(0.18, 0.4, slope + in.bigV.w);

  var albedo = mix(soil, soilDark, mDark * 0.7);
  albedo = mix(albedo, sand, mSand);
  let turf = mix(mix(grassDry, grass, gcov.y) * 0.8, vec3f(0.075, 0.07, 0.04), 0.3);   // thatch and roots
  albedo = mix(albedo, turf, mGrass * 0.92);
  if (mRock > 0.0) { albedo = mix(albedo, rock * (0.8 + 0.4 * fbm(xz * 0.4, 3)), mRock); }

  // Same masks as weights for the texture layers
  var w = array<f32, 12>();
  w[0] = 1.0 - mSand; w[1] = mSand;
  for (var i = 0; i < 2; i++) { w[i] *= (1.0 - mGrass * 0.92) * (1.0 - mRock); }
  w[2] = mGrass * 0.92 * (1.0 - mRock);
  w[3] = mRock;
  let bk = (1.0 - mGrass * 0.95) * (1.0 - mRock * 0.4);

  // ---- Surface regions
  if (bm.x > 0.01) {   // red clay, dried and cracked into plates
    let clay = vec3f(0.25, 0.118, 0.066) * (0.85 + 0.3 * fbm(xz * 0.3 + vec2f(3.0, 8.0), 3));
    let m = bm.x * bk;
    albedo = mix(albedo, clay, m);
    for (var i = 0; i < 4; i++) { w[i] *= 1.0 - m; }
    w[4] = m;
  }
  if (bm.y > 0.01) {   // salt / chalk flat: bright crust with a fine polygon pattern
    let salt = vec3f(0.36, 0.335, 0.29) * (0.9 + 0.15 * fbm(xz * 0.2 + vec2f(1.0, 4.0), 3));
    let m = bm.y * bk;
    albedo = mix(albedo, salt, m);
    for (var i = 0; i < 5; i++) { w[i] *= 1.0 - m; }
    w[5] = m;
  }
  if (bm.z > 0.01) {   // black volcanic gravel
    let volc = vec3f(0.056, 0.052, 0.051) * (0.9 + 0.25 * fbm(xz * 0.2, 2));
    let m = bm.z * bk;
    albedo = mix(albedo, volc, m);
    for (var i = 0; i < 6; i++) { w[i] *= 1.0 - m; }
    w[6] = m;
  }
  if (bm.w > 0.01) {   // meadow: greener soil between the grass
    albedo = mix(albedo, mix(vec3f(0.07, 0.075, 0.04), albedo, 0.4), bm.w * 0.6 * (1.0 - mRock));
  }

  if (bw.x > 0.01) {   // savanna: ochre earth between the straw
    albedo = mix(albedo, vec3f(0.27, 0.178, 0.075) * (0.85 + 0.3 * fbm(xz * 0.25, 2)), bw.x * bk * 0.85);
  }
  if (bw.y > 0.01) {   // badlands: coloured layers that follow the shape of the land
    let v = in.world.y * 0.9 + fbm(xz * 0.03 + vec2f(8.0, 3.0), 4) * 9.0;
    let f = smoothstep(0.62, 0.95, fract(v));
    let m = bw.y * (1.0 - mGrass * 0.95);
    albedo = mix(albedo, mix(strata(i32(floor(v))), strata(i32(floor(v)) + 1), f), m);
    for (var i = 0; i < 9; i++) { w[i] *= 1.0 - m; }
    w[10] = m;
  }
  if (bw.z > 0.01) {   // dark stone under patches of moss
    let g = smoothstep(0.38, 0.6, fbm(xz * 0.3 + vec2f(12.0, 4.0), 3));
    let m = bw.z * (1.0 - mGrass * 0.95);
    albedo = mix(albedo, mix(vec3f(0.108, 0.102, 0.09), vec3f(0.078, 0.092, 0.036), g), m);
    for (var i = 0; i < 11; i++) { w[i] *= 1.0 - m; }
    w[9] = m;
  }
  if (bw.w > 0.01) {   // orange dunes, rippled by the wind
    let m = bw.w * (1.0 - mGrass * 0.95);
    albedo = mix(albedo, mix(vec3f(0.44, 0.26, 0.124), vec3f(0.47, 0.315, 0.175), smoothstep(0.3, 0.7, fbm(xz * 0.03, 2))), m);
    for (var i = 0; i < 11; i++) { w[i] *= 1.0 - m; }
    w[11] = m;
  }

  // Multi-scale brightness variation (breaks any remaining uniformity)
  if (midDetail > 0.0) { albedo *= mix(1.0, 0.86 + 0.28 * fbm(xz * 0.7 + vec2f(5.0, 5.0), 4), midDetail * (1.0 - 0.8 * bw.w)); }

  // ---- Road: gravel shoulders, worn asphalt with patches, cracks, wheel paths and painted lines
  if (rad < ROAD_HW + 2.6) {
    let shoulder = (1.0 - smoothstep(ROAD_HW + 1.1, ROAD_HW + 2.4, rad + (gnoise(xz * 1.7) - 0.5) * 0.9)) * (1.0 - onRoad);
    let gravel = vec3f(0.15, 0.138, 0.118) * (0.95 + 0.25 * gnoise(xz * 3.1));
    albedo = mix(albedo, gravel, shoulder * 0.85);
    for (var i = 0; i < 12; i++) { w[i] *= (1.0 - shoulder * 0.85) * (1.0 - onRoad); }
    w[6] += shoulder * 0.85;
    w[7] = onRoad;
    if (onRoad > 0.0) {
      var asph = vec3f(0.058, 0.058, 0.062);
      let patches = fbm(xz * vec2f(0.22, 0.07) + vec2f(3.0, 1.0), 3);
      asph *= 0.78 + 0.44 * patches;
      // repair patches: rectangular-ish (cut and refilled), darker and smoother
      let rp = step(0.68, fbm(floor(xz * vec2f(0.8, 0.35)) * 0.15 + vec2f(17.0, 5.0), 2)) * step(0.55, fbm(xz * 0.11 + vec2f(17.0, 5.0), 2));
      asph = mix(asph, vec3f(0.033, 0.033, 0.036), rp * 0.85);
      let lc = abs(rad - ROAD_HW * 0.5);
      asph *= 1.0 + 0.12 * (1.0 - smoothstep(0.12, 0.42, abs(lc - 0.85)));                                // polished wheel paths (lighter)
      asph = mix(asph, vec3f(0.03, 0.03, 0.03), (1.0 - smoothstep(0.1, 0.5, lc)) * 0.35 * smoothstep(0.3, 0.7, gnoise(xz * vec2f(0.6, 0.15))));   // oil drips mid-lane
      // cracks: long ones following the wheel paths + transverse cracks every ~6-14 m 
      let cx = rad - ROAD_HW * 0.5 - 0.85 - (gnoise(vec2f(xz.y * 0.35, 5.0)) - 0.5) * 0.5 - (gnoise(vec2f(xz.y * 2.3, 9.0)) - 0.5) * 0.12;
      let crack = 1.0 - smoothstep(0.004, 0.02 + dist * 0.0005, abs(cx));
      asph *= 1.0 - 0.55 * crack * smoothstep(0.5, 0.62, gnoise(vec2f(xz.y * 0.09, select(3.0, 40.0, rsd > 0.0)))) * midDetail;
      let along = xz.y + (gnoise(xz * 0.7) - 0.5) * 0.8;
      let seg = floor(along / 9.0);
      let tPos = (seg + 0.3 + 0.4 * hashI(vec2i(i32(seg), 77))) * 9.0;
      let tCrack = (1.0 - smoothstep(0.0, 0.025 + 0.02 * detail, abs(along - tPos))) * step(0.35, hashI(vec2i(i32(seg), 91)))
                 * step(rad, ROAD_HW * (0.4 + 0.6 * hashI(vec2i(i32(seg), 13))));
      asph *= 1.0 - 0.6 * tCrack * midDetail;
      // old braking marks: pairs of tyre tracks along the lane, building up and then stopping dead
      let markFade = 1.0 - smoothstep(70.0, 190.0, dist);
      if (markFade > 0.0) {
        let laneI = select(0, 1, rsd > 0.0);
        let lx = rad - ROAD_HW * 0.5;                        // metres from the middle of the lane
        var rubber = 0.0;
        for (var s = 0; s < 2; s++) {
          let cellL = select(47.0, 71.0, s == 1);
          let zc = xz.y / cellL + f32(s) * 0.37;
          let id = vec2i(i32(floor(zc)) * 2 + laneI, 5003 + s * 17);
          if (hashI(id) > 0.5) { continue; }
          let r1 = hashI(id + vec2i(0, 101)); let r2 = hashI(id + vec2i(0, 211)); let r3 = hashI(id + vec2i(0, 307));
          let len = mix(8.0, 30.0, r1);
          var t = (fract(zc) * cellL - r2 * (cellL - len)) / len;
          if (laneI == 0) { t = 1.0 - t; }                   // each lane brakes in its own direction
          if (t <= 0.0 || t >= 1.0) { continue; }
          let c = (r3 - 0.5) * 0.5 + (r2 - 0.5) * 0.9 * t * t;   // drifts slightly as the wheels lock
          let build = smoothstep(0.0, 0.45, t) * (1.0 - smoothstep(0.975, 1.0, t)) * mix(0.55, 1.0, r1);
          for (var w0 = -1; w0 <= 1; w0 += 2) {
            let d = lx - c - f32(w0) * 0.76;
            let band = 1.0 - smoothstep(0.085, 0.125, abs(d));
            let ribs = mix(1.0, 0.72 + 0.28 * smoothstep(-0.5, 0.3, cos(d * 125.0)), detail);
            rubber = max(rubber, band * ribs * build * (0.8 + 0.2 * f32(w0) * (r2 * 2.0 - 1.0)));
          }
        }
        // rubber sits on the raised stones and wears off in streaks along the road
        rubber *= 0.6 + 0.4 * smoothstep(0.2, 0.7, gnoise(vec2f(rsd * 24.0, xz.y * 0.8)) * 0.6 + gnoise(xz * 9.0) * 0.4);
        asph *= 1.0 - 0.74 * rubber * markFade;
      }
      // potholes: a few per 100 m, ragged, dark, with a lighter broken rim
      let pc = floor(xz / 3.0);
      let ph = hashI(vec2i(pc) + vec2i(311, 47));
      if (ph > 0.93) {
        let pcen = (pc + 0.25 + 0.5 * vec2f(hashI(vec2i(pc) + vec2i(3, 5)), hashI(vec2i(pc) + vec2i(8, 1)))) * 3.0;
        let pr = 0.18 + 0.35 * hashI(vec2i(pc) + vec2i(21, 9));
        let pd = length(xz - pcen) / pr + (gnoise(xz * 6.0) - 0.5) * 0.5;
        asph = mix(asph, asph * 1.5 + vec3f(0.02), (1.0 - smoothstep(1.0, 1.25, pd)) * smoothstep(0.75, 1.0, pd));
        asph = mix(asph, vec3f(0.028, 0.025, 0.022), 1.0 - smoothstep(0.75, 0.85, pd));
      }
      // dust and dirt blown onto the asphalt: along the edges and in drifts across
      let edgeDirt = (1.0 - smoothstep(0.0, 0.9, edgeW - rad)) * (0.5 + 0.5 * gnoise(xz * 2.0));
      let drift = smoothstep(0.62, 0.85, fbm(xz * vec2f(0.12, 0.3) + vec2f(31.0, 8.0), 3)) * 0.45;
      asph = mix(asph, soil * 1.15 * (0.8 + 0.4 * gnoise(xz * 9.0)), saturate(edgeDirt * 0.75 + drift));
      // painted lines: slightly wavy, uneven width, faded and broken in places, dirty
      let paint = vec3f(0.56, 0.55, 0.5) * (0.85 + 0.2 * gnoise(xz * 11.0));
      let wear = smoothstep(0.2, 0.55, gnoise(xz * vec2f(1.6, 0.45))) * (0.55 + 0.45 * gnoise(xz * 8.0));
      let aa = max(0.01, dist * 0.0012);
      let wob = (gnoise(vec2f(xz.y * 0.07, 3.0)) - 0.5) * 0.08;
      let dash = smoothstep(0.42, 0.42 + aa * 0.2, 1.0 - fract(xz.y / 9.0));
      let center = (1.0 - smoothstep(0.06, 0.06 + aa, abs(rsd + wob))) * dash;
      let ew = 0.065 + 0.015 * gnoise(xz * vec2f(0.3, 0.9));
      let edge = (1.0 - smoothstep(ew, ew + aa, abs(rad - (ROAD_HW - 0.32) - wob))) * step(0.12, edgeW - rad);
      asph = mix(asph, paint, max(center, edge) * wear * (1.0 - saturate(edgeDirt * 0.6 + drift)));
      albedo = mix(albedo, asph, onRoad);
    }
  }

  // ---- Photoscanned detail
  let h = craterDelta(xz);
  // Blasted ground. The wall of a crater crosses the original ground level on its way down, so height
  // alone would leave a ring of untouched soil there: the steepness of the wall fills that in.
  // Outside, the thrown-out earth thins to scattered patches instead of stopping at a line.
  let sandC = smoothstep(0.12, 0.5, bw.w);       // in the dunes, craters are dug in plain sand
  var blasted = 0.0;
  if (abs(h) > 1e-5) {
    let slope = length(vec2f(craterDelta(xz + vec2f(0.4, 0.0)) - h, craterDelta(xz + vec2f(0.0, 0.4)) - h)) / 0.4;
    let ragged = fbm(xz * 0.55 + vec2f(3.0, 7.0), 4) * 0.7 + gnoise(xz * 3.1) * 0.3;
    let thrown = smoothstep(0.1, 0.42, h * (0.25 + 1.5 * ragged) + (ragged - 0.5) * 0.35 * smoothstep(0.0, 0.1, h));
    blasted = saturate(max(max(smoothstep(0.01, 0.12, -h), thrown), smoothstep(0.16, 0.42, slope + (ragged - 0.5) * 0.25)));
  }
  if (blasted > 0.0) {   // craters: loose stones and clods
    for (var i = 0; i < 12; i++) { w[i] *= 1.0 - blasted; }
    w[6] += blasted * (1.0 - sandC);
    w[11] += blasted * sandC;
  }
  // The two strongest layers, minus the third one's weight so nothing pops where the ranking changes
  var k1 = 0; var k2 = 0; var w1 = -1.0; var w2 = -1.0; var w3 = 0.0;
  for (var i = 0; i < 12; i++) {
    if (w[i] > w1) { w3 = w2; w2 = w1; k2 = k1; w1 = w[i]; k1 = i; }
    else if (w[i] > w2) { w3 = w2; w2 = w[i]; k2 = i; }
    else if (w[i] > w3) { w3 = w[i]; }
  }
  w3 = max(w3, 0.0);
  let tile = tileAt(xz);
  let toCam = normalize(G.camPos - p);
  // Relief you can look into: march the view ray through the height of the main layer (near the camera)
  var mxz = xz;
  let reliefK = (1.0 - smoothstep(22.0, 50.0, dist / SEE_FAR)) * smoothstep(0.5, 0.9, w1);
  let deep1 = MAT_DEEP[k1];
  if (reliefK > 0.0 && deep1 > 0.01) {
    // depth is measured from the sloping ground, so on a wall facing the camera the ray goes nearly straight in
    let into = -toCam.xz / max(dot(toCam, Ng) / Ng.y, 0.3) * deep1 * reliefK;
    let n = clamp(ceil(length(into) / max(0.006, dist * 0.0009)), 5.0, 28.0);   // a step every 6 mm or so (more far away): no visible slices
    var hitGap = 1.0 - matHeight(k1, xz, dxW, dyW, tile);
    var lo = 0.0; var hi = 1.0; var loGap = hitGap;
    for (var i = 1.0; i <= n; i += 1.0) {
      let d = i / n;
      hitGap = 1.0 - matHeight(k1, xz + into * d, dxW, dyW, tile) - d;
      if (hitGap <= 0.0) { hi = d; break; }
      lo = d; loGap = hitGap;
    }
    // home in on the exact spot between the last two steps
    for (var i = 0; i < 3; i++) {
      let d = mix(lo, hi, clamp(loGap / max(loGap - hitGap, 1e-4), 0.1, 0.9));
      let gap = 1.0 - matHeight(k1, xz + into * d, dxW, dyW, tile) - d;
      if (gap <= 0.0) { hi = d; hitGap = gap; } else { lo = d; loGap = gap; }
    }
    mxz = xz + into * mix(lo, hi, saturate(loGap / max(loGap - hitGap, 1e-4)));
  }
  var mt = matAt(k1, mxz, dxW, dyW, tile);
  var rough = MAT_ROUGH[k1];
  let share = max(w2 - w3, 0.0) / max(w1 + w2 - 2.0 * w3, 1e-4);
  if (share > 0.01) {
    let m2 = matAt(k2, mxz, dxW, dyW, tile);
    // blend by height: sand fills the gaps between stones instead of fading over them
    let f = smoothstep(0.3, 0.7, saturate(share + (m2.h - mt.h) * 3.0 * share * (1.0 - share) * 2.0));
    let f1 = select(f, smoothstep(0.0, 0.3, share) * f, share < 0.3);
    mt = Mat(mix(mt.c, m2.c, f1), mix(mt.h, m2.h, f1), mix(mt.s, m2.s, f1));
    rough = mix(rough, MAT_ROUGH[k2], f1);
  }
  // The same photo stretched over tens of metres breaks up the repetition. It is blurred, so that it gives soft patches
  // and swells (sharp, its small cracks would look like crevasses), and it is the same at any distance: nothing seen
  // from afar goes away on approach. It fades out where another material takes over, so there is no line there
  let bigK = (1.0 - onRoad) * smoothstep(0.0, 0.25, w1 - w2) * (1.0 - 0.85 * bw.w);     // (sand is smooth)
  var bigRelief = vec2f(0.0);
  var bigCavity = 1.0;
  if (bigK > 0.0) {
    let q = 0.09 / MAT_SIZE[k1];
    let foot = sqrt(abs(dxW.x * dyW.y - dxW.y * dyW.x)) * q;
    let lod = log2(max(foot, 1.0 / 20.0) * f32(textureDimensions(matA).x));
    let big = textureSampleLevel(matA, matSamp, xz * q, k1, lod).rgb / MAT_MEAN[k1];
    mt.c *= mix(vec3f(1.0), big, bigK * 0.75);
    // ...with its bumps and hollows, so the land keeps catching the light all the way out
    let bn = textureSampleLevel(matN, matSamp, xz * q, k1, lod).xyz;
    let bxy = bn.xy * 2.0 - 1.0;
    bigRelief = vec2f(bxy.x, -bxy.y) * bigK * (1.0 - smoothstep(250.0, 700.0, dist));
    bigCavity = mix(1.0, 0.7 + 0.4 * smoothstep(0.1, 0.6, bn.z), bigK);
  }
  // Sand: even in colour, combed into ripples by the wind, and grainy up close
  let sandy = saturate(max(w[11], w[1])) * (1.0 - onRoad);
  var sandRelief = vec2f(0.0);
  if (sandy > 0.02) {
    mt = Mat(mix(mt.c, vec3f(1.0), 0.75 * sandy), mix(mt.h, 0.6, 0.8 * sandy), mt.s * (1.0 - 0.6 * sandy));
    let wind = vec2f(0.8, 0.6);
    let fresh = sandy * (1.0 - 0.9 * blasted);       // freshly moved sand has no ripples yet
    // ripples a hand wide, wandering and forking, in patches; and broader ones under them
    let along = dot(xz, wind) + (gnoise(xz * 0.22 + vec2f(2.0, 6.0)) - 0.5) * 1.1 + (gnoise(xz * 1.1 + vec2f(8.0, 1.0)) - 0.5) * 0.16;
    let px = max(length(dxW), length(dyW));
    let ph = along * 23.0;
    let fine = fresh * (0.25 + 0.75 * smoothstep(0.3, 0.6, gnoise(xz * 0.11 + vec2f(5.0, 3.0)))) * (1.0 - smoothstep(0.05, 0.13, px));
    let ph2 = (dot(xz, vec2f(0.88, 0.475)) + (gnoise(xz * 0.05 + vec2f(1.0, 9.0)) - 0.5) * 4.0) * 3.1;
    let broad = fresh * smoothstep(0.35, 0.65, gnoise(xz * 0.06 + vec2f(7.0, 4.0))) * (1.0 - smoothstep(0.3, 0.8, px));
    sandRelief = -wind * (cos(ph + 0.55 * sin(ph)) * 0.19 * fine + cos(ph2 + 0.5 * sin(ph2)) * 0.045 * broad);
    // coarser, darker grains gather in the hollows
    albedo *= 1.0 - 0.13 * fine * smoothstep(0.1, -0.9, sin(ph));
    // the grains themselves, at the finest size the screen can show; a few of them glitter in the sun
    let lv = log2(max(fp * 1.2, 0.003));
    let g0 = hashI(vec2i(floor(xz * exp2(-floor(lv)))));
    let g1 = hashI(vec2i(floor(xz * exp2(-floor(lv) - 1.0))) + vec2i(31, 57));
    let grain = mix(g1, g0, fract(lv)) - 0.5;
    let near = sandy * (1.0 - smoothstep(14.0, 70.0, dist));
    albedo *= 1.0 + 0.3 * grain * near + 2.2 * step(0.9965, g0) * near * (1.0 - smoothstep(5.0, 16.0, dist));
  }
  let photo = mix(vec3f(1.0), min(mt.c, vec3f(3.5)), 1.0 - 0.35 * mGrass);
  albedo *= photo;
  var relief = mt.s + bigRelief + sandRelief;
  // Stones and clods shade the ground right behind them when the sun is low
  var microSun = 1.0;
  let shK = 1.0 - smoothstep(35.0, 80.0, dist / SEE_FAR);
  if (shK > 0.0 && deep1 > 0.01) {
    let sd = sunDir();
    let run = sd.xz / max(dot(sd, Ng) / Ng.y, 0.25) * deep1;
    var occ = 0.0;
    let jit = fract(52.9829189 * fract(dot(floor(in.pos.xy), vec2f(0.06711056, 0.00583715))));
    for (var i = 0; i < 6; i++) {
      let r = (f32(i) + 0.4 + 0.6 * jit) * 0.075;       // uneven starts, so the shadow edge doesn't band
      occ = max(occ, matHeight(k1, mxz + run * r, dxW, dyW, tile) - mt.h - r);
    }
    microSun = 1.0 - saturate(occ * 5.0) * 0.75 * shK * smoothstep(0.4, 0.8, w1) * (1.0 - 0.8 * sandy);
  }
  let cavity = mix(1.0, 0.62 + 0.38 * smoothstep(0.1, 0.55, mt.h), 1.0 - smoothstep(60.0, 160.0, dist)) * bigCavity;

  // Tire prints: per-pixel displacement (POM) near the camera
  var printSun = 1.0;
  if (dist < 45.0 && trkInside(xz)) {
    let V = normalize(G.camPos - p);
    let tp = tirePrints(xz, V);
    if (tp.z < -0.0005 || tp.z > 0.0005) {
      let e = TRK_EXT / f32(TRK_N);
      let gx = (trkAt(tp.xy + vec2f(e, 0.0)) - trkAt(tp.xy - vec2f(e, 0.0))) / (2.0 * e);
      let gz = (trkAt(tp.xy + vec2f(0.0, e)) - trkAt(tp.xy - vec2f(0.0, e))) / (2.0 * e);
      let fade = 1.0 - smoothstep(30.0, 45.0, dist);
      N = normalize(N + vec3f(-gx, 0.0, -gz) * 0.9 * fade);
      // compacted soil in the print is darker and smoother, squeezed-out soil a bit lighter
      albedo *= mix(1.0, 0.72 + 0.1 * gnoise(tp.xy * 40.0), saturate(-tp.z * 30.0) * fade);
      albedo *= 1.0 + saturate(tp.z * 40.0) * 0.12 * fade;
      printSun = mix(1.0, tp.w, fade);
      relief *= 1.0 - 0.6 * saturate(-tp.z * 30.0) * fade;   // stones pressed flat
    }
  }

  // Stunt ramps: weathered planks
  if (ramp.h > 0.005 && ramp.mask > 0.0) {      // (the dunes that launch the car have no mask)
    // boards laid across the ramp, following its curves; each course is shifted sideways so none repeat
    let q = 1.0 / MAT_SIZE[8];
    var uv = vec2f(ramp.v, ramp.u) * q;
    uv.x += hashI(vec2i(i32(floor(uv.y)), 3)) * 7.0;
    // (derivatives jump where one ramp meets another: never let them exceed the pixel's own footprint)
    let gx = rampX * min(1.0, 1.3 * length(dxW) / max(length(rampX), 1e-6)) * q;
    let gy = rampY * min(1.0, 1.3 * length(dyW) / max(length(rampY), 1e-6)) * q;
    let wn = textureSampleGrad(matN, matSamp, uv, 8, gx, gy).xyz;
    let grain = textureSampleGrad(matA, matSamp, uv, 8, gx, gy).rgb / MAT_MEAN[8];
    let wnx = wn.xy * 2.0 - 1.0;
    // direction of the ramp in the world, from how u changes across the screen
    let det = dxW.x * dyW.y - dxW.y * dyW.x;
    var along = vec2f(dyW.y * rampX.y - dxW.y * rampY.y, dxW.x * rampY.y - dyW.x * rampX.y) * sign(det);
    along = along / max(length(along), 1e-9);
    let across = vec2f(along.y, -along.x);
    let woodRelief = across * wnx.x - along * wnx.y;
    var rc = vec3f(0.2, 0.135, 0.085) * (0.85 + 0.3 * hashI(vec2i(i32(floor(uv.y)), 9))) * grain * (0.35 + 0.65 * smoothstep(0.12, 0.42, wn.z));
    rc = mix(rc, mix(soil * 1.1, albedo, bw.w), (0.35 + 0.3 * bw.w) * smoothstep(0.55, 0.85, fbm(xz * 0.8 + vec2f(6.0, 2.0), 3)));   // dust and dried mud
    // the boards sit in a packed-earth berm: near the ground they're buried in soil (ragged line),
    // and the soil is the local ground darkened and compacted, so the ramp grows out of the terrain
    let berm = albedo * vec3f(0.82, 0.78, 0.74) * (0.85 + 0.3 * gnoise(xz * 2.3));
    let buried = smoothstep(0.12, 0.55, ramp.h + (gnoise(xz * 1.7 + vec2f(4.0, 9.0)) - 0.5) * 0.35);
    let wood01 = buried * (0.7 + 0.3 * smoothstep(0.3, 0.6, gnoise(xz * 1.1 + vec2f(2.0, 0.0))) + 0.3 * buried);
    albedo = mix(berm, rc, saturate(wood01));
    relief = mix(relief, woodRelief, saturate(wood01));
    microSun = mix(microSun, 1.0, saturate(wood01));
    rough = mix(rough, MAT_ROUGH[8], saturate(wood01));
  }

  // Craters: their own blasted-earth material, replacing whatever was there (road, grass, ramp)
  if (blasted > 0.0) {
    let inner = smoothstep(-0.7, 0.35, -h) * blasted;       // inside the bowl, fading in down the wall
    let deep = smoothstep(0.3, 1.4, -h);                     // toward the center
    let rim = 1.0 - inner;                                   // thrown-out earth
    // churned soil broken into clods
    let cl = floor(xz * 3.2 + vec2f(gnoise(xz * 1.7), gnoise(xz * 1.7 + vec2f(5.0, 1.0))) * 1.5);
    let clod = hashI(vec2i(cl) + vec2i(91, 17));
    let fcl = fract(xz * 3.2 + vec2f(gnoise(xz * 1.7), gnoise(xz * 1.7 + vec2f(5.0, 1.0))) * 1.5);
    let edgeC = min(min(fcl.x, 1.0 - fcl.x), min(fcl.y, 1.0 - fcl.y));
    var dirt = mix(vec3f(0.085, 0.064, 0.044), vec3f(0.12, 0.092, 0.062), clod) * (0.75 + 0.5 * gnoise(xz * 7.0));
    dirt *= mix(0.55, 1.0, smoothstep(0.0, 0.12, edgeC));                              // dark gaps between clods
    // stones and asphalt/rock fragments thrown about
    let st = pebbles(xz * 1.3, 1.6);
    dirt = mix(dirt, vec3f(0.13, 0.125, 0.118) * (0.7 + 0.6 * hashI(vec2i(floor(xz * 2.6)))), st * 0.8);
    let frag = step(0.93, hashI(vec2i(floor(xz * 1.4)) + vec2i(7, 3))) * step(0.3, fract(xz.x * 1.4 + xz.y * 0.9));
    dirt = mix(dirt, vec3f(0.03, 0.03, 0.033), frag * 0.9 * step(abs(rsd), ROAD_HW + 6.0));
    // charred and sooty toward the center, with glassy black streaks
    let char = deep * (0.6 + 0.4 * gnoise(xz * 2.3 + vec2f(4.0, 2.0)));
    dirt = mix(dirt, vec3f(0.02, 0.018, 0.016), char * 0.85);
    // rim: loose lighter ejecta with streaks and clods
    let ej = mix(vec3f(0.15, 0.124, 0.09), vec3f(0.1, 0.08, 0.058), step(0.6, clod)) * (0.8 + 0.4 * gnoise(xz * vec2f(9.0, 2.5)));
    // the ejecta is the local ground turned over: keep part of its colour, darker and damper
    var cm = mix(mix(ej * photo * 1.15, soil * photo * 0.8, 0.5), dirt * photo * 1.15, inner);
    // sand: smooth, a little darker where the damp sand from below shows, barely sooty at the bottom
    let wet = inner * smoothstep(0.1, 1.2, -h);
    let sandDug = mix(vec3f(0.45, 0.285, 0.145), vec3f(0.33, 0.195, 0.095), wet) * (0.94 + 0.12 * gnoise(xz * 0.9)) * mix(1.0, 0.8, char * 0.6);
    cm = mix(cm, sandDug * photo, sandC);
    albedo = mix(albedo, cm, blasted);
    // clod relief in the lighting
    if (detail > 0.0) {
      let bx = gnoise(xz * 6.0 + vec2f(0.12, 0.0)) - gnoise(xz * 6.0 - vec2f(0.12, 0.0));
      let bz = gnoise(xz * 6.0 + vec2f(0.0, 0.12)) - gnoise(xz * 6.0 - vec2f(0.0, 0.12));
      N = normalize(N + vec3f(bx, 0.0, bz) * 1.2 * blasted * detail * (1.0 - 0.95 * sandC));
    }
  }

  // Scorch marks left by detonations
  var scorch = 0.0;
  let sc = i32(G.params.w);
  let sn = gnoise(xz * 0.4);
  for (var i = 0; i < 16; i++) {
    if (i >= sc) { break; }
    let s = G.scorches[i];
    let d = length(xz - s.xy) + (sn - 0.5) * s.z * 0.7;
    scorch = max(scorch, s.w * (1.0 - smoothstep(s.z * 0.2, s.z, d)));
  }
  albedo *= 1.0 - mix(0.85, 0.4, sandC) * scorch;
  N = normalize(N + vec3f(relief.x, 0.0, relief.y) * N.y);

  // Arena border: hazard-striped band
  let ah = G.game.x;
  if (ah > 0.0) {
    let m = max(abs(xz.x), abs(xz.y));
    let band = 1.0 - smoothstep(0.35, 0.6, abs(m - ah - 0.6));
    let stripes = step(0.5, fract((xz.x + xz.y) * 0.3));
    albedo = mix(albedo, mix(vec3f(0.42, 0.33, 0.04), vec3f(0.03), stripes), band * 0.9);
  }

  // Car contact shadow (soft ellipse aligned with the car)
  var carShade = 1.0;
  let cs = G.carShadow;
  if (cs.w > 0.0) {
    let d = xz - cs.xy;
    let c0 = cos(cs.z);
    let s0 = sin(cs.z);
    let along = d.x * s0 + d.y * c0;
    let across = d.x * c0 - d.y * s0;
    let e = length(vec2f(across / 0.98, along / 1.92));
    carShade = 1.0 - cs.w * 0.75 * (1.0 - smoothstep(0.65, 1.3, e));
  }
  let cs2 = G.carShadow2;
  if (cs2.w > 0.0) {
    let d = xz - cs2.xy;
    let c0 = cos(cs2.z);
    let s0 = sin(cs2.z);
    let e = length(vec2f((d.x * c0 - d.y * s0) / 0.98, (d.x * s0 + d.y * c0) / 1.92));
    carShade = min(carShade, 1.0 - cs2.w * 0.75 * (1.0 - smoothstep(0.65, 1.3, e)));
  }
  // Animals: soft round contact shadows
  for (var pi = 0; pi < 8; pi++) {
    let ps = G.pets[pi];
    if (ps.w <= 0.0) { continue; }
    let e = length(xz - ps.xy) / ps.z;
    carShade = min(carShade, 1.0 - ps.w * 0.7 * (1.0 - smoothstep(0.45, 1.15, e)));
  }
  // Torn-off car parts: each part's box projected along the sun
  if (G.partsB.w > 0.0 && length(xz - G.partsB.xy) < G.partsB.z) {
    for (var i = 0; i < i32(G.partsB.w); i++) {
      let a = G.parts[2 * i];
      let m = G.parts[2 * i + 1];
      let d = xz - a.xy;
      let e = sqrt(max(d.x * d.x * m.x + 2.0 * d.x * d.y * m.y + d.y * d.y * m.z, 0.0));
      carShade = min(carShade, 1.0 - a.z * (1.0 - smoothstep(1.0 - a.w, 1.0 + a.w, e)));
    }
  }

  // Puddles: the ground darkens where it's wet, around and under the water
  let wl = waterLevelAt(xz);
  // shoreline breaks up at fine scale (dry islands, ragged edge)
  // shoreline: multi-scale noise breaks up the grid-interpolated edge into a natural ragged line
  var wdepth = -1.0;
  if (wl > -1e3) {
    wdepth = wl - heightAt(xz) - (mt.h - 0.5) * 0.03 - (gnoise(xz * 1.7 + vec2f(9.0, 4.0)) - 0.5) * 0.035 - (gnoise(xz * 4.5 + vec2f(3.0, 1.0)) - 0.5) * 0.022
           - (gnoise(xz * 13.0) - 0.5) * 0.01 - (gnoise(xz * 31.0 + vec2f(7.0, 2.0)) - 0.5) * 0.004 * detail;
  }
  let wAA = max(fwidth(wdepth), 0.0015);      // anti-aliased edge, crisp at any distance
  if (wdepth > -0.08) {
    rough = mix(rough, 0.22, smoothstep(-0.08, -0.01, wdepth));
    albedo *= 1.0 - 0.5 * smoothstep(-0.08, 0.0, wdepth);
    // glistening wet mud band right at the waterline
    albedo = mix(albedo, albedo * 0.7, smoothstep(-0.025, 0.0, wdepth) * (1.0 - smoothstep(0.0, wAA * 2.0, wdepth)));
  }

  // Lighting: sun (with smoke shadows), sky ambient, explosion light
  let land = terrainShade(xz);
  let inMap = objCover(p);
  let blob = carShade;
  carShade = mix(blob, 1.0, inMap);                    // real shadows near the car, soft blobs further away
  let sunVisible = land.x * objShadow(p, vec3f(0.0, 1.0, 0.0));
  let ao = cavity * land.y * mix(1.0, blob, 0.75 * inMap);        // under a car the sky is hidden too
  let sunLit = G.sky1.xyz * max(dot(N, sunDir()), 0.0) * cloudShadow(p) * in.bigV.x * printSun * microSun * sunVisible;
  // Sun sheen (GGX): asphalt, clay plates and wet mud catch the light when you look toward the sun
  let H = normalize(toCam + sunDir());
  let al2 = pow(rough, 4.0);
  let nh = saturate(dot(N, H));
  let dg = nh * nh * (al2 - 1.0) + 1.0;
  let spec = sunLit * al2 / (dg * dg) * 0.25 * (0.04 + 0.96 * pow(1.0 - saturate(dot(toCam, H)), 5.0)) / max(max(dot(N, toCam), dot(N, sunDir())), 0.15);
  var light = sunLit + ambientLight(N) * ao;
  light += explosionLight(p, N, 0.0);
  // turbo pad: just road paint, worn chevrons pointing at the ramp with an edge line
  let pad = padAt(xz);
  let padE = vec3f(0.0);
  if (pad.x > 0.0) {
    let edgeD = min(0.5 - abs(pad.y), 0.5 - abs(pad.z));
    let chev = fract(pad.y * 2.2 + abs(pad.z) * 1.3);   // tips point forward, toward the ramp
    let aa = 0.03 + dist * 0.0004;
    let stripe = smoothstep(0.0, aa, chev) * (1.0 - smoothstep(0.42, 0.42 + aa, chev));
    let border = 1.0 - smoothstep(0.02, 0.02 + aa, edgeD);
    let wear = smoothstep(0.25, 0.6, gnoise(xz * 3.1 + vec2f(4.0, 9.0)) * 0.7 + gnoise(xz * 11.0) * 0.3);
    let paint = saturate(max(stripe, border)) * wear * (1.0 - blasted);
    albedo = mix(albedo, vec3f(0.55, 0.42, 0.08), paint * 0.9);   // yellow traffic paint
  }
  if (nightK() > 0.0) { light += (headlight(p, N, G.carShadow) + headlight(p, N, G.carShadow2)) * nightK(); }
  var c = (albedo * light + min(spec, vec3f(4.0)) * (1.0 - scorch)) * carShade + padE;

  // Water surface: ripples from the wave sim + a little wind chop, sky reflection, sun glint, murky depth
  if (wdepth > 0.0) {
    let V = normalize(G.camPos - p);
    let e = WAVE_EXT / f32(WAVE_N) * 0.5;
    let gx = (waveSmooth(xz + vec2f(e, 0.0)) - waveSmooth(xz - vec2f(e, 0.0))) / (2.0 * e);
    let gz = (waveSmooth(xz + vec2f(0.0, e)) - waveSmooth(xz - vec2f(0.0, e))) / (2.0 * e);
    let t = G.time;
    // wind chop: three octaves drifting at different speeds, finest ones faded out with distance
    var chop = vec2f(0.0);
    let oct = array<vec3f, 3>(vec3f(2.6, 0.5, 0.25), vec3f(7.3, 0.9, 0.12), vec3f(19.0, 1.6, 0.06));
    for (var k = 0; k < 3; k++) {
      let fq = oct[k].x; let sp = oct[k].y;
      let amp = oct[k].z * select(1.0, detail, k > 0);
      let q = xz * fq + vec2f(t * sp, t * sp * 0.6) + vec2f(f32(k) * 17.0, f32(k) * 5.0);
      let h0 = gnoise(q);
      chop += vec2f(gnoise(q + vec2f(0.21, 0.0)) - h0, gnoise(q + vec2f(0.0, 0.21)) - h0) * amp;
    }
    let Nw = normalize(vec3f(-gx * 1.6 - chop.x, 1.0, -gz * 1.6 - chop.y));
    // dirty film (dust, pollen) floating on the surface: kills reflections in patches
    let film = smoothstep(0.35, 0.8, gnoise(xz * 1.3 + vec2f(t * 0.02, 0.0)) * 0.7 + gnoise(xz * 5.0) * 0.3);
    let fres = (0.02 + 0.98 * pow(1.0 - saturate(dot(Nw, V)), 5.0)) * 0.5 * (1.0 - 0.75 * film);
    let R = reflect(-V, Nw);
    let sunVis = cloudShadow(p) * in.bigV.x * sunVisible;
    var refl = mix(G.sky3.xyz * 0.8, G.sky4.xyz * 0.95, pow(saturate(R.y), 0.5));
    // reflected clouds: where the reflected ray meets the cloud layer
    if (R.y > 0.04) {
      let cp = p.xz + R.xz * ((clBot() - p.y) / R.y);
      let cov = cloudCoverage(cp);
      refl = mix(refl, mix(vec3f(0.55, 0.56, 0.6), vec3f(1.05, 1.03, 1.0), saturate(R.y * 2.0)) * (0.5 + 0.5 * sunVis), smoothstep(0.05, 0.5, cov) * 0.85);
    }
    // distant hills along the horizon darken the low part of the reflection
    refl = mix(refl, vec3f(0.12, 0.11, 0.09) * (G.sky2.xyz + G.sky1.xyz * 0.3), (1.0 - smoothstep(0.0, 0.07, R.y + (gnoise(vec2f(atan2(R.x, R.z) * 6.0, 0.0)) - 0.5) * 0.04)));
    refl += explosionLight(p + R * 2.0, R, 1.0) * 0.4;
    let glint = pow(saturate(dot(R, sunDir())), 900.0) * 12.0 * G.sky1.xyz * sunVis * (1.0 - film);
    // silty brown water: the bottom fades into muddy color with depth
    let murk = exp(-wdepth * vec3f(30.0, 34.0, 40.0));
    let mud = vec3f(0.055, 0.045, 0.03) * light;
    var under = mix(mud, c * 0.75, murk);
    under = mix(under, vec3f(0.07, 0.06, 0.045) * light, film * 0.5);
    let shoreA = smoothstep(0.0, max(0.006, wAA * 1.5), wdepth);
    c = mix(c, mix(under, refl, fres) + glint, shoreA);
  }

  // Bomb warnings: pulsing red ring + countdown disc filling up to the ring
  let wc = i32(G.game.y);
  var warnE = vec3f(0.0);
  for (var i = 0; i < 8; i++) {
    if (i >= wc) { break; }
    let w = G.warn[i];
    let r = length(xz - w.xy) / w.z;
    if (r > 1.1) { continue; }
    let px = 0.06 + dist * 0.0006 / w.z;                       // keep lines visible at distance
    let ring = 1.0 - smoothstep(0.0, px, abs(r - 1.0));
    let edge = 1.0 - smoothstep(0.0, px, abs(r - w.w));
    let fill = select(0.0, 1.0, r < w.w);
    let center = 1.0 - smoothstep(0.0, px * 1.5, min(abs(xz.x - w.x), abs(xz.y - w.y)) / w.z);
    let pulse = 0.65 + 0.35 * sin(G.time * (6.0 + 22.0 * w.w));
    warnE += vec3f(1.0, 0.07, 0.02) * (ring * 2.2 + edge * 1.3 + fill * (0.18 + 0.5 * w.w * w.w) + center * 0.6 * step(r, 1.0)) * pulse;
  }
  c += warnE;

  return vec4f(aerial(c, p, dist), 1.0);
}
`;


  // ---------------------------------------------------------------------------
  // 3D grass: a compute pass scatters blades on a camera-locked grid (frustum culled, thinned with
  // distance, only where grass grows) and appends them for an indirect draw; the vertex shader bends
  // them with wind, blasts and the car.
  const GRASS = /* wgsl */ `
const GRASS_N = 1536u;         // grid cells per side (~70 m radius; thinned with distance)
const GRASS_SP = 0.092;        // cell size (m): ~2x the blades per square metre
const GRASS_MAX = 240000u;
const FLOWER_MAX = 16384u;
const TORN = 2u;               // petals seen flying off each flower
struct Blade { a: vec4f, b: vec4f, c: vec4f, d: vec4f };   // a: root.xyz, height; b: facing angle, lushness, sun, width; c: burn, flatten, rnd, clump hash; d.xy: laid down by blasts (direction x amount), z: flower kind (0 none), w: seconds since its petals were torn off (-1: still there)
fn petalsOf(kind: f32) -> u32 { return array<u32, 4>(4u, 10u, 5u, 5u)[u32(clamp(kind - 0.5, 0.0, 3.0))]; }   // poppy, daisy, buttercup, violet
// A petal torn off a flower: thrown out and up, soon slowed by the air, then drifting down on the wind in a
// flutter. dir: which way, its length how hard (0..1). Returns the offset from the flower's root; y <= 0: landed
fn petalAt(r1: f32, id: u32, age: f32, hgt: f32, dir: vec2f, wind: vec2f) -> vec3f {
  let a1 = fract(r1 * 100.01 + f32(id) * 0.381); let a2 = fract(r1 * 327.43 + f32(id) * 0.713); let a3 = fract(r1 * 1810.07 + f32(id) * 0.547);
  let k = length(dir);
  let go = 1.0 - exp(-age * 1.7);
  let t = (a1 - 0.5) * 1.7;
  let od = dir / max(k, 1e-4);
  let out = vec2f(od.x * cos(t) - od.y * sin(t), od.x * sin(t) + od.y * cos(t)) * (2.0 + 5.5 * a2) * k * go;
  let sway = vec2f(sin(age * 3.1 + a1 * 40.0), cos(age * 2.7 + a2 * 40.0)) * 0.22 * go;
  let xz = out + sway + wind * 0.35 * age;
  return vec3f(xz.x, hgt * 0.8 + (1.6 + 3.2 * a3) * k * go - (0.75 + 0.5 * a3) * age, xz.y);
}
`;
  const grassBuild = COMMON + LIGHTING + HEIGHT + CLOUDS + TRACK + GRASS + SMOKE_SHADOW + PADS + /* wgsl */ `
@group(0) @binding(0) var<uniform> G: Globals;
@group(0) @binding(7) var noise3: texture_3d<f32>;
@group(0) @binding(8) var rsamp: sampler;
@group(0) @binding(9) var<storage, read> T: array<f32>;
@group(0) @binding(11) var<storage, read_write> blades: array<Blade>;
@group(0) @binding(12) var<storage, read_write> args: array<atomic<u32>, 12>;    // draw arguments, then [4]: petals flown through (keeps adding up), [8..11]: arguments of the flower heads
@group(0) @binding(14) var<storage, read_write> flowers: array<u32>;
// Blasts that laid the grass down for good: centre xz, how far the front has got, strength. info.x = count
// path: where the cars have driven, oldest first: xz, seconds ago, direction (radians) + 8 x how hard (0..9). info.y = count
// car, prev: the car now (w: 1 = count the petals it flies through) and at the previous frame (w: seconds in between)
struct Laid { info: vec4f, b: array<vec4f, 48>, car: vec4f, prev: vec4f, path: array<vec4f, 192> };
@group(0) @binding(13) var<uniform> laid: Laid;
fn laidAt(xz: vec2f, rnd: f32) -> vec3f {
  var o = vec2f(0.0);
  var past = -1.0;
  for (var i = 0; i < i32(laid.info.x); i++) {
    let b = laid.b[i];
    let d = xz - b.xy;
    let r = length(d);
    // flat all round the blast, then more and more blades still standing further out
    let k = (1.0 - smoothstep(24.0, 46.0, r / b.w + (rnd - 0.5) * 14.0)) * (1.0 - smoothstep(62.0, 80.0, r + (rnd - 0.5) * 12.0)) * smoothstep(-3.0, 1.0, b.z - r);
    if (k <= 0.0) { continue; }
    if (k > 0.25 && past < 0.0) { past = b.z - r; }           // (the first blast takes the petals)
    o = mix(o, d / max(r, 0.1) * max(k, length(o)), k);     // the latest blast decides the direction
  }
  return vec3f(o, past);
}
// Tufts: every blade belongs to the nearest of a set of jittered points (Voronoi), and shares part of its
// direction, height and tint with the rest of its tuft. Returns the tuft's centre and hash
const TUFT = 0.5;
fn tuftOf(xz: vec2f) -> vec3f {
  let g = floor(xz / TUFT);
  var best = vec3f(xz, 0.0);
  var bd = 1e9;
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      let c = vec2i(g) + vec2i(i, j);
      let h = hashI(c + vec2i(311, 77));
      let q = (vec2f(c) + vec2f(h, hashI(c + vec2i(29, 503)))) * TUFT;
      let d = dot(q - xz, q - xz);
      if (d < bd) { bd = d; best = vec3f(q, fract(h * 7.31)); }
    }
  }
  return best;
}
@compute @workgroup_size(16, 16)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= GRASS_N || id.y >= GRASS_N) { return; }
  let cell = floor(G.camPos.xz / GRASS_SP) + vec2f(id.xy) - f32(GRASS_N / 2u);
  let ci = vec2i(cell);
  let r1 = hashI(ci + vec2i(7, 3));
  let r2 = hashI(ci + vec2i(19, 41));
  let r3 = hashI(ci + vec2i(91, 13));
  let xz0 = (cell + vec2f(r1, r2)) * GRASS_SP;
  let dc = length(xz0 - G.camPos.xz);
  // level of detail: full density close by, then fewer (and wider) blades out to the edge
  let keep = mix(1.0, 0.4, smoothstep(12.0, 36.0, dc)) * mix(1.0, 0.35, smoothstep(36.0, 68.0, dc));
  let R = GRASS_SP * f32(GRASS_N) * 0.5;
  if (r3 > keep || dc > R) { return; }
  let tuft = tuftOf(xz0);
  let xz = mix(xz0, tuft.xy, 0.3 * (1.0 - smoothstep(20.0, 40.0, dc)));   // drawn together at the foot
  let y = heightAt(xz);
  let clip = G.viewProj * vec4f(xz.x, y + 0.6, xz.y, 1.0);
  if (clip.w < 0.05) { return; }
  let ndc = clip.xy / clip.w;
  if (abs(ndc.x) > 1.15 || abs(ndc.y) > 1.2) { return; }
  let N = terrainNormal(xz, 0.35);
  let bio = biome(xz);
  var gc = grassCoverB(xz, 1.0 - N.y, 4, sandAt(xz), bio);
  gc.y = min(1.0, gc.y + 0.5 * bio.a.w * smoothstep(0.02, 0.2, gc.x));
  // Puddles: open water in the middle, reeds standing in the shallows and a lush ring on the bank.
  // Judged on the puddle as it was before any car: water pushed aside by the tires must not make reeds sprout
  let y0 = baseHeight(xz);
  let wd = waterBakedAt(xz) - y0;
  if (wd > 0.12) { return; }
  var bank = 0.0;
  if (wd > -0.5 || waterBakedAt(xz + vec2f(1.8, 0.0)) > y0 - 0.05 || waterBakedAt(xz - vec2f(1.8, 0.0)) > y0 - 0.05
      || waterBakedAt(xz + vec2f(0.0, 1.8)) > y0 - 0.05 || waterBakedAt(xz - vec2f(0.0, 1.8)) > y0 - 0.05) { bank = 1.0; }
  bank *= smoothstep(ROAD_HW + 1.0, ROAD_HW + 3.0, abs(roadSD(xz)));   // not on the asphalt
  gc = max(gc, vec2f(0.85 * bank, 0.8 * bank));
  let reed = smoothstep(-0.03, 0.03, wd);                             // blade rooted under water
  let r4 = hashI(ci + vec2i(33, 71));
  if (r4 > smoothstep(0.02, 0.16, gc.x) * (1.0 - 0.45 * reed)) { return; }   // full density inside a patch, thinning only at its edge
  if (padAt(xz).x > 0.0) { return; }
  let cd = craterDelta(xz);
  if (rampAt(xz).mask > 0.0 || cd < -0.07 || cd > 0.08 + 0.25 * r4) { return; }   // buried under thrown-out earth too
  var burn = 0.0;
  let sc = i32(G.params.w);
  for (var i = 0; i < 16; i++) {
    if (i >= sc) { break; }
    let s = G.scorches[i];
    burn = max(burn, s.w * (1.0 - smoothstep(s.z * 0.25, s.z * 1.1, length(xz - s.xy))));
  }
  if (burn > 0.8) { return; }
  var flat = 0.0;
  if (trkInside(xz)) {
    // trampled swath: wider than the tread itself, so a car's track flattens a full lane of grass
    var m = -trkAt(xz);
    m = max(m, -trkAt(xz + vec2f(0.45, 0.0)) * 0.85);
    m = max(m, -trkAt(xz - vec2f(0.45, 0.0)) * 0.85);
    m = max(m, -trkAt(xz + vec2f(0.0, 0.45)) * 0.85);
    m = max(m, -trkAt(xz - vec2f(0.0, 0.45)) * 0.85);
    flat = saturate(m * 110.0);
  }
  let r5 = hashI(ci + vec2i(55, 5));
  let p = vec3f(xz.x, y, xz.y);
  let clump = gnoise(xz * 1.3 + vec2f(5.0, 9.0));
  // Patches of short, grazed grass and of tall meadow grass (up to ~1.3 m), with a few tall stalks everywhere
  let tallN = smoothstep(0.35, 0.7, gnoise(xz * 0.035 + vec2f(17.0, 61.0)) * 0.75 + gnoise(xz * 0.11 + vec2f(3.0, 9.0)) * 0.25);
  let stalk = select(1.0, 1.35, r5 > 0.94);
  var hgt = (0.18 + 0.34 * r5 * r5) * mix(0.6, 1.2, gc.y) * (0.5 + 0.5 * smoothstep(0.0, 0.5, gc.x)) * (0.7 + 0.6 * clump)
          * mix(0.75, 1.45, tallN) * stalk * mix(0.65, 1.3, tuft.z);
  let width = 0.042 / sqrt(keep) * (0.8 + 0.4 * r1);
  hgt *= (1.0 + 1.2 * bio.b.x) * (1.0 - 0.35 * bio.b.z);          // tall in the savanna, short among the stones
  hgt = mix(hgt, max(hgt, 0.45 + 0.5 * r5) + max(wd, 0.0), reed);   // reeds poke well above the water
  hgt *= 1.0 - smoothstep(R - 14.0, R - 1.0, dc);   // grow in smoothly at the edge instead of popping
  // A few flowers, in loose patches of one kind: red poppies, white daisies, yellow or violet ones
  var flower = 0.0;
  if (hgt > 0.16 && gc.y > 0.12 && burn < 0.1
      && hashI(ci + vec2i(613, 29)) < 0.085 * smoothstep(0.48, 0.7, gnoise(xz * 0.055 + vec2f(37.0, 5.0)))
         * mix(0.08, 1.0, smoothstep(0.4, 0.68, gnoise(xz * 0.016 + vec2f(3.0, 81.0))))) {     // here a scattered few, there a dense patch
    let wob = vec2f(gnoise(xz * 0.2), gnoise(xz * 0.2 + vec2f(7.0, 7.0)));
    flower = 1.0 + floor(hashI(vec2i(floor(xz / 13.0 + wob)) + vec2i(71, 907)) * 3.999);
  }
  var laidB = laidAt(xz, r5);
  if (flower > 0.0) {
    var dir = laidB.xy / max(length(laidB.xy), 1e-4);
    if (laidB.z >= 0.0) { laidB.z /= 95.0; }                  // (SHOCK_SPEED)
    else {
      // a car driving through takes the petals too
      for (var i = 0; i < i32(laid.info.y); i++) {
        let q = laid.path[i];
        let d = xz - q.xy;
        if (dot(d, d) > 1.3) { continue; }
        let k = floor((q.w + 4.0) / 8.0);
        let a = q.w - k * 8.0;
        dir = normalize(vec2f(cos(a), sin(a)) + d * 0.7) * k / 9.0;
        laidB.z = q.z;
        laidB.x = dir.x * 0.009; laidB.y = dir.y * 0.009;    // too small to lay the blade down
        break;
      }
      if (laidB.z < 0.0 && flat > 0.35) { laidB.z = 100.0; }   // driven over long ago
    }
    if (laidB.z >= 0.0 && laidB.z < 9.0 && laid.car.w > 0.0) {
      for (var id = 0u; id < TORN; id++) {
        let now = petalAt(r1, id, laidB.z, hgt, dir, G.wind.xz);
        let old = petalAt(r1, id, max(laidB.z - laid.prev.w, 0.0), hgt, dir, G.wind.xz);
        if (now.y > 0.0 && length(p + now - laid.car.xyz) < 1.7 && length(p + old - laid.prev.xyz) >= 1.7) { atomicAdd(&args[4], 1u); }
      }
    }
  }
  let idx = atomicAdd(&args[1], 1u);
  if (idx >= GRASS_MAX) { return; }
  blades[idx] = Blade(vec4f(p, hgt), vec4f(fract(tuft.z * 3.7 + (r2 - 0.5) * 0.75 + 1.0) * 6.2831853, gc.y - bio.b.x * (1.0 - bank),   // (below 0: golden savanna)
     cloudShadow(p) * skyCloudShadow(p), width), vec4f(burn, flat, r1, tuft.z), vec4f(laidB.xy, flower, laidB.z));
  if (flower > 0.0 && dc < 64.0) {
    let f = atomicAdd(&args[9], 1u);
    if (f < FLOWER_MAX) { flowers[f] = idx; }
  }
}
`;
  const grassDraw = COMMON + LIGHTING + SUN + GRASS + /* wgsl */ `
@group(0) @binding(0) var<uniform> G: Globals;
@group(0) @binding(11) var<storage, read> blades: array<Blade>;
struct VO {
  @builtin(position) pos: vec4f,
  @location(0) world: vec3f,
  @location(1) uv: vec3f,                       // -1..1 across, 0..1 along, seed head
  @location(2) n: vec3f,
  @location(3) across: vec3f,
  @location(4) base: vec3f,
  @location(5) fire: vec3f,
  @location(6) @interpolate(flat) k: vec4f,     // sun, height, random, dryness
  @location(7) sky: f32,                        // how much open sky it sees
};
fn whash(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453); }
fn wnoise(p: vec2f) -> f32 {   // smooth value noise for the wind gust field
  let i = floor(p); let f = fract(p); let u = f * f * (3.0 - 2.0 * f);
  let a = whash(i); let b = whash(i + vec2f(1.0, 0.0));
  let c = whash(i + vec2f(0.0, 1.0)); let d = whash(i + vec2f(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
var<private> gTang: vec3f;          // direction of the blade where the vertex is
fn bladeVert(vi: u32, ii: u32) -> VO {
  let bl = blades[ii];
  let root = bl.a.xyz;
  let hgt = bl.a.w;
  // Three blades per root, joined into one strip by zero-area triangles. Far away only the first is
  // drawn, wide enough to stand for all three
  let flower = bl.d.z > 0.5;                           // one stem, the head is drawn by vsHead
  let bi = vi / 9u;
  let v = u32(clamp(i32(vi % 9u) - 1, 0, 6));
  let far = smoothstep(11.0, 22.0, length(root - G.camPos));
  if (bi > 0u && (far >= 1.0 || flower)) {
    var o: VO;
    o.pos = vec4f(0.0, 0.0, -1.0, 1.0);
    return o;
  }
  let rnd = fract(bl.c.z * 13.7 + f32(bi) * 0.377);
  let rnd2 = fract(bl.c.z * 57.1 + f32(bi) * 0.619);
  // what grows here: mostly leaves, some thin stalks carrying a seed head, some dead straw
  let dry = saturate(1.05 - bl.b.y + (bl.c.w - 0.5) * 0.7);
  let stalk = flower || (rnd2 > 0.93 - 0.05 * dry && hgt > 0.2);
  let t0 = select(f32(v / 2u) / 3.0, 1.0, v >= 6u);
  let t = select(t0, array<f32, 4>(0.0, 0.76, 0.87, 1.0)[min(v / 2u, 3u)], stalk);
  let side = select(f32(v % 2u) * 2.0 - 1.0, 0.0, v >= 6u);
  let ang = bl.b.x + (rnd - 0.5) * 2.2 + f32(bi) * 2.1;
  let facing = vec2f(cos(ang), sin(ang));
  let across = vec3f(-facing.y, 0.0, facing.x);

  // Bend: natural lean, wind gusts, blast waves, the car, tire prints
  // (blades arch the way they face, the outer ones of a tuft more than the others)
  var lean = facing * select(0.2 + 0.75 * rnd * rnd, 0.12, stalk);
  // Wind: gust patches roll across the field downwind (you can watch them travel), a slower overall
  // swell, and a small per-blade flutter
  let wdir = normalize(G.wind.xz + vec2f(0.6, 0.35));
  let wperp = vec2f(-wdir.y, wdir.x);
  let wp = root.xz - wdir * G.time * 5.5;
  let patchN = wnoise(vec2f(dot(wp, wdir) * 0.05, dot(wp, wperp) * 0.028));
  let gust = smoothstep(0.42, 0.78, patchN);
  let swell = 0.5 + 0.5 * sin(G.time * 0.31 + dot(root.xz, wdir) * 0.006);
  let wave = sin(dot(root.xz, wdir) * 0.42 - G.time * 3.4 + bl.c.z * 1.5);
  let flutter = sin(G.time * (6.0 + 3.0 * bl.c.z) + bl.c.z * 40.0);
  lean += wdir * (0.08 + 0.1 * swell + 0.55 * gust * (0.75 + 0.25 * wave)) + wperp * flutter * (0.04 + 0.06 * gust);
  let lc = i32(G.lightCount);
  for (var i = 0; i < 8; i++) {
    if (i >= lc) { break; }
    let L = G.lights[i];
    let d = root.xz - L.xz;
    let r2 = dot(d, d) + 4.0;
    lean += d * inverseSqrt(r2) * min(1.4, L.w / (r2 * 6.0));
  }
  // Blast wave: slammed flat outward when the ring arrives, held down a moment by the wind behind it, then
  // the blades whip back and sway until they settle
  var press = 0.0;
  for (var i = 0; i < 4; i++) {
    let g = G.gust[i];
    if (g <= 0.0) { continue; }
    let d = root.xz - G.shocks[i].xz;
    let r = length(d);
    let since = (G.shocks[i].w - r) / 95.0;      // seconds since the front went by (SHOCK_SPEED)
    if (since < -0.02) { continue; }
    let k = min(g * 2.6 * 28.0 / (28.0 + r), 2.4) * (1.0 - smoothstep(60.0, 80.0, r));
    let t1 = max(since - 0.22 - 0.1 * bl.c.z, 0.0);   // every blade lets go at a slightly different time
    let hit = smoothstep(-0.02, 0.03, since) * exp(-t1 * 1.9) * cos(t1 * (7.0 + 2.0 * bl.c.z));
    lean += d / max(r, 0.1) * hit * k;
    press = max(press, saturate(hit * k * 0.6));
  }
  let dcar = root.xz - G.carShadow.xy;
  let cd = length(dcar);
  if (cd < 2.2 && G.carShadow.w > 0.0) { lean += dcar / max(cd, 0.01) * 1.6 * (1.0 - cd / 2.2); }
  // Air wash: a fast car skimming over (or tearing through) the grass blows it apart sideways and drags a
  // wake behind it that keeps fluttering for a few metres
  let cvel = vec2f(G.sky3.w, G.sky4.w);
  let csp = length(cvel);
  let chgt = G.sky2.w;
  if (csp > 9.0 && chgt < 7.0) {
    let vd = cvel / csp;
    let along = dot(dcar, vd);                          // + ahead of the car, - behind it
    let perp = dcar - vd * along;
    let pd = length(perp);
    let reach = 2.6 + chgt * 0.45 + csp * 0.04;          // a higher, faster car spreads it wider
    let inWake = smoothstep(2.5, 0.0, along) * smoothstep(-6.0 - csp * 0.35, -1.0, along);
    let s = saturate((csp - 9.0) / 18.0) * (1.0 - smoothstep(1.0, 7.0, chgt)) * inWake * (1.0 - smoothstep(reach * 0.6, reach, pd));
    if (s > 0.0) {
      let side = select(vec2f(vd.y, -vd.x), perp / pd, pd > 0.05);
      let flut = sin(G.time * 31.0 + bl.c.z * 40.0 + along * 1.7) * 0.35;
      lean += (side * (1.4 + flut) + vd * 0.7) * s;
    }
  }
  let fl = bl.c.y;                                     // trampled by the car: lies down
  lean += facing * fl * 2.2;
  // Laid down by a blast: it stays there, pointing away from it, each blade a little its own way; the wind
  // and whatever passes by barely move it any more
  let lay = saturate(length(bl.d.xy));
  if (lay > 0.01) {
    let a = (rnd - 0.5) * 0.9;
    let away = bl.d.xy / length(bl.d.xy);
    let dir = vec2f(away.x * cos(a) - away.y * sin(a), away.x * sin(a) + away.y * cos(a));
    lean = mix(lean, dir * (1.7 + 1.3 * rnd2) + lean * 0.12, lay);
  }
  let ll = length(lean);
  let lmax = 1.5 + max(max(fl * 1.2, press * 0.8), lay * 1.5);
  if (ll > lmax) { lean *= lmax / ll; }
  // The blade is a quadratic Bezier curve: straight up from the root, then over towards the lean. Scaled so
  // that it keeps its length however far it bends (after Jahrmann & Wimmer 2017)
  let H = hgt * select(select(0.72 + 0.5 * rnd2, 1.35, stalk), 1.1 + 0.35 * rnd2, flower);
  let ll2 = length(lean);
  let dirL = select(facing, lean / max(ll2, 1e-4), ll2 > 1e-3);
  // (a stalk is stiff: it sways less, and its few vertices would show a sharp bend)
  let th = min(atan(ll2) * select(1.0, mix(0.45, 1.0, lay), stalk) + 0.2 * lay + 0.45 * fl + 0.35 * press, 1.52);
  var p2 = vec3f(dirL.x * sin(th), cos(th), dirL.y * sin(th));
  var p1 = vec3f(0.0, 0.62 * cos(th * 0.75) + 0.02, 0.0) + vec3f(dirL.x, 0.0, dirL.y) * 0.5 * smoothstep(0.9, 1.5, th);
  let lenB = (2.0 * length(p2) + length(p1) + length(p2 - p1)) / 3.0;
  p1 *= H / lenB;
  p2 *= H / lenB;
  let spread = vec2f(cos(rnd * 40.0), sin(rnd * 40.0)) * (0.02 + 0.05 * rnd2) * (1.0 - far);
  let foot = root + vec3f(spread.x, -0.015, spread.y);
  let mid = foot + p1 * 2.0 * t * (1.0 - t) + p2 * t * t;
  let tang = normalize(p1 * (1.0 - t) * 2.0 + (p2 - p1) * 2.0 * t + vec3f(0.0, 1e-4, 0.0));

  // Width: a leaf is widest below its middle; a stalk is a thread with a small spindle at the top
  var w = bl.b.w * mix(0.34, 1.0, far) * (0.7 + 0.6 * rnd) * (1.0 - t * t * 0.8) * mix(0.75, 1.0, smoothstep(0.0, 0.3, t));
  var seed = 0.0;
  if (stalk) {
    seed = select(smoothstep(0.7, 0.8, t), 0.0, flower);
    w = select(0.0045, 0.017, (v == 4u || v == 5u) && !flower) * mix(1.0, 2.2, far);
  }
  let toCam = G.camPos - mid;
  let dist = length(toCam);
  let V = toCam / dist;
  w = max(w, dist * 0.0011);                        // never thinner than about a pixel: no sparkling
  // a blade seen edge-on is turned a little towards the eye, so the field doesn't thin out
  let vr = normalize(cross(tang, V) + vec3f(1e-5, 0.0, 0.0));
  let sg = select(-1.0, 1.0, dot(vr, across) >= 0.0);
  let edge = 1.0 - abs(dot(normalize(cross(tang, across)), V));
  let ac = normalize(mix(across, vr * sg, 0.6 * smoothstep(0.45, 1.0, edge)));
  let pos = mid + ac * side * w * 0.5;

  // Tint: lush green to straw by place, shifted per tuft and per blade; tips dry out first
  var base = mix(vec3f(0.085, 0.145, 0.04), vec3f(0.135, 0.165, 0.058), bl.c.w);
  let straw = mix(vec3f(0.275, 0.235, 0.145), vec3f(0.2, 0.165, 0.098), rnd2);
  base = mix(base, straw, saturate(dry * 1.15 - 0.3 + 0.35 * (rnd - 0.5) + t * t * 0.45 * (0.3 + dry)));
  base = mix(base, straw * 0.85, select(0.0, 1.0, fract(rnd * 9.7) > 0.9));      // dead ones
  base = mix(base, vec3f(0.2, 0.145, 0.08), seed);
  base = mix(base, vec3f(0.4, 0.27, 0.095) * (0.7 + 0.6 * rnd2), 0.8 * saturate(-bl.b.y));                        // savanna gold
  base *= 0.75 + 0.5 * fract(rnd * 5.3);
  base = mix(base * vec3f(0.85, 0.72, 0.6), base, smoothstep(0.0, 0.35, t));      // browner at the foot
  base = mix(base, vec3f(0.025, 0.02, 0.015), bl.c.x);
  base = mix(base, base * vec3f(1.2, 1.1, 0.75), fl * 0.6);   // crushed blades: paler, bruised
  base *= 1.0 + (0.25 * gust * (1.0 - lay) + max(0.6 * press, 0.3 * lay)) * t * (1.0 - fl);                   // wind sheen: bowed blades show their pale side

  let nf = normalize(cross(ac, tang));
  gTang = tang;
  var o: VO;
  o.pos = G.viewProj * vec4f(pos, 1.0);
  o.world = pos;
  o.uv = vec3f(side, t, seed);
  o.n = nf;
  o.across = ac;
  o.base = base;
  o.fire = explosionLight(pos, normalize(vec3f(nf.x, abs(nf.y) + 0.4, nf.z)), 0.6);
  let land = terrainShade(root.xz);
  o.k = vec4f(bl.b.z * land.x * objShadowFast(pos), H, rnd, dry);
  o.sky = land.y;
  return o;
}
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VO { return bladeVert(vi, ii); }
@fragment fn fs(in: VO, @builtin(front_facing) ff: bool) -> @location(0) vec4f {
  let toCam = G.camPos - in.world;
  let dist = length(toCam);
  let V = toCam / dist;
  let L = sunDir();
  let u = in.uv.x;
  let t = in.uv.y;
  let near = 1.0 - smoothstep(8.0, 22.0, dist);
  // a slightly folded blade: the normal turns from one edge to the other
  var n = normalize(in.n);
  if (dot(n, V) < 0.0) { n = -n; }
  n = normalize(n + normalize(in.across) * u * 0.55);
  // from far the field is lit as a surface, not as thousands of separate blades
  n = normalize(mix(n, vec3f(0.0, 1.0, 0.0), 0.25 + 0.4 * smoothstep(15.0, 50.0, dist)));

  // midrib and fine veins running along the blade
  var base = in.base;
  let rib = 1.0 - smoothstep(0.05, 0.2, abs(u));
  let vein = 0.5 + 0.5 * cos(u * 19.0);
  base *= 1.0 + near * (1.0 - in.uv.z) * (0.28 * rib - 0.14 * vein);
  base *= 1.0 - 0.35 * in.uv.z * near * step(0.5, fract(t * 90.0 + abs(u) * 1.5));   // grains of the seed head

  // light: the lower the sun and the deeper in the grass, the more blades stand in its way
  let depth = (1.0 - t) * in.k.y;
  let shade = exp(-depth * 1.5 / max(L.y, 0.22));
  let ao = mix(0.28, 1.0, smoothstep(0.0, 0.8, t));
  let sun = G.sky1.xyz * in.k.x * shade;
  let nl = dot(n, L);
  // light coming through the blade from behind: yellower and more saturated than what it reflects
  let through = saturate(-nl * 0.8 + 0.2) * (0.35 + 1.1 * pow(saturate(dot(-V, L)), 3.0));
  let trans = base * vec3f(1.2, 1.25, 0.6) * through * (1.0 - 0.6 * in.uv.z);
  let hv = normalize(L + V);
  let fres = 0.04 + 0.96 * pow(1.0 - saturate(dot(hv, V)), 5.0);
  let spec = pow(saturate(dot(n, hv)), 28.0) * (0.25 + fres) * 0.5 * (1.0 - 0.7 * in.k.w) * smoothstep(0.1, 0.6, t);
  var c = sun * (base * (saturate(nl) * 0.85 + 0.2) + trans + vec3f(spec * 0.35))
        + base * ambientLight(n) * ao * in.sky * 1.1 + base * in.fire * (0.4 + 0.6 * ao);
  return vec4f(aerial(c, in.world, dist), 1.0);
}

// ---- Flower heads: petals modelled one by one (a curved strip each), then a small dome in the middle. Once
// torn off, each petal flies on its own (petalAt)
@group(0) @binding(14) var<storage, read> flowers: array<u32>;
const ROWS = 7u;                 // per petal: 7 rows of 2, plus 2 vertices to join the strips
const SLOTS = 10u;
@vertex fn vsHead(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VO {
  let bi = flowers[ii];
  let bl = blades[bi];
  let id = vi / (ROWS * 2u + 2u);
  let torn = bl.d.w >= 0.0;
  let rough = length(bl.a.xyz - G.camPos);
  // nothing to draw: unused petals, half of a daisy's when far, petals that have long landed
  if (id < SLOTS && (id >= select(petalsOf(bl.d.z), TORN, torn) || (rough > 20.0 && id >= 5u) || bl.d.w > 9.0)) {
    var none: VO;
    none.pos = vec4f(0.0, 0.0, -1.0, 1.0);
    return none;
  }
  var o = bladeVert(7u, bi);                            // the top of the stem
  let tip = o.world;
  let kind = u32(clamp(bl.d.z - 0.5, 0.0, 3.0));
  let n = min(petalsOf(bl.d.z), select(10u, 5u, rough > 20.0));
  let r1 = bl.c.z;
  let dist = length(tip - G.camPos);
  let grow = (0.85 + 0.35 * fract(r1 * 57.1)) * (1.0 - smoothstep(50.0, 62.0, dist));
  let len0 = array<f32, 4>(0.05, 0.036, 0.03, 0.032)[kind];
  let S = grow * max(1.0, dist * 0.0021 / len0);           // never smaller than a pixel or so
  let len = len0 * S;
  let face = vec3f(cos(bl.b.x), 0.0, sin(bl.b.x));
  let N = normalize(gTang * 0.7 + face * 0.5 + vec3f(0.0, 0.4, 0.0));
  let X = normalize(cross(N, vec3f(0.31, 0.2, 0.93)));
  let Y = cross(N, X);
  var pos = vec3f(0.0);
  var nf = N;
  var uv = vec3f(0.0);
  if (id < SLOTS) {
    let j = u32(clamp(i32(vi % (ROWS * 2u + 2u)) - 1, 0, i32(ROWS * 2u) - 1));
    let u = f32(j % 2u) * 2.0 - 1.0;
    let t = 1.0 - pow(1.0 - f32(j / 2u) / f32(ROWS - 1u), 1.6);         // rows closer together at the round tip
    // outline: narrow where it is attached, widest past the middle
    let wide = array<f32, 4>(0.68, select(0.17, 0.36, rough > 20.0), 0.46, 0.4)[kind];
    let s = pow(t, array<f32, 4>(1.25, 1.1, 1.5, 1.3)[kind]) * 2.0 - 1.0;
    let hw = len * wide * max(sqrt(max(1.0 - s * s, 0.0)), 0.13 * (1.0 - t));
    let h1 = fract(r1 * 91.7 + f32(id) * 0.417);
    let ruffle = sin(t * 7.0 + u * 2.0 + h1 * 40.0) * t * array<f32, 4>(0.07, 0.015, 0.02, 0.06)[kind];
    let hollow = array<f32, 4>(0.45, 0.25, 0.4, 0.3)[kind];
    if (!torn) {
      let a = (f32(id) + 0.16 * (h1 - 0.5)) / f32(n) * 6.2831853;
      let d = X * cos(a) + Y * sin(a);
      let w = cross(N, d);
      let cup = array<f32, 4>(0.62, 0.06, 0.45, 0.22)[kind] + 0.16 * (h1 - 0.5);
      let lay = f32(id % 2u) * 0.05 * len;                               // one petal over the next
      pos = tip + d * len * (0.1 + t * (1.0 - 0.3 * cup * t)) + w * u * hw
          + N * (len * (cup * pow(t, 1.5) + ruffle) + u * u * hw * hollow + lay);
      nf = normalize(N - d * cup * 1.5 * sqrt(t) - w * u * hollow * 1.3);
    } else {
      let dl = length(bl.d.xy);                            // (tiny: a car did it, see grassBuild)
      let age = bl.d.w;
      let off = petalAt(r1, id, age, bl.a.w, select(bl.d.xy / max(dl, 1e-5), bl.d.xy / 0.009, dl < 0.0095), G.wind.xz);
      let c = bl.a.xyz + vec3f(off.x, max(off.y, 0.0), off.z);
      let sz = smoothstep(0.0, 0.2, off.y);                // back down: it is lost in the grass
      let h2 = fract(h1 * 17.3); let h3 = fract(h1 * 53.9);
      // tumbling as it drifts: a rocking glide with a slow spin
      let s1 = age * (3.0 + 3.5 * h1) + h2 * 6.28; let s2 = age * (1.6 + 2.6 * h2) + h3 * 6.28;
      let w = normalize(vec3f(cos(s2), sin(s1) * 0.75, sin(s2)));
      let d = normalize(cross(w, vec3f(sin(s1) * 0.6, cos(s1), 0.3 * cos(s2))));
      let m = cross(w, d);
      let L = len * 1.2 * sz;
      let curl = 0.35 + 0.5 * h3;
      let x = t - 0.5;
      pos = c + d * L * x + w * u * hw * 1.2 * sz + m * (L * (curl * x * x * 1.6 + ruffle) + u * u * hw * sz * hollow);
      nf = normalize(m - d * curl * 3.2 * x - w * u * hollow * 1.3);
    }
    uv = vec3f(u, t, 2.0 + h1 * 0.9);
  } else {
    // the heart: a dome, its rim and its top one after the other
    let k = clamp(i32(vi - SLOTS * (ROWS * 2u + 2u)) - 1, 0, 16);
    let rad = len * array<f32, 4>(0.2, 0.27, 0.2, 0.1)[kind];
    let a = f32(k / 2) * 0.7853982;
    let rim = f32(1 - k % 2);
    let d = (X * cos(a) + Y * sin(a)) * rim;
    pos = tip + d * rad + N * rad * mix(0.75, 0.05, rim);
    nf = normalize(N + d * 1.2);
    uv = vec3f(cos(a) * rim, sin(a) * rim, 4.0);
  }
  o.pos = G.viewProj * vec4f(pos, 1.0);
  o.world = pos;
  o.uv = uv;
  o.n = nf;
  o.across = vec3f(f32(kind), r1, 0.0);
  return o;
}
@fragment fn fsHead(in: VO) -> @location(0) vec4f {
  let toCam = G.camPos - in.world;
  let dist = length(toCam);
  let V = toCam / dist;
  let L = sunDir();
  let kind = u32(in.across.x + 0.5);
  let u = in.uv.x; let t = in.uv.y;
  let px = fwidth(t) + fwidth(u) * 0.5;                 // detail finer than a pixel is left out
  var n = normalize(in.n);
  var c = vec3f(0.0);
  var thin = 1.0;
  var gloss = 0.06;
  if (in.uv.z > 3.5) {
    // florets and stamens packed in the middle
    let r = length(in.uv.xy);
    let g = wnoise(in.uv.xy * 7.0 + in.across.y * 50.0);
    let dots = mix(0.75, 0.45 + 0.9 * g, 1.0 - smoothstep(0.1, 0.5, px));
    c = array<vec3f, 4>(mix(vec3f(0.1, 0.13, 0.05), vec3f(0.012, 0.01, 0.014), smoothstep(0.35, 0.6, r)), vec3f(0.62, 0.36, 0.03),
                        vec3f(0.5, 0.34, 0.03), vec3f(0.6, 0.42, 0.06))[kind] * dots;
    thin = 0.0;
  } else {
    let seed = fract(in.uv.z) * 60.0;
    // veins fan out from the base (u already narrows with the petal) and fork on their way to the edge
    let wob = (wnoise(vec2f(u * 3.0 + seed, t * 5.0)) - 0.5) * 0.9;
    let freq = array<f32, 4>(9.0, 4.0, 7.0, 6.0)[kind];
    let v1 = pow(abs(cos(u * freq + wob)), 14.0);
    let v2 = pow(abs(cos(u * freq * 2.0 + wob * 2.0 + 0.8)), 10.0) * smoothstep(0.3, 0.7, t) * 0.6;
    let detail = 1.0 - smoothstep(0.04, 0.16, px);
    let vein = max(v1, v2) * detail * (1.0 - 0.6 * smoothstep(0.75, 1.0, t));
    let fibre = (wnoise(vec2f(u * 26.0 + seed, t * 3.5 + seed)) - 0.5) * detail;     // silky streaks along it
    let blot = wnoise(vec2f(u * 2.2 + seed, t * 3.0 - seed)) - 0.5;
    if (kind == 0u) {                                      // poppy: crumpled red silk, black at the heart
      c = mix(vec3f(0.5, 0.028, 0.012), vec3f(0.72, 0.085, 0.03), smoothstep(0.2, 1.0, t) + blot * 0.5);
      c = mix(c, vec3f(0.02, 0.008, 0.014), 1.0 - smoothstep(0.16, 0.34, t + abs(u) * 0.08 + blot * 0.12));
      c *= 1.0 - 0.3 * vein + 0.35 * fibre;
    } else if (kind == 1u) {                               // daisy: white, two grooves, greenish at the base
      c = mix(vec3f(0.5, 0.53, 0.3), vec3f(0.78, 0.77, 0.73), smoothstep(0.0, 0.35, t));
      c *= 1.0 - 0.22 * vein + 0.12 * fibre;
      c = mix(c, vec3f(0.74, 0.5, 0.56), smoothstep(0.82, 1.0, t) * 0.35);
    } else if (kind == 2u) {                               // buttercup: varnished yellow, orange at the base
      c = mix(vec3f(0.62, 0.3, 0.01), vec3f(0.8, 0.58, 0.03), smoothstep(0.05, 0.5, t + blot * 0.2));
      c *= 1.0 - 0.2 * vein + 0.12 * fibre;
      gloss = 0.35;
    } else {                                              // violet: pale throat, dark veins
      c = mix(vec3f(0.62, 0.55, 0.62), mix(vec3f(0.2, 0.09, 0.46), vec3f(0.32, 0.18, 0.6), t + blot * 0.6), smoothstep(0.08, 0.36, t));
      c *= 1.0 - 0.55 * vein * (1.0 - 0.5 * t) + 0.2 * fibre;
    }
    c *= mix(0.62, 1.0, smoothstep(0.0, 0.4, t));          // deeper in the cup
    c *= 1.0 + 0.14 * smoothstep(0.8, 1.0, abs(u)) * detail;                          // pale thin edge
    n = normalize(n + (vec3f(fibre, vein * 0.5, -fibre) * 0.35 + blot * 0.15) * detail);
  }
  if (dot(n, V) < 0.0) { n = -n; }
  let nl = dot(n, L);
  // petals are thin: lit from behind they glow with their own colour, more saturated
  let trans = c * mix(vec3f(1.0), c / max(max(c.x, max(c.y, c.z)), 0.05), 0.5) * saturate(-nl * 0.8 + 0.15) * (0.55 + 0.9 * pow(saturate(dot(-V, L)), 3.0)) * thin;
  let hv = normalize(L + V);
  let spec = pow(saturate(dot(n, hv)), mix(14.0, 50.0, gloss)) * gloss;
  let col = G.sky1.xyz * in.k.x * (c * (saturate(nl) * 0.9 + 0.12) + trans + spec) + c * ambientLight(n) * in.sky * 1.1 + c * in.fire;
  return vec4f(aerial(col, in.world, dist), 1.0);
}
`;

  // ---------------------------------------------------------------------------
  // Photoscanned rocks, sitting in the ground they stand on: soil gathered at the foot, dust on the top faces,
  // a dark wet band where they stand in water
  const rocks = COMMON + LIGHTING + SUN + HEIGHT + CLOUDS + SMOKE_SHADOW + /* wgsl */ `
@group(0) @binding(0) var<uniform> G: Globals;
struct Rock { model: mat4x4f, tint: vec4f, k: vec4f };     // tint: soil colour + texture layer; k: radius on the ground, height above it, ground y, scale
@group(0) @binding(1) var<storage, read> rk: array<Rock>;
@group(0) @binding(7) var noise3: texture_3d<f32>;
@group(0) @binding(8) var rsamp: sampler;
@group(0) @binding(11) var texA: texture_2d_array<f32>;
@group(0) @binding(12) var texN: texture_2d_array<f32>;
@group(0) @binding(13) var tsamp: sampler;
struct VO {
  @builtin(position) pos: vec4f,
  @location(0) world: vec3f,
  @location(1) n: vec3f,
  @location(2) uv: vec2f,
  @location(3) k: vec3f,                       // height above the ground, height above the water, sunlight
  @location(4) @interpolate(flat) i: u32,
};
@vertex fn vs(@location(0) p: vec4f, @location(1) n: vec4f, @location(2) uv: vec2f, @builtin(instance_index) ii: u32) -> VO {
  let r = rk[ii];
  let w = r.model * vec4f(p.xyz, 1.0);
  var o: VO;
  o.pos = G.viewProj * w;
  o.world = w.xyz;
  o.n = normalize((r.model * vec4f(n.xyz, 0.0)).xyz);
  o.uv = uv;
  o.k = vec3f(w.y - heightAt(w.xz), w.y - waterLevelAt(w.xz), cloudShadow(w.xyz) * skyCloudShadow(w.xyz));
  o.i = ii;
  return o;
}
@fragment fn fs(in: VO) -> @location(0) vec4f {
  let r = rk[in.i];
  let layer = i32(r.tint.w + 0.5);
  var albedo = textureSample(texA, tsamp, in.uv, layer).rgb;
  let t = textureSample(texN, tsamp, in.uv, layer).rgb;
  let dist = length(G.camPos - in.world);
  let V = (G.camPos - in.world) / dist;
  // normal map, with the tangent frame worked out from the screen-space derivatives
  let N0 = normalize(in.n);
  let dp1 = dpdx(in.world); let dp2 = dpdy(in.world);
  let du1 = dpdx(in.uv); let du2 = dpdy(in.uv);
  let a = cross(dp2, N0); let b = cross(N0, dp1);
  let T = a * du1.x + b * du2.x; let B2 = a * du1.y + b * du2.y;
  let im = inverseSqrt(max(max(dot(T, T), dot(B2, B2)), 1e-20));
  let xy = t.xy * 2.0 - 1.0;
  let nz = sqrt(max(1.0 - dot(xy, xy), 0.05));
  let n = normalize(B2 * im * xy.y - T * im * xy.x + N0 * nz);       // (screen y and texture v both run down)
  var ao = t.z;

  // the soil it stands in: heaped up unevenly at the foot, a film of dust on the faces that look up
  let lum = dot(albedo, vec3f(0.3, 0.6, 0.1));
  let band = 0.04 + 0.2 * r.k.w;
  let foot = 1.0 - smoothstep(0.0, band, in.k.x + (lum - 0.2) * band * 1.6);
  let film = 0.3 * smoothstep(0.35, 0.95, n.y) * smoothstep(0.45, 0.1, lum);
  let soil = r.tint.rgb * 0.42;
  albedo = mix(albedo, albedo * (0.35 + 1.25 * r.tint.rgb), 0.65);      // stone from around here
  albedo = mix(albedo, soil, max(foot * 0.85, film));
  // wet: darker and shiny below the waterline and a few centimetres above it
  let wet = 1.0 - smoothstep(0.02, 0.1, in.k.y);
  albedo *= mix(1.0, 0.42, wet);
  let rough = mix(0.82, 0.22, wet);

  // open sky dims towards the ground
  ao *= mix(0.45, 1.0, smoothstep(-0.02, 0.55 * r.k.w + 0.05, in.k.x));
  let L = sunDir();
  let nl = saturate(dot(n, L)) * smoothstep(-0.12, 0.12, dot(N0, L));
  let land = terrainShade(in.world.xz);
  let lit = in.k.z * land.x * objShadow(in.world, N0);
  ao *= mix(1.0, land.y, 0.7);
  let sun = G.sky1.xyz * lit;
  let bounce = r.tint.rgb * 0.35 * (G.sky1.xyz * L.y * lit + G.sky2.xyz) * saturate(0.5 - 0.5 * n.y);
  var c = albedo * (sun * nl + ambientLight(n) * ao + bounce * ao + explosionLight(in.world, n, 0.15));
  if (nightK() > 0.0) { c += albedo * (headlight(in.world, n, G.carShadow) + headlight(in.world, n, G.carShadow2)) * nightK(); }
  let hv = normalize(L + V);
  let m = rough * rough; let nh = saturate(dot(n, hv));
  let dd = nh * nh * (m * m - 1.0) + 1.0;
  let fres = 0.04 + 0.96 * pow(1.0 - saturate(dot(hv, V)), 5.0);
  c += sun * nl * min(m * m / (3.14159 * dd * dd), 12.0) * fres * 0.25 / max(0.25, m);
  let rv = reflect(-V, n);
  c += mix(G.sky3.xyz * 0.6, G.sky4.xyz, saturate(rv.y)) * (0.04 + 0.5 * pow(1.0 - saturate(dot(n, V)), 5.0)) * ao * mix(0.12, 1.0, wet);
  return vec4f(aerial(c, in.world, dist), 1.0);
}

// Shadow: a small grid draped over the ground. Sharp at the foot, softer towards the tip, plus the dark
// contact line all round
struct SO { @builtin(position) pos: vec4f, @location(0) p: vec2f, @location(1) @interpolate(flat) i: u32 };
fn shadowLen(h: f32) -> f32 { let L = sunDir(); return min(h * length(L.xz) / max(L.y, 0.1), 5.0 * h) * 0.8; }
@vertex fn vsShadow(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> SO {
  let r = rk[ii];
  let q = vi / 6u;
  let c = array<vec2f, 6>(vec2f(0.0, 0.0), vec2f(1.0, 0.0), vec2f(0.0, 1.0), vec2f(0.0, 1.0), vec2f(1.0, 0.0), vec2f(1.0, 1.0))[vi % 6u];
  let g = (vec2f(f32(q % 8u), f32(q / 8u)) + c) / vec2f(8.0, 5.0);
  let h = max(r.k.y, 0.0);
  let R = r.k.x * 1.7 + 0.04;
  let p = vec2f(mix(-R, R + shadowLen(h), g.x), mix(-R, R, g.y));
  let d = -normalize(sunDir().xz + vec2f(1e-5, 0.0));
  let xz = r.model[3].xz + d * p.x + vec2f(-d.y, d.x) * p.y;
  let w = vec3f(xz.x, heightAt(xz), xz.y);
  let dist = length(w - G.camPos);
  var o: SO;
  o.pos = G.viewProj * vec4f(w + vec3f(0.0, 0.02 + dist * 0.0025, 0.0), 1.0);
  o.p = p;
  o.i = ii;
  return o;
}
@fragment fn fsShadow(in: SO) -> @location(0) vec4f {
  let r = rk[in.i];
  let R = r.k.x; let h = max(r.k.y, 0.0);
  let len = shadowLen(h);
  let t = saturate(in.p.x / max(len, 1e-3));
  let d = length(in.p - vec2f(t * len, 0.0)) - R * mix(0.92, 0.55, t);
  let soft = 0.05 * R + 0.02 + 0.3 * R * t;
  let lift = saturate(1.0 - (r.model[3].y - r.k.z - r.k.w) / (4.0 * r.k.w));     // up in the air: fades away
  let a = (1.0 - smoothstep(-soft, soft, d)) * lift;
  let sunL = dot(G.sky1.xyz, vec3f(0.3, 0.6, 0.1)) * sunDir().y;
  let sky = dot(G.sky2.xyz, vec3f(0.3, 0.6, 0.1));
  let k = mix(1.0, sky / (sky + sunL), a);
  let ao = 1.0 - 0.55 * exp(-max(length(in.p) - R * 0.85, 0.0) / (0.22 * R + 0.01)) * lift;
  let edge = 1.0 - smoothstep(0.8, 1.0, abs(in.p.y) / (R * 1.7 + 0.04));
  return vec4f(vec3f(mix(1.0, k * ao, edge)), 1.0);
}
`;
  // Missile plume: a tube of real smoke along the flight path. Each segment between two nodes is ray-marched
  // on its own (density integrated along the view ray, Beer-Lambert). Neighbouring segments are cut by the same
  // plane, so they fill the tube without ever overlapping: no beads, no rings. The billows are 3D noise carried
  // by the smoke (as in the explosions), eroding the tube more and more as it ages.
  const plume = COMMON + LIGHTING + HEIGHT + /* wgsl */ `
@group(0) @binding(5) var<storage, read> H: array<f32>;
@group(0) @binding(6) var<storage, read> B: array<f32>;
struct Seg { a: vec4f, b: vec4f, ta: vec4f, tb: vec4f, oa: vec4f, ob: vec4f };  // xyz + radius (x2), tangent + age (x2), drift since birth + density (x2)
@group(0) @binding(0) var<uniform> G: Globals;
@group(0) @binding(1) var<storage, read> segs: array<Seg>;
@group(0) @binding(2) var noise3: texture_3d<f32>;
@group(0) @binding(3) var rsamp: sampler;
@group(1) @binding(0) var sceneDepth: texture_depth_2d;
@group(1) @binding(1) var volCol: texture_2d<f32>;
@group(1) @binding(2) var volFront: texture_2d<f32>;

struct VO { @builtin(position) pos: vec4f, @location(0) @interpolate(flat) i: u32, @location(1) @interpolate(flat) tint: vec3f };
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VO {
  // oriented box around the segment (only its far faces are drawn, so the camera can be inside)
  var c = array<vec3f, 8>(vec3f(-1.0, -1.0, 0.0), vec3f(1.0, -1.0, 0.0), vec3f(1.0, 1.0, 0.0), vec3f(-1.0, 1.0, 0.0),
                          vec3f(-1.0, -1.0, 1.0), vec3f(1.0, -1.0, 1.0), vec3f(1.0, 1.0, 1.0), vec3f(-1.0, 1.0, 1.0));
  var id = array<u32, 36>(0u,2u,1u, 0u,3u,2u, 4u,5u,6u, 4u,6u,7u, 0u,1u,5u, 0u,5u,4u, 1u,2u,6u, 1u,6u,5u, 2u,3u,7u, 2u,7u,6u, 3u,0u,4u, 3u,4u,7u);
  let s = segs[ii];
  let d = s.b.xyz - s.a.xyz;
  let L = max(length(d), 1e-3);
  let ax = d / L;
  let u = normalize(cross(ax, select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(ax.y) > 0.9)));
  let v = cross(ax, u);
  let R = max(s.a.w, s.b.w) * 1.1 + L * 0.12;
  let q = c[id[vi]];
  let e = R * 0.6;
  var o: VO;
  o.pos = G.viewProj * vec4f(s.a.xyz + (u * q.x + v * q.y) * R + ax * mix(-e, L + e, q.z), 1.0);
  o.i = ii;
  let kind = floor(s.ta.w / 100.0);
  o.tint = vec3f(0.62, 0.61, 0.6);                    // rubber smoke
  if (kind > 1.5) {                                    // dust: the colour of the ground, as in the blast waves
    let c2 = dustTint(s.a.xz);
    o.tint = mix(c2, vec3f(0.6, 0.54, 0.47), 0.3);       // paler than the ground, or it wouldn't show against it
    if (kind > 4.5) { o.tint = vec3f(0.1, 0.088, 0.08); } else if (kind > 3.5) { o.tint = vec3f(0.33, 0.31, 0.29); } else if (kind > 2.5) { o.tint *= 0.5; }   // jets of a blast: earth, pale or dark smoke
  }
  return o;
}

fn kindOf(s: Seg) -> f32 { return floor(s.ta.w / 100.0); }     // 0 missile, 1 tire smoke, 2 dust, 3-5 jets of a blast
struct Smoke { d: f32, r: f32, R: f32, age: f32, n: f32 };
fn smokeAt(s: Seg, p: vec3f, L: f32, fine: bool) -> Smoke {
  // position along the segment (0..1), the same on both sides of a cut
  let da = max(dot(p - s.a.xyz, s.ta.xyz), 0.0); let db = max(dot(s.b.xyz - p, s.tb.xyz), 0.0);
  let t = da / max(da + db, 1e-4);
  let t2 = t * t; let t3 = t2 * t;
  let c = s.a.xyz * (2.0 * t3 - 3.0 * t2 + 1.0) + s.ta.xyz * L * (t3 - 2.0 * t2 + t) + s.b.xyz * (3.0 * t2 - 2.0 * t3) + s.tb.xyz * L * (t3 - t2);
  let R = mix(s.a.w, s.b.w, t);
  let kind = kindOf(s);
  let age = mix(s.ta.w, s.tb.w, t) - kind * 100.0;
  let r = length(p - c) / R;
  if (r >= 1.0) { return Smoke(0.0, r, R, age, 0.5); }
  let q = (p - mix(s.oa.xyz, s.ob.xyz, t)) * 0.16;      // where this smoke was born: the detail travels with it
  // cauliflower billows: big lobes, smaller ones on top of them
  var n = textureSampleLevel(noise3, rsamp, q, 0.0).r * 0.6 + textureSampleLevel(noise3, rsamp, q * 2.3 + vec3f(0.31, 0.17, 0.53), 0.0).r * 0.4;
  if (fine) { n = n * 0.78 + textureSampleLevel(noise3, rsamp, q * 5.9 + vec3f(0.71, 0.43, 0.29), 0.0).r * 0.22; }
  n = saturate((n - 0.5) * 2.0 + 0.5);
  // the noise pushes the surface in and out: solid lobes with a crisp edge, frayed only once the smoke is old
  let old = max(smoothstep(1.3, 3.0, age), select(min(kind, 1.0), 0.0, kind > 2.5));      // tire smoke is wispy from the start
  let surf = mix(0.62, 0.36, smoothstep(0.0, 0.35, age)) + 0.62 * n - r;
  let shape = saturate(surf * mix(7.0, 2.2, old) - old * 0.25);
  return Smoke(shape * mix(s.oa.w, s.ob.w, t), r, R, age, n);
}
fn hg(c: f32, g: f32) -> f32 { return (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * c, 1.5); }

@fragment fn fs(in: VO) -> @location(0) vec4f {
  let s = segs[in.i];
  let dims = vec2f(textureDimensions(sceneDepth));
  let uv = in.pos.xy / dims;
  let ndc = vec2f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  let far = G.invViewProj * vec4f(ndc, 1.0, 1.0);
  let ro = G.camPos;
  let rd = normalize(far.xyz / far.w - ro);
  let d = s.b.xyz - s.a.xyz;
  let L = max(length(d), 1e-3);
  let ax = d / L;
  // ray against the cylinder around the segment
  let Rm = max(s.a.w, s.b.w) * 1.02 + L * 0.1;
  let oc = ro - s.a.xyz;
  let dp = rd - ax * dot(rd, ax); let op = oc - ax * dot(oc, ax);
  let A = max(dot(dp, dp), 1e-6); let B = dot(dp, op); let C = dot(op, op) - Rm * Rm;
  let disc = B * B - A * C;
  if (disc <= 0.0) { discard; }
  let sq = sqrt(disc);
  var t0 = max((-B - sq) / A, 0.0);
  var t1 = (-B + sq) / A;
  // the two cuts shared with the neighbours
  let ka = dot(rd, s.ta.xyz); let ha = dot(s.a.xyz - ro, s.ta.xyz) / select(ka, 1e-5, abs(ka) < 1e-5);
  if (ka > 0.0) { t0 = max(t0, ha); } else { t1 = min(t1, ha); }
  let kb = dot(rd, s.tb.xyz); let hb = dot(s.b.xyz - ro, s.tb.xyz) / select(kb, 1e-5, abs(kb) < 1e-5);
  if (kb > 0.0) { t1 = min(t1, hb); } else { t0 = max(t0, hb); }
  let dz = textureLoad(sceneDepth, vec2i(in.pos.xy), 0);
  if (dz < 1.0) { let w = G.invViewProj * vec4f(ndc, dz, 1.0); t1 = min(t1, length(w.xyz / w.w - ro)); }
  if (t1 <= t0) { discard; }

  let kind = kindOf(s);
  let near = t0 < 45.0 && (kind < 0.5 || kind > 2.5);                   // tire smoke is soft: coarser steps will do
  let n = clamp(i32(ceil((t1 - t0) / (max(s.a.w, s.b.w) * 0.13))), 2, select(8, 16, near));
  let h = (t1 - t0) / f32(n);
  let jitter = fract(sin(dot(in.pos.xy + fract(G.time * 7.31) * 97.0, vec2f(12.9898, 78.233))) * 43758.5453);
  let sun = sunDir();
  let cosT = dot(rd, sun);
  let ph0 = 0.55 + 0.18 * hg(cosT, 0.75) + 0.45 * hg(cosT, -0.25);
  let blast = explosionLightSoft((s.a.xyz + s.b.xyz) * 0.5, -rd) * 0.5;
  var trans = 1.0;
  var col = vec3f(0.0);
  for (var i = 0; i < n; i++) {
    let p = ro + rd * (t0 + (f32(i) + jitter) * h);
    let m = smokeAt(s, p, L, near);
    if (m.d < 0.003) { continue; }
    // sunlight: two samples toward the sun, so the lobes shade each other
    let m2 = smokeAt(s, p + sun * m.R * 0.22, L, near);
    var od = m2.d * 0.95 * m.R;
    if (kind < 0.5) { od = (m2.d * 0.4 + smokeAt(s, p + sun * m.R * 0.6, L, false).d * 0.55) * m.R; }
    let lit = 0.62 * ph0 * exp(-od) + 0.2 * exp(-od * 0.3) + 0.06;
    let ao = mix(0.3, 1.0, smoothstep(0.25, 1.0, m.r)) * mix(0.55, 1.1, m.n);
    let soot = mix(vec3f(0.1, 0.099, 0.1), vec3f(0.25, 0.246, 0.243), m.n);
    if (kind > 0.5) {
      let e2 = in.tint * (G.sky1.xyz * (0.3 * lit + 0.1) + G.sky2.xyz * mix(ao, 1.0, 0.5) * 0.9 + blast + select(0.0, 1.0, kind > 2.5) * vec3f(4.2, 1.35, 0.25) * exp(-m.age * 7.0) * (1.15 - m.n));
      let k2 = exp(-m.d * h);
      col += trans * e2 * (1.0 - k2);
      trans *= k2;
      continue;
    }
    var e = soot * (G.sky1.xyz * lit + G.sky2.xyz * ao + blast);
    // burning gas in the first metres, breaking up into glowing pockets between the lobes as it cools
    let heat = 1.1 * exp(-m.age * 5.5) + (0.5 - m.n) * 1.0 * smoothstep(0.0, 0.12, m.age) - 0.16 - 0.25 * m.r - 0.42 * m.age;
    let hot = saturate(heat);
    e += fireColor(hot * 0.85) * hot * hot * 6.5;
    e += soot * vec3f(3.2, 1.1, 0.22) * exp(-m.age * 6.0) * (1.0 - 0.5 * m.r);     // the flames light the smoke around them
    let k = exp(-m.d * h);
    col += trans * e * (1.0 - k);
    trans *= k;
    if (trans < 0.02) { break; }
  }
  var o = vec4f(col, 1.0 - trans);
  // hidden behind the explosions' smoke
  let vp = vec2i(clamp(uv * vec2f(textureDimensions(volCol)), vec2f(0.0), vec2f(textureDimensions(volCol)) - 1.0));
  let fr = textureLoad(volFront, vp, 0).r;
  o *= 1.0 - textureLoad(volCol, vp, 0).a * smoothstep(fr - 2.0, fr + 4.0, t0);
  // thinned right against the lens
  return o * smoothstep(0.6, 3.5, t0 + (t1 - t0) * 0.5);
}
`;

  const particles = COMMON + LIGHTING + /* wgsl */ `
@group(0) @binding(0) var<uniform> G: Globals;
@group(0) @binding(1) var<storage, read> P: array<Particle>;
@group(0) @binding(2) var noiseTex: texture_2d<f32>;
@group(0) @binding(3) var samp: sampler;
@group(1) @binding(0) var volCol: texture_2d<f32>;
@group(1) @binding(1) var volFront: texture_2d<f32>;

struct VO {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
  @location(1) @interpolate(flat) info: vec4f,   // kind, temp, fade, seed
  @location(2) @interpolate(flat) info2: vec4f,  // age, size
  @location(3) @interpolate(flat) lit: vec3f,
  @location(4) world: vec3f,
};

@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VO {
  var o: VO;
  o.pos = vec4f(2.0, 2.0, 2.0, 1.0); // clipped away by default
  let p = P[ii];
  let age = p.maxLife - p.life;
  if (p.life <= 0.0 || age < 0.0) { return o; }

  var q = array<vec2f, 6>(
    vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0),
    vec2f(-1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, 1.0));
  let c = q[vi];
  let kind = i32(p.kind + 0.5);

  var right = G.camRight;
  var up = G.camUp;
  var sx = p.size;
  let sy = p.size;
  if (kind == 2 || kind == 6) {
    // Sparks and droplets: stretch along screen-space velocity (motion streak)
    let v2 = vec2f(dot(p.vel, G.camRight), dot(p.vel, G.camUp));
    let len = length(v2);
    if (len > 0.001) {
      let d = v2 / len;
      right = G.camRight * d.x + G.camUp * d.y;
      up = -G.camRight * d.y + G.camUp * d.x;
    }
    sx = p.size + len * select(0.03, 0.01, kind == 6);    // droplets: short motion blur
  } else {
    let ang = p.seed * 6.2831 + age * (fract(p.seed * 13.7) - 0.5) * 0.5;
    let cs = cos(ang);
    let sn = sin(ang);
    right = G.camRight * cs + G.camUp * sn;
    up = -G.camRight * sn + G.camUp * cs;
  }

  let world = p.pos + right * c.x * sx + up * c.y * sy;
  o.pos = G.viewProj * vec4f(world, 1.0);
  o.uv = c;
  o.world = world;

  let gas = kind == 0 || kind == 1 || kind == 4 || kind == 7;
  let fadeIn = saturate(age / select(0.03, 0.2, gas));
  let fadeOut = saturate(p.life / min(2.0, p.maxLife * 0.5));
  var fade = fadeIn * fadeOut;
  if (kind == 5) { fade = p.life / p.maxLife; }

  // Near-camera fade: avoids huge screen-filling quads (fill-rate) and popping through the lens
  let camDist = length(p.pos - G.camPos);
  let nearFade = saturate((camDist - p.size * 0.6) / (p.size * 1.2));
  if (nearFade <= 0.0) { o.pos = vec4f(2.0, 2.0, 2.0, 1.0); return o; }
  fade *= nearFade;

  o.info = vec4f(p.kind, p.temp, fade, p.seed);
  o.info2 = vec4f(age, p.size, 0.0, 0.0);
  let n = normalize(G.camPos - p.pos);
  o.lit = G.sky1.xyz * 0.6 + G.sky2.xyz + explosionLightSoft(p.pos, n);
  return o;
}

fn shadeParticle(in: VO) -> vec4f {
  let kind = i32(in.info.x + 0.5);
  let temp = in.info.y;
  let fade = in.info.z;
  let seed = in.info.w;
  let age = in.info2.x;
  let size = in.info2.y;
  let r = length(in.uv);

  let ang = seed * 37.0;
  let cs = cos(ang);
  let sn = sin(ang);
  let ruv = vec2f(in.uv.x * cs - in.uv.y * sn, in.uv.x * sn + in.uv.y * cs);
  let base = ruv * 0.2 + vec2f(fract(seed * 3.71), fract(seed * 9.13)) + vec2f(age * 0.012, -age * 0.018);
  let n1 = textureSample(noiseTex, samp, base).r;
  let n2 = textureSample(noiseTex, samp, base * 2.3 + vec2f(0.37, 0.71)).g;

  if (r > 1.0) { discard; }

  if (kind == 2) { // spark: emissive streak
    let core = exp(-r * r * 6.0);
    let e = fireColor(min(temp + 0.35, 1.0)) * (2.0 + 12.0 * temp * temp) * core * fade;
    return vec4f(e, 0.0);
  }
  if (kind == 6) { // water droplet: muddy water, lit like everything else, bright rim where it catches the sky
    let core = 1.0 - smoothstep(0.55, 1.0, r);
    let rim = smoothstep(0.35, 0.8, r) * core;
    let tw = smoothstep(0.9, 1.0, fract(seed * 53.1 + age * 5.0));
    let a = core * 0.75 * fade;
    let col = vec3f(0.07, 0.066, 0.058) * in.lit + G.sky3.xyz * 0.08 * rim + G.sky1.xyz * 0.04 * tw;
    return vec4f(col * a, a);
  }
  if (kind == 7) { // spray: torn sheet of fine droplets, lit by the scene
    let nv = n1 * 0.6 + n2 * 0.6;
    let d = saturate((nv - 0.45 - r * r * 0.5) * 5.0);
    let a = d * 0.35 * fade;
    let col = vec3f(0.12, 0.115, 0.105) * in.lit;
    return vec4f(col * a, a);
  }
  if (kind == 5) { // initial detonation flash
    let win = (1.0 - r * r) * (1.0 - r * r);               // reaches exactly 0 at the quad edge
    let core = exp(-r * r * 5.0) * 30.0 + 1.5;
    return vec4f(vec3f(1.0, 0.85, 0.65) * core * win * fade, 0.0);
  }
  if (kind == 9) { // glass shard: tiny pale fleck that glints as it tumbles
    let a = (1.0 - smoothstep(0.35, 0.75, r)) * fade;
    let glint = pow(saturate(sin(G.time * 23.0 + in.info.w * 40.0) * 0.5 + 0.5), 14.0);
    let col = vec3f(0.3, 0.34, 0.36) * (in.lit * 0.5 + 0.05) + vec3f(1.0, 0.97, 0.9) * glint * 1.6;
    return vec4f(col * a, a * 0.7);
  }
  if (kind == 3) { // debris: dark chunk, glowing while hot
    let a = (1.0 - smoothstep(0.5, 0.8, r + (n2 - 0.5) * 0.4)) * fade;
    let col = vec3f(0.05, 0.045, 0.04) * (in.lit + 0.02) + fireColor(temp) * temp * temp * 6.0;
    return vec4f(col * a, a);
  }

  // Gases: fire (cools into soot), smoke, dust
  let shape = 1.0 - smoothstep(0.15, 1.0, r);
  let nv = n1 * 0.7 + n2 * 0.45;
  let density = saturate((nv - 0.25 - r * r * 0.55) * 2.6) * shape;

  var albedo = vec3f(0.2, 0.2, 0.21);
  var opacity = 0.5;
  var emission = vec3f(0.0);
  if (kind == 0) {
    // Hot pockets glow, cooler pockets show soot
    let localT = saturate(temp * (0.45 + 0.9 * n2 * n1 * 1.6));
    emission = fireColor(localT) * pow(localT, 3.2) * 3.2 * saturate(density * 1.6 + 0.1 * shape);
    opacity = mix(0.8, 0.05, smoothstep(0.2, 0.7, temp));
    albedo = mix(vec3f(0.05, 0.046, 0.043), vec3f(0.16, 0.155, 0.16), saturate(age * 0.1));
  } else if (kind == 4) {
    albedo = vec3f(0.3, 0.25, 0.19);
    opacity = 0.42;
  } else if (kind == 7) {
    albedo = vec3f(0.75, 0.78, 0.82);
    opacity = 0.2;
  }

  let groundFade = 1.0;   // sprites meet the (hilly) terrain through the depth test
  let shade = 0.55 + 0.7 * n2;
  let a = density * opacity * fade * groundFade;
  let col = albedo * in.lit * shade;
  // Premultiplied output: emission adds light, alpha occludes what's behind.
  return vec4f(col * a + emission * fade * groundFade, a);
}

// Particles behind the smoke volume are hidden by it (the volume isn't in the depth buffer),
// so a far blast's fireball can't draw over a near blast's smoke.
@fragment fn fs(in: VO) -> @location(0) vec4f {
  var c = shadeParticle(in);
  let vd = vec2f(textureDimensions(volCol));
  let clip = G.viewProj * vec4f(in.world, 1.0);
  let uv = vec2f(clip.x / clip.w * 0.5 + 0.5, 0.5 - clip.y / clip.w * 0.5);
  let vp = vec2i(clamp(uv * vd, vec2f(0.0), vd - 1.0));
  let va = textureLoad(volCol, vp, 0).a;
  let fr = textureLoad(volFront, vp, 0).r;
  let dist = length(in.world - G.camPos);
  let behind = smoothstep(fr - 2.0, fr + 4.0, dist);
  return c * (1.0 - va * behind);
}
`;

  // ---------------------------------------------------------------------------
  // Bloom: 13-tap downsample (with soft threshold on the first pass) + tent upsample
  const bloom = FULLSCREEN_VS + /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;

fn tap(uv: vec2f) -> vec3f { return textureSampleLevel(src, samp, uv, 0.0).rgb; }

fn down13(uv: vec2f) -> vec3f {
  let t = 1.0 / vec2f(textureDimensions(src));
  let a = tap(uv + t * vec2f(-2.0, 2.0));
  let b = tap(uv + t * vec2f(0.0, 2.0));
  let c = tap(uv + t * vec2f(2.0, 2.0));
  let d = tap(uv + t * vec2f(-2.0, 0.0));
  let e = tap(uv);
  let f = tap(uv + t * vec2f(2.0, 0.0));
  let g = tap(uv + t * vec2f(-2.0, -2.0));
  let h = tap(uv + t * vec2f(0.0, -2.0));
  let i = tap(uv + t * vec2f(2.0, -2.0));
  let j = tap(uv + t * vec2f(-1.0, 1.0));
  let k = tap(uv + t * vec2f(1.0, 1.0));
  let l = tap(uv + t * vec2f(-1.0, -1.0));
  let m = tap(uv + t * vec2f(1.0, -1.0));
  return e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
}

@fragment fn downFirst(in: FSOut) -> @location(0) vec4f {
  let col = down13(in.uv);
  let br = max(col.r, max(col.g, col.b));
  let th = 1.0;
  let knee = 0.5;
  var soft = clamp(br - th + knee, 0.0, 2.0 * knee);
  soft = soft * soft / (4.0 * knee + 1e-4);
  let contrib = max(soft, br - th) / max(br, 1e-4);
  return vec4f(min(col * contrib, vec3f(64.0)), 1.0);
}

@fragment fn copy(in: FSOut) -> @location(0) vec4f {
  return textureSampleLevel(src, samp, in.uv, 0.0);
}

@fragment fn down(in: FSOut) -> @location(0) vec4f {
  return vec4f(down13(in.uv), 1.0);
}

@fragment fn up(in: FSOut) -> @location(0) vec4f {
  let t = 1.0 / vec2f(textureDimensions(src));
  let uv = in.uv;
  var s = tap(uv) * 4.0;
  s += (tap(uv + vec2f(-t.x, 0.0)) + tap(uv + vec2f(t.x, 0.0)) + tap(uv + vec2f(0.0, -t.y)) + tap(uv + vec2f(0.0, t.y))) * 2.0;
  s += tap(uv + t * vec2f(-1.0, -1.0)) + tap(uv + t * vec2f(1.0, -1.0)) + tap(uv + t * vec2f(-1.0, 1.0)) + tap(uv + t * vec2f(1.0, 1.0));
  return vec4f(s / 16.0, 1.0);
}
`;

  // ---------------------------------------------------------------------------
  const composite = COMMON + FULLSCREEN_VS + /* wgsl */ `
@group(0) @binding(0) var hdr: texture_2d<f32>;
@group(0) @binding(1) var bloomTex: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;
@group(0) @binding(3) var<uniform> G: Globals;
@group(0) @binding(4) var sceneDepth: texture_depth_2d;

// Blast waves: a ring racing outward along the ground. The squeezed air bends the light a little (after
// Yngve et al. 2000) and lifts a breath of dust. xy = image offset, z = dust, w = thin dark line at the very front
fn shockRing(uv: vec2f) -> vec4f {
  if (all(G.shockK <= vec4f(0.0))) { return vec4f(0.0); }
  let dims = vec2f(textureDimensions(sceneDepth));
  let dz = textureLoad(sceneDepth, vec2i(clamp(uv * dims, vec2f(0.0), dims - 1.0)), 0);
  if (dz >= 1.0) { return vec4f(0.0); }   // sky: nothing up there
  let q = G.invViewProj * vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, dz, 1.0);
  let p = q.xyz / q.w;
  var off = vec2f(0.0);
  var dust = 0.0;
  var line = 0.0;
  for (var i = 0; i < 4; i++) {
    let k = G.shockK[i];
    if (k <= 0.0) { continue; }
    let d = p.xz - G.shocks[i].xz;
    let r = length(d);
    let R = G.shocks[i].w;
    let w = 0.8 + R * 0.04;
    let x = (r - R) / w;
    // sharp front, softer behind it
    let ring = exp(-x * x * select(1.0, 6.0, x > 0.0));
    let front = (x - 0.45) * 3.5;
    line = max(line, saturate(k * 0.6) * exp(-front * front));
    if (ring < 0.01) { continue; }
    // the far side of the ring is hidden behind the fireball standing in the middle
    let view = normalize(p - G.camPos);
    let toC = G.shocks[i].xyz + vec3f(0.0, 4.0, 0.0) - G.camPos;
    let along = dot(toC, view);
    let hidden = (1.0 - smoothstep(8.0, 13.0, length(view * along - toC))) * step(along, length(p - G.camPos));
    line *= 1.0 - hidden;
    if (hidden > 0.99) { continue; }
    dust = max(dust, saturate(k * 0.6) * ring * (1.0 - hidden));
    let push = d / max(r, 1e-3) * k * 0.35 * ring;
    let cp = G.viewProj * vec4f(p + vec3f(push.x, 0.0, push.y), 1.0);
    if (cp.w > 0.1) { off += vec2f(cp.x / cp.w * 0.5 + 0.5, 0.5 - cp.y / cp.w * 0.5) - uv; }
  }
  // no bending right at the screen edges: there is nothing beyond them to show
  let e = min(uv, 1.0 - uv);
  return vec4f(clamp(off, vec2f(-0.03), vec2f(0.03)) * smoothstep(0.0, 0.08, min(e.x, e.y)), dust, line);
}

// Film response (AgX, after Troy Sobotka; curve fit by Benjamin Wrensch): bright colours fade to white the way
// film does instead of turning into flat neon. Returns display values, already gamma-encoded
fn film(x: vec3f) -> vec3f {
  let inM = mat3x3f(0.842479062253094, 0.0423282422610123, 0.0423756549057051, 0.0784335999999992, 0.878468636469772, 0.0784336,
    0.0792237451477643, 0.0791661274605434, 0.879142973793104);
  let outM = mat3x3f(1.19687900512017, -0.0528968517574562, -0.0529716355144438, -0.0980208811401368, 1.15190312990417, -0.0980434501171241,
    -0.0990297440797205, -0.0989611768448433, 1.15107367264116);
  let v = saturate((log2(max(inM * x, vec3f(1e-10))) + 12.47393) / 16.5);
  let v2 = v * v; let v4 = v2 * v2;
  var c = 15.5 * v4 * v2 - 40.14 * v4 * v + 31.96 * v4 - 6.868 * v2 * v + 0.4298 * v2 + 0.1191 * v - 0.00232;
  c = pow(max(c, vec3f(0.0)), vec3f(1.42));                               // a little more contrast and colour
  c = mix(vec3f(dot(c, vec3f(0.2126, 0.7152, 0.0722))), c, 1.3);
  return saturate(outM * c);
}

// Smooths staircase edges: finds which way an edge runs from the brightness around, and averages along it
// (after Timothy Lottes' FXAA). Works on compressed values, or a bright pixel would swallow its neighbours
fn squash(c: vec3f) -> vec3f { return c / (1.0 + max(c.r, max(c.g, c.b))); }
fn unsquash(c: vec3f) -> vec3f { return c / max(1.0 - max(c.r, max(c.g, c.b)), 1e-3); }
fn tap(uv: vec2f) -> vec3f { return squash(textureSampleLevel(hdr, samp, uv, 0.0).rgb); }
fn lum(c: vec3f) -> f32 { return sqrt(dot(c, vec3f(0.299, 0.587, 0.114))); }
fn smoothEdges(uv: vec2f) -> vec3f {
  let px = 1.0 / vec2f(textureDimensions(hdr));
  let m = tap(uv);
  let lm = lum(m);
  let nw = lum(tap(uv + vec2f(-1.0, -1.0) * px)); let ne = lum(tap(uv + vec2f(1.0, -1.0) * px));
  let sw = lum(tap(uv + vec2f(-1.0, 1.0) * px)); let se = lum(tap(uv + vec2f(1.0, 1.0) * px));
  let lo = min(lm, min(min(nw, ne), min(sw, se)));
  let hi = max(lm, max(max(nw, ne), max(sw, se)));
  if (hi - lo < max(0.035, hi * 0.11)) { return unsquash(m); }
  var d = vec2f(-((nw + ne) - (sw + se)), (nw + sw) - (ne + se));
  let k = 1.0 / (min(abs(d.x), abs(d.y)) + max((nw + ne + sw + se) * 0.03125, 0.0078));
  d = clamp(d * k, vec2f(-8.0), vec2f(8.0)) * px;
  let a = 0.5 * (tap(uv - d / 6.0) + tap(uv + d / 6.0));
  let b = a * 0.5 + 0.25 * (tap(uv - d * 0.5) + tap(uv + d * 0.5));
  let lb = lum(b);
  return unsquash(select(b, a, lb < lo || lb > hi));
}

@fragment fn fs(in: FSOut) -> @location(0) vec4f {
  let wave = shockRing(in.uv);
  var c = smoothEdges(in.uv + wave.xy);
  c = mix(c, vec3f(0.62, 0.52, 0.4) * mix(1.0, 0.12, nightK()), wave.z * 0.15) * (1.0 + 0.3 * wave.z) * (1.0 - 0.3 * wave.w);
  // Boost speed effect: radial zoom blur toward the edges (center stays sharp). No chromatic aberration:
  // splitting red and blue off the blurred image left coloured ghost edges around bright things.
  let fx = G.params.z;
  if (fx > 0.01) {
    let dc = in.uv - vec2f(0.5, 0.52);
    let edge = smoothstep(0.08, 0.55, length(dc));
    let amt = fx * edge * 0.05;
    // per-pixel jittered taps: a smooth streak instead of stepped copies of bright edges
    let j = fract(sin(dot(in.pos.xy, vec2f(12.9898, 78.233))) * 43758.5453);
    var acc = c;
    for (var k = 1; k <= 7; k++) {
      let o = (f32(k) - j) / 7.0 * amt;
      acc += textureSampleLevel(hdr, samp, in.uv - dc * o, 0.0).rgb;
    }
    c = acc / 8.0;
  }
  c += textureSampleLevel(bloomTex, samp, in.uv, 0.0).rgb * G.params.y;
  c *= G.params.x;
  let v = in.uv - 0.5;
  c *= 1.0 - dot(v, v) * 0.6;
  c = film(c * mix(1.75, 1.05, nightK()));
  let n = fract(sin(dot(in.pos.xy + fract(G.time) * 61.0, vec2f(12.9898, 78.233))) * 43758.5453);
  c += (n - 0.5) * (2.0 / 255.0);
  return vec4f(c, 1.0);
}
`;

  // Lit meshes (car, falling bombs): instanced boxes / cylinders
  const mesh = COMMON + LIGHTING + SUN + /* wgsl */ `
@group(0) @binding(0) var<uniform> G: Globals;
struct Inst { model: mat4x4f, color: vec4f, emissive: vec4f };   // color.w = glossiness
@group(0) @binding(1) var<storage, read> inst: array<Inst>;
// Car body dents (in the body mesh's own space): c = center + radius, k = push vector (direction * depth)
struct Dents { count: vec4f, c: array<vec4f, 24>, k: array<vec4f, 24>, body: mat4x4f, bodyInv: mat4x4f };
@group(0) @binding(2) var<uniform> D: Dents;
fn mhash(p: vec3f) -> f32 { return fract(sin(dot(p, vec3f(127.1, 311.7, 74.7))) * 43758.5453); }
fn mnoise(x: vec3f) -> f32 {
  let i = floor(x);
  let f = fract(x);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(mhash(i), mhash(i + vec3f(1.0, 0.0, 0.0)), u.x), mix(mhash(i + vec3f(0.0, 1.0, 0.0)), mhash(i + vec3f(1.0, 1.0, 0.0)), u.x), u.y),
             mix(mix(mhash(i + vec3f(0.0, 0.0, 1.0)), mhash(i + vec3f(1.0, 0.0, 1.0)), u.x), mix(mhash(i + vec3f(0.0, 1.0, 1.0)), mhash(i + vec3f(1.0, 1.0, 1.0)), u.x), u.y), u.z);
}

struct VO {
  @builtin(position) pos: vec4f,
  @location(0) world: vec3f,
  @location(1) nrm: vec3f,
  @location(2) @interpolate(flat) id: u32,
  @location(3) lp: vec3f,     // mesh-space position and normal (tire tread pattern)
  @location(4) ln: vec3f,
  @location(5) vcol: vec3f,   // per-vertex tint (animals); white for everything else
};

@vertex fn vs(@location(0) pos0: vec3f, @location(1) nrm0: vec3f, @location(2) col0: vec3f, @builtin(instance_index) ii: u32) -> VO {
  let I = inst[ii];
  var pos = pos0;
  var nrm = nrm0;
  // w = -1: underbody plate, dented in the body's space (same dents as the shell)
  let plate = I.emissive.w < -0.5;
  if (abs(I.emissive.w - 1.0) < 0.5 || plate) {
    // Deform: p' = p + k * w(p), w = (1 - d^2/r^2)^2 inside the radius; normals follow the gradient
    let n = i32(D.count.x);
    var disp = vec3f(0.0);
    var nAdj = vec3f(0.0);
    var pb = pos0;
    var nb = nrm0;
    if (plate) {
      pb = (D.bodyInv * (I.model * vec4f(pos0, 1.0))).xyz;
      nb = normalize((D.bodyInv * (I.model * vec4f(nrm0, 0.0))).xyz);
    }
    for (var i = 0; i < 24; i++) {
      if (i >= n) { break; }
      let c = D.c[i];
      let q = pb - c.xyz;
      let r2 = c.w * c.w;
      let d2 = dot(q, q);
      if (d2 >= r2) { continue; }
      let f = 1.0 - d2 / r2;
      let k = D.k[i].xyz;
      disp += k * f * f;
      let grad = q * (-4.0 * f / r2);
      nAdj -= grad * dot(k, nb);
    }
    if (!plate) {
      pos = pos0 + disp;
      nrm = normalize(nrm0 + nAdj);
    }
    if (plate) {
      let w0 = I.model * vec4f(pos0, 1.0) + D.body * vec4f(disp, 0.0);
      var o: VO;
      o.pos = G.viewProj * w0;
      o.world = w0.xyz;
      o.nrm = normalize((I.model * vec4f(nrm0, 0.0)).xyz + (D.body * vec4f(nAdj, 0.0)).xyz);
      o.id = ii;
      o.lp = pos0;
      o.ln = nrm0;
      o.vcol = col0;
      return o;
    }
  }
  let w = I.model * vec4f(pos, 1.0);
  var o: VO;
  o.pos = G.viewProj * w;
  o.world = w.xyz;
  o.nrm = normalize((I.model * vec4f(nrm, 0.0)).xyz);
  o.id = ii;
  o.vcol = col0;
  o.lp = pos0;
  o.ln = nrm0;
  return o;
}

// ---- Car livery, drawn from the position on the body (model space: x across, y up, z towards the back)
// coverage of a line of half-width w at distance d, for a pixel aa wide: thinner than a pixel, it fades instead of flickering
fn cLine(d: f32, w: f32, aa: f32) -> f32 { let k = max(w, aa * 0.6); return (1.0 - smoothstep(k - aa * 0.5, k + aa * 0.5, abs(d))) * min(1.0, w / k); }
fn cSeg(p: vec2f, a: vec2f, b: vec2f) -> f32 { let q = b - a; return length(p - a - q * saturate(dot(p - a, q) / dot(q, q))); }
fn cBox(p: vec2f, a: vec2f, b: vec2f, r: f32) -> f32 { let q = abs(p - (a + b) * 0.5) - (b - a) * 0.5 + r; return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0) - r; }
fn cFill(d: f32, aa: f32) -> f32 { return 1.0 - smoothstep(-aa * 0.5, aa * 0.5, d); }
struct Livery { c: vec3f, gloss: f32, coat: f32, glass: f32 };
// Broken windows. Position on the body -> how far inside the pane's frame (model units)
fn sideOf(q: vec2f, a: vec2f, b: vec2f) -> f32 { let e = normalize(b - a); return dot(q - a, vec2f(-e.y, e.x)); }
fn paneInside(q: vec2f, pane: i32) -> f32 {
  if (pane == 0) { return min(min(q.y - 0.685, 1.015 - q.y), (0.433 - (q.y - 0.685) * 0.2 - abs(q.x)) * 0.98); }      // windscreen
  if (pane == 1) { return min(min(q.y - 0.85, 1.007 - q.y), (0.398 - (q.y - 0.85) * 0.2 - abs(q.x)) * 0.98); }        // back
  if (pane == 2) { return min(min(q.y - 0.6, 1.015 - q.y), min(0.199 - q.x, -sideOf(q, vec2f(-0.45, 0.6), vec2f(-0.201, 1.015)))); }   // front doors
  if (pane == 3) { return -cBox(q, vec2f(0.27, 0.605), vec2f(0.69, 1.005), 0.025); }
  return -cBox(q, vec2f(0.76, 0.605), vec2f(1.24 + (1.0 - q.y) * 0.2, 1.005), 0.025);
}
// What shows through the hole: the inside of the car, a box with two rows of seats, daylight coming in by the windows opposite
fn cabin(p: vec3f, d: vec3f, amb: vec3f, day: vec3f) -> vec3f {
  let lo = vec3f(-0.5, 0.3, -0.52); let hi = vec3f(0.5, 1.04, 1.36);
  let dd = select(d, vec3f(1e-4), abs(d) < vec3f(1e-4));
  let tb = max((lo - p) / dd, (hi - p) / dd);
  let t = min(tb.x, min(tb.y, tb.z));
  let q = p + d * t;
  var c = vec3f(0.028, 0.025, 0.023) * mix(0.35, 1.0, smoothstep(0.3, 1.0, q.y));
  if (tb.x <= t) {
    let w = max(paneInside(q.zy, 2), max(paneInside(q.zy, 3), paneInside(q.zy, 4)));
    c = mix(c * amb, day * 0.42, smoothstep(0.0, 0.012, w));
  } else if (tb.z <= t && q.y > 0.68) {
    c = mix(c * amb, day * 0.42, smoothstep(0.44, 0.41, abs(q.x)));
  } else { c *= amb; }
  // seats: backrests with their headrests, seen as upright slabs
  for (var k = 0; k < 2; k++) {
    let z = select(0.98, 0.28, k == 0);
    for (var e = 0; e < 3; e++) {
      let ze = z + f32(e) * 0.045;
      let ts = (ze - p.z) / dd.z;
      if (ts <= 0.0 || ts >= t) { continue; }
      let h = p + d * ts;
      let sx = vec2f(abs(h.x) - 0.23, h.y);
      if (min(cBox(sx, vec2f(-0.16, 0.2), vec2f(0.16, 0.76), 0.05), cBox(sx, vec2f(-0.075, 0.79), vec2f(0.075, 0.91), 0.035)) < 0.0) {
        return vec3f(0.05, 0.042, 0.036) * amb * mix(0.3, 1.0, smoothstep(0.4, 0.9, h.y));
      }
    }
  }
  return c;
}
struct Broken { c: vec3f, gloss: f32, hole: f32 };      // hole: how much of the cabin shows
fn brokenPane(uv: vec2f, pane: i32, sd: f32, aa: f32) -> Broken {
  if (pane == 0) {
    // laminated windscreen: it holds together, starred around the impact, with a small hole punched through
    let hit = vec2f((mhash(vec3f(sd, 1.0, 2.0)) - 0.5) * 0.42, 0.81 + mhash(vec3f(sd, 4.0, 2.0)) * 0.1);
    let q = (uv - hit) * vec2f(1.0, 1.2);
    let r = length(q);
    let N = 19.0;
    let a = (atan2(q.y, q.x) / 6.2831853 + 0.5) * N + (mnoise(vec3f(q * 9.0, sd)) - 0.5) * 0.9;
    let sec = floor(a);
    let far = 0.12 + 0.6 * mhash(vec3f(sec, sd, 3.0));                        // some rays run to the frame, others stop
    let ray = min(fract(a) , 1.0 - fract(a)) * r * 6.2831853 / N;
    let ring = pow(max(r, 1e-4), 0.62) * 13.0 + (mhash(vec3f(sec, sd, 5.0)) - 0.5) * 0.9;     // arcs from ray to ray, tighter near the hit
    let arc = min(fract(ring), 1.0 - fract(ring)) * pow(max(r, 1e-4), 0.38) / 8.0;
    let ringOn = step(mhash(vec3f(sec, floor(ring + 0.5), sd)), 1.1 - r * 2.6);
    let wide = 0.0011 + 0.002 * exp(-r * 9.0);
    var line = max(cLine(ray, wide, aa) * (1.0 - smoothstep(far * 0.8, far, r)), cLine(arc, wide, aa) * ringOn);
    let facet = mhash(vec3f(sec, floor(ring), sd + 1.0));                      // each splinter tilts its own way
    let frost = exp(-r * 11.0) * (0.55 + 0.6 * mnoise(vec3f(uv * 130.0, sd)));
    let white = saturate(line * 0.85 + frost);
    let edge = 0.035 + 0.022 * mhash(vec3f(sec, sd, 8.0));
    return Broken(mix(vec3f(0.02, 0.024, 0.026) * (0.6 + 1.6 * facet), vec3f(0.5, 0.54, 0.55), white), mix(0.5 + 2.4 * facet, 0.4, white), 1.0 - smoothstep(edge - aa, edge + aa, r));
  }
  // tempered glass: it falls out in one go, and jagged pieces stay stuck in the frame
  let g = uv * 15.0 + vec2f(sd, sd * 0.37);
  let ci = floor(g);
  var d1 = 9.0; var d2 = 9.0; var o1 = vec2f(0.0); var k1 = false; var gone = 9.0; var id = 0.0;
  var site: array<vec2f, 25>; var kept: array<bool, 25>;
  for (var j = -2; j <= 2; j++) {
    for (var i = -2; i <= 2; i++) {
      let cc = ci + vec2f(f32(i), f32(j));
      let o = cc + 0.1 + 0.8 * vec2f(mhash(vec3f(cc, sd)), mhash(vec3f(cc.yx, sd + 3.1)));
      let su = (o - vec2f(sd, sd * 0.37)) / 15.0;
      let h = mhash(vec3f(cc, sd + 7.0));
      let low = smoothstep(0.72, 0.6, su.y) * 0.03;                               // more is left standing in the sill
      let n = (j + 2) * 5 + i + 2;
      site[n] = o;
      kept[n] = paneInside(su, pane) < 0.012 + low + 0.085 * h * h * h + 0.05 * smoothstep(0.55, 0.8, mnoise(vec3f(su * 5.0, sd)));
      let d = length(g - o);
      if (d < d1) { d2 = d1; d1 = d; o1 = o; k1 = kept[n]; id = h; } else if (d < d2) { d2 = d; }
    }
  }
  if (!k1) { return Broken(vec3f(0.0), 0.0, 1.0); }
  for (var n = 0; n < 25; n++) {                                                     // distance to the broken edge
    if (kept[n]) { continue; }
    let e = site[n] - o1;
    gone = min(gone, dot((o1 + site[n]) * 0.5 - g, e / max(length(e), 1e-4)));
  }
  gone /= 15.0;
  // crazed into small cubes, each catching the light differently
  let f = uv * 75.0; let fi = floor(f);
  var e1 = 9.0; var e2 = 9.0; var tone = 0.0;
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      let cc = fi + vec2f(f32(i), f32(j));
      let d = length(f - cc - vec2f(mhash(vec3f(cc, sd + 11.0)), mhash(vec3f(cc.yx, sd + 13.0))));
      if (d < e1) { e2 = e1; e1 = d; tone = mhash(vec3f(cc, sd + 17.0)); } else if (d < e2) { e2 = d; }
    }
  }
  let crack = cLine((e2 - e1) / 150.0, 0.0009, aa);
  let rim = 1.0 - smoothstep(0.003, 0.003 + max(aa, 0.003), gone);                  // the cut edge: thick, pale green
  var c = mix(vec3f(0.1, 0.125, 0.122) * (0.5 + 1.1 * tone), vec3f(0.42, 0.47, 0.47), crack * 0.75);
  c = mix(c, vec3f(0.5, 0.62, 0.58), rim * 0.8);
  return Broken(c, 0.5 + 2.2 * tone * tone, max(1.0 - smoothstep(0.0, aa, gone), 0.42 * (1.0 - rim) * (1.0 - crack) * step(0.35, tone)));
}
fn livery(base: vec3f, p: vec3f, n: vec3f, aa: f32) -> Livery {
  var c = base;
  var coat = 1.0;
  var gloss = 1.1;
  let ax = abs(p.x);
  let dark = vec3f(0.006, 0.006, 0.007);
  var gap = 0.0;         // panel gaps
  var glass = 0.0;       // tinted rear side windows
  var trim = 0.0;        // black plastic: handles
  if (abs(n.x) > 0.7) {
    if (ax < 0.56) {
      let q = p.zy;
      // two doors: pillars, sills and tops; the wheel arches close them
      var d = cSeg(q, vec2f(-0.47, 0.44), vec2f(-0.47, 0.6));
      d = min(d, cSeg(q, vec2f(-0.47, 0.6), vec2f(-0.215, 1.045)));
      d = min(d, cSeg(q, vec2f(-0.215, 1.045), vec2f(0.72, 1.045)));
      d = min(d, cSeg(q, vec2f(0.235, 0.335), vec2f(0.235, 1.045)));
      d = min(d, cSeg(q, vec2f(0.72, 0.46), vec2f(0.72, 1.045)));
      d = min(d, cSeg(q, vec2f(-0.32, 0.335), vec2f(0.5, 0.335)));
      if (p.x > 0.0) { d = min(d, abs(cBox(q, vec2f(1.2, 0.5), vec2f(1.3, 0.585), 0.02))); }     // fuel flap
      gap = cLine(d, 0.0045, aa);
      glass = max(cFill(cBox(q, vec2f(0.27, 0.605), vec2f(0.69, 1.005), 0.025), aa), cFill(cBox(q, vec2f(0.76, 0.605), vec2f(1.24 + (1.0 - q.y) * 0.2, 1.005), 0.025), aa));
      trim = max(cFill(cBox(q, vec2f(0.12, 0.535), vec2f(0.205, 0.558), 0.01), aa), cFill(cBox(q, vec2f(0.605, 0.535), vec2f(0.69, 0.558), 0.01), aa));
    }
  } else {
    // a pair of stripes from the nose to the tailgate
    let st = cFill(abs(ax - 0.125) - 0.065, aa) * select(1.0, cFill(0.53 - p.y, aa), n.z > 0.5);     // (they stop above the number plate)
    c = mix(c, vec3f(0.5, 0.49, 0.46), st);
    if (n.y > 0.7) {
      if (p.z < -0.5) { gap = max(cLine(ax - 0.47, 0.0045, aa), cLine(p.z + 1.0, 0.0045, aa) * step(ax, 0.47)); }        // bonnet
      else { trim = cFill(cBox(vec2f(ax, p.z), vec2f(0.39, -0.12), vec2f(0.408, 1.26), 0.008), aa); }                    // roof rails
    } else if (n.z > 0.5) {
      let q = vec2f(ax, p.y);
      gap = max(cLine(cSeg(q, vec2f(0.33, 0.35), vec2f(0.33, 0.62)), 0.0045, aa), cLine(cSeg(q, vec2f(0.0, 0.35), vec2f(0.33, 0.35)), 0.0045, aa));
      gap = max(gap, cLine(cSeg(q, vec2f(0.33, 0.62), vec2f(0.43, 0.7)), 0.0045, aa));
      // number plate
      let pl = cFill(cBox(vec2f(p.x, p.y), vec2f(-0.15, 0.4), vec2f(0.15, 0.475), 0.01), aa);
      let g = vec2f((p.x + 0.125) / 0.0357, (p.y - 0.415) / 0.045);
      let cell = floor(vec2f(g.x, g.y * 5.0));
      let on = step(0.0, g.x) * step(g.x, 7.0) * step(0.0, g.y) * step(g.y, 1.0) * step(0.2, fract(g.x))
             * step(0.35, mhash(vec3f(floor(g.x * 3.0), cell.y, 5.0))) * step(aa, 0.012);
      c = mix(c, mix(vec3f(0.5, 0.5, 0.47), vec3f(0.02), on * 0.9), pl);
      coat = 1.0 - pl * 0.7;
    }
  }
  c = mix(c, vec3f(0.02, 0.021, 0.024), glass);
  gloss = mix(gloss, 1.8, glass);
  let mat = max(gap, trim);
  c = mix(c, mix(vec3f(0.022), dark, gap), mat);
  gloss = mix(gloss, 0.3, mat);
  coat *= 1.0 - mat;
  return Livery(c, gloss, coat, glass);
}

// Soft additive glow tube (turbo light trails): bright core, edges fade out so it reads as a blur
@fragment fn fsGlow(in: VO) -> @location(0) vec4f {
  let I = inst[in.id];
  // across-ribbon gaussian (mesh y in -0.5..0.5) and a light fade at the segment ends to hide joints
  let across = exp(-pow(in.lp.y * 4.6, 2.0));
  let along = 1.0 - 0.25 * pow(abs(in.lp.x) * 2.0, 4.0);
  // only the big faces of the flat box contribute (the thin side faces would draw hard lines)
  let face = select(0.0, 0.5, abs(in.ln.z) > 0.5);
  return vec4f(I.emissive.rgb * across * along * face, 0.0);
}

@fragment fn fs(in: VO) -> @location(0) vec4f {
  let I = inst[in.id];
  let n = normalize(in.nrm);
  let v = normalize(G.camPos - in.world);
  let L = sunDir();
  var albedo = I.color.rgb * in.vcol;
  var gloss = I.color.w;
  let angAA = fwidth(atan2(in.lp.z, in.lp.y));   // derivatives must be taken in uniform control flow
  let bodyAA = max(length(dpdx(in.lp)), length(dpdy(in.lp)));
  var coat = 0.0;       // varnish over the paint
  if (I.emissive.w > 1.5 && I.emissive.w < 2.5) {
    // Tire: directional chevron tread blocks with circumferential grooves on the running surface,
    // sidewall with shoulder ring and raised lettering; a little road dust everywhere
    let ang = atan2(in.lp.z, in.lp.y);
    let r = length(in.lp.yz);
    let v = in.lp.x - 0.2;
    let aw = min(angAA, 0.5) * 30.0 / 6.2831853 + 0.02;
    if (abs(in.ln.x) < 0.6) {
      let a = ang / 6.2831853 * 30.0 + abs(v) * 7.0;
      let blk = fract(a);
      var groove = 1.0 - smoothstep(0.0, aw, blk) * (1.0 - smoothstep(0.78, 0.78 + aw, blk));
      groove = max(groove, 1.0 - smoothstep(0.004, 0.009, abs(abs(v) - 0.032)));     // circumferential grooves
      let sipe = (1.0 - smoothstep(0.0, 0.012, abs(fract(a * 2.0 + 0.5) - 0.5))) * step(abs(v), 0.07) * 0.5;
      groove = max(groove, sipe);
      albedo = albedo * mix(1.25, 0.3, groove) * (0.9 + 0.2 * fract(sin(floor(a) * 12.9898) * 43758.5));
      gloss *= mix(0.8, 0.1, groove);
    } else {
      let ring = (1.0 - smoothstep(0.004, 0.008, abs(r - 0.265))) + (1.0 - smoothstep(0.003, 0.006, abs(r - 0.215)));
      let seg = floor(ang * 24.0);
      let letters = step(0.226, r) * step(r, 0.252) * step(0.35, fract(sin(seg * 7.13 + floor(r * 160.0) * 3.1) * 43758.5))
                  * step(0.2, fract(ang * 24.0)) * step(abs(sin(ang)), 0.55);
      albedo = albedo * (1.0 + 0.9 * ring + 1.6 * letters);
    }
    albedo = mix(albedo, vec3f(0.085, 0.072, 0.058), 0.28 * smoothstep(0.18, 0.3, r));          // road dust
  } else if (I.emissive.w > 2.5 && I.emissive.w < 3.5) {
    // Alloy rim (flat disc in the model): 6 spokes, deep dark gaps (brake behind), polished lip,
    // center cap with lug nuts; brake dust darkens it a little
    let ang = atan2(in.lp.z, in.lp.y);
    let r = length(in.lp.yz);
    let sp = abs(fract(ang / 6.2831853 * 6.0) - 0.5) * 2.0;           // 0 at spoke center, 1 between
    let spokeW = mix(0.28, 0.5, smoothstep(0.17, 0.08, r));            // spokes widen toward the hub
    let spoke = 1.0 - smoothstep(spokeW - 0.06, spokeW + 0.06, sp);
    let lip = smoothstep(0.163, 0.168, r);
    let cap = 1.0 - smoothstep(0.052, 0.058, r);
    let lug = 1.0 - smoothstep(0.009, 0.013, length(vec2f(r - 0.075, 0.0)) + (1.0 - smoothstep(0.85, 1.0, cos(ang * 5.0))) * 0.05);
    var metal = vec3f(0.11, 0.11, 0.115);
    var rc = mix(vec3f(0.006, 0.006, 0.007), metal, max(spoke, max(lip, cap)));
    rc = mix(rc, vec3f(0.2, 0.2, 0.21), lip * 0.8);
    rc = mix(rc, vec3f(0.03, 0.03, 0.032), cap * 0.7);
    rc = mix(rc, vec3f(0.22, 0.22, 0.23), lug);
    albedo = rc * (0.9 + 0.1 * smoothstep(0.1, 0.18, r));
    gloss = mix(0.05, 1.0, max(spoke, lip) * (1.0 - cap * 0.5));
  }
  var glassEmitOff = false;
  var pglass = 0.0;     // tinted glass drawn on the paint
  var hole = 0.0;       // broken window: the cabin shows through
  if (I.emissive.w > 1.15 && I.emissive.w < 1.4) {
    // Car window. Panes by mesh-space facing: 1 front (-z), 2 rear (+z), 4 side -x, 8 side +x.
    // A broken pane: most of the glass is gone (dark cabin behind), a ring of crazed tempered-glass
    // shards hangs on in the frame, with bright crack lines.
    glassEmitOff = true;
    let mask = u32(I.emissive.x + 0.5);
    let ln = in.ln;
    var bit = 0u;
    var uv = vec2f(0.0);
    if (abs(ln.z) >= abs(ln.x)) { bit = select(2u, 1u, ln.z < 0.0); uv = in.lp.xy; }
    else { bit = select(8u, 4u, ln.x < 0.0); uv = in.lp.zy; }
    if ((mask & bit) != 0u && ln.y < 0.9) {                 // (not the sunroof)
      let bp = brokenPane(uv, select(select(2, 1, bit == 2u), 0, bit == 1u), f32(bit) * 3.7 + I.emissive.y, bodyAA);
      albedo = bp.c; gloss = bp.gloss; hole = bp.hole;
    }
  }
  let painted = abs(I.color.w - 1.1) < 0.01;
  if (I.emissive.w > 3.5 && painted) {
    // roof hatch doors (4: right, 5: left): the stripes run over them
    let sd = select(1.0, -1.0, I.emissive.w > 4.5);
    let lv = livery(albedo, vec3f(sd * 0.155 + in.lp.x * 0.31, 1.1, -0.3), vec3f(0.0, 1.0, 0.0), bodyAA * 0.4);
    albedo = lv.c; gloss = lv.gloss; coat = lv.coat;
  }
  if (abs(I.emissive.w - 1.0) < 0.5 && !glassEmitOff) {
    if (painted) {
      let lv = livery(albedo, in.lp, in.ln, bodyAA);
      albedo = lv.c; gloss = lv.gloss; coat = lv.coat;
      // the rear side windows are part of the paint: they break with the door's (x = broken panes, not a glow)
      glassEmitOff = true; pglass = lv.glass;
      let bit = select(8u, 4u, in.ln.x < 0.0);
      if (lv.glass > 0.01 && (u32(I.emissive.x + 0.5) & bit) != 0u) {
        let bp = brokenPane(in.lp.zy, select(4, 3, in.lp.z < 0.72), f32(bit) * 3.7 + I.emissive.y, bodyAA);
        albedo = mix(albedo, bp.c, lv.glass); gloss = mix(gloss, bp.gloss, lv.glass); coat *= 1.0 - lv.glass; hole = bp.hole * lv.glass;
      }
    } else if (abs(I.color.w - 0.35) < 0.01) {
      // moulded plastic: a fine grain, and slats in the grille
      albedo *= 0.8 + 0.4 * mix(mnoise(in.lp * 170.0), 0.5, saturate(bodyAA * 170.0 - 0.3));
      if (in.ln.z < -0.5 && abs(in.lp.x) < 0.2 && in.lp.y > 0.31 && in.lp.y < 0.46) {
        albedo *= mix(mix(0.2, 1.7, smoothstep(0.35, 0.65, abs(fract((in.lp.y - 0.31) / 0.03) - 0.5) * 2.0)), 0.95, smoothstep(0.008, 0.02, bodyAA));
      }
    }
    // road dust: thrown up from the wheels, thick on the sills, gone by the windows
    if (I.color.w < 1.15 && I.color.w > 0.3) {
      let q = in.lp;
      let wheel = min(length(q.zy - vec2f(-0.4, 0.3)), length(q.zy - vec2f(1.15, 0.3)));
      let film = smoothstep(0.62, 0.25, q.y + (mnoise(q * 7.0) - 0.5) * 0.22) * 0.42 + (1.0 - smoothstep(0.05, 0.38, wheel)) * 0.22 * smoothstep(0.7, 0.4, q.y);
      let dust = saturate(film * (0.65 + 0.7 * mnoise(q * vec3f(26.0, 19.0, 26.0))));
      albedo = mix(albedo, vec3f(0.16, 0.115, 0.072), dust);
      gloss *= 1.0 - dust * 0.8;
      coat *= 1.0 - dust;
    }
    // Crash damage on the paint: around every dent the paint is scratched to bare metal, chipped
    // down to grey primer and smudged with dirt and soot; the whole body gets grimier as health drops.
    let p = in.lp;
    var dmg = 0.0;
    var sdir = vec3f(1.0, 0.0, 0.0);
    let nd = i32(D.count.x);
    for (var i = 0; i < 24; i++) {
      if (i >= nd) { break; }
      let c = D.c[i];
      let k = D.k[i].xyz;
      let d = length(p - c.xyz) / (c.w * 0.95);
      let w = (1.0 - smoothstep(0.2, 1.0, d)) * saturate(length(k) * 3.0 + 0.2);
      if (w > dmg) { dmg = w; sdir = normalize(cross(k + vec3f(1e-4, 0.0, 0.0), vec3f(0.0, 1.0, 0.0)) + vec3f(0.0, 0.25, 0.0)); }
    }
    dmg *= 1.0 - pglass;
    let gdm = D.count.y * (1.0 - pglass);
    let nz = mnoise(p * 9.0) * 0.6 + mnoise(p * 23.0) * 0.4;
    // chipped paint: blotches eat into the paint where damage is high
    let chip = smoothstep(0.72, 0.78, nz + dmg * 0.4 - 0.12);
    albedo = mix(albedo, mix(vec3f(0.11, 0.11, 0.105), vec3f(0.09, 0.045, 0.02), smoothstep(0.75, 0.9, nz)), chip * step(0.05, dmg));
    // scratches: thin parallel streaks along the slide direction, bright bare metal
    let along = dot(p, sdir) * 60.0;
    let across = dot(p, normalize(cross(sdir, in.ln + vec3f(0.0, 1e-3, 0.0)))) * 140.0;
    let streak = (1.0 - smoothstep(0.0, 0.09, abs(fract(across + mnoise(p * 4.0) * 3.0) - 0.5) - 0.38))
               * smoothstep(0.35, 0.65, mnoise(vec3f(along * 0.15, across * 0.02, 0.0) + p * 3.0));
    let scr = streak * smoothstep(0.35, 0.8, dmg);
    albedo = mix(albedo, vec3f(0.2, 0.2, 0.21), scr * 0.6);
    gloss = mix(gloss, 0.7, scr * 0.6);
    // dirt and soot: around impacts and, with overall damage, everywhere (more toward the bottom)
    let grime = saturate(dmg * 0.4 * nz * 1.3 + gdm * (0.12 + 0.3 * smoothstep(0.2, -0.2, p.y)) * smoothstep(0.35, 0.75, nz));
    albedo = mix(albedo, vec3f(0.05, 0.042, 0.034), grime);
    gloss *= 1.0 - grime * 0.8 - chip * 0.5;
    coat *= (1.0 - grime) * (1.0 - chip * step(0.05, dmg)) * (1.0 - scr * 0.6);
  }
  let ndl = max(dot(n, L), 0.0);
  let land = mix(terrainShade(in.world.xz), vec2f(1.0), saturate(G.sky2.w * 0.5));     // (above the ground's shadow once it flies)
  let sunCol = G.sky1.xyz * land.x * objShadow(in.world, n);
  var c = albedo * (sunCol * ndl + ambientLight(n) * land.y);
  c += albedo * explosionLight(in.world, n, 0.0);
  // Clear-coat: sun highlight + sky reflection with Fresnel
  let hv = normalize(L + v);
  let spec = pow(max(dot(n, hv), 0.0), 40.0) * ndl;
  let fres = pow(1.0 - max(dot(n, v), 0.0), 5.0);
  let r = reflect(-v, n);
  // the paint mirrors the sky above the horizon and the ground below it
  let gnd = vec3f(0.24, 0.17, 0.105) * (G.sky1.xyz * max(L.y, 0.0) * land.x + G.sky2.xyz);
  let env = mix(gnd, mix(G.sky3.xyz * 0.8, G.sky4.xyz, pow(saturate(r.y), 0.5)), smoothstep(-0.06, 0.06, r.y));
  c += (sunCol * spec * 0.16 + env * land.y * (0.025 + 0.24 * fres)) * gloss;   // satin, not mirror
  if (coat > 0.0) {
    // varnish: a tight sun highlight, a clearer mirror at grazing angles, and tiny metal flakes that catch the sun close up
    let nh = max(dot(n, hv), 0.0);
    let flake = pow(mhash(floor(in.lp * 260.0)), 24.0) * (1.0 - smoothstep(0.002, 0.005, bodyAA));
    c += coat * (sunCol * (pow(nh, 260.0) * 0.45 + flake * pow(nh, 6.0) * 0.5) * ndl + env * land.y * (0.03 + 0.3 * fres));
  }
  if (!glassEmitOff && I.emissive.w < 3.5) { c += I.emissive.rgb; }
  if (hole > 0.0) {
    let ld = normalize(vec3f(dot(I.model[0].xyz, -v), dot(I.model[1].xyz, -v), dot(I.model[2].xyz, -v)));
    let behind = mix(gnd, mix(G.sky3.xyz * 0.8, G.sky4.xyz, pow(saturate(-v.y), 0.5)), smoothstep(-0.06, 0.06, -v.y));
    c = mix(c, cabin(in.lp, ld, G.sky2.xyz + G.sky1.xyz * 0.12 + explosionLight(in.world, n, 0.0) * 0.5, behind), hole);
  }
  let dist = length(in.world - G.camPos);
  return vec4f(aerial(c, in.world, dist), 1.0);
}
`;

  // the meshes as the sun sees them (depth only)
  const meshShadow = mesh.split('// Soft additive glow tube')[0].replaceAll('o.pos = G.viewProj *', 'o.pos = SM.vp *');
  window.SHADERS = { sunShade, meshShadow, simulate, sky, ground, crater, rut, skid, print, shiftT, bake, shiftH, shift3D, mesh, particles, plume, rocks, waves, shiftW, grassBuild, grassDraw, bloom, composite, lib: { COMMON, LIGHTING, FULLSCREEN_VS, CLOUDS, HEIGHT } };
})();
