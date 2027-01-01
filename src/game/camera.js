// Chase camera and slow-motion replays.
import { api } from './api.js';
import { add, clamp, len, norm, rand, scale, sub } from './math.js';
import { car, keys, state } from './state.js';
import { hudEl } from './dom.js';
import { touch } from './input.js';
import { flightLeft } from './air.js';
import { pets } from './animals.js';

export function startPetCine(p, bx, bz, prev) {   // prev = the replay whose angle is being changed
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
    if (ok && !(prev && len(sub(e, prev.eye)) < 9)) eye = e;
  }
  if (!eye) return;
  cine = { t: prev ? prev.t : 0, eye, bx, bz, target: p.pos.slice(), landed: -1, focus: [(bx + p.pos[0]) / 2, (bz + p.pos[2]) / 2], pet: p };
  bars.classList.add('on');
  hudEl.style.opacity = '0';
}

// Jump cam: on a big jump, slow motion + a camera that follows the car through the air, with an explosion
// going off behind it. Back to the chase cam on landing. Shots, never the same twice in a row:
//   side: low beside the track, front: on the ground under the flight path, the car flies over,
//   top: high up looking down, follow: gliding close behind the car, landing: low by the touchdown spot

const SHOTS = ['side', 'front', 'top', 'follow', 'landing'];
let lastShot = '';
export let cine = null, cineCooldown = 0, timeK = 1, fluidHold = null, blastFocus = null;
export const setBlastFocus = (v) => { blastFocus = v; };
export const bars = document.createElement('div');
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
// close behind the car, slowly swinging round to its side
function followEye(dir, s, t) {
  const a = s * (0.35 + 0.28 * t), c = Math.cos(a), n = Math.sin(a);
  const e = [car.pos[0] - (dir[0] * c - dir[2] * n) * 7, car.pos[1] + 1.5, car.pos[2] - (dir[2] * c + dir[0] * n) * 7];
  e[1] = Math.max(e[1], api.heightAt(e[0], e[2]) + 0.9);
  return e;
}
function startCine(prev) {   // prev = the replay whose angle is being changed: same blast, another camera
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
  if (prev) { s = Math.random() < 0.5 ? 1 : -1; blast = prev.blast; } else if (boom && Math.hypot(boom.x - mid[0], boom.z - mid[2]) < 80) {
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
  let eye = null, shot = '';
  const T = flightLeft(5), flight = (t) => [car.pos[0] + vh[0] * t, car.pos[1] + car.vel[1] * t - 4.905 * t * t, car.pos[2] + vh[2] * t];
  const from = (p, along, across) => [p[0] + dir[0] * along + side[0] * s * across, 0, p[2] + dir[2] * along + side[2] * s * across];
  const low = (e) => { e[1] = api.heightAt(e[0], e[2]) + 0.9; return e; };
  const place = {
    front: () => { const p = flight(T * 0.6), e = low(from(p, 0, 2.6)); return p[1] - e[1] > 2 ? e : null; },
    top: () => { const e = from(mid, -3, 8); e[1] = Math.max(flight(tm)[1], api.heightAt(e[0], e[2]) + 3) + 12; return e; },
    follow: () => (blast && Math.hypot(blast[0] - mid[0], blast[1] - mid[2]) < 16 ? null : followEye(dir, s, 0)),   // (not into the fire)
    landing: () => low(from(flight(T), 10, 4.5)),
  };
  const order = SHOTS.filter((k) => k !== lastShot).sort(() => Math.random() - 0.5);
  if (window.__shot) order.unshift(window.__shot);       // debug: ask for one
  for (const k of order) {
    if (k === 'side') break;                              // placed below, with many spots to try
    const e = place[k]();
    if (e && (k === 'follow' || clear(e)) && (!blast || Math.hypot(e[0] - blast[0], e[2] - blast[1]) > 16)) { eye = e; shot = k; break; }
  }
  if (!eye) shot = 'side';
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
  if (!eye) { shot = 'follow'; eye = followEye(dir, s, 0); }   // no clear spot to film from: ride along behind the car
  if (prev && shot === prev.shot) { shot = 'follow'; s = -prev.s; eye = followEye(dir, s, prev.t); }   // never the same angle again
  lastShot = shot;
  // the smoke volume stays put during the replay, between the flight and the blast, so the explosion
  // isn't cut off by the volume sliding along with the car
  const landAt = add(car.pos, scale(vh, tRem));
  const focus = prev ? prev.focus : blast ? [(blast[0] * 2 + mid[0] + landAt[0]) / 4, (blast[1] * 2 + mid[2] + landAt[2]) / 4] : [mid[0], mid[2]];
  cine = { t: prev ? prev.t : 0, eye, target: car.pos.slice(), landed: -1, focus, shot, dir, s, blast, manual: !!prev && prev.manual };
  bars.classList.add('on');
  hudEl.style.opacity = '0';
}
// Slow motion held on the ground: the same kind of shots around the driving car, cutting to another one every
// few seconds or as soon as the car is lost from sight. Fixed cameras wait ahead for the car to go by;
// the others ('ride' ones) move with it.
const RIDE = {
  follow: (d, s, t) => followEye(d, s, t),
  top: (d, s) => [car.pos[0] - d[0] * 4 + d[2] * s * 6, car.pos[1] + 13, car.pos[2] - d[2] * 4 - d[0] * s * 6],
  wheel: (d, s, t) => { const a = 2.2 - 0.9 * t; return [car.pos[0] + d[0] * a + d[2] * s * 3.4, car.pos[1] + 0.1, car.pos[2] + d[2] * a - d[0] * s * 3.4]; },
};
const FIXED = { side: 7, front: 2.4 };   // m beside the car's path
const seen = (e) => {
  for (let i = 1; i < 10; i++) { const p = add(e, scale(sub(car.pos, e), i / 10)); if (api.heightAt(p[0], p[2]) > p[1] - 0.2) return false; }
  return true;
};
const drivingDir = () => { const v = Math.hypot(car.vel[0], car.vel[2]); return v > 2 ? [car.vel[0] / v, 0, car.vel[2] / v] : norm([car.heading[0], 0, car.heading[2]]); };
const above = (e) => { e[1] = Math.max(e[1], api.heightAt(e[0], e[2]) + 0.6); return e; };
function startGroundShot() {
  const dir = drivingDir(), sp = Math.hypot(car.vel[0], car.vel[2]);
  const names = [...Object.keys(RIDE), ...Object.keys(FIXED)].filter((k) => k !== lastShot).sort(() => Math.random() - 0.5);
  if (window.__shot) names.unshift(window.__shot);
  for (const shot of [...names, 'follow']) {
    for (const s of Math.random() < 0.5 ? [1, -1] : [-1, 1]) {
      const lead = clamp(sp * 0.55, 7, 22);
      const eye = above(RIDE[shot] ? RIDE[shot](dir, s, 0) : FIXED[shot]
        ? [car.pos[0] + dir[0] * lead + dir[2] * s * FIXED[shot], -1e3, car.pos[2] + dir[2] * lead - dir[0] * s * FIXED[shot]] : followEye(dir, s, 0));
      if (!seen(eye)) continue;
      lastShot = shot;
      cine = { t: 0, eye, target: car.pos.slice(), landed: -1, shot, dir, s, ground: true };
      bars.classList.add('on');
      hudEl.style.opacity = '0';
      return;
    }
  }
}
function updateGroundShot() {
  const d = sub(car.pos, cine.eye), away = d[0] * cine.dir[0] + d[2] * cine.dir[2];   // > 0 once the car has gone by
  if (cine.t > 4 || (FIXED[cine.shot] && away > 16) || (cine.t > 0.4 && !seen(cine.eye))) startGroundShot();
}
// Enter pressed again during a slow motion: cut to another angle
function nextAngle() {
  state.cineReq = undefined;
  if (cine.ground) startGroundShot();
  else if (cine.landed >= 0) return;
  else if (cine.pet) startPetCine(cine.pet, cine.bx, cine.bz, cine);
  else if (car.air) startCine(cine);
}
// A held slow motion ends when Enter is let go, but not at once: that leaves time to press it again
const RELEASE_T = 0.25;
function letGo(realDt) {
  cine.up = keys.enter || touch.hand ? 0 : (cine.up || 0) + realDt;
  return cine.up > RELEASE_T;
}
function updateCine(realDt) {
  cineCooldown = Math.max(0, cineCooldown - realDt);
  if (fluidHold && (fluidHold.t -= realDt) <= 0) fluidHold = null;
  if (blastFocus && (blastFocus.t -= realDt) <= 0) blastFocus = null;
  // Slow motion on demand: Enter (or the DRIFT button on phones) pressed while airborne. A press just
  // before takeoff (within 0.25 s) still counts, so tapping it on the lip works too.
  if (state.cineReq !== undefined && state.t - state.cineReq > 0.25) state.cineReq = undefined;
  // (also when Enter was already held on the ground: the jump then gets its own shot)
  if ((!cine || cine.ground) && (state.cineReq !== undefined || (cine && cine.ground)) && car.air && !car.air.filmed && state.mode === 'playing' && car.air.t > 0.05 && (keys.enter || touch.hand)) {
    const { tRem } = predictAir();
    state.cineReq = undefined;
    if (tRem > 0.35) { car.air.filmed = true; startCine(); if (cine && !cine.ground) cine.manual = true; }
  }
  if (cine && state.cineReq !== undefined) nextAngle();
  // Big jumps start one on their own, once per jump. Jumps off a missile's crater always do, unless they are tiny
  const crater = !!(state.jump && state.jump.fired);
  if (!cine && car.air && !car.air.autoCine && state.mode === 'playing' && (crater || cineCooldown <= 0) && !keys.enter && car.air.t > 0.12 && car.air.t < 0.6) {
    if (flightLeft(5) + car.air.t > (crater ? 0.8 : 1.25) && Math.hypot(car.vel[0], car.vel[2]) > 10) { car.air.autoCine = car.air.filmed = true; startCine(); }
  }
  if (cine && cine.ground) {
    cine.t += realDt;
    if (letGo(realDt) || state.mode !== 'playing') {
      cine = null; car.camEye = null;                    // cut straight back to the chase cam
      hudEl.style.opacity = '';
    } else updateGroundShot();
  } else if (cine) {
    cine.t += realDt;
    if (cine.pet) {
      const p = cine.pet;
      if (cine.landed < 0 && cine.t > 0.3 && (p.bounces >= 1 || p.mode !== 'tumble')) cine.landed = cine.t;
    } else if (!car.air && cine.landed < 0) cine.landed = cine.t;
    // Replay started with Enter: letting go mid-air ends it (automatic ones play through)
    const released = cine.manual && letGo(realDt) && cine.landed < 0;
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
  // Enter held anywhere else (on the ground, or after the replay ended): slow motion with the ground shots.
  // Plain slow motion with the chase camera if there is nowhere to film from
  const holdSlow = !cine && !!keys.enter && state.mode === 'playing';   // a real boolean: toggle(x, undefined) flips every frame
  if (holdSlow) { startGroundShot(); if (cine) state.cineReq = undefined; }
  if (!cine) bars.classList.toggle('on', holdSlow);
  // slow motion eases in and out
  const want = (cine && cine.landed < 0) || holdSlow ? 0.3 : 1;
  timeK += (want - timeK) * (1 - Math.exp(-(want < timeK ? 10 : 4) * realDt));
}

// Animals in the shot while the car flies in slow motion: worth a multiplier (see styleOf). Each must be close
// enough to notice, not hidden by the terrain, and stay in the frame for a quarter of a second.
function filmPets(eye, target, dt) {
  const a = car.air;
  if (!a || !cine || cine.pet || cine.ground || a.landing !== undefined) return;
  const f = norm(sub(target, eye)), r = norm([-f[2], 0, f[0]]), ty = Math.tan(25 * Math.PI / 180) * 0.95, tx = ty * window.innerWidth / window.innerHeight;
  for (const p of pets) {
    if (a.filmedPets && a.filmedPets.has(p)) continue;
    const d = sub(p.pos, eye), z = d[0] * f[0] + d[1] * f[1] + d[2] * f[2];
    if (z < 0.5 || z > 45) continue;
    const x = d[0] * r[0] + d[2] * r[2], y = -d[0] * r[2] * f[1] + d[1] * (r[2] * f[0] - r[0] * f[2]) + d[2] * r[0] * f[1];   // y: along the camera's up
    if (Math.abs(x) > tx * z || Math.abs(y) > ty * z) continue;
    let hidden = false;
    for (let i = 1; i < 12 && !hidden; i++) { const q = add(eye, scale(d, i / 12)); hidden = api.heightAt(q[0], q[2]) > q[1] + 0.3; }
    if (hidden) continue;
    if (!a.petTime) { a.petTime = new Map(); a.filmedPets = new Set(); }
    const t = (a.petTime.get(p) || 0) + dt;
    a.petTime.set(p, t);
    if (t > 0.25) a.filmedPets.add(p);
  }
}

export function camera(dt) {
  const view = aim(dt);
  if (view) filmPets(view.eye, view.target, dt);
  return view;
}
function aim(dt) {
  if (state.mode === 'menu') return null;
  updateCine(dt);
  if (window.__camOverride) return window.__camOverride(car);   // debug: inspect the car from any angle
  if (cine) {
    const subj = cine.pet ? cine.pet.pos : car.pos;
    cine.target = cine.target.map((v, i) => v + (subj[i] - v) * (1 - Math.exp(-12 * dt)));
    if (cine.ground && RIDE[cine.shot]) {
      const v = drivingDir(), k = 1 - Math.exp(-3 * dt);
      cine.dir = norm(cine.dir.map((c, i) => c + (v[i] - c) * k));
      cine.eye = above(RIDE[cine.shot](cine.dir, cine.s, cine.t));
      return { eye: cine.eye.slice(), target: cine.target.slice() };
    }
    if (cine.shot === 'follow') { cine.eye = followEye(cine.dir, cine.s, cine.t); return { eye: cine.eye.slice(), target: cine.target.slice() }; }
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

export function zoom(delta) {
  car.camDist = clamp(car.camDist * Math.exp(delta * 0.001), 4.5, 30);
}
