// Ruts, skid marks, dust and body scrapes on the ground.
import { api } from './api.js';
import { rand } from './math.js';
import { ROAD_HW, roadSD } from './world.js';
import { car, state, wheels } from './state.js';
import { down } from './input.js';

// Crash impact marks: a gouge in the soil (or a scuffed, chipped patch on asphalt) where the body hits,
// dragged a little along the direction of travel, plus a puff of dust and debris
export function impactMark(p, vp, hit) {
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

// Volumetric smoke behind the tires: pale rubber smoke on the asphalt (slides, hard launches, boost), dust the
// colour of the ground off it. Each wheel lays its own trail (see startPlume), stronger or weaker as it goes.
function tireSmoke(w, dt, sp, onRoad) {
  let want = 0;
  if (w && w.contact && w.cp && !(w.wet > 0) && !car.dead) {
    const slide = Math.abs(w.vlat || 0), slip = w.locked ? Math.min(1, Math.abs(w.vlong || 0) / 12) : Math.min(1, Math.max(0, slide - 1.8) / 5);
    const gas = down('arrowup', 'w', 'z');
    if (!w.front) want = onRoad ? Math.max(gas && sp > 0.8 ? 0.7 * Math.max(0, 1 - sp / 11) : 0, car.boosting && sp > 3 ? 0.9 : 0)
      : (car.boosting ? 1 : 0.75) * Math.min(1, Math.max(0, sp - 4) / 16);
    want = Math.max(want, slip * (w.front ? 0.6 : 1));
  }
  w.smoke = (w.smoke || 0) + (want - (w.smoke || 0)) * (1 - Math.exp(-(want > (w.smoke || 0) ? 14 : 6) * dt));
  const p = w.cp, q = w.smokeAt;
  if (!w.contact || !p || w.smoke < 0.05) { w.plume = null; w.smokeAt = null; return; }
  const a = [p[0], p[1] + 0.12, p[2]], kind = onRoad ? 1 : 2;
  if (!w.plume || w.plume.kind !== kind || !q || Math.hypot(a[0] - q[0], a[2] - q[2]) > 6) w.plume = api.startPlume(kind);
  else if (dt > 0) {
    w.plume.w = w.smoke;
    w.big = (w.big || 0) + ((car.boosting && !w.front ? 1 : 0) - (w.big || 0)) * (1 - Math.exp(-6 * dt));   // the turbo makes it a lot bigger
    w.plume.big = w.big;
    // thrown back and a little outward by the tread, while following the car somewhat
    const out = (w.left ? 1 : -1) * 0.5, f = car.heading;
    w.plume.v = [car.vel[0] * 0.22 + f[2] * out, 0.5, car.vel[2] * 0.22 - f[0] * out];
    api.feedPlume(w.plume, q, a, f, dt);
  }
  w.smokeAt = a;
}

export let slipAmount = 0;
export function tireEffects(dt) {
  slipAmount = 0;
  const hw = 0.12;                                   // half tire width (m)
  for (const w of wheels) {
    tireSmoke(w, dt, Math.hypot(car.vel[0], car.vel[2]), w.cp && Math.abs(roadSD(w.cp[0], w.cp[2])) < ROAD_HW + 0.2);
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
  }
}

// Body parts grinding along the ground leave marks like the tires do: dark scrape streaks on
// asphalt, gouges in soil, plus dust.
const bodyMarks = {};
export function bodyScrapeMarks() {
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
