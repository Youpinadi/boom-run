// Entry point: builds the object the engine talks to.
import { drawGlass } from './glass.js';
import { api } from './api.js';
import { addPetals, countPetals } from './air.js';
import { desertAt, inDunes, regionAround, roadDX, roadSD, roadX } from './world.js';
import { rampInfo } from './ramps.js';
import { AIN, HULL, car, state, wheels } from './state.js';
import { dentFromWorld, dents } from './damage.js';
import { placeCar, start } from './flow.js';
import { wreckCar } from './wreck.js';
import { speedFx } from './boost.js';
import { pads } from './pads.js';
import { ai, aiCar, aiWheels, rivalActive } from './rival.js';
import { nearPets, petBlast, pets } from './animals.js';
import { loopAt } from './loops.js';
import { blastFocus, camera, cine, fluidHold, timeK, zoom } from './camera.js';
import { fillUniforms, instances } from './render.js';
import { update } from './update.js';
import { blastRocks, resetRocks, rockList, rocksDebug, updateRocks } from './rocks.js';

export function createGame() {
  updateRocks.rival = () => (rivalActive() ? aiCar : null);
  placeCar(roadX(-12), -12, Math.atan2(roadDX(-12), 1));

  // No start screen: drop straight into the game once the engine is set up
  setTimeout(start, 0);
  window.__boomCar = { shot: () => cine && cine.shot, pads: () => pads, roadSD, loopAt, pets, petBlast, rampInfo, ai, aiCar, aiWheels, AIN, car, wheels, HULL, state, dents, dentFromWorld, api, placeCar, instances: () => instances(), desertAt, wreckCar, rocks: rocksDebug };   // debug handle (console inspection)

  return {
    inDunes,
    update,
    camera,
    timeScale: () => timeK,
    speedFx: () => speedFx,
    petsFluid: () => nearPets().map((p) => ({ pos: p.pos, vel: p.vel, r: 0.5 * p.s + 0.25 })),
    carFluid: () => {
      if (state.mode !== 'playing' && !car.dead) return null;
      const h = car.heading, hl = Math.hypot(h[0], h[2]) || 1;
      return { pos: car.pos, vel: car.vel, fwd: [h[0] / hl, h[2] / hl] };
    },
    // cars that push the missiles' smoke around
    plumeCars: () => (state.mode !== 'playing' ? [] : rivalActive() ? [car, aiCar] : [car]),
    countPetals, addPetals, drawGlass,
    rocks: rockList, blastRocks, resetRocks,
    zoom,
    instances,
    fillUniforms,
    skyRegion: () => regionAround(car.pos[0], car.pos[2]),
    focus: () => [car.pos[0], car.pos[2]],
    // Smoke volume sits ahead of the car: that's where missiles land and where you look
    fluidFocus: () => (blastFocus ? blastFocus.focus : cine && cine.focus ? cine.focus : fluidHold ? fluidHold.focus : state.mode === 'playing' ? [car.pos[0] + car.heading[0] * 24, car.pos[2] + car.heading[2] * 24] : [car.pos[0], car.pos[2]]),
    get active() { return state.mode !== 'menu'; },
  };
}
