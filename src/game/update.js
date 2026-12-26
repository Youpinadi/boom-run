// One frame of the game.
import { api } from './api.js';
import { COM_Y, K } from './config.js';
import { add, qRot, rand } from './math.js';
import { car, state } from './state.js';
import { popup } from './dom.js';
import { down, pollPad, touch } from './input.js';
import { start, stepRound } from './flow.js';
import { explodeBomb, sceneryExplosion } from './bombs.js';
import { fireMissile, updateMissiles } from './missiles.js';
import { runDetach, updateLoose } from './wreck.js';
import { physicsStep } from './physics.js';
import { roofClunk, updateEngine } from './engine-sound.js';
import { scrapeChatter, whistle } from './crash-sound.js';
import { boostFx } from './boost.js';
import { updateWeeds } from './weeds.js';
import { updateRocks } from './rocks.js';
import { checkPads } from './pads.js';
import { updateAI } from './rival.js';
import { updatePets } from './animals.js';
import { loopStep, loopTryEnter } from './loops.js';
import { bodyScrapeMarks, tireEffects } from './tires.js';
import { updateHud } from './hud.js';

export function update(dt) {
  pollPad();
  updateRocks(dt);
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

  // Missiles (hold F / FIRE)
  state.fireCooldown -= dt;
  const wantFire = state.mode === 'playing' && !car.dead && (down('f') || touch.fire);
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

  if (state.mode !== 'menu') stepRound(dt);

  if (state.mode === 'dead') {
    state.deadTimer += dt;
    if (state.deadTimer > 5) start();   // no screen: back on the road by itself
  }

  updateEngine();
  scrapeChatter(dt);
  updateHud(dt);
}
