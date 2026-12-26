# Project state

## Complete

- **Core loop**: punch, collect shards, buy, break 3 to 4 armor layers and a reactor, Core Shatter, next tier. Tiers 1 to 4 are authored; later tiers are generated without limit.
- **Kinetic**: velocity-scaled punches with swept contact, crits, combo streak, shockwave.
- **Beam**: dual lasers with aim magnetism, heat, a sweet spot, vent burst on release, overheat lockout, weakpoint forks, shard magnet.
- **Swarm**: up to 64 drones, 4 ring saws, chain-lightning pylons, siphon.
- **Prestige**: shatter animation, Dark Matter, five permanent upgrades. Shields from tier 2, two shield phases per layer from tier 4.
- **VR**: seated and standing layouts, recenter, controllers and hand tracking, haptics, poke and pointer console, deck that follows a standing player around the core.
- **Desktop**: everything playable with mouse and keyboard, plus an HTML upgrade drawer.
- **Saves**: every 10 s, on purchase, on leaving the page; export, import, reset.
- **PWA**: manifest, icons, offline cache, automatic VR when launched as an installed store app.
- **CI**: tests and build on every pull request, deploy to GitHub Pages from `main`.

### Pacing (from the simulation tests)

| Milestone | Reference player |
|---|---|
| Dual Focus Lasers | about 65 s |
| First drone | about 2 min 10 s |
| First Core Shatter | about 9 min |
| Tiers 2 to 30 | mostly 5 to 20 min each |

### Design decision (confirmed by Colton)

Core Shatter resets shards and the three trees, as in a normal prestige loop, but **lasers stay unlocked** and Core Memory keeps a share of levels. To make the trees fully permanent set `SHATTER_RESETS_TREES = false` in `src/config/balance.ts` and retune HP growth.

## Verified, and not

Verified in Chromium: desktop play through real mouse and keyboard input, save, reload, offline start, and a VR session in Meta's IWER emulator (enter, recenter, swings, poke, pointer, lasers, standing walk-around, hand tracking, exit).

**Not verified on a physical Quest 3**: frame rate, haptic feel, audio mix, text legibility, comfort of the reach distances. Peak load measured on desktop is 31 draw calls and 14k triangles, about double that in VR.

## Controls

### Quest 3

| Action | Controllers | Hands |
|---|---|---|
| Punch | swing a fist into the core | same |
| Lasers (once bought) | hold trigger, release while gold | hold pinch |
| Buy | poke a row, or point and pull trigger | poke, or point and pinch |
| Recenter height and heading | thumbstick click, B or Y | Recenter on the console |
| Seated / Standing | console button above the right panel | same |

### Desktop

| Action | Input |
|---|---|
| Punch | click the core; hold before release for a heavier swing; Space for a steady flurry |
| Lasers | hold right mouse or E; two fingers on touch |
| Orbit / zoom | drag / wheel |
| Buy | click a console row, or Tab for the drawer |
| Recenter view | R |

## Test on a Quest 3 in 60 seconds

1. On GitHub open **Settings > Pages** and set **Source** to **GitHub Actions**. This is needed once.
2. Merge to `main`, or run **Actions > Test, build and deploy > Run workflow** on `main`.
3. In the Quest browser open `https://imeiss.github.io/Core-Breaker/` and press **Enter VR**.

Local alternative: `npm run dev`, open the printed `https://<your-ip>:5173` in the Quest browser on the same Wi-Fi, and accept the certificate warning.

## Headset polish list, in order

1. **Frame rate**: open with `?stats` (numbers appear on the status arc in VR) and profile with OVR Metrics Tool during a tier 3 fight with full swarm. If GPU-bound, raise foveation in `xrRig.ts` (0.6 now) first.
2. **Reach and deck angle**: tune `ERGONOMICS` in `src/vr/xrRig.ts`. Check the center panel clears your lap.
3. **Gauntlet alignment**: the knuckle and fingertip offsets in `updateHand()` are estimates for Touch Plus controllers.
4. **Punch feel**: `PUNCH.minSpeed`, `refSpeed` and `critSpeed` in `balance.ts` against your real swings, then the haptic curve in `weapons.ts`.
5. **Hand tracking**: check fast punches are not lost when tracking drops.
6. **Audio mix** on the headset speakers, especially bass.
7. **Text size** on the side panels.

## Before store submission

- Package with Meta's Bubblewrap fork: `npm i -g @meta-quest/bubblewrap-cli`, `bubblewrap init --manifest=<url>/manifest.webmanifest --metaquest`, set `horizonOSAppMode` to `immersive` in `twa-manifest.json`, `bubblewrap build`.
- Publish the generated `assetlinks.json` at `/.well-known/` on the **root** of the domain. A project page at `github.io/Core-Breaker/` cannot do that alone: use a custom domain or an `imeiss.github.io` repository.
- Store art, privacy policy and content rating.
