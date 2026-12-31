// Missiles, their targets, and the craters they carve as jumps.
import { rockAt } from './rocks.js';
import { api } from './api.js';
import { COM_Y } from './config.js';
import { Q_ID, add, clamp, cross, dot, len, norm, qAxis, qRot, rand, scale, sub, trs } from './math.js';
import { car, state } from './state.js';
import { down, touch } from './input.js';
import { explodeBomb } from './bombs.js';
import { whoosh } from './crash-sound.js';
import { roofClunk } from './engine-sound.js';
import { pets } from './animals.js';
import { cine, cineCooldown, setBlastFocus, startPetCine } from './camera.js';
import { ROOT, SQUASH } from './render.js';

const MAX_MISSILES = 14;
const BOOST_T = 0.22;   // s
const SEEK_COS = Math.cos(30 * Math.PI / 180);   // seekers only see 30 deg either side of straight ahead
// Roof launcher (body-mesh units): a hatch in the roof opens, a pod of three tubes side by side rises out of it
export const HATCH = { zc: 0.45, hw: 0.31, len: 0.72, y: 1.1 };
export function bodyMatrix() {
  const bn = api.carModel.find((n) => n.name === 'body');
  const W = M.multiply(M.multiply(trs(car.pos, car.q, [1, 1, 1]), trs([0, -COM_Y, 0], Q_ID, [1, 1, 1])), ROOT);
  return M.multiply(M.multiply(W, SQUASH), trs(bn.t, bn.r, bn.s));
}
export const TUBE_TILT = 0.35;   // the tubes point forward and this much up (rad)
// The three tubes, seen from the pod's center, in firing order: left, right, middle
export const TUBES = [[-0.122, 0], [0.122, 0], [0, 0]];
export const tubeAge = TUBES.map(() => 9);   // s since each one was fired (recoil, glowing bore)
// Pod frame (e: 0 stowed .. 1 up): the tubes point to -Z. It rises first, then tips up; a shot kicks it back
export function podMatrix(BM, e) {
  const last = Math.min(...tubeAge), kick = last < 0.3 ? Math.sin(Math.min(1, last / 0.03) * Math.PI / 2) * Math.exp(-last * 14) : 0;
  const up = clamp((e - 0.45) / 0.55, 0, 1), a = TUBE_TILT * up * up * (3 - 2 * up);
  return M.multiply(BM, trs([0, HATCH.y - 0.17 + 0.36 * e - 0.02 * kick, HATCH.zc - 0.02 + 0.06 * kick], qAxis([1, 0, 0], a + 0.05 * kick), [1, 1, 1]));
}
// Three missiles; the launcher gets one back every 10 s
export const AMMO = TUBES.length, RELOAD = 10;
export function reloadMissiles(dt) {
  if (state.ammo >= AMMO) return;
  state.reload -= dt;
  if (state.reload <= 0) { state.ammo++; state.reload = state.ammo < AMMO ? state.reload + RELOAD : 0; roofClunk(0.6); }
}
// An explosion in the picture that is still burning when the missile gets there: it goes through it on its way
const fireAt = (f, t) => [f.x, f.y + 4 * Math.min(t, 2.5), f.z];      // (fireballs rise)
function pickFireball(pos) {
  let best = null, bd = 80;
  for (const f of api.fireballs()) {
    const c = fireAt(f, f.t), d = len(sub(c, pos));
    if (d < 9 || d > bd || !api.onScreen(c) || f.t + 0.25 + d / 42 > f.life + 0.8) continue;
    bd = d; best = f;
  }
  return best && { f: best, t0: best.t, r: best.r };
}
export function fireMissile() {
  if (state.ammo <= 0 || state.missiles.length >= MAX_MISSILES) return;
  const tube = AMMO - state.ammo;   // the tubes empty in order
  if (state.ammo === AMMO) state.reload = RELOAD;   // (already counting otherwise)
  state.ammo--;
  const f = car.heading;
  const side = (state.launcher = -state.launcher);
  // mouth of a tube, and the way it points in the world (whatever the car's attitude)
  const PM = podMatrix(bodyMatrix(), 1);
  const at = (k) => { const q = M.transform(PM, TUBES[tube][0], TUBES[tube][1], -k, 1); return [q[0], q[1], q[2]]; };
  const pos = at(0.3), axis = norm(sub(at(1), at(0)));
  // Impact point: in front of the car's nose, 24-34 m ahead, leading for the car's own speed
  // (ahead of the tubes, that is: mid-stunt they may point backwards)
  let fw = [axis[0], 0, axis[2]];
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
  // It leaves along the tube as seen from the car, always moving nose first even when the car flies backwards
  const vel = add(car.vel, scale(axis, 18 + Math.max(0, -dot(car.vel, axis))));
  const target = pet ? pet.pos.slice() : [tx, api.heightAt(tx, tz), tz];
  // one jump at a time: extra missiles fired meanwhile land off to the sides, clear of the run-up
  const busy = state.jump || state.missiles.some((m) => m.jump);
  const jump = !pet && !busy && dot(fw, travelDir()) > 0.6 && state.mode === 'playing' && !car.dead ? pickJump() : null;
  if (!pet && busy) {
    const off = side * rand(17, 24);
    target[0] += rt[0] * off; target[2] += rt[2] * off; target[1] = api.heightAt(target[0], target[2]);
  }
  state.missiles.push({ pos, core: pos.slice(), vel, dir: axis, axis, t: 0, target, pet, jump,
    seed: Math.random() * 6.283, spin: side, motor: false, via: pickFireball(pos), hot: 0 });
  tubeAge[tube] = 0;
  api.launchBlast(at(0.36));
  whoosh();
}

