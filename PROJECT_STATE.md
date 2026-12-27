# Project state

## Complete

- **Core loop**: punch, collect shards, buy, break the armor layers and a reactor, Core Shatter, next tier. Tiers 1 to 8 are authored, see [Core tiers](#core-tiers); later tiers are generated without limit.
- **Skill tree**: 54 nodes in five branches, see [Skill tree](#skill-tree).
- **Core Heat**: carving fills a 0 to 100% meter on the core, the next punch spends it in a Thermal Detonation: 6x a punch plus seconds of stored beam at full heat, much less when rushed. The vented core then takes more beam damage for 3 s.
- **Defenses**: shields recover after a pause (tier 3), fracture zones open (one from tier 4, two from tier 6), hardened armor (tier 6). Fists do double damage to shields and most in fractures. A shield, weakpoint or fracture broken by a fist exposes the core: beams and swarm do 25% more for 4 s.
- **Kinetic**: velocity-scaled punches with swept contact, crits, combo streak, shockwave, charged blow, echo.
- **Beam**: dual lasers with aim magnetism, heat, a sweet spot, vent burst on release, overheat lockout, weakpoint forks, shard magnet, ramp, armor melt, third beam, weakpoint lock.
- **Swarm**: up to 64 banking drones that fire in volleys, 4 ring saws, chain-lightning pylons, carriers, shield sappers, siphon. It grows up to 2x stronger (more with Idle Siphon) after about 12 s without a punch or beam, so hands-off play works.
- **Prestige**: shatter animation, Dark Matter, ten permanent nodes. Every Core Shatter is the prestige and moves up one tier; only a save reset returns to tier 1. The Dark Matter page shows the exact payout, how much of the core is broken, and the damage multiplier now and after spending. Idle Siphon also pays for time away, up to a cap.
- **Milestones**: twelve, awarded automatically, each a small permanent bonus. A gold ring on the core marks one and the status arc above the core names it and its bonus for 2.5 seconds. The System page counts them.
- **Arena stages**: the scenery grows at tiers 3, 5 and 7, and eight floor nodes light up one per tier. A save reset returns it to stage 1.
- **Impact effects**: fracture sparks, shockwave rings and shard trails that curve into the collector.
- **Audio**: layered punches that vary in pitch, a chime that climbs with consecutive weakpoints (resets after 8 s), a laser hum that rises with heat, vent and overheat hisses, an ambience that swells with DPS, and a three-stage Core Shatter drop. A limiter keeps the mix from clipping.
- **Soundtrack**: four stages that change with the arena at tiers 3, 5 and 7, on a music bus that dips under impacts. Repeated effects are rate-limited.
- **Haptics**: punches scale with speed, lasers buzz lightly, a Core Shatter is a double pulse. Weaker pulses never interrupt stronger ones.
- **VR**: seated and standing layouts, recenter, controllers and hand tracking, haptics, poke and pointer console, deck that follows a standing player around the core.
- **Settings page** on the console, in VR and on desktop: core reach, console height and tilt, punch sensitivity, haptic strength, seated or standing, recenter, performance readout, defaults. Every press applies and saves at once. Reach, height and tilt are kept separately for seated and standing. A Sound page has on/off and level for Master, Music and Effects, and Haptics on/off.
- **First-time guide**: a three-step banner above the status arc on brand-new saves and after a reset. It rests dimmed after 12 s and lights up again when the step can be done.
- **Console bridge**: the panels list every node that is revealed or owned, in pages, with Synergy and Dark Matter pages in the center and a Buy x1, x10 or max switch. A node with a missing parent shows what it needs. Temporary, until the wrap-around tree replaces it.
- **Desktop**: everything playable with mouse and keyboard, plus an HTML upgrade drawer.
- **Saves**: every 10 s, on purchase, on leaving the page; export, import, reset. Format version 3; versions 1 and 2 still load. Ranks carry over, and Dark Matter spent on the three upgrades that were folded into others (Fault Cadence, Surge Resonance, Warp Start) comes back.
- **Purchases**: scaffold only, see [Selling the full unlock](#selling-the-full-unlock). Everything is free and nothing is locked.
- **PWA**: manifest, icons, offline cache, automatic VR when launched as an installed store app.
- **CI**: every pull request into `main` is type-checked, tested and built, then squash-merged by itself when it passes, and the live game redeploys. Keep a pull request as a draft to hold it. Ones that conflict with `main`, change `.github/` or come from a fork wait for a person.

### Core tiers

| Tier | Core | New rule |
|---|---|---|
| 1 | Basalt Geode | none |
| 2 | Cobalt Bastion | shields, on every tier from here |
| 3 | Solar Relic | Fracture Surges, on every tier from here: 8 s windows with richer shards and stronger weakpoints. Shields recover from here |
| 4 | Void Singularity | a fracture zone from here; weakpoints open in threes; two shield phases per layer from here |
| 5 | Verdant Hive | crust regrows if left alone; finishing a plate before it regrows pays 40% more |
| 6 | Crimson Leviathan | hardened armor and a second fracture zone from here; rotating belt lets 45% of damage through; aim at the gaps, above or below |
| 7 | Glacial Paradox | crust and clusters |
| 8 | Prismatic Omega | belt, crust, clusters of four and faster surges |

### Skill tree

`src/config/skillTree.ts`. Each node has a branch, parents, ranks, a price that grows per rank, a keystone flag and a place `(x, y)` in its branch.

| Branch | Nodes | Keystones |
|---|---|---|
| Kinetic | 11 | Overcharge Fist, Echo Fist |
| Beam | 12 | Dual Focus Lasers, Core Overheat, Prism Array, Weakpoint Lock |
| Swarm | 11 | Carrier Hubs, Storm Coil |
| Synergy | 10 | Thermal Shatter, Resonance Cascade |
| Dark Matter | 10 | Abyssal Drive |

### Pacing (from `npm run sim`, means of five seeds)

A new player gets lasers after about 75 s, the first drone after about 2 min 15 s and the first Core Shatter after about 8 min. Tiers 3, 5, 7 and 8 are the walls.

| Player | T1 / P0 | T2 / P1 | T3 / P2 | T4 / P3 | T5 / P4 | T6 / P5 | T7 / P6 | T8 / P7 | Total |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Seated laser + swarm | 6.0 | 4.9 | 5.3 | 3.7 | 6.5 | 5.6 | 10.4 | 17.7 | 60.0 |
| Kinetic brawler | 4.1 | 5.9 | 6.9 | 4.2 | 10.9 | 7.6 | 9.1 | 11.5 | 60.2 |
| Balanced hybrid | 4.8 | 5.1 | 7.5 | 4.2 | 5.2 | 3.8 | 5.7 | 11.1 | 47.4 |

| Player | T9 | T10 | T11 | T12 | T13 | T14 | T15 | T16 | T17 | T18 | T19 | T20 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Seated laser + swarm | 13.5 | 12.5 | 18.8 | 10.5 | 10.5 | 7.7 | 8.4 | 8.8 | 11.8 | 6.4 | 9.0 | 11.7 |
| Kinetic brawler | 6.8 | 6.5 | 9.2 | 4.3 | 4.3 | 3.5 | 3.5 | 4.1 | 5.4 | 2.6 | 3.5 | 5.0 |
| Balanced hybrid | 8.2 | 6.0 | 9.3 | 5.9 | 5.7 | 4.5 | 4.5 | 4.4 | 6.1 | 3.2 | 4.0 | 5.8 |

The same report for a laser player who punches once in a while, and for players who only ever buy the cheapest node:

| Player | T1 / P0 | T2 / P1 | T3 / P2 | T4 / P3 | T5 / P4 | T6 / P5 | T7 / P6 | T8 / P7 | Total |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Seated laser, one punch every 15 s | 5.4 | 4.6 | 5.6 | 3.4 | 5.4 | 4.8 | 7.5 | 13.5 | 50.3 |
| Seated laser, one punch every 30 s | 5.7 | 4.5 | 5.1 | 3.2 | 5.5 | 5.1 | 8.8 | 14.4 | 52.3 |
| Seated laser + swarm, always buys the cheapest node | 6.8 | 7.7 | 10.4 | 7.3 | 12.0 | 8.9 | 16.1 | 27.2 | 96.4 |
| Kinetic brawler, always buys the cheapest node | 5.3 | 7.8 | 10.1 | 7.2 | 15.4 | 9.4 | 10.0 | 12.6 | 77.8 |
| Balanced hybrid, always buys the cheapest node | 6.3 | 8.4 | 12.7 | 7.7 | 9.0 | 4.5 | 6.5 | 11.0 | 66.1 |

### Design decision (confirmed by Colton)

Core Shatter resets shards and the three trees, as in a normal prestige loop, but **lasers stay unlocked** and Core Memory, from its first rank, keeps every keystone and synergy at full rank plus a share of all other ranks. To make the trees fully permanent set `SHATTER_RESETS_TREES = false` in `src/config/balance.ts` and retune HP growth.

## Verified, and not

Verified in Chromium: desktop play through real mouse and keyboard input, save, reload, offline start, and a VR session in Meta's IWER emulator (enter, recenter, swings, poke, pointer, lasers, standing walk-around, hand tracking, exit). The three changes merged on 2026-12-27 were then run together from the production build: punching, lasers, purchases and reload on desktop, cores 1 to 9 broken by script, and emulated VR sessions with lasers and a Core Shatter at tiers 1 and 6, plus swings at tier 1. No console errors. Also there: settings by poke and by mouse, core reach while seated and while walked round the core, the guide from start to finish.

The skill tree and heat combat were checked the same way: a save written by the version 2 game loads with its refund, carving and a detonation by mouse and keyboard, every console page, and emulated VR at tiers 4 to 8 and 14. No console errors.

**Not verified on a physical Quest 3**: frame rate, haptic feel, audio mix, text legibility, comfort of the reach distances. Highest draw calls seen with a full swarm and both lasers: 42 on desktop at tier 8, and 84 in the emulator for both eyes at tier 8. The performance readout adds one per eye.

## Known issues

- **Rebuying the tree is still a lot of buying.** With Core Memory the simulated hybrid buys about 270 ranks on a tier 7 core, nearly all of them plain ranks such as Velocity, Beam Output and drones. The Buy x10 and max switch softens it.
- No keystone or synergy is new at tiers 7 and 8: a player has them all by tier 6 and only adds ranks.
- From tier 12 on brawler and hybrid clear cores in 3 to 6 minutes, a pure laser player in 6 to 12.
- The ambience does not count the swarm's resting bonus, so it stays a little quieter than it should in hands-off play.

## Controls

### Quest 3

| Action | Controllers | Hands |
|---|---|---|
| Punch | swing a fist into the core | same |
| Lasers (once bought) | hold trigger, release while gold | hold pinch |
| Buy | poke a row, or point and pull trigger | poke, or point and pinch |
| Recenter height and heading | thumbstick click, B or Y | Recenter on the console |
| Seated / Standing | console button above the right panel | same |
| Comfort settings | Settings, above the right panel | same |

### Desktop

| Action | Input |
|---|---|
| Punch | click the core; hold before release for a heavier swing; Space for a steady flurry |
| Lasers | hold right mouse or E; two fingers on touch |
| Orbit / zoom | drag / wheel |
| Buy | click a console row, or Tab for the drawer |
| Recenter view | R |
| Comfort settings | Settings, below the center panel |

## Test on a Quest 3 in 60 seconds

1. On GitHub open **Settings > Pages** and set **Source** to **GitHub Actions**. This is needed once.
2. Merge to `main`, or run **Actions > Test, build and deploy > Run workflow** on `main`.
3. In the Quest browser open `https://imeiss.github.io/Core-Breaker/` and press **Enter VR**.

Local alternative: `npm run dev`, open the printed `https://<your-ip>:5173` in the Quest browser on the same Wi-Fi, and accept the certificate warning.

## Quest 3 calibration checklist (5 minutes)

Sit where you will play, enter VR, and open **Settings** above the right panel. Changes save by themselves.

1. **0:00 Recenter.** Look straight ahead and press Recenter. The core should sit a little below eye level.
2. **0:30 Core reach.** Throw a relaxed jab. Knuckles should meet the core before the elbow locks. Step reach until they do.
3. **1:15 Console height and tilt.** The center panel must clear your lap and read without craning your neck. If the core covers the top of the panel, lower the console or add reach.
4. **2:00 Punch sensitivity.** Throw ten normal punches. Raise it if light swings do not register, lower it if every punch is a crit (gold number).
5. **2:45 Haptics.** Each level plays a sample. Pick the strongest one that is still pleasant after a minute of punching.
6. **3:15 Performance.** Turn on Perf HUD, then punch and fire lasers for 30 s. Fps should hold at 72 and draws stay under 150.
7. **4:00 Standing.** Switch to Standing, recenter, and repeat steps 2 and 3: standing keeps its own reach, height and tilt.
8. **4:40 Keep it.** Leave VR, reload, enter again, and check that the settings held.

Write down the numbers you end on. If they are far from the defaults, change the defaults: reach in both `ERGONOMICS` (`src/vr/xrRig.ts`) and `DEFAULT_FIT` (`src/vr/calibrationStore.ts`), the rest of the layout in `ERGONOMICS`.

## Headset polish list, in order

1. **Frame rate**: open with `?stats` (numbers appear on the status arc in VR) and profile with OVR Metrics Tool during a tier 3 fight with full swarm. If GPU-bound, raise foveation in `xrRig.ts` (0.6 now) first. Check tier 7 and later too: if those are GPU-bound, shrink or drop `arena-veil` in `src/environment/progression.ts`.
2. **Reach and deck angle**: run the calibration checklist above and carry the numbers into the defaults.
3. **Gauntlet alignment**: the knuckle and fingertip offsets in `updateHand()` are estimates for Touch Plus controllers.
4. **Heat rhythm**: `THERMAL` in `balance.ts`. Two beams fill the core in about 7 s; check that carve, punch, carve feels natural with real arms.
5. **Punch feel**: `PUNCH.minSpeed`, `refSpeed` and `critSpeed` in `balance.ts` against your real swings, then the haptic curve in `weapons.ts`.
6. **Hand tracking**: check fast punches are not lost when tracking drops.
7. **Audio mix** on the headset speakers, especially bass. It was balanced by measurement, not by ear: tune layer levels in `soundtrack.ts` and `STAGE_MIX` in `musicStages.ts`.
8. **Text size** on the console panels.

## Package for the Meta Horizon Store

Checked against `@meta-quest/bubblewrap-cli` 1.24.1. Needs Node 18 or later; Bubblewrap offers to download JDK 17 and the Android tools on first run. No APK has been built from this project yet.

**Decide first**: the final web address and the package id (for example `com.yourstudio.corebreaker`). Neither can change after release without losing updates. The address needs `assetlinks.json` at the **root** of its domain, which `imeiss.github.io/Core-Breaker/` cannot provide alone: use a custom domain, or an `imeiss.github.io` repository with that file and an empty `.nojekyll`.

```bash
npm install -g @meta-quest/bubblewrap-cli
mkdir core-breaker-apk && cd core-breaker-apk      # outside this repository

bubblewrap init --metaquest --manifest=https://imeiss.github.io/Core-Breaker/manifest.webmanifest
#   App mode:        immersive
#   Package id:      your final id
#   Horizon Billing: No for now. Yes, plus the Application ID from the Meta dashboard, once you sell the unlock
#   Signing key:     let it create ./android.keystore

# Print the SHA-256 fingerprint, then add it. This writes assetlinks.json.
keytool -list -v -keystore android.keystore -alias android
bubblewrap fingerprint add <SHA-256 fingerprint>
# Publish it as https://<domain>/.well-known/assetlinks.json BEFORE testing: without it an immersive app does not launch.

bubblewrap build                                    # app-release-signed.apk
adb install -r app-release-signed.apk               # headset in developer mode
```

For the next version run `bubblewrap update`, then `bubblewrap build`. Web changes need no new APK, because the app loads the live site.

**Back up `android.keystore` and its passwords** somewhere safe and never commit them. Store updates must be signed with the same key.

Upload to a test channel with Meta Quest Developer Hub, or from the command line with Meta's `ovr-platform-util`:

```bash
ovr-platform-util upload-quest-build --app-id <id> --token <token> --apk app-release-signed.apk --channel ALPHA --age-group <TEENS_AND_ADULTS | MIXED_AGES | CHILDREN>
```

Still needed for submission: store art, privacy policy, content rating.

## Selling the full unlock

`src/store/monetization.ts` wraps the Digital Goods and Payment Request APIs. Nothing in the game calls it yet. `FULL_UNLOCK_FREE = true` makes the unlock free for everyone. To start selling:

1. In the Meta dashboard create a **durable** add-on, $4.99, SKU `full_prestige_deep_sector_unlock`, and complete the Data Use Checkup.
2. Package with Horizon Billing enabled.
3. Decide what is locked, gate it on `monetization.entitlement()` (treat `unknown` as unlocked), and call `monetization.purchase()` from a button press.
4. Set `FULL_UNLOCK_FREE = false`. Billing works in builds installed from a store channel; for a sideloaded APK turn on `chrome://flags/#enable-debug-for-store-billing` on the headset.

Ownership is checked in the browser only. That is normal for a small offline game, but a determined player can bypass it.
