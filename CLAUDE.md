# Core Breaker

Seated-first WebXR incremental game for Meta Quest 3, with a full desktop preview. Vite, TypeScript, Three.js, Vitest. No other runtime dependencies, no asset files: all meshes, textures and sounds are generated in code.

Read `PROJECT_STATE.md` for what is done, controls, and the polish list. Keep both files current when behavior changes.

## Commands

| | |
|---|---|
| `npm install` | once |
| `npm run dev` | HTTPS dev server on the LAN (self-signed, needed for WebXR on a headset) |
| `npm run dev:http` | plain HTTP, for desktop or `adb reverse tcp:5173 tcp:5173` |
| `npm test` | headless economy, combat and save tests (about 2 s) |
| `npx tsc --noEmit` | type check |
| `npm run build` | type check and production build to `dist/` |
| `npm run preview` | serve `dist/` (service worker active) |
| `npm run icons` | regenerate `public/icons` |

Before finishing any change: `npx tsc --noEmit && npm test && npm run build`.

URL flags: `?stats` shows fps, CPU ms, draw calls. `?debug` exposes `window.cb` (`cb.sim`, `cb.state`, `cb.rig`, `cb.step`...). For example `cb.state.addShards(1e6)`.

## Quest 3 rules (non-negotiable)

- 72 Hz: 13.9 ms per frame, CPU and GPU, both eyes.
- Under 150 draw calls as reported by `renderer.info` in VR, which counts both eyes. Peak today is about 31 on desktop, so about 62 in VR.
- Never add `EffectComposer` or any screen-space pass. Glow is additive sprites and shader rims.
- Anything repeated is an `InstancedMesh`. New particle types go in `src/game/fx.ts` as a `GpuPool`.
- Upload little per frame. Pools upload only spawned slots; the console uploads at most one canvas per frame.
- No geometry, material or shader creation during play. Build it at startup.
- No sample files or image assets.

## Architecture

The simulation knows nothing about graphics. Views listen to its events and never change it.

```
src/config/balance.ts    every number: upgrades, tiers, formulas, computeStats()
src/game/sim.ts          GameSim: punches, beams, heat, combo, weakpoints, swarm ticks, shatter; emits events
src/game/coreModel.ts    plate, shield and reactor HP
src/game/state.ts        GameState: wallet, levels, purchases, save/load/validate
src/game/prestige.ts     Core Shatter rules and timing
src/game/icosphere.ts    plate layout shared by sim and renderer
src/game/coreEntity.ts   core visuals, weakpoints, shatter animation
src/game/fx.ts           GPU-animated pools: sparks, debris, shards, rings, bolts, numbers
src/game/weapons.ts      gauntlet contact, lasers, haptics
src/game/swarm.ts        drones, saws, pylons
src/game/environment.ts  sky, stars, bay floor, lights, flash
src/vr/xrRig.ts          XR session, hands, ERGONOMICS, recentering, desktop camera
src/vr/desktopInput.ts   mouse, touch, keyboard
src/ui/holoConsole.ts    3D console: canvas panels, ray and poke input, hints
src/ui/hud.ts            HTML overlay: Enter VR, Tab drawer, import/export
src/audio/soundEngine.ts Web Audio synth
src/pwa.ts, public/sw.js install, offline, store launch check
src/main.ts              wiring and frame loop
```

Pure (no Three.js, no DOM): `config/`, `sim`, `coreModel`, `state`, `prestige`, `icosphere`, `vec`, `events`. Keep them that way; the tests import them directly.

## Coordinate spaces

- **Stage space**: `rig.stage` is a group whose origin is on the floor under the core, player on +Z. All gameplay objects and `rig.hands` are in stage space. Recentering moves the stage; the player is never moved.
- **Core space**: directions in the simulation (`hit.dir`, weakpoints, plates) are unit vectors in the slowly spinning core frame. Convert with `core.surface()`, `core.outward()`, `core.toCoreDir()`.
- `Object3D.lookAt` expects world space. Inside the stage use `faceTo` in `holoConsole.ts`.

## Conventions

- All damage goes through `GameSim.strike()`. All tuning goes in `balance.ts`.
- After changing numbers run `npm test`. The pacing tests simulate real playthroughs: lasers 58 to 90 s, first drone 2 to 3 min, first shatter 6 to 10 min.
- Changing the save shape: bump `SAVE_VERSION` and migrate in `sanitizeSave`, which must accept anything without producing NaN. Raise the cache name in `public/sw.js` only if its logic changes.
- `GpuPool` reuses `instanceMatrix` as 16 raw floats, not as a transform. Each shader documents its layout.
- Custom shaders must end with `#include <colorspace_fragment>`.
- Comfort: never move the camera, no strobing, `Environment.flash` stays capped.
- Strict TypeScript, no `any`. Comments explain why, not what.
