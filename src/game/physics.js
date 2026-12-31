// Rigid body, wheels and suspension, hull contacts.
import { api } from './api.js';
import { COM_Y, C_DAMP, INERTIA, K, K_ANTIROLL, K_SPRING, MASS, MU, REST, WHEEL_R } from './config.js';
import { add, clamp, cross, dot, len, norm, qAxis, qConj, qMul, qNorm, qRot, scale, sstepJ, sub } from './math.js';
import { AIN, HULL, HULL_BODY, SIM_AI, car, state, wheels } from './state.js';
import { BOX_C, addDent } from './damage.js';
import { down, rumble, touch } from './input.js';
import { resetUpright } from './flow.js';
import { shedAt, wreckCar } from './wreck.js';
import { TUMBLE_T, airKick, airTrim, landJump } from './air.js';
import { metalCrunch } from './crash-sound.js';
import { impactMark } from './tires.js';
import { hitRocks, rockBump } from './rocks.js';

export function groundNormal(x, z) {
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

export function physicsStep(h) {
  car.dentCooldown = (car.dentCooldown || 0) - h;
  car.shedCd = (car.shedCd || 0) - h;
  // the speed just before a hit: follows any gain at once, a loss with a short delay (what breaks off keeps it)
  if (!car.vPre || len(car.vel) >= len(car.vPre)) car.vPre = car.vel.slice();
  else { const k = 1 - Math.exp(-h / 0.12); car.vPre = car.vPre.map((x, i) => x + (car.vel[i] - x) * k); }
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
    const tireH = (x, z) => Math.max(rockBump(x, z), (api.heightAt(x, z) * 2 + api.heightAt(x + FP, z) + api.heightAt(x - FP, z)
      + api.heightAt(x, z + FP) + api.heightAt(x, z - FP) + api.heightAt(x + FD, z + FD) + api.heightAt(x - FD, z + FD)
      + api.heightAt(x + FD, z - FD) + api.heightAt(x - FD, z - FD)) / 10);
    // On steep ground, step by the distance to the slope: stepping by the height alone stops converging once
    // both the slope and the car pass 45 degrees, and the wheels would lose the ground
    let inv = 1 / up[1], steps = 2;
    const gn = groundNormal(hp[0] - up[0] * REST, hp[2] - up[2] * REST);
    if (gn[1] < 0.85) { inv = gn[1] / Math.max(0.3, dot(up, gn)); steps = 4; }
    let t = (hp[1] - tireH(hp[0], hp[2])) * inv;
    for (let k = 0; k < steps; k++) {
      const p = sub(hp, scale(up, t));
      t += (p[1] - tireH(p[0], p[2])) * inv;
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
  // First gear, low range: crawling up something steep, the car is pressed onto the slope, bites harder, and its
  // nose follows the slope. Only with the throttle held, on the ground, and gone by about 50 km/h: ramps and
  // jumps are not affected
  let crawl = 0;
  car.climbT = car.grounded ? 0.3 : Math.max(0, (car.climbT || 0) - h);
  if (gas && car.climbT > 0 && !car.wheelsOff && !car.dead && speed < 14 && up[1] > 0.2 && vf > -3) {
    const at = (d) => api.heightAt(car.pos[0] + fwd[0] * d, car.pos[2] + fwd[2] * d);
    const run = Math.max(0.3, fl), slope = Math.atan2(at(1.5) - at(-0.9), 2.4 * run);
    crawl = sstepJ(0.38, 0.7, slope) * (1 - sstepJ(8, 14, speed));          // from about 22 to 40 degrees
    if (crawl > 0) {
      const right = norm(cross(up, fwd)), rel = clamp(slope - Math.asin(clamp(fwd[1], -1, 1)), -0.6, 0.6);
      torque = add(torque, scale(right, (-rel * 45 - dot(car.angVel, right) * 9) * crawl * INERTIA[0]));
      if (!contacts) applyAt(scale(up, -crawl * MASS * 9.81 * 0.9), [0, 0, 0]);
    }
  }
  const downforce = contacts ? 0.9 * speed * speed + crawl * MASS * 9.81 * 0.9 : 0;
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
    // (low range keeps biting even when the nose or the tail takes some of the weight off the wheels)
    const N = Math.max(w.load + downforce / 4, crawl * MASS * 9.81 / 4 * 1.1);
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
    const lonMu = (engine && !car.braking ? MU * (1.2 + 0.9 * clamp(1 - Math.abs(vlong) / 22, 0, 1)) : MU) * (1 + 0.6 * crawl);   // launch traction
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
    // measured against the ground, which may itself be turning under the car (a curved or twisted takeoff):
    // the damping only soaks up what isn't in the shape of the ground
    const e = 0.7, d = 0.02, px = car.vel[0] * d, pz = car.vel[2] * d;
    const n = (x, z) => norm([api.heightAt(x - e, z) - api.heightAt(x + e, z), 2 * e, api.heightAt(x, z - e) - api.heightAt(x, z + e)]);
    let wg = scale(cross(n(car.pos[0] - px, car.pos[2] - pz), n(car.pos[0] + px, car.pos[2] + pz)), 1 / (2 * d));
    if (len(wg) > 6) wg = scale(norm(wg), 6);
    const rel = sub(car.angVel, wg), yawW = add(wg, scale(up, dot(rel, up)));
    car.angVel = add(yawW, scale(sub(car.angVel, yawW), Math.exp(-STAB * h)));
    const vUp = dot(car.vel, up);
    car.vel = sub(car.vel, scale(up, vUp * (1 - Math.exp(-(STAB * 0.2) * h))));
  }

  airKick(h, contacts, fwd);
  airTrim(h, contacts, fwd);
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
    const skid = floorPt && crawl > 0;        // climbing: the bumper slides up the slope instead of digging in or bouncing
    const j = -(skid ? 1 : 1.2) * vn / k;
    if (!SIM_AI && -vn > 3.5 && shell && (car.dentCooldown || 0) <= 0) {   // body points only, not bump stops (the rival is invincible)
      // impact on the body (roof landing, nose-dive, rollover): crumple it and take damage
      const hit = -vn - 3.5;
      addDent(sub(pl, BOX_C), Math.min(0.42, 0.07 + hit * 0.05), 0.6 + Math.min(0.5, hit * 0.06), qRot(qConj(car.q), scale(n, -1)));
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
    if (vtl > 1e-3) J = sub(J, scale(vt, Math.min(vtl / k, (skid ? 0.04 : 0.55) * j) / vtl));
    car.vel = add(car.vel, scale(J, 1 / MASS));
    car.angVel = add(car.angVel, invI(cross(r, J)));
  }
  if (lift > 0) car.pos[1] += lift;
  hitRocks(h, invI);

  // Air / landing bookkeeping for stunts
  const wasGrounded = car.grounded;
  car.contacts = contacts;
  car.grounded = contacts > 0 || bodyHit;
  // After a crash the car tumbles: its bounces aren't jumps, until it has been back on its wheels for a moment
  if (!SIM_AI) {
    if (shellHit && up[1] < 0.6) car.tumble = TUMBLE_T;
    else if (car.tumble > 0 && contacts >= 3 && up[1] > 0.6) car.tumble -= h;
  }
  if (wasGrounded && !car.grounded && driving) {
    car.air = { t: 0, pitch: 0, yaw: 0, roll: 0, x0: car.pos[0], y0: car.pos[1], z0: car.pos[2], tumble: !SIM_AI && car.tumble > 0 };
  }
  if (car.air) {
    // land only once all four wheels are down (or the body hits): a 2-wheel touch keeps the jump going
    if (car.air.landing !== undefined) {
      car.air.landing += h;
      wheels.forEach((w, i) => { if (w.contact) car.air.touched |= 1 << i; });
      if (shellHit) car.air.shell = true;
      if (contacts === 4 || shellHit || car.air.landing > 0.5) {   // floor pan bottoming out isn't a crash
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
      car.air.top = Math.max(car.air.top || 0, car.pos[1] - car.air.y0);   // height gained since takeoff
      // The rear wheels leave the lip after the front ones and kick the nose down, which would send every jump
      // into a nose-dive. So, once clear of the ground, the pitch rate is set to follow the arc of the jump.
      // Only the pitch: roll and yaw are whatever the takeoff gave, and after that the player can only speed them up or slow them down.
      if (!car.air.arc && car.air.t > 0.05) {
        car.air.arc = true;
        const v2 = dot(car.vel, car.vel);
        if (v2 > 64) {
          const right = norm(cross(up, fwd)), wArc = scale(cross(car.vel, [0, -9.81, 0]), 1 / v2);
          car.angVel = add(car.angVel, scale(right, dot(wArc, right) - dot(car.angVel, right)));
        }
      }
      if (!SIM_AI && api.inFire(car.pos)) car.air.fire = (car.air.fire || 0) + h;   // seconds spent in the flames
      car.air.hmax = Math.max(car.air.hmax || 0, car.pos[1] - COM_Y - api.heightAt(car.pos[0], car.pos[2]));
      car.air.v = car.vel.slice();                               // last airborne velocity (landing keeps the speed)
      car.air.pitch += dot(car.angVel, qRot(car.q, [1, 0, 0])) * h;
      car.air.yaw += dot(car.angVel, up) * h;
      car.air.roll += dot(car.angVel, fwd) * h;
    }
  }

  // Stuck on the roof or side: flip back automatically
  if (car.grounded && up[1] < 0.35 && contacts < 3 && speed < 7 && !car.dead) {
    car.flippedTime += h;
    if (car.flippedTime > 0.7) resetUpright();
  } else {
    car.flippedTime = 0;
  }
}
