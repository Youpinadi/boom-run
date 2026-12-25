// "Boom Run": third-person car game on top of the explosion sim.
// Drive, watch the red warning rings, and stay out of the blast.
window.createGame = function createGame(api) {
  'use strict';

  const MAX_BOMBS = 8;         // must match the warnings array size in the shaders
  // Car model: Kenney "SUV Luxury" (CC0). Model units -> meters, model faces -Z.
  const K = 0.78;                        // overall car size factor (1 = the previous, bigger car)
  const CAR_SCALE = 1.2 * K;

  // ---- Rigid-body vehicle (raycast suspension). car.pos is the center of mass.
  const MASS = 1000;
  const COM_Y = 0.55 * K;                    // center of mass above the model's ground plane
  // Look: bigger wheels on a wider track, body squashed for a lower profile
  const WS = 1.12;                           // wheel scale
  const TRACK = 0.05;                        // extra track width per side (model units)
  const BODY_SY = 0.84;                      // body height scale, about the axle line (model y = 0.3)
  const BODY_UP = 0.05;                      // body raised (model units) so the arches clear the bigger wheels
  const WHEEL_R = 0.3 * CAR_SCALE * WS;
  const REST = 0.52 * K;                     // suspension length at full droop (long travel)
  const STATIC = 0.27 * K;                   // suspension length when parked (wheels where the model has them)
  const K_SPRING = MASS * 9.81 / 4 / (REST - STATIC);
  const C_DAMP = 2 * Math.sqrt(K_SPRING * MASS / 4) * 0.8;   // well damped: settles, doesn't bounce
  const K_ANTIROLL = 11000;
  const MU = 1.35;                       // tire grip
  // Box inertia (pitch, yaw, roll) of a 1.8 x 1.4 x 3.4 m body, a bit heavier for stability
  const INERTIA = [MASS / 12 * (1.96 + 11.56) * 1.2 * K * K, MASS / 12 * (3.24 + 11.56) * 1.2 * K * K, MASS / 12 * (3.24 + 1.96) * 1.2 * K * K];

  const rand = (a, b) => a + Math.random() * (b - a);

  // The road (mirror of roadX / roadDX / roadSD in the shaders)
  // mirrors the WGSL road (same per-world phases, see TERRAIN in shaders.js)
  const TR = window.TERRAIN;
  const ROAD_HW = 3.6, ROAD_X0 = +TR.x0.toFixed(5);
  const P0 = +TR.ph[0].toFixed(5), P1 = +TR.ph[1].toFixed(5), P2 = +TR.ph[2].toFixed(5);
  const roadX = (z) => 140 * Math.sin(z * 0.0021 + P0) + 45 * Math.sin(z * 0.0067 + P1) + 12 * Math.sin(z * 0.019 + P2) - ROAD_X0;
  const roadDX = (z) => 0.294 * Math.cos(z * 0.0021 + P0) + 0.3015 * Math.cos(z * 0.0067 + P1) + 0.228 * Math.cos(z * 0.019 + P2);
  // two side roads ~430 m either side (mirror of roadXi / roadDXi in the shaders)
  const Q1 = +(TR.ph[0] * 1.7 + 1.3).toFixed(5), Q2 = +(TR.ph[1] * 2.3 + 0.7).toFixed(5), Q3 = +(TR.ph[2] * 1.3 + 4.2).toFixed(5), Q4 = +(TR.ph[0] * 0.9 + 2.1).toFixed(5);
  const roadX1 = (z) => 430 + 95 * Math.sin(z * 0.0026 + Q1) + 30 * Math.sin(z * 0.0081 + Q2) - ROAD_X0;
  const roadDX1 = (z) => 0.247 * Math.cos(z * 0.0026 + Q1) + 0.243 * Math.cos(z * 0.0081 + Q2);
  const roadX2 = (z) => -430 + 95 * Math.sin(z * 0.0024 + Q3) + 30 * Math.sin(z * 0.0077 + Q4) - ROAD_X0;
  const roadDX2 = (z) => 0.228 * Math.cos(z * 0.0024 + Q3) + 0.231 * Math.cos(z * 0.0077 + Q4);
  const mainRoadSD = (x, z) => (x - roadX(z)) / Math.sqrt(1 + roadDX(z) ** 2);
  // signed distance across the nearest road
  const roadSD = (x, z) => {
    const s0 = mainRoadSD(x, z);
    if (Math.abs(x - roadX(z)) < 100) return s0;
    const side = x > roadX(z);
    const s1 = side ? (x - roadX1(z)) / Math.sqrt(1 + roadDX1(z) ** 2) : (x - roadX2(z)) / Math.sqrt(1 + roadDX2(z) ** 2);
    return Math.abs(s0) < Math.abs(s1) ? s0 : s1;
  };
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const sstepJ = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

  // ---------------------------------------------------------------------------
  // Small vector / quaternion helpers (quaternions are [x, y, z, w])
  // ---------------------------------------------------------------------------
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const len = (a) => Math.hypot(a[0], a[1], a[2]);
  const norm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  const qAxis = (ax, ang) => { const s = Math.sin(ang / 2); return [ax[0] * s, ax[1] * s, ax[2] * s, Math.cos(ang / 2)]; };
  const qMul = (a, b) => [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
  const qNorm = (q) => { const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1; return [q[0] / l, q[1] / l, q[2] / l, q[3] / l]; };
  function qRot(q, v) {
    const u = [q[0], q[1], q[2]];
    const t = cross(u, v).map((x, i) => 2 * x);
    const c = cross(u, t);
    return [v[0] + q[3] * t[0] + c[0], v[1] + q[3] * t[1] + c[1], v[2] + q[3] * t[2] + c[2]];
  }
  // Column-major translate * rotate * scale
  function trs(t, q, s) {
    const [x, y, z, w] = q;
    const xx = x * x, yy = y * y, zz = z * z, xy = x * y, xz = x * z, yz = y * z, wx = w * x, wy = w * y, wz = w * z;
    return new Float32Array([
      (1 - 2 * (yy + zz)) * s[0], 2 * (xy + wz) * s[0], 2 * (xz - wy) * s[0], 0,
      2 * (xy - wz) * s[1], (1 - 2 * (xx + zz)) * s[1], 2 * (yz + wx) * s[1], 0,
      2 * (xz + wy) * s[2], 2 * (yz - wx) * s[2], (1 - 2 * (xx + yy)) * s[2], 0,
      t[0], t[1], t[2], 1,
    ]);
  }
  const Q_ID = [0, 0, 0, 1];

  // ---------------------------------------------------------------------------
  // DOM
  // ---------------------------------------------------------------------------
  const $ = (id) => document.getElementById(id);
  const hudEl = $('hud'), overlay = $('overlay');
  const hudScore = $('hudScore'), hudBest = $('hudBest');
  const hudPopup = $('hudPopup');
  $('dashSlot').appendChild(window.Dash.root);
  { const k = document.querySelector('#hud .hud-keys'); if (k) { window.Dash.keys.innerHTML = k.innerHTML.split(' · ').join('<br>'); k.remove(); } }
  let odoKm = 0;
  const hudBal = $('hudBal'), hudBalNeedle = $('hudBalNeedle');

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------
  const keys = {};
  const state = {
    mode: 'menu',           // menu | playing | dead
    t: 0,
    score: 0,
    bonus: 0,
    best: (() => { try { return +(localStorage.getItem('boomrun-best') || 0); } catch (_) { return 0; } })(),
    health: 100,
    bombs: [],
    spawnTimer: 2,
    farTimer: 3,
    missiles: [],
    fireCooldown: 0,
    launcher: 1,
    deadTimer: 0,
    attractTimer: 1.5,
    popupTimer: 0,
  };
  let car = {
    pos: [0, 0, -12], vel: [0, 0, 0], q: Q_ID.slice(), angVel: [0, 0, 0],
    grounded: true, steer: 0, steerAngle: 0, flippedTime: 0, contacts: 0,
    braking: false, dead: false, heading: [0, 0, 1], groundH: 0,
    camEye: null, camTarget: null, camDist: 7.5, camDir: [0, 0, 1],
    boost: 100, boosting: false,
    air: null,           // current jump: { t, pitch, yaw, roll }
  };

  // Wheels and collision hull, derived from the model's wheel nodes (model faces -Z, rotated 180°)
  const makeWheels = () => api.carModel.filter((n) => n.name.startsWith('wheel')).map((n) => {
    const nt = [n.t[0] + Math.sign(n.t[0]) * TRACK, n.t[1], n.t[2]];
    const ns = [n.s[0] * WS, n.s[1] * WS, n.s[2] * WS];
    const cx = nt[0] + ns[0] * 0.2, cy = nt[1], cz = nt[2];   // wheel mesh spans x 0.1..0.3 in its node
    const center = [-cx * CAR_SCALE, cy * CAR_SCALE - COM_Y, -cz * CAR_SCALE];
    return {
      name: n.name, front: n.name.includes('front'), left: center[0] > 0, nt, ns,
      hard: [center[0], center[1] + STATIC, center[2]],          // suspension top mount
      len: STATIC, contact: false, spin: 0, load: 0,
    };
  });
  let wheels = makeWheels();
  // physicsStep runs on `car`/`wheels`; the CPU rival swaps its own in (SIM_AI) and drives with AIN
  let SIM_AI = false;
  const AIN = { gas: false, brake: false, hand: false, steer: 0, boost: false };
  const HULL = [];
  const sqY = (y) => (y > 0.36 ? 0.36 + BODY_SY * (y - 0.36) : y) + BODY_UP * 1.2;   // the squashed, raised body's heights
  for (const x of [-0.82, 0.82]) for (const z of [-1.62, 1.62]) for (const y of [0.32, 1.5]) HULL.push([x * K, sqY(y) * K - COM_Y, z * K]);
  HULL.push([0, sqY(1.55) * K - COM_Y, 0], [0, 0.3 * K - COM_Y, 1.7 * K], [0, 0.3 * K - COM_Y, -1.7 * K], [0.85 * K, sqY(0.9) * K - COM_Y, 0], [-0.85 * K, sqY(0.9) * K - COM_Y, 0]);
  const HULL_BODY = HULL.length;             // body points; the rest are wheel bump stops (gone once the wheels tear off)
  for (const w of wheels) HULL.push([w.hard[0], w.hard[1] - 0.06 - WHEEL_R, w.hard[2]]);   // bump stops

  // ---------------------------------------------------------------------------
  // Body damage: dents pushed into the (subdivided) body mesh by blasts and crashes
  // ---------------------------------------------------------------------------
  const BODY = api.carModel.find((n) => n.name === 'body') || { t: [0, 0, 0] };
  const dents = [];
  let lastDmg = -1;
  let dentsDirty = true;
  // car-local (COM frame, meters) -> body mesh space (model units, model faces -Z)
  const toBody = (v) => [-v[0] / CAR_SCALE - BODY.t[0], (v[1] + COM_Y) / CAR_SCALE - BODY.t[1], -v[2] / CAR_SCALE - BODY.t[2]];
  const dirToBody = (d) => [-d[0], d[1], -d[2]];
  // Body box in car-local space (meters)
  const BOX_C = [0, 0.35 * K, 0], BOX_H = [0.88 * K, 0.64 * K, 1.66 * K];
  // Windows: 1 front, 2 rear, 4 / 8 the two sides (bits match the mesh shader)
  function paneFor(localDir) {
    const m = dirToBody(norm(localDir));          // mesh space: front is -z
    if (Math.abs(m[2]) >= Math.abs(m[0])) return m[2] < 0 ? 1 : 2;
    return m[0] < 0 ? 4 : 8;
  }
  function breakGlass(bit) {
    if ((car.glassMask || 0) & bit) return;
    car.glassMask = (car.glassMask || 0) | bit;
    if (car.glassSeed === undefined) car.glassSeed = Math.random() * 50;
    // a burst of glinting shards from that pane, and the crash of breaking glass
    const dirL = bit === 1 ? [0, 0.35, 1] : bit === 2 ? [0, 0.35, -1] : bit === 4 ? [1, 0.4, 0] : [-1, 0.4, 0];
    const c = add(car.pos, qRot(car.q, [dirL[0] * 0.75 * K, 0.75 * K, dirL[2] * 1.0 * K]));
    const dw = qRot(car.q, norm(dirL));
    for (let i = 0; i < 40; i++) {
      const sp = rand(1.5, 5);
      api.spawnGlass(c[0] + rand(-0.4, 0.4), c[1] + rand(-0.2, 0.25), c[2] + rand(-0.4, 0.4),
        car.vel[0] * 0.8 + dw[0] * sp + rand(-1.5, 1.5), car.vel[1] * 0.5 + dw[1] * sp + rand(0, 2.5), car.vel[2] * 0.8 + dw[2] * sp + rand(-1.5, 1.5));
    }
    glassSmash();
  }
  function addDent(localDir, depth, radius) {
    // a hard enough hit breaks the window on that side (roof hits: the nearest side or the windshield)
    if (depth > 0.17) {
      const ld = norm(localDir);
      const flat = Math.hypot(ld[0], ld[2]);
      if (flat > 0.35) breakGlass(paneFor(ld));
      else if (depth > 0.24) breakGlass([1, 2, 4, 8][Math.floor(Math.random() * 4)]);
    }
    // Point on the body surface facing localDir
    const d = norm(localDir);
    let t = Infinity;
    for (let i = 0; i < 3; i++) if (Math.abs(d[i]) > 1e-4) t = Math.min(t, BOX_H[i] / Math.abs(d[i]));
    const hitL = add(BOX_C, scale(d, t * 0.98));
    const c = toBody(hitL);
    const inward = dirToBody(scale(d, -1));
    const r = radius / CAR_SCALE, dep = depth / CAR_SCALE;
    // Merge with a nearby dent instead of stacking dozens
    for (const e of dents) {
      if (Math.hypot(e.c[0] - c[0], e.c[1] - c[1], e.c[2] - c[2]) < e.r * 0.5) {
        const total = Math.min((car.dead ? 0.8 : 0.5) / CAR_SCALE, len(e.k) + dep * 0.8);
        e.k = scale(norm(add(e.k, scale(inward, dep))), total);
        e.r = Math.min(1.3 / CAR_SCALE, Math.max(e.r, r * 1.05));
        dentsDirty = true;
        return;
      }
    }
    dents.push({ c, r, k: scale(inward, Math.min(dep, (car.dead ? 0.8 : 0.5) / CAR_SCALE)) });
    if (dents.length > 24) dents.shift();
    dentsDirty = true;
  }
  function dentFromWorld(px, py, pz, severity) {
    const local = qRot(qConj(car.q), sub([px, py, pz], car.pos));
    addDent(sub(local, BOX_C), 0.06 + 0.26 * severity, 0.55 + 0.55 * severity);
  }
  function clearDents() { dents.length = 0; dentsDirty = true; car.glassMask = 0; car.glassSeed = undefined; }
  // Total wreck: the shell folds in over ~half a second. Nose and tail crushed, roof caved, sides pushed in,
  // with an uneven, buckled look (deep overlapping dents, more on the side that took the hit).
  function crumpleBody(hitDir) {
    const hd = hitDir ? norm(qRot(qConj(car.q), hitDir)) : null;
    const spots = [];
    for (const z of [-1, 1]) for (const x of [-0.6, 0, 0.6]) spots.push([x, rand(-0.2, 0.4), z]);                // nose & tail
    for (const z of [-0.5, 0.2, 0.7]) spots.push([rand(-0.3, 0.3), 1, z]);                                     // roof
    for (const x of [-1, 1]) for (const z of [-0.6, 0, 0.6]) spots.push([x, rand(-0.2, 0.5), z]);               // doors
    for (const z of [-0.7, 0.05, 0.75]) spots.push([rand(-0.5, 0.5), -1, z]);                                  // floor pan buckles up
    spots.sort(() => Math.random() - 0.5);
    [1, 2, 4, 8].forEach((bit, i) => setTimeout(() => breakGlass(bit), 40 + i * 90 + Math.random() * 60));   // every window goes
    spots.forEach((d, i) => {
      setTimeout(() => {
        const bias = hd ? 0.6 + 0.8 * Math.max(0, dot(norm(d), hd)) : 1;                    // deeper where it was hit
        addDent(d, rand(0.25, 0.45) * bias, rand(0.7, 1.15));
      }, 30 + i * 28);
    });
  }

  function placeCar(x, z, yaw) {
    car.pos = [x, api.heightAt(x, z) + COM_Y + 0.05, z];
    for (const w of wheels) { w.len = STATIC; w.contact = false; }
    car.vel = [0, 0, 0];
    car.angVel = [0, 0, 0];
    car.q = qAxis([0, 1, 0], yaw);
    car.dead = false;
    car.flippedTime = 0;
    car.steer = 0;
    car.air = null;
    car.loop = null;
    car.heading = [Math.sin(yaw), 0, Math.cos(yaw)];
    car.camDir = car.heading.slice();
  }
  placeCar(roadX(-12), -12, Math.atan2(roadDX(-12), 1));

  // ---------------------------------------------------------------------------
  // Input
  // ---------------------------------------------------------------------------
  // Game controller (standard layout, Xbox names): RT gas, LT brake, left stick or d-pad steer, A boost,
  // B handbrake, X or RB missile, LB slow motion (hold), Y repair, Start start / back on the wheels.
  // It writes to the same state as the touch buttons, only when something changes, so it can share with them.
  const padWas = {};
  let padGp = null;
  function pollPad() {
    const all = navigator.getGamepads ? [...navigator.getGamepads()].filter((p) => p && p.connected && p.axes.length >= 2) : [];
    const gp = all.find((p) => p.mapping === 'standard') || all[0] || null;
    if (gp && !padGp && state.mode === 'playing') popup('CONTROLLER ON');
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
  function rumble(strong, weak, ms) {
    const v = padGp && padGp.vibrationActuator;
    if (!v || !v.playEffect || strong + weak < 0.05) return;
    try { const p = v.playEffect('dual-rumble', { duration: ms, strongMagnitude: clamp(strong, 0, 1), weakMagnitude: clamp(weak, 0, 1) }); if (p && p.catch) p.catch(() => {}); } catch (_) { /* no rumble on this pad */ }
  }
  const isDrive = (k) => ['arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'w', 'a', 's', 'd', 'z', 'q', ' ', 'shift'].includes(k);
  const TAU = Math.PI * 2;
  window.addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase();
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
  window.addEventListener('keyup', (e) => { const k = e.key.toLowerCase(); keys[k] = false; if (k === 'enter') state.cineRelease = true; });
  window.addEventListener('blur', () => { for (const k in keys) keys[k] = false; });
  $('startBtn').addEventListener('click', () => { api.ensureAudio(); start(); });

  const down = (...ks) => ks.some((k) => keys[k]);
  let mouseFire = false;
  document.getElementById('scene').addEventListener('pointerdown', (e) => {
    if (state.mode === 'playing' && e.pointerType === 'mouse' && e.button === 0) mouseFire = true;
  });
  window.addEventListener('pointerup', (e) => { if (e.pointerType === 'mouse') mouseFire = false; });

  // ---------------------------------------------------------------------------
  // Touch controls (phones): analog steering pad on the left, pedals and buttons on the right
  // ---------------------------------------------------------------------------
  const touch = { steer: 0, gas: false, brake: false, hand: false, boost: false, fire: false };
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

  // ---------------------------------------------------------------------------
  // Flow
  // ---------------------------------------------------------------------------
  function start() {
    api.clearScene();
    state.mode = 'playing';
    state.t = 0;
    state.score = 0;
    state.bonus = 0;
    state.health = 100;
    state.bombs = [];
    state.missiles = [];
    state.jump = null;
    clearDents();
    loose.length = 0;
    state.recentBooms = [];
    car.wheelsOff = false; car.detachQ = null; car.offWheels = null; car.ubOff = null; car.shed = null;
    state.spawnTimer = 1.2;
    car.boost = 100;
    placeCar(car.pos[0], car.pos[2], Math.atan2(car.heading[0], car.heading[2]));
    car.camEye = null;
    overlay.hidden = true;
    hudEl.hidden = false;
    startEngine();
  }

  // R: put the car back on its wheels and fully repair it (also brings a wreck back, keeping the run going).
  // It never changes the car's speed: upright or in mid-air, only the bodywork is repaired and the driving
  // goes on; overturned, it turns back onto its wheels while still moving along.
  function repairCar() {
    if (car.healT > 0) return;
    car.healFrom = { dents: dents.map((e) => ({ c: e.c.slice(), r: e.r, k: e.k.slice() })), health: Math.max(0, state.health),
      q0: car.q.slice(), p0: car.pos.slice(), v0: [car.vel[0], 0, car.vel[2]] };
    const high = car.pos[1] - COM_Y - api.heightAt(car.pos[0], car.pos[2]) > 1.2;
    const poseOk = !car.dead && (high || qRot(car.q, [0, 1, 0])[1] > 0.6);
    state.health = 100;
    loose.length = 0;
    car.wheelsOff = false; car.detachQ = null; car.offWheels = null; car.ubOff = null; car.shed = null;
    car.landSoft = 0;
    if (state.mode !== 'playing') {
      state.mode = 'playing';
      overlay.hidden = true;
      hudEl.hidden = false;
      startEngine();
    }
    // target pose: upright, same heading, resting on the ground
    const f = car.heading, yaw = Math.atan2(f[0], f[2]);
    car.healFrom.q1 = qAxis([0, 1, 0], yaw);
    car.healFrom.yaw = yaw;
    car.healFrom.placed = poseOk;
    car.healT = poseOk ? REP_DENT + REP_MARKS : HEAL_T;
    popup('REPAIRING');
  }

  function toMenu() {
    state.mode = 'menu';
    state.bombs = [];
    hudEl.hidden = true;
    stopEngine();
    showOverlay('menu');
  }

  function gameOver() {
    const final = Math.floor(state.score);
    const record = final > state.best;
    if (record) {
      state.best = final;
      try { localStorage.setItem('boomrun-best', String(final)); } catch (_) { /* storage unavailable */ }
    }
    popup(record ? `NEW RECORD  ${final}` : `SCORE ${final}`);
  }

  function showOverlay(kind, final = 0, record = false) {
    overlay.hidden = false;
    $('ovTitle').textContent = kind === 'menu' ? 'BOOM RUN' : 'WRECKED';
    $('ovText').innerHTML = kind === 'menu'
      ? 'Drive through a battlefield of <b>explosions</b>.<br>Fire <b>missiles</b> (F / click), hit the <b>ramps</b> at speed<br>for airtime and stunt points.'
      : `Score <b>${final}</b>${record ? ' · <span class="rec">new record!</span>' : ''}<br>Best ${state.best} · survived ${state.t.toFixed(1)} s`;
    $('startBtn').textContent = api.mobile ? (kind === 'menu' ? 'Tap to start' : 'Retry') : (kind === 'menu' ? 'Start (Enter)' : 'Retry (Enter)');
  }

  function popup(text) {
    hudPopup.textContent = text;
    hudPopup.classList.remove('show');
    void hudPopup.offsetWidth; // restart the CSS animation
    hudPopup.classList.add('show');
  }

  function resetUpright() {
    const f = car.heading;
    placeCar(car.pos[0], car.pos[2], Math.atan2(f[0], f[2]));
    car.pos[1] += 0.8;
  }

  // ---------------------------------------------------------------------------
  // Bombs
  // ---------------------------------------------------------------------------
  function difficulty() {
    const t = state.t;
    return {
      interval: Math.max(1.1, 3.0 - t * 0.015),
      fuse: Math.max(1.5, 3.1 - t * 0.012),
    };
  }

  // Random show explosions: varied types, at a comfortable distance, mostly in view (no targets, no damage)
  const SHOW_TYPES = [
    ['highExplosive', 0.155, [0.8, 1.3]], ['fireball', 0.135, [0.9, 1.4]], ['thermobaric', 0.07, [0.7, 1.0]],
    ['airburst', 0.07, [0.8, 1.2]], ['cluster', 0.025, [0.8, 1.1]], ['napalm', 0.025, [0.8, 1.2]], ['mushroom', 0.06, [0.6, 0.9]],
    ['dirtGeyser', 0.135, [0.8, 1.3]], ['fireColumn', 0.08, [0.8, 1.2]], ['fuelDepot', 0.08, [0.7, 1.0]],
    ['barrage', 0.025, [0.8, 1.1]], ['shockwave', 0.07, [0.8, 1.1]], ['emberBurst', 0.07, [0.8, 1.2]],
  ];
  function sceneryExplosion() {
    let type = SHOW_TYPES[0];
    for (let tries = 0; tries < 4; tries++) {
      let r = Math.random();
      for (const t of SHOW_TYPES) { if ((r -= t[1]) <= 0) { type = t; break; } }
      if (type[0] !== state.lastShow) break;
    }
    state.lastShow = type[0];
    const [preset, , pw] = type;
    const power = rand(pw[0], pw[1]);
    const R = api.presets[preset].radius * Math.cbrt(power);
    // Ahead of the car (+-75 deg), far enough to be safe and to see the whole cloud
    const yaw = Math.atan2(car.heading[0], car.heading[2]) + rand(-1.3, 1.3);
    const minD = Math.max(32, R * 3.2);
    let dist = rand(minD, minD + 26);
    let x = car.pos[0] + Math.sin(yaw) * dist, z = car.pos[2] + Math.cos(yaw) * dist;
    // Keep it inside the smoke volume (which sits ahead of the car)
    const c = api.domainCenter();
    const lim = api.domainHalf - R * 1.8 - 2;
    x = clamp(x, c[0] - lim, c[0] + lim);
    z = clamp(z, c[1] - lim, c[1] + lim);
    if (Math.hypot(x - car.pos[0], z - car.pos[2]) < Math.max(26, R * 2.8)) return;   // clamped too close: skip this one
    api.detonate(x, z, power, preset, true);
    state.recentBooms = (state.recentBooms || []).filter((b) => state.t - b.t < 6);
    state.recentBooms.push({ x, z, t: state.t });
  }

  function spawnBomb() {
    const r = Math.random();
    const preset = r < 0.7 ? 'highExplosive' : r < 0.93 ? 'fireball' : 'thermobaric';
    const power = preset === 'thermobaric' ? 0.7 : rand(0.7, 1.25);
    const radius = api.presets[preset].radius * Math.cbrt(power);
    const { fuse } = difficulty();
    const f = fuse * (preset === 'thermobaric' ? 1.35 : 1);

    let x, z;
    const speed = Math.hypot(car.vel[0], car.vel[2]);
    if (Math.random() < 0.65) {
      // Aim where the player is heading (lead capped so it stays on screen)
      const lead = Math.min(f * rand(0.4, 1.0), 28 / Math.max(speed, 1));
      x = car.pos[0] + car.vel[0] * lead + rand(-3, 3) * (speed > 3 ? 1 : 2);
      z = car.pos[2] + car.vel[2] * lead + rand(-3, 3) * (speed > 3 ? 1 : 2);
    } else {
      const a = rand(0, Math.PI * 2), r = rand(8, 30);
      x = car.pos[0] + Math.cos(a) * r;
      z = car.pos[2] + Math.sin(a) * r;
    }
    // Keep it inside the smoke volume (which follows the car)
    const c = api.domainCenter();
    const lim = api.domainHalf - radius * 1.8 - 2;
    x = clamp(x, c[0] - lim, c[0] + lim);
    z = clamp(z, c[1] - lim, c[1] + lim);
    state.bombs.push({ x, z, radius, power, preset, fuse: f, t: 0, whistled: false });
  }

  function explodeBomb(b) {
    api.detonate(b.x, b.z, b.power, b.preset, true);   // exactly where the ring was
    if (car.dead || state.mode !== 'playing') return;

    const dx = car.pos[0] - b.x, dz = car.pos[2] - b.z;
    const dy = Math.max(0, car.pos[1] - api.heightAt(b.x, b.z));
    const d = Math.hypot(dx, dz, dy * 0.5);
    const R = b.radius;
    const killR = R * 0.55, reach = R * 2.6;
    if (d < killR) {
      killCar(b);
    } else if (d < reach) {
      const k = 1 - (d - killR) / (reach - killR);
      if (k > 0.15) { dentFromWorld(b.x, api.heightAt(b.x, b.z) + 0.8, b.z, k); metalCrunch(0.3 + k * 0.6, 0.06); }
      if (k > 0.3) { const tw = norm([b.x - car.pos[0], 0, b.z - car.pos[2]]); shedAt(add(car.pos, scale(tw, 1.2)), k); }
      if (k > 0.5) dentFromWorld(b.x + rand(-3, 3), api.heightAt(b.x, b.z) + 2.5, b.z + rand(-3, 3), k * 0.6);
      state.health -= 75 * k * k;
      const hd = Math.hypot(dx, dz) || 1;
      const s = 24 * k;
      car.vel[0] += (dx / hd) * s * 0.8;
      car.vel[2] += (dz / hd) * s * 0.8;
      car.vel[1] += s * 0.75;
      car.angVel = car.angVel.map((w) => w + rand(-1, 1) * k * 7);
      car.grounded = false;
      if (state.health <= 0) {
        killCar(b);
      } else if (k < 0.6) {
        state.bonus += 50;
        popup('NEAR MISS +50');
      } else {
        popup(`HIT −${Math.round(75 * k * k)}`);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Missiles: pop off the roof, ignite, loft into an arc toward the aim point, dive in
  // ---------------------------------------------------------------------------
  const MAX_MISSILES = 14;
  const SEEK_COS = Math.cos(30 * Math.PI / 180);   // seekers only see 30 deg either side of straight ahead
  // Roof launcher (body-mesh units): a hatch in the roof opens, a twin-tube launcher rises out of it
  const HATCH = { zc: 0.45, hw: 0.31, len: 0.72, y: 1.1 };
  function bodyMatrix() {
    const bn = api.carModel.find((n) => n.name === 'body');
    const W = M.multiply(M.multiply(trs(car.pos, car.q, [1, 1, 1]), trs([0, -COM_Y, 0], Q_ID, [1, 1, 1])), ROOT);
    return M.multiply(M.multiply(W, SQUASH), trs(bn.t, bn.r, bn.s));
  }
  function launcherY(e) { return HATCH.y - 0.1 + 0.2 * e; }
  function fireMissile() {
    if (state.missiles.length >= MAX_MISSILES) return;
    const up = qRot(car.q, [0, 1, 0]);
    const f = car.camDir;
    const right = [f[2], 0, -f[0]];
    const side = (state.launcher = -state.launcher);
    const tp = M.transform(bodyMatrix(), side * 0.12, launcherY(1) + 0.12, HATCH.zc - 0.32, 1);   // mouth of a tube
    const pos = [tp[0], tp[1], tp[2]];
    // Impact point: in front of the car's nose, 24-34 m ahead, leading for the car's own speed
    let fw = qRot(car.q, [0, 0, 1]);
    fw = [fw[0], 0, fw[2]];
    if (len(fw) < 0.3) fw = [f[0], 0, f[2]];
    fw = norm(fw);
    const rt = [fw[2], 0, -fw[0]];
    const range = rand(45, 58);
    const lead = Math.min(12, Math.max(0, dot(car.vel, fw)) * (range / 40));
    const tx = car.pos[0] + fw[0] * (range + lead) + rt[0] * rand(-2, 2);
    const tz = car.pos[2] + fw[2] * (range + lead) + rt[2] * rand(-2, 2);
    // Lock onto a nearby animal: the closest one within 60 m in a
    // narrow cone ahead of the car (never off to the sides or behind), preferring
    // one no other missile is already chasing. Without one, it blows a jump crater far ahead of the car.
    let pet = null, best = 1e9;
    for (const p of pets) {
      const dx = p.pos[0] - car.pos[0], dz = p.pos[2] - car.pos[2], d = Math.hypot(dx, dz);
      if (d > 60 || d < 6) continue;
      const ahead = (dx * fw[0] + dz * fw[2]) / d;
      if (ahead < SEEK_COS) continue;
      const taken = state.missiles.some((m) => m.pet === p);
      const score = d * (1.6 - ahead * 0.6) + (taken ? 60 : 0);
      if (score < best) { best = score; pet = p; }
    }
    const vel = add(add(add(car.vel, scale(up, 7.5)), scale(f, 7)), scale(right, side * 1.0));
    const target = pet ? pet.pos.slice() : [tx, api.heightAt(tx, tz), tz];
    // one jump at a time: extra missiles fired meanwhile land off to the sides, clear of the run-up
    const busy = state.jump || state.missiles.some((m) => m.jump);
    const jump = !pet && !busy && state.mode === 'playing' && !car.dead ? pickJump() : null;
    if (!pet && busy) {
      const off = side * rand(17, 24);
      target[0] += rt[0] * off; target[2] += rt[2] * off; target[1] = api.heightAt(target[0], target[2]);
    }
    state.missiles.push({ pos, core: pos.slice(), vel, dir: norm(vel), t: 0, target, pet, jump,
      seed: Math.random() * 6.283, spin: side, motor: false });
    whoosh();
  }

  // ---- Missile jump: a round crater whose raised rim is the takeoff ramp. The car runs up the
  // outside of it and flies over the hole, through a fireball bursting out of it
  // Kinds of jump: rim crest radius r, bowl depth, rim height h (m), takeoff angle (deg)
  const JUMPS = [
    { r: 8, depth: 1.4, h: 2.2, angle: 22 },    // classic
    { r: 5.5, depth: 1.8, h: 1.9, angle: 32 },  // small and steep: high and short
    { r: 9, depth: 0.9, h: 1.6, angle: 14 },    // wide and shallow: low and long
    { r: 11, depth: 2.4, h: 3.0, angle: 21 },   // huge
    { r: 7, depth: 2.2, h: 2.6, angle: 28 },    // deep
  ];
  const outerR = (J) => J.r + 1.7 * J.h / Math.tan(J.angle * Math.PI / 180);
  let lastJump = -1;
  // a random kind, not the same twice in a row, among those the car can clear at its current speed
  function pickJump() {
    const v = Math.max(16, Math.hypot(car.vel[0], car.vel[2]));
    const ok = JUMPS.map((_, i) => i).filter((i) => v * v * Math.sin(2 * JUMPS[i].angle * Math.PI / 180) / 9.81 > JUMPS[i].r * 2.5);
    const from = ok.length > 1 ? ok.filter((i) => i !== lastJump) : ok.length ? ok : [1];
    lastJump = from[Math.floor(Math.random() * from.length)];
    const J = JUMPS[lastJump];
    return { r: J.r * rand(0.92, 1.08), depth: J.depth, h: J.h * rand(0.92, 1.08), angle: J.angle + rand(-2, 2) };
  }
  function travelDir() {
    const sp = Math.hypot(car.vel[0], car.vel[2]);
    const f = qRot(car.q, [0, 0, 1]);
    return sp > 5 ? [car.vel[0] / sp, 0, car.vel[2] / sp] : norm([f[0], 0, f[2]]);
  }
  // Where the crater should be, given where the car will be when the missile gets there. About 1.5 s of
  // driving is left at that point; the last part of the flight settles on the most even ground around.
  function aimJump(m) {
    if (m.locked) return;
    const d = travelDir(), v = Math.max(0, dot(car.vel, d));
    const left = len(sub(m.target, m.core)) / (44 + v);
    const gap = clamp(v * 1.4, 28, 42) + outerR(m.jump);
    let best = null, bs = 1e9;
    for (const o of left < 0.8 && m.t > 0.5 ? [0, -6, 6, -12, 12] : [0]) {
      const D = Math.max(gap + o, 28) + v * left, x = car.pos[0] + d[0] * D, z = car.pos[2] + d[2] * D;
      const at = (k) => api.heightAt(x + d[0] * k, z + d[2] * k);
      const a = at(-18), b = at(18);
      let bump = Math.abs(o) * 0.02;
      for (const k of [-13, -8, -3, 3, 8, 13]) bump = Math.max(bump, Math.abs(at(k) - (a + (b - a) * (k + 18) / 36)));
      // level from side to side too: next to a ramp's flank, the takeoff would tip the car over
      for (const k of [-14, -8, 0]) for (const w of [-5, 5]) bump = Math.max(bump, Math.abs(api.heightAt(x + d[0] * k + d[2] * w, z + d[2] * k - d[0] * w) - at(k)));
      if (bump < bs) { bs = bump; best = [x, at(0), z]; }
    }
    m.target = best;
    if (left < 0.6 && m.t > 0.5) m.locked = true;
  }
  function jumpImpact(x, z, J) {
    const power = clamp((J.r / 8) ** 2, 0.6, 1.8);
    const d = norm([x - car.pos[0], 0, z - car.pos[2]]);   // lined up with the car
    api.detonate(x, z, power, 'jumpHit', true);
    api.addJumpCrater(x, z, J.r, J.depth, J.h, J.angle, car.pos[0] + d[0] * 20, car.pos[2] + d[2] * 20);
    state.jump = { x, z, d, t: 0, fired: false, r: J.r, power, kind: J };
  }
  function updateJump(dt) {
    const j = state.jump;
    if (!j) return;
    j.t += dt;
    const rx = car.pos[0] - j.x, rz = car.pos[2] - j.z;
    const u = rx * j.d[0] + rz * j.d[2], v = rx * j.d[2] - rz * j.d[0];
    const s = dot(car.vel, j.d);
    // half a second before the crest: the fireball has time to burst out of the hole as the car flies over
    if (!j.fired && Math.abs(v) < 7 && s > 8 && u > -j.r - s * 0.5 && u < 0) {
      j.fired = true;
      const D = s * 0.1, k = v * 0.8;
      const x = j.x + j.d[0] * D + j.d[2] * k, z = j.z + j.d[2] * D - j.d[0] * k;
      api.detonate(x, z, j.power, 'jumpFire', true);   // for show: no damage
      state.recentBooms = (state.recentBooms || []).concat({ x, z, t: state.t });   // the replay films this one
    }
    if (j.t > 12 || u > 30 || (j.t > 2 && u < -90)) state.jump = null;
  }

  function updateMissiles(dt) {
    updateJump(dt);
    const c = api.domainCenter();
    for (let i = state.missiles.length - 1; i >= 0; i--) {
      const m = state.missiles[i];
      m.t += dt;
      m.motor = m.t > 0.2;
      const sp = len(m.vel);
      let dir = sp > 0.01 ? scale(m.vel, 1 / sp) : [0, 1, 0];
      if (m.pet) {
        if (!pets.includes(m.pet)) m.pet = null;          // it wandered off and despawned: keep the last fix
        else {
          // home on the animal, leading it by its velocity over the remaining flight time
          const p = m.pet.pos, tFly = len(sub(p, m.core)) / Math.max(20, len(m.vel));
          m.target = [p[0] + m.pet.vel[0] * tFly, p[1], p[2] + m.pet.vel[2] * tFly];
        }
      }
      if (m.jump) aimJump(m);
      const to = sub(m.target, m.core);
      const dist = len(to);
      if (m.motor) {
        // Guidance of the path's center: loft above the target while far, then dive
        const loft = Math.min(18, dist * 0.3) * (dist > 14 ? 1 : 0);
        const want = norm(add(to, [0, loft, 0]));
        const turn = Math.min(1, (m.t < 0.6 ? 2.2 : m.pet ? 5.5 : m.jump ? 6 : 4.2) * dt);
        dir = norm(add(dir, scale(sub(want, dir), turn)));
        // a jump missile has to get well ahead of the car, however fast it's going
        const top = m.jump ? 48 + Math.max(0, dot(car.vel, travelDir())) : 48;
        m.vel = scale(dir, Math.min(top, sp + (m.jump ? 70 : 40) * dt));
      }
      m.vel[1] -= 9.81 * dt * (m.motor ? 0.25 : 1);
      m.core = add(m.core, scale(m.vel, dt));

      // Corkscrew around the guided path: opens after ignition, tightens on the way in
      let u = cross(dir, [0, 1, 0]);
      if (len(u) < 1e-3) u = [1, 0, 0];
      u = norm(u);
      const v = cross(u, dir);
      const R = m.motor ? 1.4 * Math.min(1, (m.t - 0.2) / 0.45) * Math.min(1, dist / 16) : 0;
      const phi = m.seed + m.spin * m.t * 9.0;
      const prev = m.pos;
      m.pos = add(m.core, add(scale(u, Math.cos(phi) * R), scale(v, Math.sin(phi) * R)));
      const step = sub(m.pos, prev);
      if (len(step) > 1e-4) m.dir = norm(step);

      // Exhaust: a volumetric plume strung along the path actually flown, whatever the speed or frame rate
      if (m.motor && dt > 0) {
        if (!m.plume) m.plume = api.startPlume();
        api.feedPlume(m.plume, add(prev, scale(m.dir, -0.6)), add(m.pos, scale(m.dir, -0.6)), m.dir, dt);
      }

      const ground = api.heightAt(m.pos[0], m.pos[2]);
      const hitPet = m.pet && m.motor && len(sub(m.pos, m.pet.pos)) < 1.4 * (m.pet.s || 1);
      if (hitPet || m.pos[1] <= ground + 0.15 || m.t > 6) {
        state.missiles.splice(i, 1);
        const dc = Math.hypot(m.pos[0] - car.pos[0], m.pos[2] - car.pos[2]);
        // too close to line up, or beyond the ground that can be carved: an ordinary hit
        if (m.jump && !car.dead && dc > 20 && dc < 62) jumpImpact(m.pos[0], m.pos[2], m.jump);
        else missileImpact(m.pos[0], Math.max(m.pos[1], ground), m.pos[2]);
      }
    }
  }

  function missileImpact(x, y, z) {
    // Hit a pending bomb's landing zone: it goes off early, away from you
    for (let i = state.bombs.length - 1; i >= 0; i--) {
      const b = state.bombs[i];
      if (Math.hypot(b.x - x, b.z - z) < Math.max(5, b.radius * 0.6)) {
        state.bombs.splice(i, 1);
        explodeBomb(b);
        if (state.mode === 'playing') { state.bonus += 120; popup('BOMB DESTROYED +120'); }
        return;
      }
    }
    const c = api.domainCenter();
    const inside = Math.max(Math.abs(x - c[0]), Math.abs(z - c[1])) < api.domainHalf - 10;
    const power = 0.5;
    // Outside the smoke volume (far ahead, or during a slow-mo replay that pins the volume on the
    // stunt): move the volume to the impact for a few seconds so it still gets a real explosion
    if (!inside) blastFocus = { focus: [x, z], t: 3 };
    explodeBomb({ x, z, radius: api.presets.highExplosive.radius * Math.cbrt(power), power, preset: 'highExplosive' });
    // driving slowly (or parked): replay the animal's flight in slow motion
    if (state.mode === 'playing' && !cine && cineCooldown <= 0 && Math.hypot(car.vel[0], car.vel[2]) < 9) {
      let best = null, bd = 7;
      for (const p of pets) { const d = Math.hypot(p.pos[0] - x, p.pos[2] - z); if (p.mode === 'tumble' && d < bd) { bd = d; best = p; } }
      if (best) startPetCine(best, x, z);
    }
  }
  function startPetCine(p, bx, bz) {
    // film from the side of its flight, a little behind the blast, with a clear line of sight
    const v = Math.hypot(p.vel[0], p.vel[2]) > 0.5 ? norm([p.vel[0], 0, p.vel[2]]) : norm([p.pos[0] - bx, 0, p.pos[2] - bz]);
    const side = [v[2], 0, -v[0]];
    const mid = add(p.pos, scale(v, 4));
    let eye = null;
    for (const s of [1, -1]) for (const [d, lift] of [[17, 3], [21, 5], [13, 2]]) {
      if (eye) break;
      const ex = mid[0] + side[0] * s * d + v[0] * 4, ez = mid[2] + side[2] * s * d + v[2] * 4;   // ahead of the blast, not in it
      const e = [ex, Math.max(api.heightAt(ex, ez) + 1.2, p.pos[1]) + lift, ez];
      let ok = true;
      for (let i = 1; i < 12 && ok; i++) { const q = add(e, scale(sub(mid, e), i / 12)); if (api.heightAt(q[0], q[2]) > q[1] - 0.3) ok = false; }
      if (ok) eye = e;
    }
    if (!eye) return;
    cine = { t: 0, eye, target: p.pos.slice(), landed: -1, focus: [(bx + p.pos[0]) / 2, (bz + p.pos[2]) / 2], pet: p };
    bars.classList.add('on');
    hudEl.style.opacity = '0';
  }

  function whoosh() {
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

  // Totalled by crashes: engine dies, fuel catches fire a moment later
  // ---------------------------------------------------------------------------
  // Totalled: the car comes apart. Wheels tear off and tumble away, panels and underbody parts fly,
  // the stripped shell drops onto its belly and keeps burning.
  // ---------------------------------------------------------------------------
  const loose = [];
  let lastUnderbody = [];   // last frame's underbody parts (world matrices), torn off on a wreck
  function carWorldMatrix() {
    return M.multiply(M.multiply(trs(car.pos, car.q, [1, 1, 1]), trs([0, -COM_Y, 0], Q_ID, [1, 1, 1])), ROOT);
  }
  function spawnLoose(part, c0, outward) {
    const v = add(car.vel, add(scale(outward, rand(3, 7)), [rand(-1.5, 1.5), rand(3.5, 7.5), rand(-1.5, 1.5)]));
    loose.push(Object.assign(part, { pos: c0, q: [0, 0, 0, 1], vel: v, angVel: [rand(-9, 9), rand(-9, 9), rand(-9, 9)], smoke: Math.random() < 0.3 }));
  }
  // Parts come off a bit at a time: every hard knock tears off what's near the impact (more for a harder
  // hit), and a wreck sheds a share of what's left depending on how violent it was, spread over ~2 s.
  const SHED_BITS = [
    ['box', [0, 0.75, 1.0], [1.2, 0.04, 0.8], 'paint'], ['box', [0.78, 0.6, 0.1], [0.05, 0.5, 0.9], 'paint'],
    ['box', [-0.78, 0.6, -0.4], [0.05, 0.45, 0.8], 'paint'], ['box', [0, 0.35, 1.65], [1.3, 0.2, 0.15], 'plastic'],
    ['box', [0, 0.35, -1.65], [1.3, 0.2, 0.15], 'plastic'], ['cyl', [0.3, 0.25, -0.9], [0.62, 0.21, 0.17], 'rust'],
    ['cyl', [0.06, 0.3, -0.3], [1.1, 0.065, 0.065], 'steel'], ['box', [0.5, 0.95, 0.5], [0.04, 0.4, 0.5], 'glass'],
    ['box', [-0.82, 0.55, 1.1], [0.05, 0.35, 0.6], 'paint'], ['box', [0.82, 0.55, -1.2], [0.05, 0.35, 0.6], 'paint'],
    ['box', [0, 1.05, -1.4], [0.9, 0.04, 0.35], 'paint'], ['box', [0.55, 0.5, 1.7], [0.25, 0.12, 0.06], 'plastic'],
  ];
  function shedPool() {
    if (car.shed && (car.shed.ub.length || !lastUnderbody || car.shed.ubInit)) return car.shed;
    if (!car.offWheels) car.offWheels = new Set();
    if (!car.ubOff) car.ubOff = new Set();
    const ub = (lastUnderbody || []).map((d, i) => (d.keep ? -1 : i)).filter((i) => i >= 0 && !car.ubOff.has(i));
    car.shed = car.shed || { bits: SHED_BITS.map((_, i) => i), wheels: wheels.map((w) => w.name) };
    car.shed.ub = ub; car.shed.ubInit = true;
    return car.shed;
  }
  const bitWorld = (i) => { const p = SHED_BITS[i][1]; return add(car.pos, qRot(car.q, [p[0] * K, p[1] * K - COM_Y, p[2] * K])); };
  const ubWorld = (i) => { const m = lastUnderbody[i].m; return [m[12], m[13], m[14]]; };
  const wheelWorld = (name) => add(car.pos, qRot(car.q, wheels.find((w) => w.name === name).hard));
  function nearestOf(list, posFn, at, jitter) {   // closest to the impact, with a little randomness
    let best = -1, bd = 1e9;
    list.forEach((it, k) => { const q = posFn(it); const d = Math.hypot(q[0] - at[0], q[1] - at[1], q[2] - at[2]) + rand(0, jitter); if (d < bd) { bd = d; best = k; } });
    return best < 0 ? null : { item: list.splice(best, 1)[0], d: bd };
  }
  function shedFx(p, k) {
    api.spawnSmoke(p[0] + rand(-0.3, 0.3), p[1] + 0.1, p[2] + rand(-0.3, 0.3), 0.4 + 0.5 * k, Math.random() < 0.6, car.vel[0], car.vel[2]);
  }
  function dropBit(i) {
    const [key, , sz, mat] = SHED_BITS[i];
    const c0 = bitWorld(i);
    const outward = norm(sub([c0[0], car.pos[1], c0[2]], car.pos));
    spawnLoose({ kind: 'bit', key, size: sz.map((v) => v * K), mat, r: Math.max(0.05, Math.min(...sz) * K * 0.5), rot0: car.q.slice() }, c0, outward);
  }
  function dropWheel(name) {
    const wh = wheels.find((w) => w.name === name), node = api.carModel.find((n) => n.name === name);
    const m0 = M.multiply(carWorldMatrix(), trs([wh.nt[0], wh.nt[1] + (STATIC - wh.len) / CAR_SCALE, wh.nt[2]], node.r, wh.ns));
    const c0 = [m0[0] * 0.2 + m0[12], m0[1] * 0.2 + m0[13], m0[2] * 0.2 + m0[14]];
    const rel = m0.slice(); rel[12] -= c0[0]; rel[13] -= c0[1]; rel[14] -= c0[2];
    car.offWheels.add(name);
    spawnLoose({ kind: 'wheel', node, rel, r: WHEEL_R }, c0, norm(sub([c0[0], car.pos[1], c0[2]], car.pos)));
    shedFx(c0, 0.7);
    if (car.offWheels.size === wheels.length) car.wheelsOff = true;
  }
  function dropUb(idx) {
    const d = lastUnderbody[idx];
    if (!d) return;
    car.ubOff.add(idx);
    const m0 = d.m, c0 = [m0[12], m0[13], m0[14]];
    const rel = m0.slice(); rel[12] = 0; rel[13] = 0; rel[14] = 0;
    const sz = Math.max(Math.hypot(m0[0], m0[1], m0[2]), Math.hypot(m0[4], m0[5], m0[6]), Math.hypot(m0[8], m0[9], m0[10]));
    const out = norm(sub([c0[0], car.pos[1], c0[2]], car.pos));
    const v = add(scale(car.vel, rand(0.4, 0.8)), add(scale(out, rand(1, 4.5)), [rand(-1, 1), rand(0.5, 4.5), rand(-1, 1)]));
    loose.push({ kind: 'ub', key: d.key, rel, color: d.color, pos: c0, q: [0, 0, 0, 1], vel: v,
      angVel: [rand(-7, 7), rand(-7, 7), rand(-7, 7)], r: Math.min(0.12, Math.max(0.03, sz * 0.25)), smoke: Math.random() < 0.08 });
  }
  // A knock at world point `at` with strength k (0..1): tears off what's near it
  function shedAt(at, k) {
    if (!lastUnderbody) return;
    const S = shedPool();
    const low = at[1] < car.pos[1] - 0.15;             // a hit from below rips the underbody, from above the panels
    if (S.bits.length && Math.random() < (low ? 0.15 : 0.35) + 0.55 * k) {
      const n = k > 0.7 && Math.random() < 0.5 ? 2 : 1;
      for (let j = 0; j < n && S.bits.length; j++) { const r = nearestOf(S.bits, bitWorld, at, 0.8); if (r) { dropBit(r.item); if (!j) shedFx(bitWorld(r.item), k); } }
    }
    const nUb = Math.floor((low ? 1.5 : 0.4) + k * (low ? 9 : 4) + Math.random());
    for (let j = 0; j < nUb && S.ub.length; j++) { const r = nearestOf(S.ub, ubWorld, at, 0.5); if (r && r.d < 2.2) dropUb(r.item); }
    // wheels only go on a big knock, and more readily once the car is already beaten up
    const pw = (k - 0.45) * 0.9 + (state.health < 40 ? 0.25 : 0);
    if (S.wheels.length && Math.random() < pw) { const r = nearestOf(S.wheels, wheelWorld, at, 0.3); if (r && r.d < 2.2) dropWheel(r.item); }
  }
  // Wreck: a share of what's still attached comes off over ~2 s; the more violent, the more
  function detachParts(violence) {
    if (car.detachQ || !lastUnderbody) return;
    const S = shedPool();
    const v = clamp(violence === undefined ? 0.6 : violence, 0.2, 1);
    car.detachQ = []; car.detachT = 0;
    const at = (t, fn) => car.detachQ.push({ t, fn });
    at(0, () => {
      for (let i = 0; i < 3; i++) api.spawnSmoke(car.pos[0] + rand(-1, 1), car.pos[1] + rand(0, 0.6), car.pos[2] + rand(-1, 1), 1, true, car.vel[0], car.vel[2]);
      car.vel = add(scale(car.vel, 0.6), [0, 1.8 * v, 0]);
      car.angVel = add(car.angVel, [rand(-1.5, 1.5) * v, rand(-0.8, 0.8) * v, rand(-1.5, 1.5) * v]);
    });
    for (const i of S.bits.splice(0)) { if (Math.random() < 0.25 + 0.7 * v) at(rand(0.05, 2.0), () => { dropBit(i); if (Math.random() < 0.4) shedFx(bitWorld(i), 0.3); }); else S.bits.push(i); }
    for (const name of S.wheels.splice(0)) { if (Math.random() < 0.1 + 0.85 * v) at(rand(0.15, 2.3), () => { dropWheel(name); metalCrunch(0.35 + 0.4 * v); }); else S.wheels.push(name); }
    const ub = S.ub.splice(0).sort(() => Math.random() - 0.5), take = Math.round(ub.length * (0.2 + 0.75 * v));
    S.ub.push(...ub.slice(take));
    const CL = 6;
    ub.slice(0, take).forEach((idx, k) => at(0.3 + (k % CL) * 0.36 + Math.floor(k / CL) * 0.02 + rand(-0.08, 0.08), () => dropUb(idx)));
    car.detachQ.sort((a, b) => a.t - b.t);
  }
  function runDetach(dt) {
    if (!car.detachQ) return;
    car.detachT += dt;
    while (car.detachQ.length && car.detachQ[0].t <= car.detachT) car.detachQ.shift().fn();
    if (!car.detachQ.length) car.detachQ = [];      // stays non-null: the wreck sheds only once
  }
  function updateLoose(dt) {
    for (const b of loose) {
      b.vel[1] -= 9.81 * dt;
      b.pos = add(b.pos, scale(b.vel, dt));
      const w = len(b.angVel);
      if (w > 1e-5) b.q = qNorm(qMul(qAxis(scale(b.angVel, 1 / w), w * dt), b.q));
      const g = api.heightAt(b.pos[0], b.pos[2]);
      if (b.pos[1] - b.r < g) {
        b.pos[1] = g + b.r;
        if (b.vel[1] < 0) b.vel[1] = -b.vel[1] * (b.kind === 'wheel' ? 0.42 : 0.25);
        const f = Math.exp(-(b.kind === 'wheel' ? 1.2 : 4.5) * dt);
        b.vel[0] *= f; b.vel[2] *= f;
        b.angVel = scale(b.angVel, Math.exp(-(b.kind === 'wheel' ? 1.5 : 5) * dt));
        if (Math.abs(b.vel[1]) < 0.5) b.vel[1] = 0;
      }
      if (b.smoke && Math.random() < 0.04) api.spawnSmoke(b.pos[0], b.pos[1] + 0.05, b.pos[2], 0.6, Math.random() < 0.5, 0, 0);
    }
  }

  function wreckCar() {
    car.dead = true;
    state.health = 0;
    state.mode = 'dead';
    state.deadTimer = 0;
    stopEngine();
    popup('WRECKED');
    crumpleBody(car.vel);
    // how much comes off depends on how violent the final crash was (speed + spin)
    const violence = clamp(len(car.vel) / 28 + len(car.angVel) / 14 + (car.lastHit || 0) / 10, 0.2, 1);
    setTimeout(() => detachParts(violence), 450);
    // the engine bay bursts into flames (no blast in your face): a puff of fire and thick smoke
    for (let i = 0; i < 4; i++) {
      const hood = add(car.pos, qRot(car.q, [rand(-0.5, 0.5) * K, 0.4 * K, rand(0.5, 1.3) * K]));
      api.spawnSmoke(hood[0], hood[1], hood[2], 1, true, car.vel[0], car.vel[2]);
    }
  }

  function killCar(b) {
    setTimeout(() => detachParts(1), 120);   // direct bomb hit: blown apart
    for (let i = 0; i < 4; i++) dentFromWorld(b.x + rand(-2, 2), api.heightAt(b.x, b.z) + rand(0.3, 2.5), b.z + rand(-2, 2), 1);
    dentFromWorld(car.pos[0] + rand(-1, 1), car.pos[1] + 3, car.pos[2] + rand(-1, 1), 0.9);   // roof
    car.dead = true;
    crumpleBody([b.x - car.pos[0], 0, b.z - car.pos[2]]);
    state.health = 0;
    state.mode = 'dead';
    state.deadTimer = 0;
    const hd = Math.hypot(car.pos[0] - b.x, car.pos[2] - b.z) || 1;
    car.vel = [((car.pos[0] - b.x) / hd) * 8, 16, ((car.pos[2] - b.z) / hd) * 8];
    car.angVel = [rand(-6, 6), rand(-4, 4), rand(-6, 6)];
    car.grounded = false;
    stopEngine();
    // The car's own fuel tank goes up a moment later
    setTimeout(() => api.detonate(car.pos[0], car.pos[2], 0.35, 'fireball', true), 350);
  }

  // ---------------------------------------------------------------------------
  // Car physics: rigid body + 4 raycast wheels + hull contacts on the deformed terrain
  // ---------------------------------------------------------------------------
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
  const qConj = (q) => [-q[0], -q[1], -q[2], q[3]];

  function groundNormal(x, z) {
    const e = 0.35;
    const dx = api.heightAt(x + e, z) - api.heightAt(x - e, z);
    const dz = api.heightAt(x, z + e) - api.heightAt(x, z - e);
    return norm([-dx, 2 * e, -dz]);
  }
  // World-space inverse inertia applied to a vector
  function invI(t) {
    const b = qRot(qConj(car.q), t);
    return qRot(car.q, [b[0] / INERTIA[0], b[1] / INERTIA[1], b[2] / INERTIA[2]]);
  }

  function physicsStep(h) {
    car.dentCooldown = (car.dentCooldown || 0) - h;
    car.shedCd = (car.shedCd || 0) - h;
    const up = qRot(car.q, [0, 1, 0]);
    const fwd = qRot(car.q, [0, 0, 1]);
    const fl = Math.hypot(fwd[0], fwd[2]);
    if (fl > 0.2) car.heading = [fwd[0] / fl, 0, fwd[2] / fl];
    car.groundH = api.heightAt(car.pos[0], car.pos[2]);

    const driving = SIM_AI || (state.mode === 'playing' && !car.dead);
    const gas = driving && (SIM_AI ? AIN.gas : (down('arrowup', 'w', 'z') || touch.gas));
    const brake = driving && (SIM_AI ? AIN.brake : (down('arrowdown', 's') || touch.brake));
    const hand = driving && (SIM_AI ? AIN.hand : (down(' ') || touch.hand));
    const keySteer = (down('arrowright', 'd') ? 1 : 0) - (down('arrowleft', 'a', 'q') ? 1 : 0);
    const steerIn = !driving ? 0 : SIM_AI ? clamp(AIN.steer, -1, 1) : clamp(keySteer + touch.steer, -1, 1);
    car.padT = Math.max(0, (car.padT || 0) - h);
    car.boosting = driving && qRot(car.q, [0, 1, 0])[1] > 0.4 && (((SIM_AI ? AIN.boost : (down('shift') || touch.boost)) && car.boost > 0) || car.padT > 0);
    car.boost = clamp(car.boost + (car.boosting ? -32 : 9) * h, 0, 100);

    const vf = dot(car.vel, fwd);
    const speed = len(car.vel);
    // Steering: quick but progressive, less lock at speed
    car.steer += (steerIn - car.steer) * Math.min(1, (steerIn ? 9 : 12) * h);
    car.steerAngle = -car.steer * 0.58 / (1 + Math.abs(vf) * 0.055);

    // Engine: constant force at low speed, constant power above (4WD, split over grounded wheels)
    let engine = 0;
    if (gas || car.boosting) {
      const P = car.boosting ? 900e3 : 480e3;
      // strong low-end torque that tapers into the constant-power range
      const low = clamp(1 - Math.abs(vf) / 26, 0, 1);
      const cap = MASS * ((car.boosting ? 17 : 13.5) + 14 * low * low + 4 * low);   // hard launch off the line
      const dose = SIM_AI || car.boosting || down('arrowup', 'w', 'z') ? 1 : touch.gasAmt ?? 1;
      engine = dose * Math.min(cap, P / Math.max(Math.abs(vf), 1)) * (SIM_AI ? 1 : 0.6 + 0.4 * Math.max(0, state.health) / 100);
    } else if (brake && vf < 1.0) {
      // reverse: punchy launch, tapering to a ~80 km/h top speed
      const lowR = clamp(1 - Math.abs(vf) / 10, 0, 1);
      engine = vf > -22 ? -MASS * (11 + 5 * lowR) * clamp((22 + vf) / 6, 0, 1) : 0;
    }
    car.braking = brake && vf > 1.0;

    const force = [0, -MASS * 9.81, 0];
    let torque = [0, 0, 0];
    const applyAt = (F, r) => {
      force[0] += F[0]; force[1] += F[1]; force[2] += F[2];
      torque = add(torque, cross(r, F));
    };

    // --- Suspension raycasts
    let contacts = 0;
    for (const w of wheels) {
      const hp = add(car.pos, qRot(car.q, w.hard));
      w.contact = false;
      if (up[1] < 0.2 || car.wheelsOff || (car.offWheels && car.offWheels.has(w.name))) { w.len = REST; continue; }
      // March the ray (along -up) to the heightfield: a few fixed-point iterations
      // tire footprint: the ground is averaged over the contact patch, so small bumps and noise are
      // swallowed by the tire instead of jolting the car
      const FP = 0.34;
      const FD = FP * 0.7071;
      const tireH = (x, z) => (api.heightAt(x, z) * 2 + api.heightAt(x + FP, z) + api.heightAt(x - FP, z)
        + api.heightAt(x, z + FP) + api.heightAt(x, z - FP) + api.heightAt(x + FD, z + FD) + api.heightAt(x - FD, z + FD)
        + api.heightAt(x + FD, z - FD) + api.heightAt(x - FD, z - FD)) / 10;
      let t = (hp[1] - tireH(hp[0], hp[2])) / up[1];
      for (let k = 0; k < 2; k++) {
        const p = sub(hp, scale(up, t));
        t += (p[1] - tireH(p[0], p[2])) / up[1];
      }
      const prev = w.len;
      if (t > REST + WHEEL_R) { w.len = Math.min(REST, prev + 3 * h); continue; }
      w.len = Math.max(0, t - WHEEL_R);
      w.contact = true;
      contacts++;
      w.cp = sub(hp, scale(up, t));
      w.r = sub(w.cp, car.pos);
      w.n = groundNormal(w.cp[0], w.cp[2]);
      const sv = (w.len - prev) / h;
      const df = C_DAMP * sv;
      w.load = Math.max(0, K_SPRING * (REST - w.len) - df);
    }
    // Anti-roll bars: transfer load between left/right of each axle
    for (const front of [true, false]) {
      const L = wheels.find((w) => w.front === front && w.left), R = wheels.find((w) => w.front === front && !w.left);
      if (!L || !R || !L.contact || !R.contact) continue;
      const ar = (R.len - L.len) * K_ANTIROLL;
      L.load = Math.max(0, L.load + ar);
      R.load = Math.max(0, R.load - ar);
    }

    // --- Tire forces
    const mw = MASS / 4;
    const downforce = contacts ? 0.9 * speed * speed : 0;
    // Holding the wheel near full lock at speed slowly breaks the rear loose into a drift (more with
    // the throttle); letting the wheel come back restores grip. Past ~40 deg of slide the rear grips
    // up again so the drift holds instead of spinning out.
    {
      // past ~40 km/h, holding the wheel hard over breaks the rear loose within half a second
      const lockIn = Math.abs(car.steer) > 0.72 && contacts >= 2 && speed > 11 && !car.dead;
      car.lockT = clamp((car.lockT || 0) + (lockIn ? h : -2.5 * h), 0, 1.4);
      const gasNow = gas ? 1 : 0;
      const sp01 = clamp((speed - 11) / 9, 0, 1);
      const vf2 = dot(car.vel, fwd), vs2 = dot(car.vel, cross(up, fwd));
      car.beta = speed > 3 ? Math.atan2(Math.abs(vs2), Math.abs(vf2)) : 0;
      // the looseness backs off as the slide grows past ~30 deg, so it settles into a held drift
      car.drift = sstepJ(0.12, 0.55, car.lockT) * sp01 * (0.85 + 0.15 * gasNow) * (1 - sstepJ(0.45, 0.8, car.beta))
        * (1 - 0.6 * sstepJ(22, 30, speed));   // gentler at very high speed, so it doesn't spin
    }
    const catchRear = sstepJ(0.4, 0.8, car.beta || 0);   // ~23-46 deg: the rear grips back up so the drift holds
    for (const w of wheels) {
      if (!w.contact) {
        // in the air the wheel keeps spinning (gas spins it up, brake/handbrake stop it, drag slows it)
        const gasIn = gas && !car.dead;
        if (hand && !w.front || car.braking) w.spinRate = (w.spinRate || 0) * Math.exp(-12 * h);
        else if (gasIn) w.spinRate = Math.min(90, (w.spinRate || 0) + 40 * h);
        else w.spinRate = (w.spinRate || 0) * Math.exp(-0.25 * h);
        w.spin += w.spinRate * h;
        continue;
      }
      const N = w.load + downforce / 4;
      applyAt(scale(up, w.load), w.r);

      let dir = fwd;
      if (w.front) {
        const a = car.steerAngle;
        dir = add(scale(fwd, Math.cos(a)), scale(cross(up, fwd), Math.sin(a)));
      }
      const fG = norm(sub(dir, scale(w.n, dot(dir, w.n))));
      const sG = cross(w.n, fG);
      const vc = add(car.vel, cross(car.angVel, w.r));
      const vlong = dot(vc, fG), vlat = dot(vc, sG);
      w.spinRate = vlong / WHEEL_R;
      w.spin += w.spinRate * h;
      w.vlat = vlat;
      w.vlong = vlong;
      w.locked = (hand && !w.front) || (car.braking && Math.abs(vlong) > 8);

      // more side grip, rear especially, so the car corners instead of sliding (handbrake still drifts)
      const dr = car.drift || 0;
      const latMu = hand && !w.front ? MU * 0.42
        : w.front ? MU * (1.15 + 0.12 * dr)
        : MU * Math.max(1.4 - 0.75 * dr, 1.35 * catchRear);
      const stop = (v, cap) => -Math.sign(v) * Math.min(Math.abs(v) * mw / h, cap);
      let Fl;
      if (hand && !w.front) Fl = stop(vlong, MU * N * 0.9);                       // locked rear wheels
      else if (car.braking) Fl = stop(vlong, MASS * 2.6);
      else if (engine) Fl = engine / Math.max(contacts, 2);                       // drive goes to the wheels on the ground
      else Fl = stop(vlong, Math.abs(vlong) < 0.5 ? MU * N : 250 + Math.abs(vlong) * 6);   // rolling resistance / hold
      let Fs = -vlat * mw / h * 0.85;
      // Friction ellipse
      const lonMu = engine && !car.braking ? MU * (1.2 + 0.9 * clamp(1 - Math.abs(vlong) / 22, 0, 1)) : MU;   // launch traction
      // Friction ellipse, cornering first: side grip is kept and the drive force gives way (down to 35%),
      // so throttle in a turn doesn't break the rear loose. The handbrake keeps the plain ellipse.
      if (hand || (!w.front && dr > 0.3)) {        // sliding rear: drive can push it round
        const e = Math.hypot(Fl / (lonMu * N + 1e-3), Fs / (latMu * N + 1e-3));
        if (e > 1) { Fl /= e; Fs /= e; }
      } else {
        const sMax = latMu * N + 1e-3, lMax = lonMu * N + 1e-3;
        if (Math.abs(Fs) > sMax) Fs = Math.sign(Fs) * sMax;
        const room = Math.max(0.35, Math.sqrt(Math.max(0, 1 - (Fs / sMax) ** 2))) * lMax;
        if (Math.abs(Fl) > room) Fl = Math.sign(Fl) * room;
      }
      // Apply near axle height to limit body roll (arcade stability)
      const rApp = sub(w.r, scale(up, dot(w.r, up) * 0.7));
      applyAt(add(scale(fG, Fl), scale(sG, Fs)), rApp);
    }
    if (contacts) applyAt(scale(up, -downforce), [0, 0, 0]);
    // Drift yaw limiter: while sliding on full lock the car can't whip round faster than ~1.6 rad/s,
    // so the slide builds and holds smoothly instead of snapping between straight and sideways
    if (contacts >= 2 && (car.drift || 0) > 0.05 && !hand) {
      const wy = dot(car.angVel, up), lim = 1.3;
      if (Math.abs(wy) > lim) car.angVel = sub(car.angVel, scale(up, (wy - Math.sign(wy) * lim) * Math.min(1, 10 * h)));
    }
    // Air drag
    applyAt(scale(car.vel, -1.6 * speed), [0, 0, 0]);
    // Water: each wheel in a puddle drags (deeper = more)
    let wet = 0;
    for (const w of wheels) {
      if (!w.contact || !w.cp) { w.wet = 0; continue; }
      const wl = api.waterAt(w.cp[0], w.cp[2]);
      w.wet = wl > w.cp[1] - 0.01 ? Math.min(1, (wl - w.cp[1] + 0.01) / 0.12) : 0;
      wet += w.wet;
    }
    if (wet > 0) applyAt([-car.vel[0] * MASS * 0.22 * wet, 0, -car.vel[2] * MASS * 0.22 * wet], [0, -COM_Y * 0.5, 0]);

    // Soft landing after a perfect landing: kill the rebound and the pitch/roll rocking for a moment
    if (car.landSoft > 0) {
      car.landSoft -= h;
      const gUp = up;
      const vUp = dot(car.vel, gUp);
      if (vUp > 0) car.vel = sub(car.vel, scale(gUp, vUp * (1 - Math.exp(-14 * h))));
      const yawW = scale(gUp, dot(car.angVel, gUp));
      car.angVel = add(yawW, scale(sub(car.angVel, yawW), Math.exp(-10 * h)));
    }
    // Anti-rollover assist: roll is measured against the ground surface, so banked curves and twisted
    // ramps aren't fought. Past ~20 degrees of lean the car is pushed back onto its wheels and the roll
    // rate is damped, so hard turns and bumps rarely tip it.
    {
      const lv = qRot(car.q, [1, 0, 0]);
      const rollRate = dot(car.angVel, fwd);
      car.sideWheels = false; car.balOn = false;
      if (contacts >= 1 && !car.dead) {
        const e = 1.2, gx = api.heightAt(car.pos[0] + e, car.pos[2]) - api.heightAt(car.pos[0] - e, car.pos[2]);
        const gz = api.heightAt(car.pos[0], car.pos[2] + e) - api.heightAt(car.pos[0], car.pos[2] - e);
        const gn = norm([-gx / (2 * e), 1, -gz / (2 * e)]);
        const rel = Math.asin(clamp(dot(lv, gn), -1, 1));
        const kk = clamp((Math.abs(rel) - 0.25) / 0.5, 0, 1), k = kk * kk * (3 - 2 * kk);
        if (k > 0) torque = add(torque, scale(fwd, (-rel * 18 * k - rollRate * 6 * k) * INERTIA[2]));
      }
    }

    // --- Integrate
    car.vel = add(car.vel, scale(force, h / MASS));
    car.angVel = add(car.angVel, scale(invI(torque), h));
    // Active suspension: with the wheels down, quick pitch/roll jolts from the ground are soaked up and the
    // body bobs less (never acts in the air)
    if (contacts >= 3 && !car.dead) {
      const STAB = 9;
      const yawW = scale(up, dot(car.angVel, up));
      car.angVel = add(yawW, scale(sub(car.angVel, yawW), Math.exp(-STAB * h)));
      const vUp = dot(car.vel, up);
      car.vel = sub(car.vel, scale(up, vUp * (1 - Math.exp(-(STAB * 0.2) * h))));
    }

    rampSpin(h, contacts, up, fwd);
    airTrim(h, contacts, fwd);
    landingAssist(h, contacts, up, fwd);
    // Otherwise the car follows pure ballistics once airborne (gravity, drag, its own spin)
    car.angVel = scale(car.angVel, Math.exp(-(contacts ? 1.2 : 0.12) * h));

    car.pos = add(car.pos, scale(car.vel, h));
    const w = len(car.angVel);
    if (w > 1e-5) car.q = qNorm(qMul(qAxis(scale(car.angVel, 1 / w), w * h), car.q));

    // --- Hull contacts: the body can never go through the ground
    let lift = 0, bodyHit = false, shellHit = false;
    car.scrapeNow = 0;
    for (let hi = 0; hi < (car.wheelsOff ? HULL_BODY : HULL.length); hi++) {
      const pl = HULL[hi];
      const p = add(car.pos, qRot(car.q, pl));
      const pen = api.heightAt(p[0], p[2]) - p[1];
      if (pen <= 0) continue;
      bodyHit = true;
      const n = groundNormal(p[0], p[2]);
      // the floor (low corners, under the nose and tail) touching down on a level landing is the
      // suspension bottoming out, like the bump stops: no damage, still a clean landing
      const floorPt = pl[1] < 0.42 * K - COM_Y && dot(up, n) > 0.45;   // up to ~60 deg nose-up/down
      const shell = pl[1] > -0.3 && !floorPt;
      if (shell) shellHit = true;                 // the body itself, not a bottomed-out bump stop
      lift = Math.max(lift, pen);
      const r = sub(p, car.pos);
      const vp = add(car.vel, cross(car.angVel, r));
      const vn = dot(vp, n);
      if (shell) {   // body sliding on the ground: remember it for scrape sound and marks
        const ts = len(sub(vp, scale(n, vn)));
        car.scrapeNow = Math.max(car.scrapeNow, ts);
        if (ts > 1.2) (car.bodyTouch || (car.bodyTouch = {}))[hi] = [p[0], p[2], ts];
      }
      // lighter knocks still make a clang (no dent)
      if (!SIM_AI && -vn > 1.8 && -vn <= 3.5 && shell && (car.dentCooldown || 0) <= 0) { metalCrunch(0.12 + (-vn - 1.8) * 0.08); car.dentCooldown = 0.1; }
      if (vn >= 0) continue;
      const rn = cross(r, n);
      const k = 1 / MASS + dot(n, cross(invI(rn), r));
      const j = -(1 + 0.2) * vn / k;
      if (!SIM_AI && -vn > 3.5 && shell && (car.dentCooldown || 0) <= 0) {   // body points only, not bump stops (the rival is invincible)
        // impact on the body (roof landing, nose-dive, rollover): crumple it and take damage
        const hit = -vn - 3.5;
        addDent(sub(pl, BOX_C), Math.min(0.42, 0.07 + hit * 0.05), 0.6 + Math.min(0.5, hit * 0.06));
        car.dentCooldown = 0.12;
        if (!SIM_AI) { const q = Math.min(1, len(car.vel) / 25); rumble(0.35 + 0.65 * q, 0.5 * q, 130 + 220 * q); }
        metalCrunch(Math.min(1, 0.25 + hit * 0.09));
        impactMark(p, vp, hit);
        car.lastHit = hit;
        if (hit > 0.6 && (car.shedCd || 0) <= 0) { shedAt(p, Math.min(1, hit / 9)); car.shedCd = 0.25; }
        if (!car.dead && state.mode === 'playing') {
          state.health -= 2 + hit * 3.2;
          if (state.health <= 0) wreckCar();
        }
      }
      let J = scale(n, j);
      const vt = sub(vp, scale(n, vn));
      const vtl = len(vt);
      if (vtl > 1e-3) J = sub(J, scale(vt, Math.min(vtl / k, 0.55 * j) / vtl));
      car.vel = add(car.vel, scale(J, 1 / MASS));
      car.angVel = add(car.angVel, invI(cross(r, J)));
    }
    if (lift > 0) car.pos[1] += lift;

    // Air / landing bookkeeping for stunts
    const wasGrounded = car.grounded;
    car.contacts = contacts;
    car.grounded = contacts > 0 || bodyHit;
    if (wasGrounded && !car.grounded && driving) {
      car.air = { t: 0, pitch: 0, yaw: 0, roll: 0, x0: car.pos[0], z0: car.pos[2] };
      // Clean takeoff: the rear wheels leave the lip after the front ones and kick the nose down, so the
      // car would dive through the whole flight. Like a well-shaped kicker, the pitch rate at takeoff is set
      // to follow the arc of the jump (the nose tracks the falling trajectory). Roll and yaw are kept, and
      // nothing is changed once airborne.
      const v2 = dot(car.vel, car.vel);
      if (v2 > 64) {
        const right = norm(cross(up, fwd));
        const wArc = scale(cross(car.vel, [0, -9.81, 0]), 1 / v2);   // rotation rate of the velocity direction
        const pr = dot(car.angVel, right), want = dot(wArc, right);
        car.angVel = add(car.angVel, scale(right, want - pr));
      }
    }
    if (car.air) {
      // land only once all four wheels are down (or the body hits): a 2-wheel touch keeps the jump going
      if (car.air.landing !== undefined) {
        car.air.landing += h;
        wheels.forEach((w, i) => { if (w.contact) car.air.touched |= 1 << i; });
        if (shellHit) car.air.shell = true;
        if (contacts === 4 || shellHit || car.air.landing > 0.35) {   // floor pan bottoming out isn't a crash
          // on four wheels = all four came down during the landing window and the body never touched
          if (!SIM_AI) landJump(dot(up, groundNormal(car.pos[0], car.pos[2])), car.air.touched === 15 && !car.air.shell);
          car.air = null;
        }
      } else if (car.grounded) {
        car.air.landing = 0;
        car.air.xl = car.pos[0]; car.air.zl = car.pos[2];
        // how it touched down: rear wheels first with the nose a little up counts as a smooth landing too
        const cw = wheels.filter((w) => w.contact);
        car.air.rearFirst = cw.length > 0 && cw.every((w) => !w.front) && !shellHit;
        car.air.touchUp = dot(up, groundNormal(car.pos[0], car.pos[2]));
        car.air.shell = shellHit;
        car.air.touched = 0;
        wheels.forEach((w, i) => { if (w.contact) car.air.touched |= 1 << i; });
        if (contacts === 4 || shellHit) {
          if (!SIM_AI) landJump(dot(up, groundNormal(car.pos[0], car.pos[2])), contacts >= 2 && !shellHit);
          car.air = null;
        }
      }
      if (car.air && car.air.landing === undefined && !car.grounded) {
        car.air.t += h;
        car.air.hmax = Math.max(car.air.hmax || 0, car.pos[1] - COM_Y - api.heightAt(car.pos[0], car.pos[2]));
        car.air.v = car.vel.slice();                               // last airborne velocity (landing keeps the speed)
        car.air.pitch += dot(car.angVel, qRot(car.q, [1, 0, 0])) * h;
        car.air.yaw += dot(car.angVel, up) * h;
        car.air.roll += dot(car.angVel, fwd) * h;
      }
    }

    // Stuck on the roof or side: flip back automatically
    if (car.grounded && up[1] < 0.35 && speed < 7 && !car.dead) {
      car.flippedTime += h;
      if (car.flippedTime > 0.7) resetUpright();
    } else {
      car.flippedTime = 0;
    }
  }

  // Full turns made since takeoff (to name the tricks), each kind counted a little before it is quite complete.
  // The multiplier follows the rotation continuously and never goes below 1: it climbs from x1 to x2 over
  // the first turn, then it is twice the turns (x3 at one and a half, x4 at two...). 0 = no rotation.
  // Rotation under ~40 deg is just the car pitching over a jump, not a trick. On landing, a turn that is
  // almost exactly complete counts as complete.
  const JUMP_PTS = 10;   // points per metre
  function countTurns(a, landed) {
    const flips = Math.floor(Math.abs(a.pitch) / TAU + 0.18);
    const spins = Math.floor(Math.abs(a.yaw) / TAU + 0.15);
    const half = spins === 0 && Math.abs(a.yaw) > Math.PI * 0.85 ? 1 : 0;
    const rolls = Math.floor(Math.abs(a.roll) / TAU + 0.18);
    let turns = 0;
    for (const r of [a.pitch, a.yaw, a.roll]) {
      const t = Math.abs(r) / TAU, near = Math.round(t);
      if (t > 0.11) turns += landed && near > 0 && Math.abs(t - near) < 0.12 ? near : t;
    }
    const mult = turns ? Math.round((turns < 1 ? 1 + turns : 2 * turns) * 10) / 10 : 0;
    return { flips, spins, half, rolls, mult };
  }

  // Twisted ramps: leaving the lip starts a clean barrel roll toward the side the face leans, timed so that one
  // turn (two on a long flight) is just complete at touchdown. The suspension eats most of the twist of the
  // ramp itself, so the spin is given here, over the first instants of the flight.
  function spinRamp() {
    const x = car.pos[0], z = car.pos[2], v = Math.hypot(car.vel[0], car.vel[2]);
    const at = (r) => {
      if (!r || !r.tw || (car.vel[0] * r.dx + car.vel[2] * r.dz) < v * 0.8) return false;
      const px = x - r.ox, pz = z - r.oz, u = px * r.dx + pz * r.dz, w = px * r.dz - pz * r.dx;
      const bend = r.type === 'corkscrew' ? 4.5 : 1;      // that face sweeps sideways
      return u > r.LT - 6 && u < r.LT + 14 && Math.abs(w) < r.W / 2 + bend;
    };
    const k = Math.round(z / SP), cx = Math.round(x / 80), cz = Math.round(z / 80);
    for (let i = -1; i <= 1; i++) { const r = rampInfo(k + i); if (at(r)) return r.tw; }
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { const r = openRamp(cx + i, cz + j); if (at(r)) return r.tw; }
    return 0;
  }
  // seconds until the wheels reach the ground along the flight path (hills and landing slopes included)
  function flightLeft(max) {
    for (let t = 0.04; t <= max; t += 0.04) {
      if (car.pos[1] + car.vel[1] * t - 4.905 * t * t - COM_Y < api.heightAt(car.pos[0] + car.vel[0] * t, car.pos[2] + car.vel[2] * t)) return t;
    }
    return max;
  }
  function rampSpin(h, contacts, up, fwd) {
    const a = car.air;
    if (!a || SIM_AI || contacts || car.dead || a.landing !== undefined || a.t < 0.06 || state.mode !== 'playing') return;
    if (a.spin === undefined) {
      a.spin = 0;
      const tw = spinRamp();
      if (tw) car.vel[1] = Math.min(car.vel[1], 11);     // a banked lip can kick a fast car absurdly high
      const T = tw ? flightLeft(5) : 0;
      if (T > 0.8) {
        a.spin = tw; a.turns = T > 2.2 ? 2 : 1; a.end = a.t + T; a.look = 0;
        a.roll0 = a.roll - Math.asin(clamp(qRot(car.q, [1, 0, 0])[1], -1, 1));    // the ramp has already banked it
      }
    }
    if (!a.spin) return;
    if ((a.look -= h) <= 0) { a.look = 0.08; a.end = a.t + flightLeft(5); }
    // finish a touch early, then hold it level for the landing
    const todo = a.spin * a.turns * TAU - (a.roll - a.roll0), left = a.end - a.t - 0.12;
    const want = clamp(left > 0.1 ? todo / left : todo * 9, -11, 11);
    const e = 1 - Math.exp(-14 * h), wr = dot(car.angVel, fwd);
    const other = sub(car.angVel, scale(fwd, wr));
    car.angVel = add(scale(fwd, wr + (want - wr) * e), scale(other, a.t < 0.5 ? Math.exp(-6 * h) : 1));   // and no tumbling the other ways
  }

  // Trimming the car in flight, very gently, to line up the landing: up / down tips the nose down / up,
  // left / right rolls it to that side. It is a slow turn that stops on release, not
  // a spin that builds up. A key already held at takeoff does nothing until pressed again, so keeping your
  // foot down over a jump doesn't dip the nose.
  const TRIM = 0.42;   // rad/s (24 degrees per second)
  function airTrim(h, contacts, fwd) {
    const a = car.air;
    if (!a || SIM_AI || contacts || car.dead || a.landing !== undefined || state.mode !== 'playing') return;
    const want = { p: (down('arrowup', 'w', 'z') ? 1 : 0) - (down('arrowdown', 's') ? 1 : 0) || touch.pitch || 0,
      s: (down('arrowright', 'd') ? 1 : 0) - (down('arrowleft', 'a', 'q') ? 1 : 0) || touch.steer };
    if (!a.trim) a.trim = { held: { p: Math.sign(want.p), s: Math.sign(want.s) }, w: [0, 0] };
    const { held, w } = a.trim;
    for (const k of ['p', 's']) {
      if (held[k] && Math.sign(want[k]) !== held[k]) held[k] = 0;
      if (held[k]) want[k] = 0;
    }
    // (a twisted ramp's timed roll is left alone)
    const goal = [want.p * TRIM, a.spin ? 0 : want.s * TRIM], e = 1 - Math.exp(-7 * h);
    const axes = [qRot(car.q, [1, 0, 0]), fwd];
    for (let i = 0; i < 2; i++) {
      const d = (goal[i] - w[i]) * e;
      w[i] += d;
      if (d) car.angVel = add(car.angVel, scale(axes[i], d));
    }
  }

  // Landing assist: when the car is about to touch down almost perfectly, its spin is nudged so that it does:
  // wheels level with the ground, nose the way it's flying. It works on where the car WILL be at touchdown,
  // so it only trims the end of a flip or roll. The further off the landing, the weaker the help, down to none.
  const ASSIST_T = 0.8, ASSIST_FULL = 25, ASSIST_MAX = 48;   // seconds before touchdown; degrees off
  function landingAssist(h, contacts, up, fwd) {
    const a = car.air;
    if (!a || SIM_AI || contacts || car.dead || a.landing !== undefined || a.t < 0.3 || state.mode !== 'playing') return;
    // time left before the wheels touch, looked up again every 30 ms
    a.eta = (a.eta ?? 9) - h; a.etaT = (a.etaT ?? 0) - h;
    if (a.etaT <= 0) {
      a.etaT = 0.03; a.eta = 9;
      for (let t = 0.03; t <= ASSIST_T; t += 0.03) {
        const x = car.pos[0] + car.vel[0] * t, z = car.pos[2] + car.vel[2] * t;
        if (car.pos[1] + car.vel[1] * t - 4.905 * t * t - COM_Y < api.heightAt(x, z)) { a.eta = t; a.gn = groundNormal(x, z); break; }
      }
    }
    if (a.eta > ASSIST_T || !a.gn) return;
    const T = Math.max(a.eta, 0.06), n = a.gn, w = len(car.angVel);
    const turn = (v) => (w > 1e-4 ? qRot(qAxis(scale(car.angVel, 1 / w), w * T), v) : v);
    const u1 = turn(up), f1 = turn(fwd);                              // the car at touchdown
    const flat = (v) => sub(v, scale(n, dot(v, n)));
    const fd = flat([car.vel[0], 0, car.vel[2]]), ff = flat(f1);
    if (len(fd) < 4 || len(ff) < 0.3) return;
    const c = cross(u1, n), s = len(c), tilt = Math.atan2(s, dot(u1, n));
    const yaw = Math.atan2(dot(cross(ff, fd), n), dot(ff, fd));       // left to turn to face the way it flies
    const off = Math.max(tilt, Math.abs(yaw)) * 180 / Math.PI;
    if (a.off0 === undefined) a.off0 = window.__assistOff = +off.toFixed(0);
    const k = clamp((ASSIST_MAX - off) / (ASSIST_MAX - ASSIST_FULL), 0, 1);
    if (k <= 0 || window.__noAssist) return;
    let dw = add(s > 1e-4 ? scale(c, tilt / s) : [0, 0, 0], scale(n, yaw));
    dw = scale(dw, k / T);
    const m = len(dw), cap = 5;                                       // rad/s: a nudge, never a snap
    if (m > cap) dw = scale(dw, cap / m);
    car.angVel = add(car.angVel, scale(dw, 1 - Math.exp(-9 * h)));
    // lined up: calm the last of the spin so it settles on its wheels instead of rocking
    if (T < 0.15 && off < 10) car.angVel = scale(car.angVel, Math.exp(-14 * h));
  }

  function landJump(upright, fourWheels) {
    const a = car.air;
    if (a.t < 0.55 || state.mode !== 'playing') return;
    if (state.twoPending || state.t - (state.twoEnd ?? -9) < 1.5) return;   // a bounce off two wheels isn't a jump
    if (upright < 0.35) { popup('WIPEOUT'); jumpMeter.result = { len: 0, ok: false, t: 1.6 }; return; }
    // jump length: takeoff to first touchdown, only for a landing on all four wheels
    const jumpLen = Math.hypot((a.xl ?? car.pos[0]) - a.x0, (a.zl ?? car.pos[2]) - a.z0);
    const { flips, spins, half, rolls, mult } = countTurns(a, true);
    const names = [];
    if (flips) names.push((flips > 1 ? flips + 'x ' : '') + (a.pitch > 0 ? 'FRONTFLIP' : 'BACKFLIP'));
    if (rolls) names.push((rolls > 1 ? rolls + 'x ' : '') + 'BARREL ROLL');
    if (spins) names.push(spins * 360 + '°');
    if (half) names.push('180°');
    const tricks = flips + rolls + spins + half;
    const parts = [];
    let pts = Math.round(a.t * 40);
    const spun = mult > 0;
    if (spun) {
      if (!names.length) names.push('SPIN');
      // the longer the jump, the more each turn is worth: multiplier x distance
      pts += Math.round(mult * jumpLen * JUMP_PTS);
      parts.push(`${names.join(' + ')}: ${jumpLen.toFixed(1)} m ×${mult.toFixed(1)}`);
    } else parts.push(a.t > 1.6 ? 'BIG AIR' : 'AIR');
    // Smooth landing: facing the way you're going, and down on all four wheels together, or on the
    // two rear wheels first with the nose only slightly up (under ~20 deg)
    const fw = qRot(car.q, [0, 0, 1]), lv = a.v || car.vel;
    const fl = Math.hypot(fw[0], fw[2]), vl = Math.hypot(lv[0], lv[2]);
    const straight = fl > 1e-3 && vl > 2 && (fw[0] * lv[0] + fw[2] * lv[2]) / (fl * vl) > Math.cos(5 * Math.PI / 180);
    const onWheels = (fourWheels && upright > 0.8) || (a.rearFirst && (a.touchUp ?? 0) > Math.cos(20 * Math.PI / 180) && upright > 0.8);
    const smooth = straight && onWheels && !a.shell;
    window.__lastLand = { ang: +(Math.acos(Math.min(1, Math.max(-1, (fw[0] * lv[0] + fw[2] * lv[2]) / (fl * vl || 1)))) * 180 / Math.PI).toFixed(1), fourWheels, upright: +upright.toFixed(2), rearFirst: a.rearFirst, touchUp: +(a.touchUp ?? 0).toFixed(2), shell: a.shell, touched: a.touched, landing: +(a.landing ?? -1).toFixed(2), t: +a.t.toFixed(2), len: +jumpLen.toFixed(1) };
    if (tricks && smooth) pts = Math.round(pts * 1.25);
    if (onWheels && jumpLen > 4) {
      if (!spun) { pts += Math.round(jumpLen * JUMP_PTS); parts.unshift(`${jumpLen.toFixed(1)} m JUMP`); }
      if (jumpLen > (state.bestJump || 0)) {
        if (state.bestJump) parts.push('RECORD');
        state.bestJump = jumpLen;
        try { localStorage.setItem('boomrun.bestJump', jumpLen.toFixed(1)); } catch (e) { /* storage blocked */ }
      }
      jumpMeter.result = { len: jumpLen, mult, ok: true, t: 2.6 };
    }
    // Perfect landing: all four wheels down together, level with the ground -> soak up the bounce,
    // bonus points and a short turbo kick
    const bigJump = a.t >= 1.1 || jumpLen >= 15;
    if (smooth && (bigJump || tricks)) {
      parts.push('SMOOTH LANDING');
      pts += 150;
      // a perfect landing patches the car up a bit: some health back and the dents ease out
      if (state.health < 100) {
        state.health = Math.min(100, state.health + 15);
        for (const d of dents) d.k = scale(d.k, 0.7);
        dentsDirty = true;
        parts.push('REPAIR');
      }
      car.landSoft = 0.5;
      api.landDust(car);
      rumble(0.35, 0.3, 140);
      car.padT = Math.max(car.padT || 0, 1.4);
      car.boost = 100;
      speedFx = 1;
      // keep all the speed you flew with, then kick forward: no slowdown from the impact
      const v0 = a.v || car.vel;
      const sp0 = Math.hypot(v0[0], v0[2]), spNow = Math.hypot(car.vel[0], car.vel[2]);
      const f = car.heading, gn = groundNormal(car.pos[0], car.pos[2]);
      let dir = sub(f, scale(gn, dot(f, gn))); dir = norm(dir);
      const along = dot(car.vel, dir) >= 0 ? 1 : -1;
      const target = Math.max(sp0, spNow) + 8;
      car.vel = add(scale(gn, Math.min(0, dot(car.vel, gn)) * 0.2), scale(dir, along * target));
      if (engine) blowOff(1);
    }
    state.bonus += pts;
    car.boost = Math.min(100, car.boost + 25 + tricks * 20);
    popup(`${parts.join(' + ')}  +${pts}`);
  }

  // ---------------------------------------------------------------------------
  // Audio: engine hum + falling-bomb whistle
  // ---------------------------------------------------------------------------
  let engine = null;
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
  function startEngine() {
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
  function roofClunk(v) {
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
  function blowOff(pressure) {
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

  // Boost feel: eased screen effect (radial blur, FOV kick) + glowing tail-light and exhaust light trails
  let speedFx = 0;
  const TRAIL_LIFE = 0.45;
  // twin exhaust tips (car-local): the turbo trails and boost flames come out of these
  const EXH_X = 0.48 * K, EXH_Y = 0.3, EXH_Z = -1.63;
  const TRAIL_PTS = [[EXH_X, EXH_Y * K - COM_Y, (EXH_Z - 0.03) * K], [-EXH_X, EXH_Y * K - COM_Y, (EXH_Z - 0.03) * K]];
  const trailHist = [[], []];
  let trailClock = 0;
  function slerpQ(a, b, t) {
    let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
    const bb = d < 0 ? b.map((v) => -v) : b; d = Math.abs(d);
    if (d > 0.9995) return qNorm(a.map((v, i) => v + (bb[i] - v) * t));
    const th = Math.acos(d), s0 = Math.sin((1 - t) * th) / Math.sin(th), s1 = Math.sin(t * th) / Math.sin(th);
    return a.map((v, i) => v * s0 + bb[i] * s1);
  }
  function boostFx(dt) {
    if (car.healT > 0) {
      car.healT = Math.max(0, car.healT - dt);
      const hf = car.healFrom, el = HEAL_T - car.healT;
      if (hf && el < REP_UP) {
        // lift a little, turn upright, set down: physics is held while this plays
        const t = el / REP_UP, e = t * t * (3 - 2 * t);
        const px = hf.p0[0] + hf.v0[0] * el, pz = hf.p0[2] + hf.v0[2] * el;
        const gy = api.heightAt(px, pz) + COM_Y + 0.05;
        car.q = slerpQ(hf.q0, hf.q1, e);
        car.pos = [px, hf.p0[1] + (gy - hf.p0[1]) * e + Math.sin(Math.PI * t) * 0.9, pz];
        car.vel = hf.v0.slice(); car.angVel = [0, 0, 0];
        hf.placed = false;
      } else if (hf && !hf.placed) {
        hf.placed = true;
        const cam = car.camDir;
        placeCar(hf.p0[0] + hf.v0[0] * REP_UP, hf.p0[2] + hf.v0[2] * REP_UP, hf.yaw);
        car.vel = hf.v0.slice(); car.camDir = cam;
        car.healT = Math.min(car.healT, REP_DENT + REP_MARKS);
      }
    }
    const spd = Math.hypot(car.vel[0], car.vel[2]);
    const target = car.dead || state.mode !== 'playing' ? 0 : car.boosting ? Math.min(1, 0.55 + spd / 90) : Math.min(0.25, Math.max(0, (spd - 28) / 60));
    speedFx += (target - speedFx) * Math.min(1, dt * (target > speedFx ? 5 : 2.5));
    // continuous light-trail ribbons from the tail lights (drawn as glowing segments, not particles)
    trailClock += dt;
    const on = car.boosting && !car.dead && spd > 6;
    TRAIL_PTS.forEach((lp, i) => {
      const h = trailHist[i];
      while (h.length && trailClock - h[0].t > TRAIL_LIFE) h.shift();
      if (!on) return;
      const w = add(car.pos, qRot(car.q, lp));
      const last = h[h.length - 1];
      if (!last || Math.hypot(w[0] - last.p[0], w[1] - last.p[1], w[2] - last.p[2]) > 0.35) h.push({ p: w, t: trailClock });
      else if (last) last.head = w;
    });
  }
  // soft camera-facing glow segment (same additive pass as the turbo trails)
  function glowSeg(draws, a, b, wdt, e) {
    const d = sub(b, a), L = len(d);
    if (L < 1e-3) return;
    const u = scale(d, 1 / L), mid = scale(add(a, b), 0.5);
    const eye = car.camEye || add(car.pos, [0, 3, 0]);
    let wv = cross(u, sub(eye, mid)); const wl = len(wv);
    if (wl < 1e-4) return;
    wv = scale(wv, 1 / wl);
    const nv = cross(u, wv);
    draws.push({ key: 'box', glow: true, m: new Float32Array([
      u[0] * L, u[1] * L, u[2] * L, 0, wv[0] * wdt, wv[1] * wdt, wv[2] * wdt, 0,
      nv[0] * 0.002, nv[1] * 0.002, nv[2] * 0.002, 0, mid[0], mid[1], mid[2], 1]), color: [0, 0, 0, 0], emit: e });
  }
  // Repair sequence (R): 1) the car turns back onto its four wheels, 2) the body pops back into shape,
  // 3) the scratches and grime fade away
  const REP_UP = 0.55, REP_DENT = 0.6, REP_MARKS = 0.6;
  const HEAL_T = REP_UP + REP_DENT + REP_MARKS;
  function drawTrails(draws) {
    TRAIL_PTS.forEach((lp, i) => {
      const h = trailHist[i];
      if (!h.length) return;
      const pts = h.map((e) => ({ p: e.p, t: e.t }));
      if (car.boosting && !car.dead) pts.push({ p: add(car.pos, qRot(car.q, lp)), t: trailClock });
      for (let k = 1; k < pts.length; k++) {
        const a = pts[k - 1], b = pts[k];
        const d = sub(b.p, a.p), L = len(d);
        if (L < 1e-3) continue;
        const age = Math.min(1, (trailClock - (a.t + b.t) / 2) / TRAIL_LIFE), f = (1 - age) * (1 - age);
        // camera-facing soft ribbon: width axis perpendicular to both the segment and the view ray,
        // a gaussian falloff across it in the shader; additive, so it stays translucent
        const u = scale(d, 1 / L);
        const mid = scale(add(a.p, b.p), 0.5);
        const eye = car.camEye || add(car.pos, [0, 3, 0]);
        let wv = cross(u, sub(eye, mid)); const wl = len(wv);
        if (wl < 1e-4) continue;
        wv = scale(wv, 1 / wl);
        const nv = cross(u, wv);
        const wdt = 0.22 + 0.35 * age;                        // spreads out as it ages
        const tip = Math.min(1, k / 3);                       // eases in at the old end
        const e = f * tip;
        draws.push({ key: 'box', glow: true, m: new Float32Array([
          u[0] * L, u[1] * L, u[2] * L, 0,
          wv[0] * wdt, wv[1] * wdt, wv[2] * wdt, 0,
          nv[0] * 0.002, nv[1] * 0.002, nv[2] * 0.002, 0,
          mid[0], mid[1], mid[2], 1]),
          color: [0, 0, 0, 0], emit: [0.08 * e, 0.3 * e, 0.85 * e, 0] });
      }
    });
  }

  // ---- Terrain hash (same as the shader's)
  function hashI(x, y) {
    let h = ((Math.imul(x >>> 0, 1597334673) ^ Math.imul(y >>> 0, 3812015801)) ^ TR.hseed) >>> 0;
    h = (Math.imul(h, 747796405) + 2891336453) >>> 0;
    h = Math.imul(((h >>> ((h >>> 28) + 4)) ^ h) >>> 0, 277803737) >>> 0;
    h = ((h >>> 22) ^ h) >>> 0;
    return h / 4294967295;
  }
  // ---- Desert test (mirror of desertAt() in the terrain shader): red clay, salt flats, sand drifts
  const TOFF = TR.off;
  function gnoise(x, y) {
    const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
    const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10), uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
    const a = hashI(ix, iy), b = hashI(ix + 1, iy), c = hashI(ix, iy + 1), d = hashI(ix + 1, iy + 1);
    return (a + (b - a) * ux) * (1 - uy) + (c + (d - c) * ux) * uy;
  }
  function fbm(x, y, oct) {
    let sum = 0, nrm = 0, a = 0.5;
    for (let i = 0; i < oct; i++) {
      sum += a * gnoise(x, y); nrm += a;
      const nx = (0.8 * x - 0.6 * y) * 2.03 + 1.7, ny = (0.6 * x + 0.8 * y) * 2.03 + 9.2;
      x = nx; y = ny; a *= 0.5;
    }
    return sum / nrm;
  }
  const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  function biomeType(cx, cy) {
    const r = hashI(cx + 7, cy + 733);
    return r < 0.34 ? 0 : r < 0.52 ? 1 : r < 0.66 ? 2 : r < 0.8 ? 3 : 4;
  }
  function desertAt(x, z) {
    const wx = x + TOFF[0] * 0.7 + (gnoise(x * 0.005 + 3, z * 0.005 + 7) - 0.5) * 150 + (gnoise(x * 0.02 + 5, z * 0.02 + 1) - 0.5) * 30;
    const wz = z + TOFF[1] * 0.7 + (gnoise(x * 0.005 + 11, z * 0.005 + 2) - 0.5) * 150 + (gnoise(x * 0.02 + 2, z * 0.02 + 9) - 0.5) * 30;
    const gx = wx / 320, gz = wz / 320, cx = Math.floor(gx), cz = Math.floor(gz);
    // soft Voronoi, same weights as the shader's biome()
    const ds = []; let d1 = 99;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const ax = cx + i, az = cz + j;
      const d = Math.hypot(gx - ax - hashI(ax + 401, az + 17), gz - az - hashI(ax + 23, az + 409));
      ds.push([d, ax, az]); d1 = Math.min(d1, d);
    }
    let acc = 0, ws = 0;
    for (const [d, ax, az] of ds) { const wt = Math.exp(-(d - d1) * 160 / 14); const t = biomeType(ax, az); acc += (t === 1 || t === 2 ? 1 : 0) * wt; ws += wt; }
    const road = sstep(ROAD_HW + 2, ROAD_HW + 14, Math.abs(roadSD(x, z)));
    const bio = acc / ws * (0.35 + 0.65 * road);
    const sand = sstep(0.48, 0.72, fbm(x * 0.018 + 40, z * 0.018 + 2, 4));
    return Math.min(1, Math.max(bio, sand));
  }

  // ---- Tumbleweeds: a few dry bushes rolling with the wind across the desert
  const weeds = [];
  // A tumbleweed: stems radiate evenly from the core, then curl along the shell, forking into fine twigs,
  // so the twigs mesh into a round, see-through ball (unit radius). Each twig: [a, b, thickness, shade].
  function buildWeed() {
    const t = [];
    const rnd = (a, b) => a + Math.random() * (b - a);
    const rndDir = () => { const a = Math.random() * TAU, z = 2 * Math.random() - 1, r = Math.sqrt(1 - z * z); return [r * Math.cos(a), z, r * Math.sin(a)]; };
    const MAXT = 330;
    const grow = (p, d, th, depth) => {
      for (let k = 0; k < 4 && t.length < MAXT; k++) {
        const r = len(p);
        // outward near the core, tangent (curling round) near the shell
        if (r > 0.55) { const nrm = scale(p, 1 / r); d = norm(sub(d, scale(nrm, dot(d, nrm) * (r > 0.85 ? 1.15 : 0.6)))); }
        d = norm(add(d, scale(rndDir(), 0.45)));
        let q = add(p, scale(d, rnd(0.1, 0.2)));
        const rq = len(q); if (rq > 1) q = scale(q, rnd(0.93, 1) / rq);
        t.push([p, q, th, 0.72 + 0.4 * Math.min(1, rq) + rnd(-0.07, 0.07)]);
        p = q; th = Math.max(0.016, th * 0.88);
        if (depth < 3 && Math.random() < 0.55) grow(p, norm(add(d, scale(rndDir(), 1.1))), th * 0.85, depth + 1);
      }
    };
    // evenly spread stems (golden-spiral directions)
    const N = 20;
    for (let k = 0; k < N; k++) {
      const z = 1 - 2 * (k + 0.5) / N, rr = Math.sqrt(1 - z * z), a = k * 2.39996;
      grow([0, 0, 0], [rr * Math.cos(a), z, rr * Math.sin(a)], 0.028, 0);
    }
    return t;
  }
  const WEED_SHAPES = [buildWeed(), buildWeed(), buildWeed()];
  let weedTimer = 0;
  function updateWeeds(dt) {
    const wd = norm([0.6 + 0.4 * Math.sin(state.t * 0.05), 0, 0.35]);
    const cp = car.pos;
    weedTimer -= dt;
    if (weedTimer <= 0 && weeds.length < 4) {
      weedTimer = 1.5;
      const a = Math.random() * TAU, r = 30 + Math.random() * 70;
      const x = cp[0] + Math.cos(a) * r, z = cp[2] + Math.sin(a) * r;
      if (desertAt(x, z) > 0.75 && Math.abs(roadSD(x, z)) > ROAD_HW + 1) {
        const R = 0.45 + Math.random() * 0.25;
        weeds.push({ p: [x, api.heightAt(x, z) + R, z], v: [0, 0, 0], q: qAxis(norm([Math.random(), Math.random(), Math.random()]), Math.random() * TAU),
          R, speed: 2.5 + Math.random() * 3, phase: Math.random() * TAU, shape: WEED_SHAPES[weeds.length % WEED_SHAPES.length],
          tint: 0.85 + Math.random() * 0.3 });
      }
    }
    for (let i = weeds.length - 1; i >= 0; i--) {
      const w = weeds[i];
      // wind push with gusts; gravity; bounce off the ground
      const gust = 0.6 + 0.4 * Math.sin(state.t * 1.3 + w.phase) + 0.25 * Math.sin(state.t * 3.1 + w.phase * 2);
      const tgt = scale(wd, w.speed * gust);
      w.v[0] += (tgt[0] - w.v[0]) * Math.min(1, 1.5 * dt);
      w.v[2] += (tgt[2] - w.v[2]) * Math.min(1, 1.5 * dt);
      w.v[1] -= 9.81 * dt;
      w.p = add(w.p, scale(w.v, dt));
      const gy = api.heightAt(w.p[0], w.p[2]) + w.R;
      if (w.p[1] < gy) {
        w.p[1] = gy;
        if (w.v[1] < 0) w.v[1] = -w.v[1] * 0.45;
        if (Math.random() < 1.2 * dt) w.v[1] += 1.5 + Math.random() * 2.5;     // the odd hop
      }
      // the car sends them flying
      const dc = sub(w.p, cp);
      if (len(dc) < w.R + 1.4) {
        const cv = car.vel;
        w.v = add(scale(cv, 1.1), add(scale(norm(dc), 4), [0, 3 + len(cv) * 0.25, 0]));
        w.p = add(cp, scale(norm(dc), w.R + 1.45));
      }
      // roll: spin about the axis across the motion
      const hv = Math.hypot(w.v[0], w.v[2]);
      if (hv > 0.05) {
        const ax = norm([w.v[2], 0, -w.v[0]]);
        w.q = qNorm(qMul(qAxis(ax, hv / w.R * dt), w.q));
      }
      // desert only: one that rolls out of it crumbles away
      w.chk = (w.chk || 0) - dt;
      if (w.chk <= 0) { w.chk = 0.4; if (desertAt(w.p[0], w.p[2]) < 0.45) w.leaving = true; }
      if (w.leaving) { w.R -= dt * 0.35; if (w.R < 0.05) { weeds.splice(i, 1); continue; } }
      if (Math.hypot(w.p[0] - cp[0], w.p[2] - cp[2]) > 140) weeds.splice(i, 1);
    }
  }
  function drawWeeds(draws) {
    const off = [0, 0, 0, 0];
    const cp = car.pos;
    for (const w of weeds) {
      const dist = Math.hypot(w.p[0] - cp[0], w.p[2] - cp[2]);
      const step = dist > 60 ? 3 : dist > 30 ? 2 : 1;                 // fewer twigs far away
      const tw = w.shape;
      for (let k = 0; k < tw.length; k += step) {
        const [a0, b0, th, shade] = tw[k];
        const a = add(w.p, qRot(w.q, scale(a0, w.R))), b = add(w.p, qRot(w.q, scale(b0, w.R)));
        const d = sub(b, a), L = len(d); if (L < 1e-4) continue;
        const u = scale(d, 1 / L), ax = [0, -u[2], u[1]], s2 = len(ax);
        const q = s2 < 1e-5 ? Q_ID : qAxis(scale(ax, 1 / s2), Math.atan2(s2, u[0]));
        const sh = shade * w.tint, T = th * w.R * (step > 1 ? 1.4 : 1);
        // sun-bleached straw: pale gold at the tips, warm brown at the core; a touch of light scattered
        // through the dry twigs so the thin stems don't go black on their shaded side
        draws.push({ key: 'cyl', m: trs(scale(add(a, b), 0.5), q, [L * 1.1, T, T]),
          color: [0.6 * sh, 0.46 * sh, 0.28 * sh, 0.95], emit: [0.03 * sh, 0.022 * sh, 0.012 * sh, 0] });
      }
    }
  }

  const SP = 60, PAD_LEN = 8, PAD_W = 5;
  function chainOf(k) {
    const kc = Math.floor(k / 3);
    if (k < 3 && k > -6) return null;
    if (hashI(kc, 7001) > 0.15) return null;
    return { i: k - kc * 3, side: hashI(kc, 7003) < 0.5 ? 1 : -1 };
  }
  // ---- Jump kits along the road (mirror of roadKit / kitSlot / kitFrame in the terrain shader)
  function roadKit(k) {
    const rk = hashI(k, 6047);
    let K = { L: 12, W: 6, LW: 10, D: 14, Ld: 24, type: 'kicker' };
    if (rk >= 0.16 && rk < 0.30) K = { L: 16, W: 7, LW: 12, D: 22, Ld: 30, type: 'big' };
    if ((rk >= 0.30 && rk < 0.50) || k === 1 || k === -1) K = { L: 16, W: 10, LW: 14, D: 16, Ld: 26, type: 'twisted' };
    if (rk >= 0.50 && rk < 0.64 && Math.abs(k) > 1) K = { L: 12, W: 7, LW: 12, D: 12, Ld: 26, type: 'hip' };
    if (rk >= 0.64 && rk < 0.72 && Math.abs(k) > 1) K = { L: 40, W: 7, LW: 7, D: 0, Ld: 0, type: 'rollers' };
    if ((rk >= 0.72 && Math.abs(k) > 1) || k === 2) K = { L: 18, W: 8, LW: 15, D: 18, Ld: 28, type: 'corkscrew' };
    if (k === 0) K = { L: 16, W: 7, LW: 12, D: 22, Ld: 30, type: 'big' };
    // which way the face twists (+1 / -1: direction of the barrel roll it gives), 0 = flat
    const fwd = hashI(k, 6043) < 0.75 ? 1 : -1;
    K.tw = K.type === 'twisted' ? (hashI(k, 6067) < 0.5 ? 1 : -1) : K.type === 'corkscrew' ? -slotSide(k) * fwd : 0;
    K.LT = K.L;
    K.KT = K.L + K.D + K.Ld;
    return K;
  }
  const slotSide = (k) => (((k + Math.trunc(TR.off[0])) & 1) === 0 ? 1 : -1);
  const isLoopSlotK = (k) => false;   // half loops removed
  function kitSlot(k) {
    if (chainOf(k) || isLoopSlotK(k)) return false;
    if (chainOf(k - 1) || chainOf(k + 1)) return false;
    return hashI(k, 6011) < 0.38 || Math.abs(k) <= 1;
  }
  function kitFrame(k, K) {
    const zc = (k + (hashI(k, 6029) - 0.5) * 0.06) * SP;
    let tx = roadDX(zc), tz = 1; const tl = Math.hypot(tx, tz); tx /= tl; tz /= tl;
    const nx = tz, nz = -tx, side = slotSide(k);
    const fwd = k === 0 || hashI(k, 6043) < 0.75 ? 1 : -1;
    const off = ROAD_HW + Math.max(K.W, K.LW) * 0.5 + 4 + 2 * hashI(k, 6053);
    let dx = tx * fwd + nx * side * 0.08, dz = tz * fwd + nz * side * 0.08; const dl = Math.hypot(dx, dz); dx /= dl; dz /= dl;
    return { ox: roadX(zc) + nx * side * off - dx * K.KT * 0.5, oz: zc + nz * side * off - dz * K.KT * 0.5, dx, dz };
  }
  // Ramps out in the open (mirror of bigRamp in the terrain shader): start of the face, direction
  function openRamp(cx, cz) {
    const r0 = hashI(cx + 101, cz + 7);
    if (r0 >= 0.92 || hashI(cx + 211, cz + 97) > 0.3) return null;
    const x = (cx + (hashI(cx + 9, cz + 1) - 0.5) * 0.3) * 80, z = (cz + (hashI(cx + 4, cz + 8) - 0.5) * 0.3) * 80;
    if (Math.abs(roadSD(x, z)) < 42) return null;
    const a = hashI(cx + 3, cz + 55) * TAU, dx = Math.sin(a), dz = Math.cos(a), rv = hashI(cx + 91, cz + 41);
    const L = r0 < 0.16 ? (rv < 0.5 ? 36 : 49) : r0 < 0.28 ? 50 : r0 < 0.38 ? 40 : rv < 0.35 ? 43 : 49;   // kit lengths
    const sd = hashI(cx + 77, cz + 3) < 0.5 ? 1 : -1;
    const tw = r0 < 0.16 ? (rv < 0.5 ? 0 : -sd) : r0 >= 0.38 && rv >= 0.35 ? sd : 0;   // twisted faces: 15 m long, 10 m wide
    return { ox: x - dx * L / 2, oz: z - dz * L / 2, dx, dz, tw, LT: 15, W: 10 };
  }
  // ---- Turbo pads. Every ramp gets one lined up with its face, close enough to hit the lip at full boost but
  // with room to straighten up. Roadside ramps get a second one in the lane, well before, aimed at the first.
  const PAD_NEAR = 16, PAD_FAR = 62;   // m from the foot of the ramp to the pad's centre
  let pads = [];
  function updatePads() {
    const px = car.pos[0], pz = car.pos[2], out = [];
    const put = (id, x, z, dx, dz, far) => out.push({ id, x, z, dx, dz, far, d: Math.hypot(x - px, z - pz) });
    const k0 = Math.round(pz / SP);
    for (let k = k0 - 5; k <= k0 + 5; k++) {
      const r = rampInfo(k);
      if (!r) continue;
      const x1 = r.ox - r.dx * PAD_NEAR, z1 = r.oz - r.dz * PAD_NEAR;
      put('n' + k, x1, z1, r.dx, r.dz, false);
      // in the lane on the ramp's side of the road
      const zf = r.oz - r.dz * PAD_FAR, t = Math.hypot(roadDX(zf), 1), nx = 1 / t, nz = -roadDX(zf) / t;
      const sd = Math.sign((r.ox - roadX(r.oz)) || 1) * ROAD_HW * 0.3;
      const x2 = roadX(zf) + nx * sd, z2 = zf + nz * sd, l = Math.hypot(x1 - x2, z1 - z2);
      put('f' + k, x2, z2, (x1 - x2) / l, (z1 - z2) / l, true);
    }
    const cx = Math.round(px / 80), cz = Math.round(pz / 80);
    for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) {
      const r = openRamp(cx + i, cz + j);
      if (r) put('o' + (cx + i) + ',' + (cz + j), r.ox - r.dx * PAD_NEAR, r.oz - r.dz * PAD_NEAR, r.dx, r.dz, false);
    }
    pads = out.sort((a, b) => a.d - b.d).slice(0, 20);
    const u = new Float32Array(80).fill(1e6);
    pads.forEach((p, i) => u.set([p.x, p.z, p.dx, p.dz], i * 4));
    api.setPads(u);
  }
  function checkPads() {
    updatePads();
    if (car.dead || state.mode !== 'playing' || !car.contacts) return;
    const v = Math.hypot(car.vel[0], car.vel[2]);
    for (const p of pads) {
      if (p.d > 5) break;   // sorted by distance
      const rx = car.pos[0] - p.x, rz = car.pos[2] - p.z;
      if (Math.abs(rx * p.dx + rz * p.dz) > PAD_LEN / 2 || Math.abs(rx * p.dz - rz * p.dx) > PAD_W / 2) continue;
      if (car.padId === p.id && state.t - car.padHitT < 1.2) continue;
      const along = car.vel[0] * p.dx + car.vel[2] * p.dz;
      if (Math.abs(along) < v * 0.6) continue;           // only cutting across it
      car.padId = p.id; car.padHitT = state.t;
      car.padT = 1.3;                                    // forced boost burst
      car.boost = 100;
      // a kick in the direction of travel; near the ramp it eases off when already very fast, so the
      // jump still reaches the landing slope, and it takes out half of the sideways drift
      const s = Math.sign(along) || 1, kick = s * (p.far ? 9 : clamp(38 - v, 3, 9));
      const lat = s > 0 ? (car.vel[0] * p.dz - car.vel[2] * p.dx) * 0.5 : 0;
      car.vel[0] += p.dx * kick - p.dz * lat; car.vel[2] += p.dz * kick + p.dx * lat;
      popup('TURBO!');
      rumble(0.25, 0.7, 260);
      speedFx = Math.max(speedFx, 1);
      break;
    }
  }

  // Crash impact marks: a gouge in the soil (or a scuffed, chipped patch on asphalt) where the body hits,
  // dragged a little along the direction of travel, plus a puff of dust and debris
  function impactMark(p, vp, hit) {
    const g = api.heightAt(p[0], p[2]);
    const hv = Math.hypot(vp[0], vp[2]);
    const dx = hv > 0.5 ? vp[0] / hv : 1, dz = hv > 0.5 ? vp[2] / hv : 0;
    const L = 0.6 + Math.min(2.5, hit * 0.35 + hv * 0.08);
    const x1 = p[0] + dx * L, z1 = p[2] + dz * L;
    const onRoad = Math.abs(roadSD(p[0], p[2])) < ROAD_HW + 0.2;
    const w = 0.35 + Math.min(0.5, hit * 0.06);
    api.addRut(p[0], p[2], x1, z1, w, Math.min(onRoad ? 0.03 : 0.16, (onRoad ? 0.01 : 0.05) + hit * 0.012));
    // dark scuff
    const nx = -dz * w, nz = dx * w, y0 = g + 0.03, y1 = api.heightAt(x1, z1) + 0.03;
    const a = Math.min(0.9, 0.45 + hit * 0.06);
    api.addSkid([p[0] + nx, y0, p[2] + nz], [p[0] - nx, y0, p[2] - nz], [x1 + nx, y1, z1 + nz], [x1 - nx, y1, z1 - nz], a, a * 0.7);
    for (let i = 0; i < 3 + Math.min(6, hit); i++)
      api.spawnDust(p[0], g + 0.2, p[2], (Math.random() - 0.5) * 4 + dx * hv * 0.3, 1 + Math.random() * 2.5, (Math.random() - 0.5) * 4 + dz * hv * 0.3, 0.6 + Math.random() * 0.8);
  }

  function stopEngine() {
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
  const GEARS = [9, 17, 26, 37, 50, 66, 90];   // top speed of each gear, m/s
  let dashGear = 0;
  function updateEngine() {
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
  // ---------------------------------------------------------------------------
  // Crash audio: recorded metal / sheet / glass impacts (Kenney Impact Sounds, CC0) layered and
  // pitched down to car scale, plus a synthesized low-end thump, a bending-metal stress groan made
  // from a stretched sheet hit, a rattle of loose bits bouncing after big hits, and grinding chatter
  // while the body slides. Everything goes through its own saturation -> compressor -> short-reverb bus.
  // ---------------------------------------------------------------------------
  const SFX = { buffers: {}, loading: false, bus: null };
  const SFX_SETS = { metalH: 'Metal_heavy', metalM: 'Metal_medium', metalL: 'Metal_light', plateH: 'Plate_heavy', plateM: 'Plate_medium', glassH: 'Glass_heavy', glassM: 'Glass_medium' };
  function loadSfx(ctx) {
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
  function glassSmash() {
    const ctx = api.audio();
    if (!ctx || !api.soundOn() || ctx.state !== 'running') return;
    loadSfx(ctx);
    if (ctx.currentTime - lastGlass < 0.12) return;
    lastGlass = ctx.currentTime;
    const bus = sfxBus(ctx), t = ctx.currentTime;
    voice(ctx, bus, 'glassH', t, { rate: rand(0.92, 1.08), gain: 0.42, pan: rand(-0.4, 0.4), hp: 700, send: 0.3, hall: 0.2 });
    for (let i = 0; i < 3; i++) voice(ctx, bus, 'glassM', t + rand(0.05, 0.35), { rate: rand(1.1, 1.5), gain: rand(0.08, 0.16), pan: rand(-0.7, 0.7), hp: 2000, send: 0.25 });
  }
  function metalCrunch(intensity, delay = 0) {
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
  function scrapeChatter(dt) {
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

  function whistle(b, duration) {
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

  // ---------------------------------------------------------------------------
  // Per-frame update
  // ---------------------------------------------------------------------------
  // ---------------------------------------------------------------------------
  // Rival car (CPU): the exact same physics as the player's car (its own wheels and suspension),
  // driven by an autopilot pressing virtual keys. Roams near the player without tailing them,
  // hunts ramps for stunts, kicks a trick in at takeoff. Invincible; repositioned out of sight
  // when stuck, flipped for too long, or left behind.
  // ---------------------------------------------------------------------------
  const aiCar = {
    pos: [8, 0, -30], vel: [0, 0, 0], q: Q_ID.slice(), angVel: [0, 0, 0],
    grounded: true, steer: 0, steerAngle: 0, flippedTime: 0, contacts: 0,
    braking: false, dead: false, heading: [0, 0, 1], groundH: 0, boost: 100, boosting: false, air: null,
  };
  const aiWheels = makeWheels();
  const ai = {
    plan: null, planT: 0, wander: Math.random() * 100, lastRamp: null, goal: null,
    stuckT: 0, revT: 0, lastPos: [8, 0, -30], trick: null, wasGround: true, dustT: 0, flipT: 0,
    get pos() { return aiCar.pos; },
  };
  const aiH = (x, z) => api.heightAt(x, z);
  function withAI(fn) {
    const pc = car, pw = wheels;
    car = aiCar; wheels = aiWheels; SIM_AI = true;
    try { return fn(); } finally { car = pc; wheels = pw; SIM_AI = false; }
  }
  function rampInfo(k) {     // roadside ramp k: start point, direction, length (mirror of padSlot / shaders)
    const ch = chainOf(k);
    if (ch) {
      if (ch.i !== 0) return null;
      const zc = k * SP;
      let tx = roadDX(zc), tz = 1; const tl = Math.hypot(tx, tz); tx /= tl; tz /= tl;
      const nx = tz, nz = -tx, LT = 10 + 3.5 + 38, off = ROAD_HW + 3.5 + 5.6;
      return { ox: roadX(zc) + nx * ch.side * off - tx * LT * 0.5, oz: zc + nz * ch.side * off - tz * LT * 0.5, dx: tx, dz: tz, LT, chain: true };
    }
    if (!kitSlot(k)) return null;
    const K = roadKit(k), F = kitFrame(k, K);
    return { ox: F.ox, oz: F.oz, dx: F.dx, dz: F.dz, LT: K.LT, KT: K.KT, type: K.type, W: K.W, tw: K.tw };
  }
  function aiPlace(x, z, yaw, speed) {
    withAI(() => {
      placeCar(x, z, yaw);
      const f = [Math.sin(yaw), 0, Math.cos(yaw)];
      car.vel = [f[0] * speed, 0, f[2] * speed];
      car.boost = 100;
    });
    ai.trick = null; ai.stuckT = 0; ai.revT = 0; ai.flipT = 0; ai.goal = null; ai.plan = null; ai.lastPos = aiCar.pos.slice();
  }
  // Rival car on / off (settings menu). Off: parked far below the world, not simulated or drawn.
  let rivalOn = true;
  function rivalActive() {
    const want = !api.rival || api.rival();
    if (want !== rivalOn) {
      rivalOn = want;
      if (want) aiTeleport();
      else { aiCar.pos = [1e6, -1e4, 1e6]; aiCar.vel = [0, 0, 0]; aiCar.angVel = [0, 0, 0]; }
    }
    return rivalOn;
  }
  function aiTeleport() {
    // behind the player and off to one side: the chase camera looks forward, so it pops in unseen
    const h = car.heading, sd = Math.random() < 0.5 ? 1 : -1;
    const x = car.pos[0] - h[0] * 40 + h[2] * sd * 13, z = car.pos[2] - h[2] * 40 - h[0] * sd * 13;
    aiPlace(x, z, Math.atan2(h[0], h[2]), Math.max(10, Math.hypot(car.vel[0], car.vel[2])));
  }
  function aiPickPlan() {
    const kp = Math.floor(car.pos[2] / SP + 0.5);
    let best = null;
    for (let k = kp - 3; k <= kp + 4; k++) {
      const r = rampInfo(k);
      if (!r) continue;
      for (const dir of [1, -1]) {   // both ends work: approach from the side the rival is on
        const sx = dir > 0 ? r.ox : r.ox + r.dx * r.LT, sz = dir > 0 ? r.oz : r.oz + r.dz * r.LT;
        const ux = r.dx * dir, uz = r.dz * dir;
        const ex = sx - ux * 30, ez = sz - uz * 30;          // run-up start
        const dPlayer = Math.hypot(sx - car.pos[0], sz - car.pos[2]);
        if (dPlayer > 45) continue;
        const dAi = Math.hypot(ex - aiCar.pos[0], ez - aiCar.pos[2]);
        const cost = dAi + 0.5 * dPlayer + (ai.lastRamp === k ? 200 : 0);
        if (!best || cost < best.cost) best = { cost, k, sx, sz, ux, uz, LT: r.LT };
      }
    }
    ai.plan = best && best.cost < 150 ? best : { roam: true };
    ai.planT = 0;
  }
  function aiBlast(x, z, power) {
    if (!rivalOn) return;
    const dx = aiCar.pos[0] - x, dz = aiCar.pos[2] - z, d = Math.hypot(dx, dz);
    const R = 9 + 3 * Math.min(3, power || 1);
    if (d > R || d < 1e-3) return;
    const k = 1 - d / R;
    // a physical shove: up and away, with a tumble (it's invincible, and the autopilot recovers)
    aiCar.vel = add(aiCar.vel, [dx / d * 7 * k, 5 + 6 * k, dz / d * 7 * k]);
    aiCar.angVel = add(aiCar.angVel, [rand(-3, 3) * k, rand(-1, 1) * k, rand(-3, 3) * k]);
  }
  // Autopilot: chooses a goal, then steers / throttles / brakes / boosts like a player would
  function aiDrive(dt) {
    const P = car.pos, H = car.heading, A = aiCar;
    const dPlayer = Math.hypot(A.pos[0] - P[0], A.pos[2] - P[2]);
    ai.wander += dt; ai.planT += dt;
    if (!ai.plan || (ai.plan.roam && ai.planT > 3) || ai.planT > 14) aiPickPlan();
    let gx, gz, vWant, boost = false;
    const pl = ai.plan;
    const fwd = qRot(A.q, [0, 0, 1]), vf = dot(A.vel, fwd), speed = Math.hypot(A.vel[0], A.vel[2]);
    if (dPlayer > 36) {                              // catching up: aim ahead of the player, not at them
      gx = P[0] + H[0] * 18 + H[2] * 10; gz = P[2] + H[2] * 18 - H[0] * 10;
      vWant = Math.max(30, Math.hypot(car.vel[0], car.vel[2]) * 1.3); boost = dPlayer > 42; ai.catchUp = true;
    } else if (pl && !pl.roam) {
      const rx = A.pos[0] - pl.sx, rz = A.pos[2] - pl.sz;
      const along = rx * pl.ux + rz * pl.uz, lat = rx * pl.uz - rz * pl.ux;
      if (along > pl.LT + 2 || (along > -4 && Math.abs(lat) > 3.5)) { ai.lastRamp = pl.k; ai.plan = null; gx = P[0]; gz = P[2]; vWant = 20; }
      else {
        // pure pursuit along the ramp line, from 30 m out
        const t = along < -30 ? -30 : Math.min(pl.LT + 8, along + 12);
        gx = pl.sx + pl.ux * t; gz = pl.sz + pl.uz * t;
        vWant = 25;
        const aligned = Math.abs(lat) < 1.5 && (fwd[0] * pl.ux + fwd[2] * pl.uz) > 0.97;
        if (along > -22 && aligned) { vWant = 31; boost = along > -14; }
      }
    } else {
      // roam: a point that drifts around the player (alongside / ahead), never right on them
      const a = ai.wander * 0.23, side = Math.sin(a) * 15, f = 12 + 9 * Math.sin(ai.wander * 0.37 + 1);
      gx = P[0] + H[0] * f + H[2] * side; gz = P[2] + H[2] * f - H[0] * side; vWant = 17 + 7 * Math.sin(ai.wander * 0.5);
    }
    if (dPlayer < 7) { const ax = A.pos[0] - P[0], az = A.pos[2] - P[2]; gx = A.pos[0] + ax * 3; gz = A.pos[2] + az * 3; }
    if (dPlayer <= 36) ai.catchUp = false;
    const onRamp = pl && !pl.roam && dPlayer <= 36;
    if (!ai.goal) ai.goal = [gx, gz];
    const gk = 1 - Math.exp(-dt / (onRamp ? 0.15 : 0.7));
    ai.goal[0] += (gx - ai.goal[0]) * gk; ai.goal[1] += (gz - ai.goal[1]) * gk;
    // steering: heading error -> virtual stick (positive = right, the player's D key)
    const yaw = Math.atan2(A.heading[0], A.heading[2]);
    let err = Math.atan2(ai.goal[0] - A.pos[0], ai.goal[1] - A.pos[2]) - yaw;
    err = Math.atan2(Math.sin(err), Math.cos(err));
    // close to the goal: drive through it instead of circling it at full lock
    const dGoal = Math.hypot(ai.goal[0] - A.pos[0], ai.goal[1] - A.pos[2]);
    if (dGoal < 14 && !onRamp) { err *= dGoal / 14; ai.goal[0] += A.heading[0] * 14 * dt; ai.goal[1] += A.heading[2] * 14 * dt; }
    let steer = clamp(-err * 1.5, -1, 1);
    // slow for the turn ahead
    if (Math.abs(err) > 0.3) vWant = Math.min(vWant, Math.max(9, 34 - Math.abs(err) * 18));
    // stuck (against something, nose in a ditch): back out turning the other way
    ai.revT = Math.max(0, ai.revT - dt);
    if (A.grounded && speed < 1.5 && !ai.revT) { ai.stuckT += dt; if (ai.stuckT > 1.2) { ai.revT = 1.3; ai.stuckT = 0; } } else if (speed > 4) ai.stuckT = 0;
    if (ai.revT) {
      AIN.gas = false; AIN.brake = true; AIN.hand = false; AIN.boost = false; AIN.steer = -steer;
    } else {
      AIN.gas = vf < vWant - 0.5;
      AIN.brake = vf > vWant + 4;
      AIN.hand = false;
      AIN.boost = boost && Math.abs(err) < (ai.catchUp ? 0.4 : 0.15);
      AIN.steer = steer;
    }
    return dPlayer;
  }
  // Trick kicked in at takeoff: a roll or flip sized to the expected airtime; then the spin is caught
  // so it comes down on its wheels (no physics cheat on the player, only on the invincible rival)
  function aiTrickStep(h) {
    const A = aiCar;
    const airborne = !A.grounded && A.contacts === 0;
    if (ai.wasGround && airborne) ai.lastTakeoff = A.vel[1];
    if (ai.wasGround && airborne && A.vel[1] > 3) {
      const T = 2 * A.vel[1] / 9.81 + 0.25;
      if (T > 1.0 && Math.random() < 0.8) {
        const axes = [[0, 0, 1], [1, 0, 0], [0, 0, 1], [0, 1, 0]];   // barrel roll (twice as likely), flip, flat spin
        const ax = axes[Math.floor(Math.random() * axes.length)];
        const n = T > 2.4 && Math.random() < 0.5 ? 2 : 1, sg = Math.random() < 0.5 ? -1 : 1;
        ai.trick = { ax, total: n * 2 * Math.PI, done: 0, rate: n * 2 * Math.PI / (T * 0.78) * sg };
      }
    }
    ai.wasGround = !airborne;
    if (!airborne) { ai.trick = null; return; }
    const tr = ai.trick;
    if (tr) {
      const axW = qRot(A.q, tr.ax);
      const cur = dot(A.angVel, axW);
      if (tr.done < tr.total - 0.35) {
        // hold the spin rate around the trick axis
        A.angVel = add(A.angVel, scale(axW, (tr.rate - cur) * Math.min(1, 12 * h)));
      } else {
        A.angVel = scale(A.angVel, Math.exp(-6 * h));
      }
      tr.done += Math.abs(cur) * h;
    }
    if (!tr || tr.done >= tr.total - 0.35) {
      // level out for the landing: torque toward upright (yaw left free)
      const up = qRot(A.q, [0, 1, 0]);
      const c = cross(up, [0, 1, 0]);
      A.angVel = add(A.angVel, scale(c, 9 * h));
      const yawW = scale([0, 1, 0], A.angVel[1]);
      A.angVel = add(yawW, scale(sub(A.angVel, yawW), Math.exp(-2.5 * h)));
    }
  }
  function updateAI(dt) {
    if (!rivalActive() || dt <= 0) return;
    const dPlayer = aiDrive(dt);
    const n = Math.ceil(dt / (1 / 120));
    for (let i = 0; i < n; i++) {
      withAI(() => physicsStep(dt / n));
      aiTrickStep(dt / n);
      // car-to-car contact: equal masses, a soft sphere between the two centers of mass
      if (!car.dead) {
        const d = sub(car.pos, aiCar.pos), dl = len(d);
        if (dl < 2.4 && dl > 1e-3) {
          const nrm = scale(d, 1 / dl), pen = 2.4 - dl;
          car.pos = add(car.pos, scale(nrm, pen * 0.5)); aiCar.pos = sub(aiCar.pos, scale(nrm, pen * 0.5));
          const rel = dot(sub(aiCar.vel, car.vel), nrm);
          if (rel > 0) { const j = scale(nrm, rel * 0.8); car.vel = add(car.vel, j); aiCar.vel = sub(aiCar.vel, j); }
        }
      }
    }
    // dust off-road
    ai.dustT -= dt;
    const sp = Math.hypot(aiCar.vel[0], aiCar.vel[2]);
    if (aiCar.contacts >= 2 && sp > 9 && ai.dustT <= 0 && Math.abs(roadSD(aiCar.pos[0], aiCar.pos[2])) > ROAD_HW + 1) {
      ai.dustT = 0.06;
      const f = aiCar.heading;
      api.spawnDust(aiCar.pos[0] - f[0] * 1.4, aiCar.groundH + 0.2, aiCar.pos[2] - f[2] * 1.4, -f[0] * 2 + rand(-1, 1), rand(0.4, 1.5), -f[2] * 2 + rand(-1, 1), rand(0.5, 1.0));
    }
    // flipped and not recovering, stuck for good, lost, or left behind: reposition out of sight
    const up = qRot(aiCar.q, [0, 1, 0]);
    ai.flipT = up[1] < 0.3 && aiCar.grounded ? ai.flipT + dt : 0;
    if (ai.flipT > 2) { ai.flipT = 0; withAI(() => resetUpright()); }
    ai.farT = (ai.farT || 0) + dt;
    if (ai.farT > 3) {
      if (Math.hypot(aiCar.pos[0] - ai.lastPos[0], aiCar.pos[2] - ai.lastPos[2]) < 5) aiTeleport();
      ai.farT = 0; ai.lastPos = aiCar.pos.slice();
    }
    if (dPlayer > 70 || !isFinite(aiCar.pos[1]) || aiCar.pos[1] < aiH(aiCar.pos[0], aiCar.pos[2]) - 3) aiTeleport();
  }
  { const det = api.detonate; api.detonate = (x, z, power, ...rest) => { aiBlast(x, z, power); petBlast(x, z, power); { const q = (power || 1) * 22 / (Math.hypot(x - car.pos[0], z - car.pos[2]) + 14); if (q > 0.15) rumble(q, q * 0.6, 160 + 260 * Math.min(1, q)); } return det(x, z, power, ...rest); }; }
  const AI_PAINT = [0.03, 0.16, 0.55, 1.1];
  function drawAI(draws) {
    if (!rivalOn) return;
    const W = M.multiply(M.multiply(trs(aiCar.pos, aiCar.q, [1, 1, 1]), trs([0, -COM_Y, 0], Q_ID, [1, 1, 1])), ROOT);
    const off = [0, 0, 0, 0];
    for (const node of api.carModel) {
      const wh = aiWheels.find((w) => w.name === node.name);
      if (wh) {
        const spin = qAxis([1, 0, 0], -wh.spin);
        const q = qMul(node.r, wh.front ? qMul(qAxis([0, 1, 0], aiCar.steerAngle), spin) : spin);
        const t = [wh.nt[0], wh.nt[1] + (STATIC - wh.len) / CAR_SCALE, wh.nt[2]];
        drawWheel(draws, M.multiply(W, trs(t, q, wh.ns)));
        continue;
      }
      const m = M.multiply(M.multiply(W, SQUASH), trs(node.t, node.r, node.s));
      api.carPrimitives(node.mesh).forEach((prim) => {
        let color, emit = off;
        if (prim.name.startsWith('paint')) color = AI_PAINT;
        else if (prim.name === 'window') color = [0.025, 0.03, 0.035, 1.8];
        else if (prim.name === 'lightFront') { color = [0.9, 0.88, 0.8, 1.2]; emit = [5, 4.5, 3.4, 0]; }
        else if (prim.name === 'lightBack') { color = [0.5, 0.04, 0.03, 1]; emit = aiCar.braking ? [7, 0.3, 0.1, 0] : [1.2, 0.05, 0.03, 0]; }
        else color = carMaterial(prim.name, prim.color, false).color;
        draws.push({ key: prim.key, m, color, emit });
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Animals (Kenney Cube Pets, CC0): they wander, flee speeding cars, get bowled over by the cars
  // and thrown by blasts, then shake it off and get back up. They also stir the smoke they're in.
  const PET_SCALE = { cow: 0.95, pig: 0.72, chick: 0.5, bunny: 0.55, deer: 0.85, dog: 0.62, fox: 0.62, hog: 0.75 };
  const PET_MAX = 8, PET_CY = 0.62;   // model-space height of the body center
  const pets = [];
  let petTimer = 0;
  const yawQ = (y) => qAxis([0, 1, 0], y);
  // Habitat: grass patches (CPU mirror of the terrain shader's grass mask) and puddles
  function grassAt(x, z) {
    if (Math.abs(roadSD(x, z)) < ROAD_HW + 3) return 0;
    if (sstep(0.48, 0.72, fbm(x * 0.018 + 40, z * 0.018 + 2, 4)) > 0.4) return 0;   // sand
    if (desertAt(x, z) > 0.5) return 0;
    return sstep(0.47, 0.55, fbm(x * 0.21 + 90, z * 0.21 + 15, 4));
  }
  const wetAt = (x, z) => api.waterAt(x, z) > api.heightAt(x, z) + 0.02;
  function nearWater(x, z, r = 3) {
    for (let k = 0; k < 8; k++) { const a = k * TAU / 8; if (wetAt(x + Math.cos(a) * r, z + Math.sin(a) * r)) return a; }
    return null;
  }
  const habitat = (x, z) => (wetAt(x, z) ? -1 : nearWater(x, z) !== null ? 1.2 : grassAt(x, z) > 0.5 ? 1 : 0);
  function petSpawn() {
    const P = car.pos, models = api.petModels;
    for (let tries = 0; tries < 40; tries++) {
      const a = rand(0, TAU), d = rand(28, 90);
      const x = P[0] + Math.cos(a) * d, z = P[2] + Math.sin(a) * d;
      if (Math.abs(roadSD(x, z)) < ROAD_HW + 2 || habitat(x, z) <= 0) continue;
      const type = Math.floor(Math.random() * models.length), m = models[type];
      const s = (PET_SCALE[m.name] || 0.7) * rand(0.9, 1.1), yaw = rand(0, TAU);
      const nodes = m.nodes.map((n) => ({ ...n,
        leg: n.name.startsWith('leg-') ? ((n.name.includes('front') === n.name.includes('right')) ? 0 : Math.PI) : null,
        wing: n.name === 'wing-left' ? 1 : n.name === 'wing-right' ? -1 : 0, body: n.name === 'body' }));
      pets.push({ type, m, nodes, s, pos: [x, api.heightAt(x, z) + PET_CY * s, z], vel: [0, 0, 0], yaw, q: yawQ(yaw), angVel: [0, 0, 0],
        mode: 'idle', t: rand(0.5, 2.5), want: yaw, speed: 0, ph: rand(0, TAU), restT: 0, flee: 0, getup: null, air: 0,
        home: [x, z], graze: 0, checkT: 0 });
      return;
    }
  }
  // Pick a heading that keeps the animal on its patch: back home if it strayed, else the best of a few tries
  function petPickWay(p) {
    const dh = Math.hypot(p.home[0] - p.pos[0], p.home[1] - p.pos[2]);
    if (dh > 40 && habitat(p.pos[0], p.pos[2]) > 0) { p.home = [p.pos[0], p.pos[2]]; }
    else if (dh > 9) return Math.atan2(p.home[0] - p.pos[0], p.home[1] - p.pos[2]) + rand(-0.4, 0.4);
    let best = p.yaw + rand(-1.8, 1.8), bs = -9;
    for (let k = 0; k < 6; k++) {
      const a = p.yaw + rand(-2.4, 2.4), x = p.pos[0] + Math.sin(a) * 4, z = p.pos[2] + Math.cos(a) * 4;
      const sc = habitat(x, z) + Math.random() * 0.3;
      if (sc > bs) { bs = sc; best = a; }
    }
    return best;
  }

  // Cartoon sounds (CC0 recordings): bonk + squeak when hit, slide-whistle fall when blasted,
  // boing on the bounces, dizzy whistle or a cork pop when they get back up
  const PET_SFX = { pet_boing1: [10, 0, 0], pet_boing2: [0.5, 0, 0], pet_bonk: [0.95, 0, 0], pet_dizzy: [1.4, 0, 0],
    pet_fall: [1.1, 0, 0], pet_pop: [1, 0.08, 0], pet_squeak: [0.6, 0, 0] };
  const SQUEAKS = [[0.1, 1.05], [1.6, 1.05], [3.3, 1.2]];
  let petSfxT = {};
  function petSfx(name, p, gain = 1, opts = {}) {
    const ctx = api.audio();
    if (!ctx || !api.soundOn() || ctx.state !== 'running') return;
    const buf = api.rec(name), cfg = PET_SFX[name];
    if (!buf || !cfg) return;
    const d = Math.hypot(p.pos[0] - car.pos[0], p.pos[2] - car.pos[2]);
    if (d > 90) return;
    const now = ctx.currentTime;
    if (now - (petSfxT[name] || 0) < (opts.gap ?? 0.12)) return;   // don't stack copies of the same sound
    petSfxT[name] = now;
    const src = ctx.createBufferSource(); src.buffer = buf;
    src.playbackRate.value = (opts.rate ?? 1) * (1.3 - 0.45 * p.s) * rand(0.94, 1.06);   // small animals squeak higher
    const g = ctx.createGain(); g.gain.value = cfg[0] * gain * 0.55 * Math.min(1, 9 / (6 + d));
    const pn = ctx.createStereoPanner();
    const h = car.heading, hl = Math.hypot(h[0], h[2]) || 1;
    pn.pan.value = clamp(((p.pos[0] - car.pos[0]) * h[2] - (p.pos[2] - car.pos[2]) * h[0]) / hl / Math.max(6, d), -0.8, 0.8);
    src.connect(g).connect(pn).connect((ctx.gameOut || ctx.destination));
    const off = opts.offset ?? cfg[1], dur = opts.dur;
    if (dur) src.start(now + (opts.delay || 0), off, dur); else src.start(now + (opts.delay || 0), off);
  }
  const squeak = (p, gain = 1, delay = 0) => { const [o, d] = SQUEAKS[Math.floor(Math.random() * SQUEAKS.length)]; petSfx('pet_squeak', p, gain, { offset: o, dur: d, delay, gap: 0.2 }); };
  function petKnock(p, v, spin) {
    p.mode = 'tumble'; p.getup = null; p.restT = 0; p.bounces = 0; p.tumbleT = 0;
    p.vel = v;
    p.angVel = [rand(-1, 1) * spin, rand(-0.5, 0.5) * spin, rand(-1, 1) * spin];
    api.spawnDust(p.pos[0], p.pos[1] - 0.3, p.pos[2], v[0] * 0.2, 1, v[2] * 0.2, 1.2);
  }
  function petBlast(x, z, power) {
    const R = 12 + 4 * Math.min(3, power || 1);
    let voiced = 0;
    for (const p of pets) {
      const dx = p.pos[0] - x, dz = p.pos[2] - z, d = Math.hypot(dx, dz);
      if (d > R || d < 1e-3) continue;
      const k = 1 - d / R;
      p.pos[1] += 0.1;
      petKnock(p, add(p.vel, [dx / d * 13 * k, 6 + 11 * k, dz / d * 13 * k]), 6 + 12 * k);
      p.flee = 4;
      if (voiced === 0) petSfx('pet_fall', p, 1, { delay: 0.12, gap: 0.8 });
      else if (voiced < 3) squeak(p, 0.8, 0.05 + voiced * 0.13);
      voiced++;
    }
  }
  // Blast waves: when the ring reaches an animal it is bowled over, or, further out, shoved and scared off.
  // (right next to the explosion, petBlast has already sent it flying)
  function petShocks() {
    for (const s of api.shocks()) {
      if (!s.R || s.R > 90) continue;
      if (!s.pets) s.pets = new Set();
      let voiced = 0;
      for (const p of pets) {
        if (s.pets.has(p)) continue;
        const dx = p.pos[0] - s.x, dz = p.pos[2] - s.z, d = Math.hypot(dx, dz);
        if (d > s.R || d < 1e-3) continue;
        s.pets.add(p);
        if (p.mode === 'tumble' || p.frozen) continue;
        const ux = dx / d, uz = dz / d, k = s.size * (0.6 + 0.8 * s.k) * 28 / (28 + d) / Math.max(0.8, p.s || 1);
        if (k > 0.75) {                                     // off its feet, rolling away from the blast
          p.pos[1] += 0.1;
          petKnock(p, add(p.vel, [ux * 6.5 * k, 2 + 2.6 * k, uz * 6.5 * k]), 4 + 4 * k);
          p.flee = 4;
        } else if (k > 0.3) {                               // staggers, then runs
          p.pos[0] += ux * 0.35 * k; p.pos[2] += uz * 0.35 * k;
          p.flee = Math.max(p.flee || 0, 2 + 3 * k); p.want = Math.atan2(ux, uz);
        } else continue;
        if (voiced < 2) squeak(p, 0.7, 0.05 + voiced * 0.12);
        voiced++;
      }
    }
  }
  function petHit(p, C) {
    if (!C || !C.heading) return;
    const h = C.heading, hl = Math.hypot(h[0], h[2]) || 1, fx = h[0] / hl, fz = h[2] / hl;
    const dx = p.pos[0] - C.pos[0], dz = p.pos[2] - C.pos[2], dy = p.pos[1] - C.pos[1];
    const along = dx * fx + dz * fz, side = dx * fz - dz * fx, r = 0.45 * p.s + 0.1;
    if (Math.abs(along) > 2.1 + r || Math.abs(side) > 1.05 + r || dy < -1.4 || dy > 1.6) return;
    const rel = sub(C.vel, p.vel), sp = len(rel);
    const sd = Math.sign(side) || 1;
    if (sp > 3) {
      // bowled over: thrown ahead and a little to the side, spinning
      petKnock(p, add(scale(C.vel, 1.1), [fz * sd * sp * 0.25, 3 + sp * 0.28, -fx * sd * sp * 0.25]), 8 + sp * 0.5);
      p.pos[1] += 0.2; p.flee = 4;
      petSfx('pet_bonk', p, Math.min(1.2, 0.6 + sp * 0.03));
      squeak(p, 1, 0.06);
      if (C === car) C.vel = scale(C.vel, 0.985);
    } else {
      // nudged: slide out of the way
      const push = (1.05 + r - Math.abs(side)) * 0.5;
      p.pos[0] += fz * sd * push; p.pos[2] -= fx * sd * push;
      p.flee = Math.max(p.flee, 1.5); p.want = Math.atan2(fz * sd, -fx * sd);
    }
  }
  function petWalk(p, dt) {
    p.t -= dt; p.flee = Math.max(0, p.flee - dt);
    for (const C of [car, aiCar]) {
      const dx = p.pos[0] - C.pos[0], dz = p.pos[2] - C.pos[2], d = Math.hypot(dx, dz), sp = Math.hypot(C.vel[0], C.vel[2]);
      if (d < 16 && sp > 5) { p.flee = Math.max(p.flee, 2.5); p.want = Math.atan2(dx, dz); }
    }
    if (p.flee > 0) p.mode = 'run';
    else if (p.mode === 'run' || p.t <= 0) {
      if (Math.random() < 0.5) { p.mode = 'walk'; p.want = petPickWay(p); p.t = rand(2, 5); }
      else { p.mode = 'idle'; p.t = rand(2, 5); }
    }
    // walking: don't wade into puddles or wander off the patch (check a step ahead now and then)
    p.checkT -= dt;
    if (p.mode === 'walk' && p.checkT <= 0) {
      p.checkT = 0.5;
      const ax = p.pos[0] + Math.sin(p.yaw) * 1.2, az = p.pos[2] + Math.cos(p.yaw) * 1.2;
      if (wetAt(ax, az)) { p.mode = 'idle'; p.t = rand(3, 6); }                 // reached the water: drink
      else if (habitat(ax, az) <= 0 && habitat(p.pos[0], p.pos[2]) > 0) p.want = petPickWay(p);
    }
    // grazing / drinking: head down while standing on grass or at the water's edge
    const feed = p.mode === 'idle' && (grassAt(p.pos[0], p.pos[2]) > 0.5 || nearWater(p.pos[0], p.pos[2], 1.6) !== null);
    p.graze += ((feed ? 1 : 0) - p.graze) * Math.min(1, dt * 3);
    const vmax = (p.mode === 'run' ? 5.5 : p.mode === 'walk' ? 1.3 : 0) * (0.55 + 0.5 * p.s);
    p.speed += (vmax - p.speed) * Math.min(1, dt * 4);
    const e = Math.atan2(Math.sin(p.want - p.yaw), Math.cos(p.want - p.yaw));
    p.yaw += e * Math.min(1, dt * (p.mode === 'run' ? 6 : 2));
    const fx = Math.sin(p.yaw), fz = Math.cos(p.yaw);
    p.pos[0] += fx * p.speed * dt; p.pos[2] += fz * p.speed * dt;
    // small hop in the stride for the little ones, and sticking to the ground
    const hop = (p.s < 0.6 && p.speed > 0.3) ? Math.abs(Math.sin(p.ph)) * 0.12 * p.s * 2 : 0;
    p.pos[1] = api.heightAt(p.pos[0], p.pos[2]) + PET_CY * p.s + hop;
    p.vel = [fx * p.speed, 0, fz * p.speed];
    p.ph += dt * (2 + p.speed * 5 / Math.max(0.4, p.s));
    // keep facing along a slope a little (tilt to the ground normal)
    const g = (x, z) => api.heightAt(x, z), e2 = 0.6;
    const nx = g(p.pos[0] - e2, p.pos[2]) - g(p.pos[0] + e2, p.pos[2]), nz = g(p.pos[0], p.pos[2] - e2) - g(p.pos[0], p.pos[2] + e2);
    const tilt = qMul(qAxis([1, 0, 0], clamp(-nz / (2 * e2), -0.4, 0.4)), qAxis([0, 0, 1], clamp(nx / (2 * e2), -0.4, 0.4)));
    p.q = qNorm(qMul(tilt, yawQ(p.yaw)));
  }
  function petTumble(p, dt) {
    p.vel[1] -= 16 * dt;
    p.tumbleT = (p.tumbleT || 0) + dt;
    p.pos = add(p.pos, scale(p.vel, dt));
    const w = len(p.angVel);
    if (w > 1e-4) p.q = qNorm(qMul(qAxis(scale(p.angVel, 1 / w), w * dt), p.q));
    p.ph += dt * 14;
    const gnd = api.heightAt(p.pos[0], p.pos[2]) + 0.42 * p.s;
    if (p.pos[1] < gnd) {
      p.pos[1] = gnd;
      if (p.vel[1] < -2.5) {
        api.spawnDust(p.pos[0], gnd - 0.3, p.pos[2], p.vel[0] * 0.15, 0.6, p.vel[2] * 0.15, 0.9);
        if (p.bounces++ < 2) petSfx(Math.random() < 0.5 ? 'pet_boing1' : 'pet_boing2', p, Math.min(1.3, -p.vel[1] / 8) * (p.bounces === 1 ? 1 : 0.6), { gap: 0.18 });
      }
      p.vel[1] = p.vel[1] < -1.5 ? -p.vel[1] * 0.35 : 0;
      const f = Math.exp(-3.5 * dt);
      p.vel[0] *= f; p.vel[2] *= f;
      p.angVel = scale(p.angVel, Math.exp(-4 * dt));
      if (Math.hypot(p.vel[0], p.vel[2]) < 0.9 && w < 1.8 && Math.abs(p.vel[1]) < 0.5) p.restT += dt; else p.restT = 0;
      if (p.restT > 0.45 || (p.tumbleT > 3.5 && Math.abs(p.vel[1]) < 0.5)) {   // settled (or sliding on a slope for too long)
        // stand back up, facing wherever the nose ended up
        const f3 = qRot(p.q, [0, 0, 1]);
        const yaw = Math.hypot(f3[0], f3[2]) > 0.2 ? Math.atan2(f3[0], f3[2]) : rand(0, TAU);
        p.getup = { from: p.q.slice(), to: yawQ(yaw), yaw, t: 0, y0: p.pos[1] };
        if (Math.random() < 0.55) petSfx('pet_dizzy', p, 0.8, { gap: 0.5 }); else petSfx('pet_pop', p, 0.9, { delay: 0.35, gap: 0.3 });
        p.mode = 'getup';
      }
    }
  }
  function petGetup(p, dt) {
    const G = p.getup; G.t += dt / 0.55;
    const k = Math.min(1, G.t), e = k * k * (3 - 2 * k);
    const to = (G.from[0] * G.to[0] + G.from[1] * G.to[1] + G.from[2] * G.to[2] + G.from[3] * G.to[3]) < 0 ? G.to.map((x) => -x) : G.to;
    p.q = qNorm(G.from.map((x, i) => x + (to[i] - x) * e));
    const yGround = api.heightAt(p.pos[0], p.pos[2]) + PET_CY * p.s;
    p.pos[1] = G.y0 + (yGround - G.y0) * e + Math.sin(k * Math.PI) * 0.25 * p.s;
    p.vel = [0, 0, 0];
    if (k >= 1) { p.yaw = G.yaw; p.getup = null; p.mode = 'run'; p.speed = 0; p.flee = Math.max(p.flee, 1.5); }
  }
  function updatePets(dt) {
    if (dt <= 0) return;
    petShocks();
    petTimer -= dt;
    if (petTimer <= 0 && pets.length < PET_MAX) { petSpawn(); petTimer = rand(0.4, 1.6); }
    for (let i = pets.length - 1; i >= 0; i--) {
      const p = pets[i];
      if (Math.hypot(p.pos[0] - car.pos[0], p.pos[2] - car.pos[2]) > 140) { pets.splice(i, 1); continue; }
      if (p.frozen) continue;   // debug: hold a pose
      if (p.mode === 'tumble') petTumble(p, dt);
      else if (p.mode === 'getup') petGetup(p, dt);
      else petWalk(p, dt);
      if (p.mode !== 'tumble') { petHit(p, car); petHit(p, aiCar); }
    }
  }
  function drawPets(draws) {
    const color = [0.68, 0.68, 0.68, 0.12], emit = [0, 0, 0, 0];   // Kenney colors are near-white: tone down so sunlit faces stay out of the bloom
    for (const p of pets) {
      const W = M.multiply(trs(p.pos, p.q, [p.s, p.s, p.s]), trs([0, -PET_CY, 0], Q_ID, [1, 1, 1]));
      const amp = p.mode === 'run' ? 0.85 : p.mode === 'walk' ? 0.45 : p.mode === 'tumble' ? 0.9 : 0;
      const world = [];
      p.nodes.forEach((n, i) => {
        let r = n.r, t = n.t;
        if (n.leg !== null && amp) r = qMul(r, qAxis([1, 0, 0], Math.sin(p.ph + n.leg) * amp));
        if (n.wing) r = qMul(r, qAxis([0, 0, 1], n.wing * (p.mode === 'idle' ? 0 : (0.25 + 0.55 * Math.abs(Math.sin(p.ph * 1.7))) * (p.mode === 'walk' ? 0.4 : 1))));
        if (n.body && p.speed > 0.2 && p.mode !== 'tumble') t = [t[0], t[1] + Math.abs(Math.sin(p.ph)) * 0.05, t[2]];
        if (n.body && p.mode === 'idle') t = [t[0], t[1] + Math.sin(state.t * 2 + p.ph) * 0.012, t[2]];
        if (n.body && p.graze > 0.01 && p.mode !== 'tumble') r = qMul(r, qAxis([1, 0, 0], p.graze * (0.32 + 0.06 * Math.sin(state.t * 7 + p.ph))));   // head down: graze / drink
        const L = trs(t, r, n.s);
        world[i] = n.parent >= 0 ? M.multiply(world[n.parent], L) : M.multiply(W, L);
        if (n.mesh >= 0) draws.push({ key: `pet:${p.type}:${n.mesh}`, m: world[i], color, emit });
      });
    }
  }
  function petUniforms(u) {
    pets.slice(0, PET_MAX).forEach((p, i) => {
      const h = Math.max(0, p.pos[1] - PET_CY * p.s - api.heightAt(p.pos[0], p.pos[2]));
      u.set([p.pos[0], p.pos[2], 0.55 * p.s + 0.2, 0.8 * Math.exp(-h * 0.6)], 204 + i * 4);
    });
  }

  // ---------------------------------------------------------------------------
  // Half loops beside the road: a wooden track that curls up past vertical to an upside-down top.
  // The terrain is a heightfield (no overhangs), so the loop is a mesh with scripted physics: enter it
  // straight and fast, the car follows the curve (losing speed to gravity), and at the top it is thrown
  // off upside down and backwards, still rotating, to come down on its wheels. Too slow: it falls off.
  // ---------------------------------------------------------------------------
  const LOOP_R = 6.5, LOOP_W = 5.2, LOOP_T = 0.3;
  const isLoopSlot = (k) => false;   // half loops removed
  const loopCache = new Map();
  function loopAt(k) {
    if (loopCache.has(k)) return loopCache.get(k);
    let L = null;
    if (isLoopSlot(k)) {
      const zc = k * SP;
      let tx = roadDX(zc), tz = 1; const tl = Math.hypot(tx, tz); tx /= tl; tz /= tl;
      const nx = tz, nz = -tx;
      const side = slotSide(k), fwd = hashI(k, 6103) < 0.75 ? 1 : -1;
      const off = ROAD_HW + LOOP_W * 0.5 + 6;
      const dir = [tx * fwd, 0, tz * fwd];
      const ex = roadX(zc) + nx * side * off - dir[0] * LOOP_R * 0.5, ez = zc + nz * side * off - dir[2] * LOOP_R * 0.5;
      const lat = norm(cross([0, 1, 0], dir));                 // lateral axis
      const axis = norm(cross(dir, [0, 1, 0]));                // pitch axis: rotating dir about it turns it up
      L = { k, dir, lat, axis, E: [ex, 0, ez], y0: null };
    }
    loopCache.set(k, L);
    if (loopCache.size > 64) loopCache.delete(loopCache.keys().next().value);
    return L;
  }
  function loopBase(L) { if (L.y0 === null) L.y0 = api.heightAt(L.E[0], L.E[2]); return L.y0; }
  function nearLoops(x, z) {
    const out = [], k0 = Math.round(z / SP);
    for (let k = k0 - 3; k <= k0 + 3; k++) { const L = loopAt(k); if (L) out.push(L); }
    return out;
  }
  // point on the track centre line at angle phi (0 = bottom, pi = top), at radius r from the loop centre
  function loopPoint(L, phi, r) {
    const y = loopBase(L) + LOOP_R, c = Math.cos(phi), s = Math.sin(phi);
    return [L.E[0] + L.dir[0] * s * r, y - c * r, L.E[2] + L.dir[2] * s * r];
  }
  const loopTangent = (L, phi) => [L.dir[0] * Math.cos(phi), Math.sin(phi), L.dir[2] * Math.cos(phi)];

  function loopTryEnter() {
    if (car.loop || car.dead) return false;
    const up = qRot(car.q, [0, 1, 0]); if (up[1] < 0.8) return false;
    for (const L of nearLoops(car.pos[0], car.pos[2])) {
      const rx = car.pos[0] - L.E[0], rz = car.pos[2] - L.E[2];
      const along = rx * L.dir[0] + rz * L.dir[2], lat = rx * L.lat[0] + rz * L.lat[2];
      if (Math.abs(lat) > LOOP_W * 0.5 - 0.6 || along < -0.6 || along > 0.9) continue;
      const v = car.vel[0] * L.dir[0] + car.vel[2] * L.dir[2];
      const hd = car.heading[0] * L.dir[0] + car.heading[2] * L.dir[2];
      if (v < 6 || hd < 0.8) continue;
      car.loop = { L, phi: Math.max(0, along) / LOOP_R, v: Math.hypot(car.vel[0], car.vel[2]), lat };
      car.angVel = [0, 0, 0];
      return true;
    }
    return false;
  }
  function loopRelease(phi, w) {
    const lp = car.loop; car.loop = null;
    const L = lp.L;
    car.vel = scale(loopTangent(L, phi), lp.v);
    car.angVel = scale(L.axis, w);
    car.grounded = false;
    const right = qRot(car.q, [1, 0, 0]);
    car.air = { t: 0, pitch: Math.sign(dot(car.angVel, right)) * phi, yaw: 0, roll: 0, x0: car.pos[0], z0: car.pos[2] };
  }
  function loopStep(h) {
    const lp = car.loop, L = lp.L, g = 9.81;
    const Rc = LOOP_R - (COM_Y + STATIC * 0.6);              // the centre of mass rides inside the track
    // gravity along the track, a bit of rolling drag, the boost still pushes
    const boostOn = car.boost > 0 && state.mode === 'playing' && (down('shift') || touch.boost);
    car.boosting = boostOn;
    if (boostOn) car.boost = Math.max(0, car.boost - 32 * h);
    lp.v += (-g * Math.sin(lp.phi) - 0.02 * lp.v * lp.v / 10 + (boostOn ? 9 : 0)) * h;
    lp.phi += lp.v / Rc * h;
    const N = lp.v * lp.v / Rc + g * Math.cos(lp.phi);       // how hard the track pushes on the wheels
    const P = loopPoint(L, lp.phi, Rc);
    car.pos = [P[0] + L.lat[0] * lp.lat, P[1], P[2] + L.lat[2] * lp.lat];
    car.q = qMul(qAxis(L.axis, lp.phi), yawQ(Math.atan2(L.dir[0], L.dir[2])));
    car.vel = scale(loopTangent(L, lp.phi), lp.v);
    car.angVel = scale(L.axis, lp.v / Rc);
    for (const w of wheels) { w.contact = true; w.len = STATIC; w.spinRate = lp.v / WHEEL_R; w.spin += w.spinRate * h; w.load = MASS * 9.81 / 4; }
    if (lp.phi >= Math.PI) {
      // over the top: thrown off upside down, rotating just enough to come down on the wheels
      const tFall = Math.sqrt(2 * Math.max(1, car.pos[1] - COM_Y - api.heightAt(car.pos[0], car.pos[2])) / g);
      loopRelease(Math.PI, Math.min(lp.v / Rc, Math.PI / tFall));
      if (!SIM_AI) popup('HALF LOOP!');
    } else if (lp.v <= 0.3 || (lp.phi > Math.PI / 2 && N < 0)) {
      loopRelease(lp.phi, lp.v / Rc * 0.5);                  // too slow: peels off and falls
    }
  }

  // Wooden track: 30 segments along the curve, hazard-striped side rails, two posts under the top
  function drawLoops(draws) {
    const wood = [0.42, 0.29, 0.17, 0.08], dark = [0.05, 0.05, 0.05, 0.2], yel = [0.75, 0.6, 0.06, 0.25], post = [0.3, 0.22, 0.15, 0.05];
    const E0 = [0, 0, 0, 0];
    const box = (c, X, Y, Z, sx, sy, sz, color) => draws.push({ key: 'box', m: new Float32Array([
      X[0] * sx, X[1] * sx, X[2] * sx, 0, Y[0] * sy, Y[1] * sy, Y[2] * sy, 0, Z[0] * sz, Z[1] * sz, Z[2] * sz, 0, c[0], c[1], c[2], 1]), color, emit: E0 });
    for (const L of nearLoops(car.pos[0], car.pos[2])) {
      if (Math.hypot(L.E[0] - car.pos[0], L.E[2] - car.pos[2]) > 260) continue;
      const N = 30, A0 = -0.25, A1 = Math.PI + 0.06;
      for (let i = 0; i < N; i++) {
        const a = A0 + (A1 - A0) * (i + 0.5) / N, da = (A1 - A0) / N;
        const T = loopTangent(L, a), up = [-L.dir[0] * Math.sin(a), Math.cos(a), -L.dir[2] * Math.sin(a)];   // track normal (toward the centre)
        let c = loopPoint(L, a, LOOP_R + LOOP_T * 0.5);
        if (a < 0) c = [L.E[0] + L.dir[0] * a * LOOP_R, loopBase(L) - LOOP_T * 0.5 - (-a) * 0.6, L.E[2] + L.dir[2] * a * LOOP_R];   // entry lip on the ground
        const segL = LOOP_R * da * 1.06;
        box(c, L.lat, up, T, LOOP_W, LOOP_T, segL, wood);
        for (const sgn of [-1, 1]) {
          const rc = [c[0] + L.lat[0] * sgn * (LOOP_W * 0.5 + 0.12) + up[0] * 0.3, c[1] + up[1] * 0.3, c[2] + L.lat[2] * sgn * (LOOP_W * 0.5 + 0.12) + up[2] * 0.3];
          box(rc, L.lat, up, T, 0.24, 0.9, segL, i % 2 ? yel : dark);
        }
      }
      const top = loopPoint(L, Math.PI, LOOP_R + LOOP_T), yb = loopBase(L);
      for (const sgn of [-1, 1]) for (const back of [0, 1]) {
        const bx = top[0] - L.dir[0] * back * LOOP_R * 0.7, bz = top[2] - L.dir[2] * back * LOOP_R * 0.7;
        const px = bx + L.lat[0] * sgn * (LOOP_W * 0.5 + 0.3), pz = bz + L.lat[2] * sgn * (LOOP_W * 0.5 + 0.3);
        const gy = api.heightAt(px, pz), ty = back ? loopPoint(L, Math.PI * 0.82, LOOP_R + LOOP_T)[1] : top[1];
        box([px, (gy + ty) / 2, pz], L.lat, [0, 1, 0], L.dir, 0.35, ty - gy, 0.35, post);
      }
    }
  }

  function update(dt) {
    pollPad();
    // Physics substeps
    car.bodyTouch = {};
    if (dt > 0) {
      const n = Math.ceil(dt / (1 / 120));
      for (let i = 0; i < n; i++) { if (car.loop || loopTryEnter()) loopStep(dt / n); else physicsStep(dt / n); }
    }

    tireEffects(dt);
    updateAI(dt);
    updatePets(dt);
    checkPads();
    boostFx(dt);
    bodyScrapeMarks();
    runDetach(dt);
    updateLoose(dt);
    updateWeeds(dt);

    // Two-wheel stunt scoring (short wobbles where a wheel taps down are forgiven)
    if (car.sideWheels) {
      state.two = (state.two || 0) + dt; state.twoGap = 0;
      if (!state.twoShown && state.two > 0.6 && state.mode === 'playing') { popup('TWO WHEELS!'); state.twoShown = true; }
    } else if (state.two) {
      state.twoGap = (state.twoGap || 0) + dt;
      if (state.twoGap > 0.45) {
        // back down: wait for it to settle upright (it may bounce), then score it
        if (state.two > 1 && state.mode === 'playing') state.twoPending = { t: state.two, wait: 0 };
        state.two = 0; state.twoShown = false; state.twoEnd = state.t;
      }
    }
    if (state.twoPending) {
      const p = state.twoPending;
      p.wait += dt;
      const upY = qRot(car.q, [0, 1, 0])[1];
      if (car.contacts >= 3 && upY > 0.85) {
        const pts = Math.round(p.t * 150);
        state.bonus += pts;
        car.boost = Math.min(100, car.boost + 30);
        popup(`TWO WHEELS ${p.t.toFixed(1)} s  +${pts}`);
        state.twoPending = null;
      } else if (p.wait > 1.5 || upY < 0.4 || car.dead) {
        popup('ROLLED');
        state.twoPending = null;
      }
    }

    // Damaged engine: smoke, then flames
    if (state.health < 60 || car.dead) {
      const sev = 1 - Math.max(0, state.health) / 60;
      const burning = sev > 0.6 || car.dead;
      // engine bay (front); a burning wreck also flames out of the front wheel wells and the cabin
      const spots = burning && car.dead ? [[0, 0.62, 1.05], [0.55, 0.35, 0.95], [-0.55, 0.35, 0.95], [0, 0.9, 0.1]] : [[0, 0.62, 1.05]];
      const sp = spots[Math.floor(Math.random() * spots.length)];
      const hood = add(car.pos, qRot(car.q, [(sp[0] + rand(-0.25, 0.25)) * K, sp[1] * K - COM_Y + 0.1, (sp[2] + rand(-0.15, 0.15)) * K]));
      if (Math.random() < (burning ? (car.dead ? 0.22 : 0.4) : 0.12 + 0.3 * sev)) api.spawnSmoke(hood[0], hood[1], hood[2], sev, burning, car.vel[0], car.vel[2]);
    }

    // Missiles (hold F / left mouse / FIRE)
    state.fireCooldown -= dt;
    const wantFire = state.mode === 'playing' && !car.dead && (down('f') || mouseFire || touch.fire);
    // one press is enough: it opens the roof and the missile goes as soon as the hatch is open
    if (wantFire && !state.fireWas) state.fireQueued = true;
    state.fireWas = wantFire;
    if (car.dead || state.mode !== 'playing') state.fireQueued = false;
    if (wantFire || state.fireQueued) state.roofHold = 0.9;
    state.roofHold = (state.roofHold || 0) - dt;
    const roofTarget = state.roofHold > 0 && !car.dead ? 1 : 0;
    const r0 = state.roofOpen || 0;
    state.roofOpen = roofTarget ? Math.min(1, r0 + dt / 0.32) : Math.max(0, r0 - dt / 0.4);
    if (r0 === 0 && state.roofOpen > 0) roofClunk(0.7);
    if (r0 > 0 && state.roofOpen === 0) roofClunk(1);
    if ((wantFire || state.fireQueued) && state.roofOpen >= 1 && state.fireCooldown <= 0) {
      state.fireCooldown = 0.28;
      state.fireQueued = false;
      fireMissile();
    }
    updateMissiles(dt);

    // Distant bombardment on the horizon, mostly in front of the camera
    state.farTimer -= dt;
    if (state.farTimer <= 0) {
      state.farTimer = rand(9, 16);
      const base = Math.atan2(car.camDir[0], car.camDir[2]);
      const a = base + rand(-1.1, 1.1);
      const r = rand(220, 650);
      api.detonateFar(car.pos[0] + Math.sin(a) * r, car.pos[2] + Math.cos(a) * r, rand(0.7, 2.2));
      // sometimes a short salvo
      if (Math.random() < 0.12) {
        for (let k = 1; k <= 3; k++) {
          setTimeout(() => api.detonateFar(car.pos[0] + Math.sin(a) * r + rand(-40, 40), car.pos[2] + Math.cos(a) * r + rand(-40, 40), rand(0.6, 1.4)), k * rand(250, 500));
        }
      }
    }

    if (state.mode === 'menu') {
      // Attract mode: random blasts while the menu is up
      state.attractTimer -= dt;
      if (state.attractTimer <= 0) {
        state.attractTimer = rand(4, 6.5);
        const presets = ['highExplosive', 'fireball', 'thermobaric', 'airburst', 'cluster', 'napalm', 'mushroom'];
        api.detonate(car.pos[0] + rand(-22, 22), car.pos[2] + rand(8, 30), rand(0.7, 1.1), presets[Math.floor(Math.random() * presets.length)]);
      }
    }

    if (state.mode === 'playing') {
      state.t += dt;
      state.score = state.t * 10 + state.bonus;
      state.spawnTimer -= dt;
      if (state.spawnTimer <= 0) {
        state.spawnTimer = rand(3.5, 6);
        sceneryExplosion();
      }
    }

    // Bomb countdowns (they keep falling after death, for the drama)
    for (let i = state.bombs.length - 1; i >= 0; i--) {
      const b = state.bombs[i];
      b.t += dt;
      const remaining = b.fuse - b.t;
      if (!b.whistled && remaining < 1.2) {
        b.whistled = true;
        whistle(b, Math.max(0.2, remaining));
      }
      if (remaining <= 0) {
        state.bombs.splice(i, 1);
        explodeBomb(b);
      }
    }

    if (state.mode === 'dead') {
      state.deadTimer += dt;
      if (state.deadTimer > 5) { gameOver(); start(); }   // no screen: back on the road by itself
    }

    updateEngine();
    scrapeChatter(dt);
    updateHud(dt);
  }

  // ---------------------------------------------------------------------------
  // Tires: 3D ruts pressed into the ground, rubber skid marks when sliding, dust, screech
  // ---------------------------------------------------------------------------
  let slipAmount = 0;
  function tireEffects(dt) {
    slipAmount = 0;
    const hw = 0.12;                                   // half tire width (m)
    for (const w of wheels) {
      if (!w.contact || !w.cp) { w.lastRut = null; w.mark = null; w.lastPrint = null; continue; }
      const p = w.cp;
      const sp = Math.hypot(car.vel[0], car.vel[2]);

      // Puddles: spray and ripples, nothing printed under water
      if (w.wet > 0) {
        const wl = api.waterAt(p[0], p[2]);
        w.splashAcc = (w.splashAcc || 0) + dt * Math.min(sp, 30) * (0.6 + w.wet);
        if (sp > 0.5) api.addWaveDrop(p[0], p[2], 0.55, -0.03 * Math.min(sp / 8, 2));   // the wheel pushes a wake
        // the tire parts the water and splashes it out: the puddle's shape changes where you drive
        if (sp > 1.5 && (!w.lastWS || Math.hypot(p[0] - w.lastWS[0], p[2] - w.lastWS[1]) > 0.3)) {
          api.stampWater(p[0], p[2], 0.5, wl, 0.012 + Math.min(0.05, sp * 0.0025));
          w.lastWS = [p[0], p[2]];
        }
        while (w.splashAcc > 0.3) {
          w.splashAcc -= 0.3;
          api.spawnSplash(p[0], wl, p[2], car.vel[0], car.vel[2], 3 + Math.min(sp, 25) * 0.35);
        }
        w.lastRut = null; w.lastPrint = null;
        w.wetT = 1.5;                    // tires stay wet for a moment after leaving the water
        w.wmark = null;
        continue;
      }
      // Wet tracks: dark tread marks that fade out after a puddle (not on the asphalt: they read as mud)
      if (w.wetT > 0 && Math.abs(roadSD(p[0], p[2])) < ROAD_HW + 0.6) { w.wetT = 0; w.wmark = null; }
      if (w.wetT > 0) {
        w.wetT -= dt;
        const a = Math.max(0, Math.min(1, w.wetT / 2.5)) ** 1.5 * 0.22;
        if (!w.wmark) w.wmark = { p: p.slice(), l: null, r: null, a };
        else {
          const dx = p[0] - w.wmark.p[0], dz = p[2] - w.wmark.p[2], dl = Math.hypot(dx, dz);
          if (dl > 0.3) {
            const sx = dz / dl * hw, sz = -dx / dl * hw;
            const corner = (q, sgn) => { const x = q[0] + sx * sgn, z = q[2] + sz * sgn; return [x, api.heightAt(x, z), z]; };
            const a0 = w.wmark.l || corner(w.wmark.p, 1), a1 = w.wmark.r || corner(w.wmark.p, -1);
            const b0 = corner(p, 1), b1 = corner(p, -1);
            if (dl < 6) api.addSkid(a0, a1, b0, b1, w.wmark.a, a);
            w.wmark = { p: p.slice(), l: b0, r: b1, a };
          }
        }
      }
      // Asphalt: rubber marks only (no ruts, no tread prints)
      const onRoad = Math.abs(roadSD(p[0], p[2])) < ROAD_HW + 0.2;
      if (onRoad) { w.lastRut = null; w.lastPrint = null; }

      // Tire print (fine displacement map): tread pattern when rolling, smeared when sliding
      if (!onRoad) {
        const slideNow = (w.locked && Math.abs(w.vlong || 0) > 1.5) || Math.abs(w.vlat || 0) > 2.6;
        if (!w.lastPrint) w.lastPrint = p.slice();
        const dl = Math.hypot(p[0] - w.lastPrint[0], p[2] - w.lastPrint[2]);
        if (dl > 0.03 && dl < 4) {
          const odo0 = w.odo || 0;
          // the tread pattern advances with wheel rotation; when sliding it doesn't, so it smears
          w.odo = odo0 + (slideNow ? 0 : dl);
          const load = Math.min(1, (w.load || 0) / 6000);
          api.addPrint(w.lastPrint[0], w.lastPrint[2], p[0], p[2], odo0, w.odo, 0.1,
            slideNow ? 0.022 : 0.008 + 0.008 * load, slideNow ? 0.0 : 0.016 + 0.01 * load);
          w.lastPrint = p.slice();
        } else if (dl >= 4) {
          w.lastPrint = p.slice();
        }
      }

      // Ruts: every wheel on the ground leaves a groove (deeper when sliding)
      const slide = Math.abs(w.vlat || 0);
      const sliding = (w.locked && Math.abs(w.vlong || 0) > 1.5) || slide > 2.6;
      if (onRoad) { /* asphalt doesn't rut */ } else if (!w.lastRut) w.lastRut = p.slice();
      else if (Math.hypot(p[0] - w.lastRut[0], p[2] - w.lastRut[2]) > 0.35) {
        const depth = sliding ? 0.05 : 0.018 + Math.min(0.012, w.load / 3e5);
        api.addRut(w.lastRut[0], w.lastRut[2], p[0], p[2], sliding ? 0.34 : 0.27, depth);
        w.lastRut = p.slice();
      }

      // Skid marks + dust + screech while sliding (handbrake, hard turns, hard braking)
      if (!sliding || car.dead) { w.mark = null; continue; }
      const k = w.locked ? Math.min(1, 0.45 + Math.abs(w.vlong) / 25) : Math.min(1, (slide - 2.6) / 6 + 0.35);
      slipAmount = Math.max(slipAmount, k);
      const ground = (x, z) => api.heightAt(x, z);
      if (!w.mark) { w.mark = { p: p.slice(), l: null, r: null, a: k }; continue; }
      const dx = p[0] - w.mark.p[0], dz = p[2] - w.mark.p[2];
      const dl = Math.hypot(dx, dz);
      if (dl < 0.3) continue;
      const sx = dz / dl * hw, sz = -dx / dl * hw;
      const corner = (q, sgn) => { const x = q[0] + sx * sgn, z = q[2] + sz * sgn; return [x, ground(x, z), z]; };
      const a0 = w.mark.l || corner(w.mark.p, 1), a1 = w.mark.r || corner(w.mark.p, -1);
      const b0 = corner(p, 1), b1 = corner(p, -1);
      if (dl < 6) api.addSkid(a0, a1, b0, b1, w.mark.a, k);
      w.mark = { p: p.slice(), l: b0, r: b1, a: k };
      if (Math.random() < (onRoad ? 0.25 : 0.55) * k) {   // tire smoke on asphalt is lighter
        api.spawnDust(p[0], p[1] + 0.3, p[2], car.vel[0] * 0.15 + rand(-1, 1), rand(0.5, 1.8), car.vel[2] * 0.15 + rand(-1, 1), rand(0.6, 1.3));
      }
    }
  }

  // Body parts grinding along the ground leave marks like the tires do: dark scrape streaks on
  // asphalt, gouges in soil, plus dust.
  const bodyMarks = {};
  function bodyScrapeMarks() {
    const touch = car.bodyTouch || {};
    // a bouncing body loses contact for a few frames: bridge short gaps so streaks stay continuous
    for (const k in bodyMarks) if (!touch[k] && state.t - bodyMarks[k].seen > 0.25) delete bodyMarks[k];
    for (const k in touch) {
      const [x, z, ts] = touch[k];
      if (api.waterAt(x, z) > api.heightAt(x, z) - 0.01) { delete bodyMarks[k]; continue; }
      const onRoad = Math.abs(roadSD(x, z)) < ROAD_HW + 0.2;
      const m = bodyMarks[k];
      if (!m) { bodyMarks[k] = { x, z, l: null, r: null, seen: state.t }; continue; }
      m.seen = state.t;
      const dx = x - m.x, dz = z - m.z, dl = Math.hypot(dx, dz);
      if (dl < 0.25) continue;
      if (dl > 8) { bodyMarks[k] = { x, z, l: null, r: null, seen: state.t }; continue; }
      const a = Math.min(0.85, 0.35 + ts / 20);
      const hw = 0.16;
      const sx = dz / dl * hw, sz = -dx / dl * hw;
      const corner = (qx, qz, sgn) => { const cx = qx + sx * sgn, cz = qz + sz * sgn; return [cx, api.heightAt(cx, cz), cz]; };
      const a0 = m.l || corner(m.x, m.z, 1), a1 = m.r || corner(m.x, m.z, -1);
      const b0 = corner(x, z, 1), b1 = corner(x, z, -1);
      api.addSkid(a0, a1, b0, b1, a, a);
      if (!onRoad) api.addRut(m.x, m.z, x, z, 0.3, Math.min(0.09, 0.03 + ts * 0.004));   // gouge in the soil
      if (Math.random() < 0.5) {
        api.spawnDust(x, api.heightAt(x, z) + 0.2, z, car.vel[0] * 0.2 + rand(-1, 1), rand(0.4, 1.5), car.vel[2] * 0.2 + rand(-1, 1), rand(0.5, 1.1));
      }
      bodyMarks[k] = { x, z, l: b0, r: b1, seen: state.t };
    }
  }

  const fpsEl = $('fpsMeter');
  let fpsN = 0, fpsT = 0;
  // Jump meter: live distance from the takeoff point while airborne, frozen result after the landing
  const jumpMeter = { el: null, result: null };
  const meterText = (mult, d) => `${mult > 0 ? `<span class="jm-n">×${mult.toFixed(1)}</span> ` : ''}<span>${d.toFixed(1)}<small> m</small></span>`;
  try { state.bestJump = +(localStorage.getItem('boomrun.bestJump') || 0); } catch (e) { /* storage blocked */ }
  function updateJumpMeter(dt) {
    if (!jumpMeter.el) {
      const el = document.createElement('div');
      el.id = 'jumpMeter';
      el.innerHTML = '<div class="jm-len">0.0<small> m</small></div><div class="jm-sub"></div><div class="jm-best"></div>';
      document.body.appendChild(el);   // outside #hud: stays visible during the slow-motion replay
      jumpMeter.el = el; jumpMeter.len = el.querySelector('.jm-len'); jumpMeter.sub = el.querySelector('.jm-sub'); jumpMeter.best = el.querySelector('.jm-best');
    }
    const a = car.air, el = jumpMeter.el;
    const best = state.bestJump ? `record ${state.bestJump.toFixed(1)} m` : '';
    if (a && a.t > 0.25 && a.landing === undefined && !car.grounded) {
      const d = Math.hypot(car.pos[0] - a.x0, car.pos[2] - a.z0);
      const { mult } = countTurns(a);   // live: "×1.4 31.4 m"
      jumpMeter.len.innerHTML = meterText(mult, d);
      jumpMeter.sub.textContent = `↑ ${(a.hmax || 0).toFixed(1)} m · ${a.t.toFixed(1)} s`;
      jumpMeter.best.textContent = best;
      el.className = 'on' + (state.bestJump && d > state.bestJump ? ' rec' : '');
      jumpMeter.result = null;
    } else if (jumpMeter.result && jumpMeter.result.t > 0) {
      const r = jumpMeter.result;
      r.t -= dt;
      if (r.shown !== true) {
        r.shown = true;
        if (r.ok) jumpMeter.len.innerHTML = meterText(r.mult, r.len);
        else jumpMeter.len.innerHTML = 'X';
        jumpMeter.sub.textContent = r.ok ? 'jump length' : 'not counted';
        jumpMeter.best.textContent = best;
        el.className = 'on ' + (r.ok ? (r.len >= state.bestJump - 1e-3 ? 'rec done' : 'done') : 'fail');
      }
      if (r.t <= 0) el.className = '';
    } else if (el.classList.contains('on') && !(jumpMeter.result && jumpMeter.result.t > 0)) {
      el.className = '';
    }
  }
  function updateHud(dt) {
    updateJumpMeter(dt);
    // In slow motion the meter moves to the side, stacked in a column, out of the shot. It stays there
    // until it fades, so it doesn't hop back to the middle on landing.
    if (jumpMeter.el) {
      // (it blinks off for a moment between touchdown and the result: not a real fade)
      jumpMeter.off = jumpMeter.el.classList.contains('on') ? 0 : (jumpMeter.off || 0) + dt;
      if (bars.classList.contains('on')) jumpMeter.side = true;
      else if (jumpMeter.off > 0.6) jumpMeter.side = false;
      jumpMeter.el.classList.toggle('side', !!jumpMeter.side);
    }
    if (hudEl.hidden) return;
    // fps meter: real frames per second, refreshed twice a second
    fpsN++; fpsT += performance.now() - (updateHud.last || performance.now()); updateHud.last = performance.now();
    if (fpsT >= 500) {
      const f = Math.round(fpsN * 1000 / fpsT);
      fpsEl.textContent = f + ' fps';
      fpsEl.className = f >= 55 ? '' : f >= 35 ? 'mid' : 'low';
      fpsN = 0; fpsT = 0;
    }
    hudScore.textContent = Math.floor(state.score);
    hudBest.textContent = 'best ' + state.best;
    const hp = clamp(state.health, 0, 100);
    {
      const sp = Math.hypot(car.vel[0], car.vel[2]);
      odoKm += sp * dt / 1000;
      // rev counter: same gear model as the engine sound (works muted too)
      let gi = dashGear;
      while (gi < GEARS.length - 1 && sp > GEARS[gi] * 0.95) gi++;
      while (gi > 0 && sp < GEARS[gi - 1] * 0.7) gi--;
      dashGear = gi;
      const lo = gi ? GEARS[gi - 1] * 0.6 : 0;
      const frac = Math.min(1, Math.max(0, (sp - lo) / (GEARS[gi] - lo)));
      const gas = (down('arrowup', 'w', 'z') || touch.gas) && !car.dead ? 1 : 0;
      const rev = car.dead ? 0 : !car.contacts && gas ? 6.6 : 0.8 + 5.2 * Math.min(1, frac * 0.9 + gas * 0.1);
      const fwd = qRot(car.q, [0, 0, 1]);
      const backing = fwd[0] * car.vel[0] + fwd[2] * car.vel[2] < -0.5;
      window.Dash.update(dt, {
        kmh: sp * 3.6, rpm: rev, boost: car.boost / 100, energy: hp / 100,
        gear: car.dead ? '-' : backing ? 'R' : sp < 0.3 && !gas ? 'N' : String(gi + 1),
        boosting: car.boosting, hand: down(' ') || !!touch.hand, missile: state.roofOpen > 0,
        air: !car.contacts && !car.dead, odoKm,
      });
    }
    // two-wheel balance meter
    const balShow = !!car.balOn && state.mode === 'playing';
    hudBal.classList.toggle('on', balShow);
    if (balShow) {
      const b = clamp(car.bal, -1, 1);
      hudBalNeedle.style.left = `${50 + b * 50}%`;
      hudBalNeedle.classList.toggle('danger', Math.abs(b) > 0.7);
    }
    if (car.twoFail && car.failT < 0.05 && state.mode === 'playing') hudBal.classList.add('fail');
    else if (!car.twoFail) hudBal.classList.remove('fail');
  }

  // ---------------------------------------------------------------------------
  // Camera
  // ---------------------------------------------------------------------------
  // ---------------------------------------------------------------------------
  // Jump cam: on a big jump, slow motion + a fixed low trackside camera that follows the car through
  // the air, with an explosion going off behind it. Back to the chase cam on landing.
  // ---------------------------------------------------------------------------
  let cine = null, cineCooldown = 0, timeK = 1, fluidHold = null, blastFocus = null;
  const bars = document.createElement('div');
  bars.id = 'cineBars';
  bars.innerHTML = '<div></div><div></div><span>REPLAY</span>';
  document.body.appendChild(bars);
  function predictAir() {
    const g = api.heightAt(car.pos[0], car.pos[2]);
    const hgt = Math.max(0, car.pos[1] - g - 0.3);
    const vy = car.vel[1];
    const tRem = (vy + Math.sqrt(vy * vy + 2 * 9.81 * hgt)) / 9.81;
    return { tRem, apexT: Math.max(0, vy / 9.81) };
  }
  function startCine() {
    const { tRem, apexT } = predictAir();
    const vh = [car.vel[0], 0, car.vel[2]];
    const sp = len(vh) || 1;
    const dir = scale(vh, 1 / sp);
    const side = [dir[2], 0, -dir[0]];
    // midpoint of the remaining flight (where the car will be at its most spectacular)
    const tm = Math.min(tRem * 0.5, apexT + 0.15);
    const mid = add(car.pos, scale(vh, tm));
    // put the camera on the side away from a recent explosion, so the blast is behind the car
    let s = Math.random() < 0.5 ? 1 : -1;
    let blast = null;
    const boom = (state.recentBooms || []).filter((b) => state.t - b.t < 4)
      .sort((a, b) => Math.hypot(a.x - mid[0], a.z - mid[2]) - Math.hypot(b.x - mid[0], b.z - mid[2]))[0];
    if (boom && Math.hypot(boom.x - mid[0], boom.z - mid[2]) < 80) {
      s = ((boom.x - mid[0]) * side[0] + (boom.z - mid[2]) * side[2]) > 0 ? -1 : 1;
      blast = [boom.x, boom.z];
    } else {
      // none around: set one off behind the car, on the far side of the trajectory
      const d = rand(20, 28);
      const bx = mid[0] - side[0] * s * d + dir[0] * rand(-6, 10), bz = mid[2] - side[2] * s * d + dir[2] * rand(-6, 10);
      blast = [bx, bz];
      api.detonate(bx, bz, rand(0.8, 1.2), ['fireball', 'highExplosive', 'thermobaric', 'napalm'][Math.floor(Math.random() * 4)], true);
    }
    // pick a spot with a clear view of the flight (ramps and hills must not block it)
    const clear = (e) => {
      for (const tgt of [car.pos, mid, add(car.pos, scale(vh, tRem * 0.9))]) {
        for (let i = 1; i < 14; i++) {
          const k = i / 14, p = add(e, scale(sub(tgt, e), k));
          if (api.heightAt(p[0], p[2]) > p[1] - 0.35) return false;
        }
      }
      return true;
    };
    // flying through the blast: film from outside the fireball
    const through = !!blast && Math.hypot(blast[0] - mid[0], blast[1] - mid[2]) < 26;
    const dist = through ? 34 : 9 + sp * 0.25;
    let eye = null;
    for (const ss of [s, -s]) {
      // (ahead of a blast it flies through, to catch the car bursting out of the flames)
      for (const [dd, back] of through ? [[dist * 0.8, -20], [dist, -10], [dist * 1.3, 0]] : [[dist, 4], [dist * 1.4, 2], [dist * 0.8, 7]]) {
        for (const lift of [0, 2, 4.5]) {
          const ex = mid[0] + side[0] * ss * dd - dir[0] * back, ez = mid[2] + side[2] * ss * dd - dir[2] * back;
          const e = [ex, Math.max(api.heightAt(ex, ez) + 0.9, mid[1] - 2.5) + lift, ez];
          if (!eye && clear(e) && (!through || Math.hypot(e[0] - blast[0], e[2] - blast[1]) > 25)) eye = e;
        }
      }
    }
    if (!eye) return;   // nowhere to film it from: skip the replay
    // the smoke volume stays put during the replay, between the flight and the blast, so the explosion
    // isn't cut off by the volume sliding along with the car
    const landAt = add(car.pos, scale(vh, tRem));
    const focus = blast ? [(blast[0] * 2 + mid[0] + landAt[0]) / 4, (blast[1] * 2 + mid[2] + landAt[2]) / 4] : [mid[0], mid[2]];
    cine = { t: 0, eye, target: car.pos.slice(), landed: -1, focus };
    bars.classList.add('on');
    hudEl.style.opacity = '0';
  }
  function updateCine(realDt) {
    cineCooldown = Math.max(0, cineCooldown - realDt);
    if (fluidHold && (fluidHold.t -= realDt) <= 0) fluidHold = null;
    if (blastFocus && (blastFocus.t -= realDt) <= 0) blastFocus = null;
    // Slow motion on demand: Enter (or the DRIFT button on phones) pressed while airborne. A press just
    // before takeoff (within 0.25 s) still counts, so tapping it on the lip works too.
    if (state.cineReq !== undefined && state.t - state.cineReq > 0.25) state.cineReq = undefined;
    if (!cine) state.cineRelease = false;
    if (!cine && state.cineReq !== undefined && car.air && state.mode === 'playing' && car.air.t > 0.05 && (keys.enter || touch.hand)) {
      const { tRem } = predictAir();
      state.cineReq = undefined;
      if (tRem > 0.35) { startCine(); if (cine) cine.manual = true; }
    }
    // Big jumps start one on their own, once per jump
    if (!cine && car.air && !car.air.autoCine && state.mode === 'playing' && cineCooldown <= 0 && !keys.enter && car.air.t > 0.12 && car.air.t < 0.6) {
      const { tRem } = predictAir();
      if (tRem + car.air.t > 1.4 && Math.hypot(car.vel[0], car.vel[2]) > 10) { car.air.autoCine = true; startCine(); }
    }
    if (cine) {
      cine.t += realDt;
      if (cine.pet) {
        const p = cine.pet;
        if (cine.landed < 0 && cine.t > 0.3 && (p.bounces >= 1 || p.mode !== 'tumble')) cine.landed = cine.t;
      } else if (!car.air && cine.landed < 0) cine.landed = cine.t;
      // Replay started with Enter: letting go mid-air ends it straight away (automatic ones play through)
      const released = state.cineRelease && cine.manual && cine.landed < 0;
      state.cineRelease = false;
      const ending = released || (cine.landed >= 0 && cine.t - cine.landed > (cine.pet ? 0.9 : 0.5)) || cine.t > (cine.pet ? 4.5 : 6) || state.mode !== 'playing'
        || (cine.pet && !pets.includes(cine.pet));
      if (ending) {
        car.camEye = cine.eye.slice(); car.camTarget = cine.target.slice();   // chase cam blends back from here
        fluidHold = { focus: cine.focus, t: 2.5 };   // keep the smoke where it is a bit longer
        cine = null; cineCooldown = 2.5;
        bars.classList.remove('on');
        hudEl.style.opacity = '';
      }
    }
    // Enter held anywhere else (on the ground, or after the replay ended): plain slow motion with the
    // normal chase camera, for as long as it's held
    const holdSlow = !cine && !!keys.enter && state.mode === 'playing';   // a real boolean: toggle(x, undefined) flips every frame
    if (!cine) bars.classList.toggle('on', holdSlow);
    // slow motion eases in and out
    const want = (cine && cine.landed < 0) || holdSlow ? 0.3 : 1;
    timeK += (want - timeK) * (1 - Math.exp(-(want < timeK ? 10 : 4) * realDt));
  }

  function camera(dt) {
    if (state.mode === 'menu') return null;
    updateCine(dt);
    if (window.__camOverride) return window.__camOverride(car);   // debug: inspect the car from any angle
    if (cine) {
      const subj = cine.pet ? cine.pet.pos : car.pos;
      cine.target = cine.target.map((v, i) => v + (subj[i] - v) * (1 - Math.exp(-12 * dt)));
      // gentle dolly toward the subject while it flies past
      const toCar = sub(subj, cine.eye);
      cine.eye = add(cine.eye, scale(toCar, 0.04 * dt));
      return { eye: cine.eye.slice(), target: cine.target.slice() };
    }
    const sp = Math.hypot(car.vel[0], car.vel[2]);
    // Airborne: follow the travel direction so flips don't swing the camera around
    const want = !car.grounded && sp > 4 ? [car.vel[0] / sp, 0, car.vel[2] / sp] : car.heading;
    const kd = 1 - Math.exp(-(car.grounded ? 6 : 2.5) * dt);
    car.camDir = norm(car.camDir.map((v, i) => v + (want[i] - v) * kd));
    const f = car.camDir;
    const dist = car.camDist + sp * 0.06;
    const eye = [car.pos[0] - f[0] * dist, car.pos[1] + 1.0 + dist * 0.25, car.pos[2] - f[2] * dist];
    const target = [car.pos[0] + f[0] * 3, car.pos[1] + 0.3, car.pos[2] + f[2] * 3];
    if (!car.camEye) { car.camEye = eye; car.camTarget = target; }
    const k = 1 - Math.exp(-5 * dt), kt = 1 - Math.exp(-10 * dt);
    car.camEye = car.camEye.map((v, i) => v + (eye[i] - v) * k);
    car.camTarget = car.camTarget.map((v, i) => v + (target[i] - v) * kt);
    return { eye: car.camEye.slice(), target: car.camTarget.slice() };
  }

  function zoom(delta) {
    car.camDist = clamp(car.camDist * Math.exp(delta * 0.001), 4.5, 30);
  }

  // ---------------------------------------------------------------------------
  // Render data: mesh instances + shader uniforms
  // ---------------------------------------------------------------------------
  // Material name -> [albedo rgb, gloss], emissive
  function carMaterial(name, color, wheel) {
    const charred = car.dead;
    const off = [0, 0, 0, 0];
    if (charred) return { color: [0.03, 0.028, 0.025, 0.15], emit: off };
    if (name.startsWith('paint')) return { color: [color[0] * 0.42, color[1] * 0.4, color[2] * 0.4, 1.1], emit: off };
    if (name === 'window') return { color: [0.025, 0.03, 0.035, 1.8], emit: off };
    if (name === 'lightFront') return { color: [0.9, 0.88, 0.8, 1.2], emit: [5, 4.5, 3.4, 0] };
    if (name === 'lightBack') return { color: [0.5, 0.04, 0.03, 1], emit: car.braking ? [7, 0.3, 0.1, 0] : [1.2, 0.05, 0.03, 0] };
    if (name === 'carTire') return { color: [0.03, 0.03, 0.032, 0.15], emit: off };
    if (name === 'plastic') return { color: [0.05, 0.05, 0.055, 0.35], emit: off };
    if (name === 'wheelInside') return { color: [0.32, 0.33, 0.35, 1.2], emit: off };
    return { color: [color[0] * 0.45, color[1] * 0.45, color[2] * 0.45, wheel ? 1.2 : 0.6], emit: off };
  }

  const ROOT = trs([0, 0, 0], qAxis([0, 1, 0], Math.PI), [CAR_SCALE, CAR_SCALE, CAR_SCALE]);
  // Procedural wheel: chamfered cylindrical tire (w=2 tread shader) + alloy rim (w=3)
  function drawWheel(draws, m) {
    const tire = carMaterial('carTire', [0, 0, 0], true), rim = carMaterial('wheelInside', [0, 0, 0], true);
    draws.push({ key: 'wtire', m, color: tire.color, emit: [0, 0, 0, 2] });
    draws.push({ key: 'wrim', m, color: rim.color, emit: [0, 0, 0, 3] });
  }
  const SQUASH = trs([0, 0.3 * (1 - BODY_SY) + BODY_UP, 0], Q_ID, [1, BODY_SY, 1]);   // lower body, raised clear of the wheels
  function instances() {
    let shownHealth = state.health;
    if (car.healFrom) {
      const el = car.healT > 0 ? HEAL_T - car.healT : HEAL_T;
      if (el >= HEAL_T) { clearDents(); car.healFrom = null; }
      else {
        const td = clamp((el - REP_UP) / REP_DENT, 0, 1), ed = 1 - (1 - td) ** 3;     // dents pop back out
        const tm = clamp((el - REP_UP - REP_DENT) / REP_MARKS, 0, 1), em = tm * tm * (3 - 2 * tm);   // then marks fade
        dents.length = 0;
        for (const d of car.healFrom.dents) dents.push({ c: d.c, r: d.r, k: scale(d.k, 1 - ed) });
        dentsDirty = true;
        shownHealth = car.healFrom.health + (100 - car.healFrom.health) * em;
      }
    }
    const dmg = Math.round((1 - Math.max(0, shownHealth) / 100) * 50) / 50;
    if (dentsDirty || dmg !== lastDmg) { api.setDents(dents, dmg); dentsDirty = false; lastDmg = dmg; }
    const draws = [];
    const W = M.multiply(M.multiply(trs(car.pos, car.q, [1, 1, 1]), trs([0, -COM_Y, 0], Q_ID, [1, 1, 1])), ROOT);
    for (const node of api.carModel) {
      const wh = wheels.find((w) => w.name === node.name);
      if (wh && (car.wheelsOff || (car.offWheels && car.offWheels.has(wh.name)))) continue;   // torn off: drawn as loose parts
      let q = node.r, t = node.t, sc = node.s;
      if (wh) {
        const spin = qAxis([1, 0, 0], -wh.spin);
        q = qMul(q, wh.front ? qMul(qAxis([0, 1, 0], car.steerAngle), spin) : spin);
        t = [wh.nt[0], wh.nt[1] + (STATIC - wh.len) / CAR_SCALE, wh.nt[2]];   // suspension travel
        sc = wh.ns;
      }
      const wheel = !!wh;
      const m = wh ? M.multiply(W, trs(t, q, sc)) : M.multiply(M.multiply(W, SQUASH), trs(t, q, sc));
      if (wh) { drawWheel(draws, m); continue; }
      if (node.mesh === 0 && api.setDentFrame) api.setDentFrame(m);   // underbody plates dent in this space
      api.carPrimitives(node.mesh).forEach((prim) => {
        const mat = carMaterial(prim.name, prim.color, wheel);
        const emit = !wh && prim.name === 'window' ? [car.glassMask || 0, car.glassSeed || 0, 0, 1.25]   // w=1.25: window (deforms; x = broken panes)
          : !wh ? [mat.emit[0], mat.emit[1], mat.emit[2], 1]               // w=1: deformable body
          : prim.name === 'carTire' ? [mat.emit[0], mat.emit[1], mat.emit[2], 2]                    // w=2: tire tread
          : [mat.emit[0], mat.emit[1], mat.emit[2], 3];                                               // w=3: alloy rim / hub
        draws.push({ key: prim.key, m, color: mat.color, emit });
      });
    }

    drawAI(draws);
    drawLoops(draws);
    drawPets(draws);
    const off = [0, 0, 0, 0];
    // Loose parts of a wrecked car
    for (const b of loose) {
      const T = trs(b.pos, b.q, [1, 1, 1]);
      if (b.kind === 'wheel') {
        drawWheel(draws, M.multiply(T, b.rel));
      } else if (b.kind === 'ub') {
        const c = b.color;
        draws.push({ key: b.key, m: M.multiply(T, b.rel), color: [c[0] * 0.5 + 0.01, c[1] * 0.45 + 0.01, c[2] * 0.4 + 0.01, c[3] * 0.4], emit: off });
      } else {
        const col = { paint: [0.05, 0.04, 0.03, 0.2], plastic: [0.03, 0.03, 0.03, 0.2], rust: [0.08, 0.05, 0.035, 0.2],
          steel: [0.09, 0.09, 0.09, 0.4], glass: [0.02, 0.025, 0.03, 1.2] }[b.mat];
        draws.push({ key: b.key, m: M.multiply(T, trs([0, 0, 0], b.rot0, b.size)), color: col, emit: off });
      }
    }
    // Roof hatch and launcher
    if (!car.wheelsOff) {
      const BM = bodyMatrix();
      const e0 = state.roofOpen || 0, e = e0 * e0 * (3 - 2 * e0);
      const paint = carMaterial('paintYellow', [1, 0.507, 0.055, 1], false).color;
      const dk = car.dead ? [0.02, 0.02, 0.02, 0.1] : [0.035, 0.035, 0.038, 0.4];
      const gun = car.dead ? [0.03, 0.03, 0.03, 0.1] : [0.09, 0.09, 0.095, 0.9];
      const P = (key, c, q, sc, color) => draws.push({ key, m: M.multiply(BM, trs(c, q, sc)), color, emit: off });
      const { zc, hw, len: hl, y } = HATCH;
      if (e > 0.005) {
        P('box', [0, y + 0.004, zc], Q_ID, [hw * 2 - 0.02, 0.006, hl - 0.02], [0.006, 0.006, 0.007, 0.05]);   // dark opening
        const ly = launcherY(e);
        P('box', [0, ly - 0.03, zc], Q_ID, [0.42, 0.1, 0.5], gun);                                             // launcher base
        const tilt = qMul(qAxis([1, 0, 0], 0.35), qAxis([0, 1, 0], Math.PI / 2));
        for (const sx of [-0.12, 0.12]) {
          P('cyl', [sx, ly + 0.07, zc - 0.05], tilt, [0.56, 0.085, 0.085], gun);                               // tubes
          P('cyl', [sx, ly + 0.07 + 0.096, zc - 0.31], tilt, [0.02, 0.06, 0.06], dk);                           // dark muzzle
        }
      }
      // two doors hinged on the outer edges, swinging up and out to ~110 deg
      const a = e * 1.92, t = 0.022;
      for (const sd of [1, -1]) {
        const th = -sd * a;
        const ox = -sd * hw * 0.5, c = Math.cos(th), sn = Math.sin(th);
        const cen = [sd * hw + ox * c, y + 0.012 + ox * sn, zc];
        P('box', cen, qAxis([0, 0, 1], th), [hw, t, hl], paint);
      }
    }
    // Underbody: frame, drivetrain, exhaust and moving suspension (arms, coil-overs, half-shafts)
    {
      const B = trs(car.pos, car.q, [1, 1, 1]);
      const dead = car.dead;
      const C = (c) => (dead ? [c[0] * 0.25 + 0.015, c[1] * 0.22 + 0.014, c[2] * 0.2 + 0.012, 0.1] : c);
      const metal = C([0.07, 0.07, 0.075, 0.5]);
      const dark = C([0.03, 0.03, 0.033, 0.25]);
      const steel = C([0.2, 0.2, 0.21, 0.9]);
      const rust = C([0.15, 0.095, 0.06, 0.35]);
      const shield = C([0.28, 0.28, 0.27, 1.0]);
      const spring = C([0.55, 0.12, 0.06, 0.8]);
      const rubber = C([0.02, 0.02, 0.02, 0.1]);
      const chrome = C([0.5, 0.5, 0.52, 1.6]);
      const Y = (y) => y * K - COM_Y;
      const ALONG_Z = qAxis([0, 1, 0], Math.PI / 2);
      const ALONG_Y = qAxis([0, 0, 1], Math.PI / 2);
      // part in model-ish units (scaled by K); partM between two points in car-local meters
      // parts are collected first: once the car is wrecked only the floor and frame stay on the shell,
      // the rest has been torn off (see detachParts)
      const ub = [];
      let keep = true;
      const part = (key, p, q, sc, color) => ub.push({ key, m: M.multiply(B, trs([p[0] * K, Y(p[1]), p[2] * K], q, [sc[0] * K, sc[1] * K, sc[2] * K])), color, emit: off, keep });
      const link = (key, a, b, th, color) => {
        const d = sub(b, a), L = len(d);
        if (L < 1e-4) return;
        const u = scale(d, 1 / L);
        // rotation taking +X onto u
        const ax = [0, -u[2], u[1]], s2 = len(ax), c = u[0];
        const q = s2 < 1e-5 ? (c > 0 ? Q_ID : qAxis([0, 1, 0], Math.PI)) : qAxis(scale(ax, 1 / s2), Math.atan2(s2, c));
        ub.push({ key, m: M.multiply(B, trs(scale(add(a, b), 0.5), q, [L, th, th])), color, emit: off, keep });
      };
      const fz = wheels.find((w) => w.front).hard[2] / K, rz = wheels.find((w) => !w.front).hard[2] / K;
      const ay = 0.34;
      // body floor, frame rails and crossmembers: subdivided plates that crumple with the shell's dents
      const plateEmit = [0, 0, 0, -1];
      const plateP = (p, sc, color) => { part('plate', p, Q_ID, sc, color); ub[ub.length - 1].emit = plateEmit; };
      plateP([0, 0.31, 0], [1.45, 0.03, 2.9], dark);
      for (const x of [-0.42, 0.42]) plateP([x, 0.27, 0.02], [0.1, 0.11, 3.05], metal);
      for (const z of [fz + 0.32, fz - 0.3, 0.05, rz + 0.3, rz - 0.3]) plateP([0, 0.28, z], [0.86, 0.07, 0.08], metal);
      keep = false;                                                   // everything below can tear off
      // engine oil pan, gearbox, transfer case, driveshaft, differentials
      part('box', [0, 0.25, fz - 0.05], Q_ID, [0.42, 0.1, 0.48], metal);
      part('cyl', [0, 0.29, fz - 0.62], ALONG_Z, [0.55, 0.22, 0.2], metal);
      part('box', [0.06, 0.24, 0.0], Q_ID, [0.24, 0.12, 0.26], metal);
      part('cyl', [0.06, 0.29, 0.5 * (rz + 0.0)], ALONG_Z, [-rz - 0.15, 0.065, 0.065], steel);
      part('cyl', [0.03, 0.3, 0.5 * (fz - 0.62 + 0.0)], ALONG_Z, [fz - 0.62 - 0.15, 0.055, 0.055], steel);
      for (const z of [fz, rz]) {
        part('cyl', [0, ay, z], ALONG_Z, [0.26, 0.25, 0.24], metal);
        part('cyl', [0, ay, z - Math.sign(z) * 0.14], ALONG_Z, [0.04, 0.19, 0.19], dark);
      }
      // fuel tank with straps
      // (between the axles, out of sight from behind: no box hanging between the exhaust tips)
      part('box', [-0.27, 0.3, 0.15], Q_ID, [0.4, 0.14, 0.5], dark);
      for (const dz of [-0.14, 0.14]) part('box', [-0.27, 0.225, 0.15 + dz], Q_ID, [0.42, 0.012, 0.04], steel);
      // exhaust: down-pipe, catalytic converter, mid pipe, heat shield, muffler, hangers, tail pipe
      const ex = 0.3, ey = 0.22;
      part('cyl', [ex, ey, fz - 0.45], ALONG_Z, [0.4, 0.07, 0.07], rust);
      part('cyl', [ex, ey, fz - 0.95], ALONG_Z, [0.5, 0.16, 0.12], steel);                 // cat
      part('cyl', [ex, ey, 0.5 * (fz - 1.2 + rz + 0.1)], ALONG_Z, [fz - 1.2 - rz - 0.1, 0.07, 0.07], rust);
      part('box', [ex, ey + 0.07, -0.1], Q_ID, [0.22, 0.012, 1.4], shield);               // heat shield
      part('cyl', [ex, ey + 0.03, rz - 0.1], ALONG_Z, [0.5, 0.17, 0.13], rust);             // muffler (oval), tucked ahead of the bumper
      part('box', [ex, ey + 0.06, 0.4], Q_ID, [0.03, 0.06, 0.03], rubber);   // hanger
      // twin exhaust: behind the muffler the pipe splits into a tail pipe on each side; each runs straight
      // back under the rear bumper and ends in a big chrome tip set into the diffuser
      const split = [ex * K, Y(ey + 0.03), (rz - 0.3) * K];
      const tipChrome = C([0.62, 0.62, 0.64, 1.6]), bore = C([0.006, 0.006, 0.006, 0.0]);
      for (const sx of [1, -1]) {
        const tx = EXH_X * sx;
        const bend = [tx, Y(EXH_Y), (rz - 0.42) * K];
        link('cyl', split, bend, 0.06 * K, rust);                                     // cross-over to this side
        const tipA = [tx, Y(EXH_Y), (EXH_Z + 0.2) * K], tipB = [tx, Y(EXH_Y), EXH_Z * K];
        link('cyl', bend, tipA, 0.065 * K, rust);                                     // tail pipe, straight back
        link('cyl', tipA, tipB, 0.105 * K, tipChrome);                                // polished tip
        link('cyl', [tipB[0], tipB[1], tipB[2] + 0.012 * K], [tipB[0], tipB[1], tipB[2] - 0.006 * K], 0.118 * K, C([0.8, 0.8, 0.82, 2.0]));   // rolled lip
        link('cyl', [tipB[0], tipB[1], tipB[2] + 0.04 * K], [tipB[0], tipB[1], tipB[2] - 0.008 * K], 0.08 * K, bore);   // sooty bore
      }
      // rear bumper: a full-width bar wrapping round the corners, with a diffuser underneath that the tips sit in
      const bumperC = C([0.035, 0.035, 0.038, 0.5]), trimC = C([0.012, 0.012, 0.013, 0.25]);
      part('box', [0, 0.47, -1.55], Q_ID, [1.66, 0.22, 0.2], bumperC);                  // main bar
      part('box', [0, 0.585, -1.53], Q_ID, [1.5, 0.025, 0.16], trimC);                  // step plate on top
      for (const sx of [1, -1]) part('box', [sx * 0.8, 0.47, -1.4], Q_ID, [0.08, 0.22, 0.34], bumperC);   // corner wraps
      part('box', [0, 0.34, -1.52], Q_ID, [1.4, 0.05, 0.26], trimC);                    // diffuser plate
      for (const x of [-0.24, -0.08, 0.08, 0.24]) part('box', [x, 0.31, -1.53], Q_ID, [0.02, 0.06, 0.24], trimC);   // diffuser fins (between the tips)
      for (const sx of [1, -1]) part('box', [sx * 0.62, 0.42, -1.655], Q_ID, [0.16, 0.035, 0.01], C([0.5, 0.06, 0.03, 0.4]));   // reflectors
      // front tow hook
      part('box', [-0.3, 0.3, 1.68], Q_ID, [0.05, 0.05, 0.1], C([0.6, 0.08, 0.05, 0.6]));
      // suspension: hub follows the wheel; A-arms, coil-over, half-shaft
      for (const w of wheels) {
        const sx = Math.sign(w.hard[0]);
        const hub = [w.hard[0] - sx * 0.12 * K, w.hard[1] - w.len, w.hard[2]];
        const inX = sx * 0.4 * K;
        link('box', [inX, hub[1] - 0.04 * K, hub[2] - 0.12 * K], [hub[0], hub[1] - 0.06 * K, hub[2]], 0.035 * K, metal);
        link('box', [inX, hub[1] - 0.04 * K, hub[2] + 0.12 * K], [hub[0], hub[1] - 0.06 * K, hub[2]], 0.035 * K, metal);
        link('box', [inX, hub[1] + 0.12 * K, hub[2]], [hub[0], hub[1] + 0.09 * K, hub[2]], 0.03 * K, metal);
        const top = [hub[0] - sx * 0.12 * K, Y(0.62), hub[2] + (w.front ? -0.1 : 0.1) * K];
        const bot = [hub[0] - sx * 0.02 * K, hub[1] - 0.02 * K, hub[2] + (w.front ? -0.06 : 0.06) * K];
        link('cyl', bot, top, 0.05 * K, steel);                                          // damper
        const mid = scale(add(bot, top), 0.5);
        link('cyl', add(bot, scale(sub(top, bot), 0.25)), add(bot, scale(sub(top, bot), 0.8)), 0.1 * K, spring);   // spring
        link('cyl', [sx * 0.13 * K, Y(ay), w.hard[2]], hub, 0.05 * K, steel);              // half-shaft
        part('cyl', [w.hard[0] / K - sx * 0.12, (hub[1] + COM_Y) / K, w.hard[2] / K], Q_ID, [0.05, 0.13, 0.13], dark);   // hub carrier
        void mid;
      }
      lastUnderbody = ub;
      ub.forEach((d, i) => { if (d.keep || !(car.wheelsOff || (car.ubOff && car.ubOff.has(i)))) draws.push(d); });
    }
    drawTrails(draws);
    if (car.boosting && !car.dead) {
      const flick = 0.7 + Math.random() * 0.6;
      // a blue flame out of each tip
      for (const sx of [1, -1]) {
        const f2 = flick * (0.85 + Math.random() * 0.3);
        draws.push({ key: 'box', m: M.multiply(trs(car.pos, car.q, [1, 1, 1]), trs([EXH_X * sx, EXH_Y * K - COM_Y, (EXH_Z - 0.06 - 0.18 * f2) * K], Q_ID, [0.09 * K, 0.09 * K, 0.36 * f2 * K])),
          color: [0.2, 0.4, 1, 0], emit: [1.0 * f2, 2.4 * f2, 6 * f2, 0] });
      }
    }

    // Missiles: body, fins, glowing motor
    for (const m of state.missiles) {
      const d = m.dir;
      // rotation taking +Z to the flight direction
      const ax = cross([0, 0, 1], d);
      const s2 = len(ax), c2 = d[2];
      const q = s2 < 1e-5 ? (c2 > 0 ? Q_ID : qAxis([0, 1, 0], Math.PI)) : qAxis(scale(ax, 1 / s2), Math.atan2(s2, c2));
      const W = trs(m.pos, q, [0.45, 0.45, 0.45]);   // roof-launcher size: about as long as the hatch
      draws.push({ key: 'box', m: M.multiply(W, trs([0, 0, 0], Q_ID, [0.13, 0.13, 0.95])), color: [0.42, 0.43, 0.4, 1.2], emit: off });
      draws.push({ key: 'box', m: M.multiply(W, trs([0, 0, 0.5], Q_ID, [0.09, 0.09, 0.12])), color: [0.6, 0.08, 0.05, 1], emit: off });
      draws.push({ key: 'box', m: M.multiply(W, trs([0, 0, -0.38], Q_ID, [0.42, 0.03, 0.18])), color: [0.2, 0.2, 0.2, 0.6], emit: off });
      draws.push({ key: 'box', m: M.multiply(W, trs([0, 0, -0.38], Q_ID, [0.03, 0.42, 0.18])), color: [0.2, 0.2, 0.2, 0.6], emit: off });
      if (m.motor) {
        const fl = 0.75 + Math.random() * 0.5;
        draws.push({ key: 'box', m: M.multiply(W, trs([0, 0, -0.62], Q_ID, [0.1, 0.1, 0.35 * fl])), color: [1, 0.6, 0.2, 0], emit: [18 * fl, 9 * fl, 3 * fl, 0] });
      }
    }

    drawWeeds(draws);
    // Falling bombs (last second before impact)
    for (const b of state.bombs) {
      const remaining = b.fuse - b.t;
      if (remaining > 1.0) continue;
      const gy = api.heightAt(b.x, b.z);
      const y = gy + 1 + 110 * remaining * remaining;
      draws.push({ key: 'box', m: trs([b.x, y, b.z], Q_ID, [0.4, 1.5, 0.4]), color: [0.12, 0.13, 0.1, 0.8], emit: off });
      draws.push({ key: 'box', m: trs([b.x, y + 0.85, b.z], Q_ID, [0.5, 0.2, 0.5]), color: [0.1, 0.1, 0.1, 0.5], emit: [8, 1.5, 0.4, 0] });
    }
    return draws;
  }

  // Uniform slots 160..199: 8 warnings (x, z, radius, progress), car shadow, game params
  // Shadows of torn-off parts on the ground: the box of each part projected along the sun, as a soft ellipse
  const PART_MAX = 32;
  function partShadows(u) {
    u[391] = 0;
    if (!loose.length) return;
    const S = window.SKY.lit().sun, sy = Math.max(S[1], 0.4), kx = S[0] / sy, kz = S[2] / sy;
    const near = loose.length > PART_MAX
      ? loose.slice().sort((a, b) => Math.hypot(a.pos[0] - car.pos[0], a.pos[2] - car.pos[2]) - Math.hypot(b.pos[0] - car.pos[0], b.pos[2] - car.pos[2])).slice(0, PART_MAX) : loose;
    let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9, n = 0;
    for (const b of near) {
      const h = Math.max(0, b.pos[1] - b.r - api.heightAt(b.pos[0], b.pos[2]));
      if (h > 9) continue;
      const blur = 0.03 + h * 0.05;
      let xx = blur * blur, xz = 0, zz = xx;
      const axis = (a) => { const px = a[0] - a[1] * kx, pz = a[2] - a[1] * kz; xx += px * px; xz += px * pz; zz += pz * pz; };
      if (b.kind === 'wheel') { const r = WHEEL_R * 0.8; axis([r, 0, 0]); axis([0, r, 0]); axis([0, 0, r]); }
      else {
        const m = b.kind === 'ub' ? b.rel : trs([0, 0, 0], b.rot0, b.size);
        for (let c = 0; c < 12; c += 4) axis(scale(qRot(b.q, [m[c], m[c + 1], m[c + 2]]), 0.58));
      }
      const x = b.pos[0] - kx * (h + b.r), z = b.pos[2] - kz * (h + b.r), det = Math.max(xx * zz - xz * xz, 1e-8), R = Math.sqrt(xx + zz) * 1.6;
      u.set([x, z, 0.72 * Math.exp(-h * 0.28), Math.min(0.75, 0.22 + h * 0.2), zz / det, -xz / det, xx / det, 0], 392 + n * 8);
      n++;
      x0 = Math.min(x0, x - R); x1 = Math.max(x1, x + R); z0 = Math.min(z0, z - R); z1 = Math.max(z1, z + R);
    }
    if (n) u.set([(x0 + x1) / 2, (z0 + z1) / 2, Math.hypot(x1 - x0, z1 - z0) / 2, n], 388);
  }
  function fillUniforms(u) {
    u.fill(0, 160, 236);
    partShadows(u);
    petUniforms(u);
    if (rivalOn) { const hA = Math.max(0, aiCar.pos[1] - COM_Y - aiCar.groundH);
      u.set([aiCar.pos[0], aiCar.pos[2], Math.atan2(aiCar.heading[0], aiCar.heading[2]), 0.85 * Math.exp(-hA * 0.4)], 200); }
    state.bombs.slice(0, MAX_BOMBS).forEach((b, i) => {
      u.set([b.x, b.z, b.radius, clamp(b.t / b.fuse, 0, 1)], 160 + i * 4);
    });
    const hAbove = Math.max(0, car.pos[1] - COM_Y - car.groundH);
    u.set([car.pos[0], car.pos[2], Math.atan2(car.heading[0], car.heading[2]), 0.85 * Math.exp(-hAbove * 0.4)], 192);
    u.set([0, Math.min(state.bombs.length, MAX_BOMBS), 0, 0], 196);
    // car air wash for the grass: height above ground, horizontal velocity (spare .w slots of the sky uniforms)
    u[247] = car.dead ? 99 : hAbove; u[251] = car.vel[0]; u[255] = car.vel[2];
    u[50] = speedFx;   // composite: radial speed blur / chromatic aberration
  }

  // No start screen: drop straight into the game once the engine is set up
  setTimeout(start, 0);
  window.__boomCar = { pads: () => pads, roadSD, loopAt, pets, petBlast, rampInfo, ai, aiCar, aiWheels, AIN, car, wheels, HULL, state, dents, dentFromWorld, api, placeCar, instances: () => instances(), desertAt, weeds, wreckCar };   // debug handle (console inspection)

  return {
    update,
    camera,
    timeScale: () => timeK,
    popup: (t) => popup(t),
    speedFx: () => speedFx,
    petsFluid: () => pets.slice(0, PET_MAX).map((p) => ({ pos: p.pos, vel: p.vel, r: 0.5 * p.s + 0.25 })),
    carFluid: () => {
      if (state.mode !== 'playing' && !car.dead) return null;
      const h = car.heading, hl = Math.hypot(h[0], h[2]) || 1;
      return { pos: car.pos, vel: car.vel, fwd: [h[0] / hl, h[2] / hl] };
    },
    zoom,
    instances,
    fillUniforms,
    focus: () => [car.pos[0], car.pos[2]],
    // Smoke volume sits ahead of the car: that's where missiles land and where you look
    fluidFocus: () => (blastFocus ? blastFocus.focus : cine ? cine.focus : fluidHold ? fluidHold.focus : state.mode === 'playing' ? [car.pos[0] + car.heading[0] * 24, car.pos[2] + car.heading[2] * 24] : [car.pos[0], car.pos[2]]),
    get active() { return state.mode !== 'menu'; },
  };
};
