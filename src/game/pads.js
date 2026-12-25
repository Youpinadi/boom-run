// Turbo pads in front of the ramps.
import { api } from './api.js';
import { clamp } from './math.js';
import { ROAD_HW, roadDX, roadX } from './world.js';
import { PAD_LEN, PAD_W, SP, openRamp, rampInfo } from './ramps.js';
import { car, state } from './state.js';
import { popup } from './dom.js';
import { rumble } from './input.js';
import { setSpeedFx, speedFx } from './boost.js';

// ---- Turbo pads. Every ramp gets one lined up with its face, close enough to hit the lip at full boost but
// with room to straighten up. Roadside ramps get a second one in the lane, well before, aimed at the first.
const PAD_NEAR = 16, PAD_FAR = 62;   // m from the foot of the ramp to the pad's centre
export let pads = [];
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
export function checkPads() {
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
    // a kick exactly along the direction of travel: faster, never turned. Near the ramp it eases off when
    // already very fast, so the jump still reaches the landing slope
    const kick = p.far ? 9 : clamp(38 - v, 3, 9), dir = v > 0.5 ? [car.vel[0] / v, car.vel[2] / v] : [car.heading[0], car.heading[2]];
    car.vel[0] += dir[0] * kick; car.vel[2] += dir[1] * kick;
    popup('TURBO!');
    rumble(0.25, 0.7, 260);
    setSpeedFx(Math.max(speedFx, 1));
    break;
  }
}
