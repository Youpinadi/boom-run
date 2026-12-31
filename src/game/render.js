// Mesh instances and shader uniforms.
import { api } from './api.js';
import { BODY_SY, BODY_UP, CAR_SCALE, COM_Y, K, MAX_BOMBS, STATIC, WHEEL_R } from './config.js';
import { Q_ID, add, clamp, cross, len, qAxis, qMul, qRot, scale, sub, trs } from './math.js';
import { car, state, wheels } from './state.js';
import {
  HEAL_T, REP_DENT, REP_MARKS, REP_UP, clearDents, dents, dentsDirty, lastDmg, setDentsDirty, setLastDmg,
} from './damage.js';
import { HATCH, TUBES, bodyMatrix, podMatrix, tubeAge } from './missiles.js';
import { loose, setLastUnderbody } from './wreck.js';
import { EXH_X, EXH_Y, EXH_Z, /* drawTrails, */ speedFx } from './boost.js';
import { aiCar, drawAI, rivalOn } from './rival.js';
import { drawPets, petUniforms } from './animals.js';
import { drawLoops } from './loops.js';

// Material name -> [albedo rgb, gloss], emissive
export function carMaterial(name, color, wheel) {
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

export const ROOT = trs([0, 0, 0], qAxis([0, 1, 0], Math.PI), [CAR_SCALE, CAR_SCALE, CAR_SCALE]);
// Procedural wheel: chamfered cylindrical tire (w=2 tread shader) + alloy rim (w=3)
export function drawWheel(draws, m) {
  const tire = carMaterial('carTire', [0, 0, 0], true), rim = carMaterial('wheelInside', [0, 0, 0], true);
  draws.push({ key: 'wtire', m, color: tire.color, emit: [0, 0, 0, 2] });
  draws.push({ key: 'wrim', m, color: rim.color, emit: [0, 0, 0, 3] });
}
export const SQUASH = trs([0, 0.3 * (1 - BODY_SY) + BODY_UP, 0], Q_ID, [1, BODY_SY, 1]);   // lower body, raised clear of the wheels
const ALONG = qAxis([0, 1, 0], Math.PI / 2);                 // turned parts: their +X to -Z
const UPRIGHT = qAxis([0, 0, 1], Math.PI / 2);
const ROCKET = { body: [0.5, 0.5, 0.47, 0.9], nose: [0.5, 0.075, 0.03, 1.1], band: [0.05, 0.05, 0.055, 0.6] };
// Missile launcher: an armored pod of three tubes in a row, open at the front, carried by a yoke on a turntable
function drawPod(draws, BM, e, dk, gun) {
  const off = [0, 0, 0, 0], dead = car.dead;
  const C = (c) => (dead ? [0.03, 0.03, 0.03, 0.1] : c);
  const shell = C([0.075, 0.08, 0.075, 0.75]), steel = C([0.24, 0.24, 0.25, 1.3]), trim = C([0.42, 0.24, 0.02, 0.9]);
  const PM = podMatrix(BM, e);
  const put = (T, key, c, q, sc, color, emit = off) => draws.push({ key, m: M.multiply(T, trs(c, q, sc)), color, emit });
  const B = (...a) => put(BM, ...a), P = (...a) => put(PM, ...a);
  const BM_INV = M.invert(BM);
  const pt = (x, y, z) => { const c = M.transform(PM, x, y, z, 1), o = M.transform(BM_INV, c[0], c[1], c[2], 1); return [o[0], o[1], o[2]]; };   // pod to body space
  const rod = (a, b, d, color) => {                          // from a to b (body space)
    const v = sub(b, a), l = len(v), u = scale(v, 1 / l), ax = cross([1, 0, 0], u), s = len(ax);
    B('cyl', scale(add(a, b), 0.5), s < 1e-5 ? Q_ID : qAxis(scale(ax, 1 / s), Math.atan2(s, u[0])), [l, d, d], color);
  };
  // turntable and yoke
  const { zc, y } = HATCH, by = y - 0.3 + 0.27 * e, piv = pt(0, 0, 0.06);
  B('cyl', [0, by, zc], UPRIGHT, [0.05, 0.46, 0.46], gun);
  B('cyl', [0, by + 0.032, zc], UPRIGHT, [0.02, 0.38, 0.38], C([0.1, 0.1, 0.105, 0.9]));
  for (const s of [-1, 1]) {
    const h = piv[1] - by;
    B('box', [s * 0.232, by + h / 2, piv[2]], Q_ID, [0.026, h + 0.05, 0.13], gun);
    B('box', [s * 0.21, by + 0.045, zc], Q_ID, [0.07, 0.05, 0.3], gun);                       // foot
    B('cyl', [s * 0.248, piv[1], piv[2]], Q_ID, [0.02, 0.085, 0.085], steel);                 // pivot cap
    B('cyl', [s * 0.26, piv[1], piv[2]], Q_ID, [0.012, 0.035, 0.035], dk);
    // lifting ram: sleeve, then its polished rod
    const a = [s * 0.13, by + 0.04, zc - 0.17], b = pt(s * 0.13, -0.08, -0.14), mid = add(a, scale(sub(b, a), 0.55));
    rod(a, mid, 0.04, gun);
    rod(a, b, 0.022, steel);
  }
  // armored shell: four thick panels around the tubes, a back plate, ribs and bolts
  for (const s of [-1, 1]) {
    P('box', [s * 0.197, 0, 0], Q_ID, [0.02, 0.168, 0.46], shell);
    P('box', [0, s * 0.076, 0], Q_ID, [0.414, 0.018, 0.46], shell);
    for (const z of [-0.2, 0.03, 0.2]) P('box', [s * 0.21, 0, z], Q_ID, [0.012, 0.14, 0.022], gun);
    P('box', [s * 0.209, 0.05, -0.085], Q_ID, [0.006, 0.012, 0.19], trim);
    for (const z of [-0.2, 0.2]) for (const x of [-0.17, 0.17]) P('cyl', [x, s * 0.087, z], UPRIGHT, [0.008, 0.02, 0.02], steel);
  }
  for (const x of [-0.1, 0, 0.1]) P('box', [x, 0.088, 0], Q_ID, [0.05, 0.007, 0.3], gun);      // raised cooling plates
  P('box', [0, 0, 0.19], Q_ID, [0.38, 0.14, 0.014], dk);
  // sight on the left shoulder: housing, hood, lens
  P('box', [-0.15, 0.119, -0.1], Q_ID, [0.075, 0.07, 0.13], gun);
  P('box', [-0.15, 0.158, -0.115], Q_ID, [0.083, 0.008, 0.16], shell);
  P('cyl', [-0.15, 0.119, -0.168], ALONG, [0.012, 0.055, 0.055], steel);
  P('cyl', [-0.15, 0.119, -0.174], ALONG, [0.006, 0.042, 0.042], C([0.02, 0.05, 0.08, 2]), dead ? off : [0.02, 0.18, 0.3, 0]);
  TUBES.forEach(([x, ty], i) => {
    const t = tubeAge[i];
    P('ltube', [x, ty, 0], ALONG, [1, 1, 1], gun);
    // the missile waiting inside
    const loaded = i >= TUBES.length - state.ammo;
    if (!dead && loaded) {
      P('rbody', [x, ty, -0.005], ALONG, [1, 1, 1], ROCKET.body);
      P('rnose', [x, ty, -0.005], ALONG, [1, 1, 1], ROCKET.nose);
    }
    // the bore glows for a moment after a shot
    if (t < 0.5) { const g = Math.exp(-t * 9); P('cyl', [x, ty, -0.12], ALONG, [0.01, 0.088, 0.088], dk, [7 * g, 2.6 * g, 0.6 * g, 0]); }
    // a light per tube: green = loaded, red = empty
    if (!dead) P('box', [x, 0.076, -0.231], Q_ID, [0.02, 0.008, 0.004], dk, loaded ? [0.2, 2.6, 0.5, 0] : [2.8, 0.25, 0.1, 0]);
  });
}
export function instances() {
  let shownHealth = state.health;
  if (car.healFrom) {
    const el = car.healT > 0 ? HEAL_T - car.healT : HEAL_T;
    if (el >= HEAL_T) { clearDents(); car.healFrom = null; }
    else {
      const td = clamp((el - REP_UP) / REP_DENT, 0, 1), ed = 1 - (1 - td) ** 3;     // dents pop back out
      const tm = clamp((el - REP_UP - REP_DENT) / REP_MARKS, 0, 1), em = tm * tm * (3 - 2 * tm);   // then marks fade
      dents.length = 0;
      for (const d of car.healFrom.dents) dents.push({ c: d.c, r: d.r, k: scale(d.k, 1 - ed) });
      setDentsDirty(true);
      shownHealth = car.healFrom.health + (100 - car.healFrom.health) * em;
    }
  }
  const dmg = Math.round((1 - Math.max(0, shownHealth) / 100) * 50) / 50;
  if (dentsDirty || dmg !== lastDmg) { api.setDents(dents, dmg); setDentsDirty(false); setLastDmg(dmg); }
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
        : !wh && Math.abs(mat.color[3] - 1.1) < 0.01 ? [car.glassMask || 0, car.glassSeed || 0, 0, 1]    // paint: the rear side windows are drawn on it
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
      const col = { paint: [0.26, 0.128, 0.022, 0.8], plastic: [0.03, 0.03, 0.03, 0.2], rust: [0.08, 0.05, 0.035, 0.2],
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
    const P = (key, c, q, sc, color, emit = off) => draws.push({ key, m: M.multiply(BM, trs(c, q, sc)), color, emit });
    const { zc, hw, len: hl, y } = HATCH;
    if (e > 0.005) {
      P('box', [0, y + 0.004, zc], Q_ID, [hw * 2 - 0.02, 0.006, hl - 0.02], [0.006, 0.006, 0.007, 0.05]);   // dark opening
      drawPod(draws, BM, e, dk, gun);
    }
    // two doors hinged on the outer edges, swinging up and out to ~110 deg
    const a = e * 1.92, t = 0.022;
    for (const sd of [1, -1]) {
      const th = -sd * a;
      const ox = -sd * hw * 0.5, c = Math.cos(th), sn = Math.sin(th);
      const cen = [sd * hw + ox * c, y + 0.012 + ox * sn, zc];
      P('box', cen, qAxis([0, 0, 1], th), [hw, t, hl], paint, [0, 0, 0, sd > 0 ? 4 : 5]);   // w=4, 5: carries the stripes on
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
    setLastUnderbody(ub);
    ub.forEach((d, i) => { if (d.keep || !(car.wheelsOff || (car.ubOff && car.ubOff.has(i)))) draws.push(d); });
  }
  // drawTrails(draws);   // blue light trails of the turbo: off for now, the tire smoke gets bigger instead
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
    const W = M.multiply(trs(m.pos, qMul(q, qAxis([0, 0, 1], m.spin * m.t * 5)), [1, 1, 1]), trs([0, 0, 0], qAxis([0, 1, 0], -Math.PI / 2), [1, 1, 1]));   // nose along +X
    const P = (key, c, sc, color, emit = off) => draws.push({ key, m: M.multiply(W, trs(c, Q_ID, sc)), color, emit });
    P('rbody', [0, 0, 0], [1, 1, 1], ROCKET.body);
    P('rnose', [0, 0, 0], [1, 1, 1], ROCKET.nose);
    P('cyl', [0.1, 0, 0], [0.02, 0.0755, 0.0755], ROCKET.band);
    P('cyl', [-0.12, 0, 0], [0.035, 0.0755, 0.0755], ROCKET.band);
    // fins fold out as it clears the tube
    const f = 0.075 + 0.11 * clamp((m.t - 0.03) / 0.1, 0, 1);
    P('box', [-0.2, 0, 0], [0.075, f, 0.005], ROCKET.band);
    P('box', [-0.2, 0, 0], [0.075, 0.005, f], ROCKET.band);
    if (m.motor) {
      const k = 0.8 + Math.random() * 0.4;
      P('rflame', [-0.25, 0, 0], [0.55 * k, 0.085, 0.085], [0, 0, 0, 0], [15 * k, 5.5 * k, 1.2 * k, 0]);
      P('rflame', [-0.25, 0, 0], [0.26 * k, 0.05, 0.05], [0, 0, 0, 0], [30, 24, 16, 0]);
    }
  }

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
export function fillUniforms(u) {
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