// ---- Missile jump: a round crater whose raised rim is the takeoff ramp. The car runs up the
// outside of it and flies over the hole, through a fireball bursting out of it
// Kinds of jump: rim crest radius r, bowl depth, rim height h (m), takeoff angle (deg)
// Each one comes out a different size and steepness
const JUMPS = [
  { r: 8, depth: 1.4, h: 2.2, angle: 22 },    // classic
  { r: 5.5, depth: 1.8, h: 1.9, angle: 33 },  // small and steep: high and short
  { r: 9.5, depth: 0.9, h: 1.4, angle: 13 },  // wide and shallow: low and long
  { r: 11.5, depth: 2.6, h: 3.2, angle: 21 }, // huge
  { r: 7, depth: 2.2, h: 2.7, angle: 29 },    // deep
  { r: 4.5, depth: 1.2, h: 1.2, angle: 25 },  // a hop
];
const outerR = (J) => J.r + 1.7 * J.h / Math.tan(J.angle * Math.PI / 180);
let lastJump = -1;
// a random kind, not the same twice in a row, among those the car can clear at its current speed
function pickJump() {
  const v = Math.max(16, Math.hypot(car.vel[0], car.vel[2]));
  const ok = JUMPS.map((_, i) => i).filter((i) => v * v * Math.sin(2 * JUMPS[i].angle * Math.PI / 180) / 9.81 > JUMPS[i].r * 2.5
    && 0.204 * (v + 6) * Math.sin(JUMPS[i].angle * Math.PI / 180) < 3);   // nor so steep that the car goes into orbit
  const from = ok.length > 1 ? ok.filter((i) => i !== lastJump) : ok.length ? ok : [v > 30 ? 2 : 1];
  lastJump = from[Math.floor(Math.random() * from.length)];
  const J = JUMPS[lastJump];
  const s = rand(0.85, 1.15), angle = J.angle + rand(-3, 4), r = J.r * s;
  return { r, depth: J.depth * rand(0.8, 1.25), h: J.h * s * rand(0.9, 1.1), angle };
}
// Shape of the rim on the car's side: twisted (one side higher: the car rolls), curled (steeper at the very
// end: more height) or plain. Only the ground is shaped, the car just drives over it. How much twist makes a
// full turn depends on the time in the air, so on the speed the car will have at the foot of the rim
// (fitted on simulated jumps); going faster or slower than that gives more or less than a turn.
let lastTwist = 1;
function rimEdge(J, dist) {
  let v = Math.max(8, Math.hypot(car.vel[0], car.vel[2]));
  const gas = down('arrowup', 'w', 'z') || touch.gas, held = car.boosting && (down('shift') || touch.boost);
  const push = (t) => held || t < (car.padT || 0);
  for (let s = 0; s < dist; s += 2) v += ((push(s / v) ? Math.min(16, 900 / v) : gas ? Math.min(12.5, 480 / v) : 0) - 0.0016 * v * v) * 2 / v;
  const full = 222 / (v * v * Math.sin(J.angle * Math.PI / 180));
  const k = Math.random();
  if (k < 0.7 && full < 0.85) { lastTwist = Math.random() < 0.7 ? -lastTwist : lastTwist; return { kind: 'twist', v, twist: lastTwist * full }; }
  return k < 0.88 && J.angle < 25 && v < 36 ? { kind: 'curl', v, curl: rand(0.2, 0.45) } : { kind: 'plain', v };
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
    const D = clamp(gap + o, 28, 57) + v * left, x = car.pos[0] + d[0] * D, z = car.pos[2] + d[2] * D;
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
  const dx = x - car.pos[0], dz = z - car.pos[2], D = Math.hypot(dx, dz) || 1, d = [dx / D, 0, dz / D];
  J.edge = rimEdge(J, D - outerR(J));
  api.detonate(x, z, power, 'jumpHit', true);
  api.addJumpCrater(x, z, J.r, J.depth, J.h, J.angle, car.pos[0] + d[0] * 20, car.pos[2] + d[2] * 20, { ...J.edge, dir: [d[0], d[2]] });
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

export function updateMissiles(dt) {
  updateJump(dt);
  for (let i = 0; i < tubeAge.length; i++) tubeAge[i] += dt;
  const c = api.domainCenter();
  for (let i = state.missiles.length - 1; i >= 0; i--) {
    const m = state.missiles[i];
    m.t += dt;
    m.motor = m.t > 0.015;   // lit as the tail clears the tube
    const boost = m.t < BOOST_T;                        // straight out of the tube, before the guidance takes over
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
    if (m.via) {
      const c = fireAt(m.via.f, m.via.t0 + m.t), d = sub(c, m.core);
      m.via.c = c;
      // right through the middle, then on to its target
      if (len(d) < m.via.r * 0.3 || (m.via.near && dot(d, dir) < 0) || m.t > 3) m.via = null;
      else if (len(d) < m.via.r * 1.5) m.via.near = true;
    }
    if (m.jump && !m.via) aimJump(m);
    const to = sub(m.via ? m.via.c : m.target, m.core);
    const dist = len(to);
    if (boost) {
      // the car's sideways speed dies out fast (fins), so the smoke is drawn in line with the tube too
      const al = dot(m.vel, m.axis);
      m.vel = add(scale(m.axis, al + 55 * dt), scale(sub(m.vel, scale(m.axis, al)), Math.exp(-14 * dt)));
    }
    else if (m.motor) {
      // Guidance of the path's center: loft above the target while far, then dive
      const loft = m.via ? 0 : Math.min(18, dist * 0.3) * (dist > 14 ? 1 : 0);
      const want = norm(add(to, [0, loft, 0]));
      const turn = Math.min(1, (m.via ? 9 : m.t < 0.55 ? 3 : m.pet ? 5.5 : m.jump ? 6 : 4.2) * dt);
      dir = norm(add(dir, scale(sub(want, dir), turn)));
      // a jump missile has to get well ahead of the car, however fast it's going
      const top = m.jump ? 48 + Math.max(0, dot(car.vel, travelDir())) : 48;
      m.vel = scale(dir, Math.min(top, sp + (m.jump ? 70 : 40) * dt));
    }
    if (!boost) m.vel[1] -= 9.81 * dt * 0.25;
    m.core = add(m.core, scale(m.vel, dt));
    // fired with the nose down: skims the ground instead of blowing up next to the car
    if (m.t < 0.45) m.core[1] = Math.max(m.core[1], api.heightAt(m.core[0], m.core[2]) + 0.5);

    // Corkscrew around the guided path: opens after ignition, tightens on the way in
    let u = cross(dir, [0, 1, 0]);
    if (len(u) < 1e-3) u = [1, 0, 0];
    u = norm(u);
    const v = cross(u, dir);
    const R = !boost ? 1.4 * Math.min(1, (m.t - BOOST_T) / 0.45) * Math.min(1, dist / 16) : 0;
    const phi = m.seed + m.spin * m.t * 9.0;
    const prev = m.pos;
    m.pos = add(m.core, add(scale(u, Math.cos(phi) * R), scale(v, Math.sin(phi) * R)));
    const step = sub(m.pos, prev);
    // the body stays in line with the tube at first, then swings round to its flight path
    if (len(step) > 1e-4) m.dir = norm(add(scale(m.axis, clamp(1 - (m.t - BOOST_T) / 0.2, 0, 1)), scale(norm(step), clamp((m.t - BOOST_T) / 0.2, 0, 1) + 1e-3)));

    // Through a fireball: it bores a tunnel in the gas, drags some of it along, and comes out trailing flames
    if (dt > 0) {
      const sp1 = len(m.vel);
      const inside = api.fireballs().some((f) => len(sub(fireAt(f, f.t), m.pos)) < f.r * 1.2 + 1);
      if (inside) { m.hot = 0.55; api.addTrailSeg(...prev, ...m.pos, 2.6, -sp1); }
      else if (m.hot > 0) {
        m.hot -= dt;
        api.addTrailSeg(...prev, ...m.pos, 2.4, 10 + clamp(m.hot / 0.35, 0, 1));
        m.sparks = (m.sparks || 0) + dt * 160;
        for (; m.sparks >= 1; m.sparks--) {
          const k = Math.random(), s = add(prev, scale(step, k));
          api.spawnStreak(s[0], s[1], s[2], m.vel[0] * 0.35 + rand(-5, 5), m.vel[1] * 0.35 + rand(-4, 5), m.vel[2] * 0.35 + rand(-5, 5), rand(0.3, 0.8), rand(0.03, 0.06), rand(0.7, 1));
        }
      }
    }
    // Exhaust: a volumetric plume strung along the path actually flown, whatever the speed or frame rate
    if (m.motor && dt > 0) {
      if (!m.plume) m.plume = api.startPlume();
      api.feedPlume(m.plume, add(prev, scale(m.dir, -0.6)), add(m.pos, scale(m.dir, -0.6)), m.dir, dt);
    }

    const ground = api.heightAt(m.pos[0], m.pos[2]);
    const rock = m.motor && m.t > 0.25 && rockAt(m.pos);
    const hitPet = m.pet && m.motor && len(sub(m.pos, m.pet.pos)) < 1.4 * (m.pet.s || 1);
    if (hitPet || rock || m.pos[1] <= ground + 0.15 || m.t > 6) {
      state.missiles.splice(i, 1);
      const dc = Math.hypot(m.pos[0] - car.pos[0], m.pos[2] - car.pos[2]);
      // too close to line up, or beyond the ground that can be carved: an ordinary hit
      if (m.jump && !rock && !car.dead && dc > 20 && dc < 62) jumpImpact(m.pos[0], m.pos[2], m.jump);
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
      if (state.mode === 'playing') { state.bonus += 120; }
      return;
    }
  }
  const c = api.domainCenter();
  const inside = Math.max(Math.abs(x - c[0]), Math.abs(z - c[1])) < api.domainHalf - 10;
  const power = 0.5;
  // Outside the smoke volume (far ahead, or during a slow-mo replay that pins the volume on the
  // stunt): move the volume to the impact for a few seconds so it still gets a real explosion
  if (!inside) setBlastFocus({ focus: [x, z], t: 3 });
  explodeBomb({ x, z, radius: api.presets.highExplosive.radius * Math.cbrt(power), power, preset: 'highExplosive' });
  // driving slowly (or parked): replay the animal's flight in slow motion
  if (state.mode === 'playing' && !cine && cineCooldown <= 0 && Math.hypot(car.vel[0], car.vel[2]) < 9) {
    let best = null, bd = 7;
    for (const p of pets) { const d = Math.hypot(p.pos[0] - x, p.pos[2] - z); if (p.mode === 'tumble' && d < bd) { bd = d; best = p; } }
    if (best) startPetCine(best, x, z);
  }
}
