# Boom Run

A WebGPU 4x4 stunt sandbox with real-time volumetric explosions. Drive an off-roader across an endless procedural landscape, hit ramps, pull flips and barrel rolls, and watch fireballs roll up into the sky around you, by day or under the moon.

**Play it: https://youpinadi.github.io/boom-run/**

It needs a browser with WebGPU: Chrome or Edge 113+, or Safari 26+. No dependencies and no build step.

![Slow-motion replay of a barrel roll past an explosion](screenshots/slowmo-stunt.jpg)

![Explosion at night](screenshots/night-explosion.jpg)

![Explosions by day](screenshots/day-explosion.jpg)

![Gameplay](screenshots/gameplay.jpg)

## Rounds

You have three minutes to score as many points as you can with jumps, rolls and destroyed bombs.
At zero the score is stored in the browser and a new round starts right away. A trick already under way when the
time runs out still counts, and a wreck costs you time, not points.

A trick is worth its distance times its multiplier. Turns raise it, and so does height: it is multiplied by the metres
climbed above the takeoff point (8.6 m up = ×8.6). Three bonuses multiply it further, up to ×3 each: flying through fire (+1 per second in the flames) and, during the slow motion, animals in the shot (+0.5 per animal) and
petals you fly through (+0.1 per petal). Blasts, and the car itself, tear the petals off the flowers.

## Controls

| Key | Action |
|---|---|
| `↑` `↓` `←` `→` | Drive (`W A S D` and `Z Q S D` also work) |
| `Shift` | Boost |
| `Space` | Handbrake |
| `F` | Missiles, three at most, one back every 10 s (from a roof launcher): they chase nearby animals, or blast a jump crater ahead of you |
| `R` | Put the car back on its wheels and repair it |
| `L` | Day / night (a 30-second sunset or sunrise) |
| `N` | New terrain |
| `M` | Sound on/off (muted by default) |
| `G` | Explosion quality |
| `K` | Screen shake on/off |
| `P` | Explosion particles on/off |
| `V` | Full screen |
| `B` | Next explosion look (compare the techniques) |
| `Ctrl+I` | Rival car on/off |
| Scroll | Camera distance |

**Rocks** are solid. Most are anchored in the ground and won't budge; the loose ones shoot out from under the tires or
roll away. Blasts throw the loose ones, and tear out or shatter the anchored ones close by.

Right at takeoff, hold down for a backflip, or left / right for a barrel roll: the longer you hold (up to 0.4 s), the
faster it spins. After that the arrows push the turning both ways: leaning with a movement speeds it up
quickly, leaning against it slows it down, stops it, then reverses it, but takes more time. Up is also the
gas, so in the air it only counts once you let go and press it again.

**Controller** (standard layout, Xbox names):

| Button | Action |
|---|---|
| `RT` / `LT` | Gas (analog) / brake and reverse |
| Left stick, d-pad | Steer |
| `A` | Boost |
| `B` | Handbrake |
| `X` / `RB` | Missiles |
| `LB` | Slow motion (hold), press again during one to change the angle |
| `Y` | Repair |
| `Start` | Start / back on the wheels |

The ⚙ button in the top right holds the same settings. On touch screens, on-screen buttons replace the keys.

## Features

**Explosions**
- 3D fluid simulation in WGSL compute shaders: advection, buoyancy, vorticity confinement, pressure projection, burning fuel and soot.
- Rendered by volumetric ray-marching, with self-shadowing and fire glow.
- Several explosion types: fireball, high explosive, thermobaric, airburst, cluster, napalm and mushroom cloud.
- Explosions carve craters into the terrain, and the boom reaches you at the speed of sound.

**Car**
- Rigid-body physics with four raycast wheels: suspension, tire grip and slip, 4WD engine, handbrake drifts.
- Hull collisions keep the body out of the ground, even upside down.
- Damage: the body dents where it's hit, windows shatter, and parts tear off on each impact. When the car is wrecked, it comes apart.

**Stunts**
- Ramps, kickers, twisted ramps, quarter-pipes, banked curves, chained jumps and turbo pads.
- Stunt scoring: flips, barrel rolls, spins, jump length and perfect landings (miss the landing and the counter shatters), with a slow-motion replay for big jumps.

**Rival**
- A blue CPU car runs the same physics, roams near you, hunts ramps and does its own tricks.
- Animals live on grass patches and around puddles: they graze, drink, wander and run from speeding cars. Hit one, or set off a blast next to it, and it goes flying with cartoon sounds, then gets back up. Hitting one with the car is a trick: how far it gets before it stops is multiplied by its top speed. A wheel torn off in a crash counts the same way. They cast shadows and stir the smoke they walk through.

**World**
- Endless seeded terrain with distinct regions (soil, red clay, salt flats, volcanic gravel, meadows, golden savanna, striped badlands, mossy stone, and wide sand deserts with sharp-crested dunes), a winding road and puddles you can splash through.
- Wind-blown grass and patches of wild flowers, whose petals fly off in the blasts.
- A volumetric cloud sky that changes on every visit, and morphs from one kind of clouds to another as you drive between regions.
- A night mode with a detailed moon, stars and headlights.

**Dashboard**: rev counter, speedometer, boost and energy gauges.

## Run locally

```sh
npm start        # or: python3 serve.py 8123
```

Then open http://localhost:8123. Add `?seed=1234` to the URL to pick a terrain, or `&night=1` for night mode.

Before publishing, run `python3 stamp.py`: it versions the script addresses in `index.html`, so browsers never mix old cached files with a new page.

## Files

- `index.html`, `style.css`: page, HUD and settings menu
- `src/main.js`: WebGPU setup, render loop, explosions, audio
- `src/game/`: the game, one ES module per subject. `index.js` is the entry point, `api.js` what the engine offers it
  - `glass.js`: the trick counter, a slab of glass drawn on the graphics card
  - HUD fonts in `assets/fonts` (SIL Open Font License): DSEG (LCD digits and letters), plus a few signs drawn to match (`signs.woff2`)
  - Car: `physics.js`, `air.js` (rolls, takeoff tricks, landings), `damage.js`, `wreck.js`, `tires.js`, `boost.js`
  - World: `world.js` (road, regions), `ramps.js`, `pads.js`, `loops.js`
  - Others on the road: `rival.js`, `animals.js`, `bombs.js`, `missiles.js`
  - Player: `input.js`, `hud.js`, `dom.js`, `camera.js`, `flow.js` (start, repair, game over)
  - Sound: `engine-sound.js`, `crash-sound.js`
  - Shared: `config.js`, `state.js`, `math.js`, `update.js` (one frame), `render.js`
- `src/shaders.js`: WGSL for terrain, sky, grass, particles, car, post-processing
- `src/fluid.js`: fluid solver and volumetric ray-marcher
- `src/dash.js`: SVG instrument cluster
- `src/math.js`: matrix helpers

A module can read another's `let` but not assign it: that goes through a `setX` function next to the variable.
When adding a module to `src/game/`, also add its `modulepreload` line in `index.html`.

## Credits

- Car model: "SUV Luxury" from [Kenney's Car Kit](https://kenney.nl), CC0. See `assets/LICENSE-car.txt`.
- Impact sounds: [Kenney's Impact Sounds](https://kenney.nl), CC0. See `assets/sfx/LICENSE-kenney-impact-sounds.txt`.
- Animals: [Kenney's Cube Pets](https://kenney.nl/assets/cube-pets), CC0. See `assets/LICENSE-pets.txt`.
- Crash, explosion, skid and cartoon recordings: CC0 sounds from freesound.org. Authors and links are in `assets/sfx/rec/SOURCES.txt`.
