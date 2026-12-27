# Core Breaker

Seated-first WebXR incremental game for Meta Quest 3, with a full desktop preview. Vite, TypeScript, Three.js, Vitest. No other runtime dependencies, no asset files: all meshes, textures and sounds are generated in code.

Read `PROJECT_STATE.md` for what is done, controls, and the polish list. Keep both files current when behavior changes.

## Commands

| | |
|---|---|
| `npm install` | once |
| `npm run dev` | HTTPS dev server on the LAN (self-signed, needed for WebXR on a headset) |
| `npm run dev:http` | plain HTTP, for desktop or `adb reverse tcp:5173 tcp:5173` |
| `npm test` | headless economy, skill tree, pacing, combat, save, settings, arena and audio tests |
| `npm run sim` | balance report: clear times to tier 20, ranks bought, detonations and new keystones for three simulated playstyles |
| `npx tsc --noEmit` | type check |
| `npm run build` | type check and production build to `dist/` |
| `npm run preview` | serve `dist/` (service worker active) |
| `npm run icons` | regenerate `public/icons` |

Before finishing any change: `npx tsc --noEmit && npm test && npm run build`.

URL flags: `?stats` shows fps, CPU ms, draw calls. `?debug` exposes `window.cb` (`cb.sim`, `cb.state`, `cb.rig`, `cb.step`...). For example `cb.state.addShards(1e6)`.

## Quest 3 rules (non-negotiable)

- 72 Hz: 13.9 ms per frame, CPU and GPU, both eyes.
- Under 150 draw calls as reported by `renderer.info` in VR, which counts both eyes. Highest seen so far is 84, in the headset emulator at tier 8 with a full swarm, both lasers and detonations. Colton's limit for this stage of the game is 85, so new effects reuse existing meshes and pools.
- Never add `EffectComposer` or any screen-space pass. Glow is additive sprites and shader rims.
- Anything repeated is an `InstancedMesh`. New particle types are GPU pools: general effects go in `src/game/fx.ts`, impact and swarm effects in `src/game/vfx/`. Hide a pool while nothing in it is alive, so it costs no draw call.
- Upload little per frame. Pools upload only spawned slots; the console uploads at most one canvas per frame.
- No geometry, material or shader creation during play. Build it at startup, and draw anything that starts hidden once, so its shader compiles then (see `WARM_FRAMES` in `swarm.ts`).
- No sample files or image assets.

## Architecture

The simulation knows nothing about graphics. Views listen to its events and never change it.

```
src/config/balance.ts    every number: heat, armor, shields, fractures, HP and Dark Matter scaling, formulas, computeStats()
src/config/skillTree.ts  the 54 nodes: branch, parents, ranks, cost, keystones, layout; visibility, unlocking, refunds for old saves
src/config/tiers.ts      look and rules of each core: palette, plate style, reactor, belt, crust, clusters, surges
src/config/milestones.ts milestone conditions and their permanent bonuses
src/game/sim.ts          GameSim: punches, beams, Core Heat and detonation, combo, weakpoints, fractures, armor, surges, belt, swarm ticks, shatter; emits events
src/game/coreModel.ts    plate, shield and reactor HP, shield recovery, crust regrowth
src/game/state.ts        GameState: wallet, levels, purchases, milestones, save/load/validate, offline income
src/game/prestige.ts     Core Shatter rules and timing
src/game/prestigePreview.ts payout, progress and damage multiplier shown on the Dark Matter page
src/game/icosphere.ts    plate layout shared by sim and renderer
src/game/coreEntity.ts   core visuals, weakpoints, shatter animation
src/game/fx.ts           GPU-animated pools: sparks, debris, shards, rings, bolts, numbers
src/game/weapons.ts      gauntlet contact, lasers, haptics
src/game/swarm.ts        drones, saws, pylons, and which impact effect each event triggers
src/game/vfx/            swarm models and materials, LineSegments batch, sparks, rings and shard trails
src/game/environment.ts  sky, stars, bay floor, lights, flash
src/environment/progression.ts arena stages, eight-node tier tracker, rim pulse
src/sim/                 headless players, what a build is worth to them (`valuation.ts`) and the `npm run sim` report, never imported by the game
src/vr/xrRig.ts          XR session, hands, ERGONOMICS, recentering, desktop camera
src/vr/calibrationStore.ts comfort settings, saved under their own key
src/vr/haptics.ts        vibration patterns and their priorities
src/vr/desktopInput.ts   mouse, touch, keyboard
src/ui/holoConsole.ts    3D console: canvas panels, ray and poke input, settings page, first-time guide, hints
src/ui/hud.ts            HTML overlay: Enter VR, Tab drawer, import/export
src/audio/soundEngine.ts Web Audio synth: effects, music and effects buses, limiter
src/audio/soundtrack.ts  the four-stage music
src/audio/musicStages.ts which stage plays at a tier, and its layer mix
src/audio/sfxRules.ts    rate and voice limits, punch scaling
src/audio/audioSettings.ts volumes, saved under their own key
src/audio/scale.ts       the key each tier plays in
src/audio/soundscape.ts  current DPS, written by the swarm and read by the ambience
src/store/monetization.ts purchase scaffold, not called by the game yet
src/pwa.ts, public/sw.js install, offline, store launch check
src/main.ts              wiring and frame loop
```

Pure (no Three.js, no DOM): `config/` (the skill tree included), `sim`, `coreModel`, `state`, `prestige`, `prestigePreview`, `icosphere`, `vec`, `events`, `src/sim/`, `calibrationStore`, `haptics`, `soundscape`, `musicStages`, `sfxRules`, `audioSettings`, `scale`. Keep them that way; the tests import them directly.

## Combat and skill tree rules

- **Beam primes, punch detonates.** Beams fill `coreHeat`; the next punch spends all of it. This works from the first laser on. *Thermal Shatter* only amplifies it.
- In `punch()` charge, heat and weakpoint multipliers **add**. Multiplying them once made everything else a player owns irrelevant.
- *Core Overheat* lets a pure laser player hold the heat instead: the burn grows, and a detonation releases `BURN.release` seconds of it. Without that release the odd punch made such a player slower.
- Fists beat shields and fractures, and only fists **expose** the core to beams and swarm. No defense may ever need fists: shields recover only up to `SHIELD.regenBudget`, armor never reaches 100%.
- A node unlocks when **all** parents are owned, shows once **any** is, and never locks again once owned. Ids are save keys: never rename one. When removing one, add it to `RETIRED` so its Dark Matter is refunded, and bump `SAVE_VERSION`.
- A Core Shatter resets the trees, but Core Memory keeps keystones and synergies whole from its first rank (`levelsAfterShatter`). A new synergy therefore pays on every later core: check the hybrid's lead in `npm run sim`.
- `x, y` are layout units inside a branch, children further out than their parents. They are there for the coming visual tree; the panels ignore them.

## Coordinate spaces

- **Stage space**: `rig.stage` is a group whose origin is on the floor under the core, player on +Z. All gameplay objects and `rig.hands` are in stage space. Recentering moves the stage; the player is never moved.
- **Core space**: directions in the simulation (`hit.dir`, weakpoints, plates) are unit vectors in the slowly spinning core frame. Convert with `core.surface()`, `core.outward()`, `core.toCoreDir()`.
- `Object3D.lookAt` expects world space. Inside the stage use `faceTo` in `holoConsole.ts`.

## Conventions

- All damage goes through `GameSim.strike()`. Tuning goes in `src/config/`: numbers in `balance.ts`, nodes in `skillTree.ts`, tier looks and rules in `tiers.ts`, milestones in `milestones.ts`.
- After changing numbers run `npm test`. The pacing tests simulate real playthroughs: lasers 58 to 90 s, first drone 2 to 3 min, first shatter 6 to 10 min. Several playstyles are also played to the end of tier 8, and one to tier 25. `npm run sim` shows where time goes, and `tests/traps.test.ts` fails when a player does much better without a node; watch the longest wait between purchases as well as the clear time. Anything that pays no shards at the start of a core, such as a shield, grows into the whole core at high tiers.
- Changing the save shape: bump `SAVE_VERSION` and migrate in `sanitizeSave`, which must accept anything without producing NaN. Version 3 is current; versions 1 and 2 still load. Raise the cache name in `public/sw.js` only if its logic changes.
- `GpuPool` reuses `instanceMatrix` as 16 raw floats, not as a transform. Each shader documents its layout.
- Custom shaders must end with `#include <colorspace_fragment>`.
- Comfort: never move the camera, no strobing, `Environment.flash` stays capped.
- Strict TypeScript, no `any`. Comments explain why, not what.
