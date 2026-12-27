import * as THREE from 'three';
import { AudioSettings } from './audio/audioSettings';
import { SoundEngine } from './audio/soundEngine';
import { NODE_BY_ID, type NodeId } from './config/skillTree';
import { ArenaProgression } from './environment/progression';
import { CoreEntity } from './game/coreEntity';
import { Environment } from './game/environment';
import { Effects } from './game/fx';
import { SHATTER } from './game/prestige';
import { GameSim } from './game/sim';
import { GameState, encodeSave, loadFrom, newSave, saveTo, type SaveData } from './game/state';
import { Swarm } from './game/swarm';
import { Weapons } from './game/weapons';
import { launchedFromStore, registerServiceWorker } from './pwa';
import './style.css';
import { HoloConsole, type ConsoleActions } from './ui/holoConsole';
import { Hud } from './ui/hud';
import { XrRig } from './vr/xrRig';

const params = new URLSearchParams(location.search);
const AUTOSAVE_SECONDS = 10;

// ---------------------------------------------------------------- renderer

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', stencil: false });
renderer.setPixelRatio(Math.min(2, devicePixelRatio));
renderer.setSize(innerWidth, innerHeight);
renderer.setClearColor(0x05060f);
renderer.info.autoReset = false;
document.body.append(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 0.05, 120);

// ---------------------------------------------------------------- game

const storage: Storage | null = (() => {
  try {
    return window.localStorage;
  } catch {
    return null; // Blocked by the browser: play without saving.
  }
})();

const state = new GameState((storage && loadFrom(storage)) ?? newSave());
const sim = new GameSim(state);
const audio = new SoundEngine();
const volumes = new AudioSettings(storage);
const fx = new Effects();
const env = new Environment(scene);
const arena = new ArenaProgression();
const rig = new XrRig(renderer, camera);
const core = new CoreEntity(sim, fx);
const swarm = new Swarm(sim, core, fx);
const weapons = new Weapons(sim, rig, core, fx);

function save() {
  if (storage) saveTo(storage, sim.save());
}

const actions: ConsoleActions & { enterVr(): void; importSave(s: SaveData): void } = {
  buy(id: NodeId) {
    const status = sim.buy(id);
    if (status === 'ok') {
      // Dark Matter is scarce and lasts, so it always goes one rank at a time.
      const more = NODE_BY_ID[id].branch === 'darkMatter' ? 0 : actions.bulk - 1;
      for (let i = 0; i < more && sim.buy(id) === 'ok'; i++);
      audio.upgrade(state.data.levels[id]);
      weapons.both(0.4, 40);
      save();
    } else audio.deny();
  },
  bulk: 1,
  cycleBulk() {
    actions.bulk = actions.bulk === 1 ? 10 : actions.bulk === 10 ? Infinity : 1;
  },
  toggleMode() {
    const mode = state.data.settings.mode === 'seated' ? 'standing' : 'seated';
    state.data.settings.mode = mode;
    rig.setMode(mode);
    state.touch();
    audio.click();
    save();
  },
  recenter() {
    rig.recenter();
    audio.click();
  },
  toggleMute() {
    state.data.settings.muted = !state.data.settings.muted;
    audio.setMuted(state.data.settings.muted);
    state.touch();
    audio.click();
    save();
  },
  async exportSave() {
    audio.click();
    const text = encodeSave(sim.save());
    let copied = false;
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch {
      // Clipboard can be refused, for example inside a VR session.
    }
    if (!rig.presenting) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
      a.download = 'core-breaker-save.txt';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }
    holo.setNotice(copied ? 'Save copied to the clipboard' : rig.presenting ? 'Leave VR to export your save' : 'Save downloaded');
  },
  resetSave() {
    const fresh = newSave();
    fresh.settings = { ...state.data.settings };
    sim.loadSave(fresh);
    save();
    audio.click();
    holo.setNotice('Progress erased. Fresh core ready');
  },
  importSave(s: SaveData) {
    sim.loadSave(s);
    rig.setMode(s.settings.mode);
    audio.setMuted(s.settings.muted);
    save();
  },
  exitVr: () => rig.exit(),
  enterVr() {
    audio.unlock();
    hud.setError('');
    rig.enter().catch((err: Error) => hud.setError(`Could not start VR: ${err.message}`));
  },
};

const holo = new HoloConsole(sim, rig, fx, actions, volumes);
const hud = new Hud(sim, actions, params.has('stats'));

rig.stage.add(core.group, swarm.group, weapons.group, fx.group, holo.group, env.group, arena.group);
scene.add(rig.stage);

// ---------------------------------------------------------------- wiring

audio.setMuted(state.data.settings.muted);
const applyVolumes = () => audio.setVolumes(volumes.gain('master'), volumes.gain('music'), volumes.gain('sfx'));
volumes.onChange = applyVolumes;
applyVolumes();
audio.setTier(state.data.tier);
const unlock = () => audio.unlock();
window.addEventListener('pointerdown', unlock);
window.addEventListener('keydown', unlock);

rig.desktop.onPress = () => {
  rig.aimPointer();
  return holo.desktopClick();
};
rig.desktop.onPunch = (speed) => weapons.desktopPunch(speed);
rig.desktop.onToggleOverlay = () => hud.toggle();
rig.onSession = (active) => {
  hud.setVisible(!active);
  if (active) audio.unlock();
  else {
    onResize();
    save();
  }
};
rig.setMode(state.data.settings.mode);
holo.onHover = () => audio.hover();
holo.onPress = () => audio.click();
holo.onPoke = (hand) => rig.haptic(hand, 0.35, 25);

const at = new THREE.Vector3();
const NUMBER = { normal: new THREE.Color(0xdfeaff), crit: new THREE.Color(0xffd34d), weak: new THREE.Color(0xff8a5c), beam: new THREE.Color(0x7fe6ff), shard: new THREE.Color(0x8dffc6) };
const UP = new THREE.Vector3(0, 1, 0);
const beamTotal = { amount: 0, timer: 0 };
const income = { value: 0, timer: 0 };

sim.on('hit', (h) => {
  if (h.source === 'punch') {
    audio.punch(h.speed, h.crit, sim.combo);
    fx.number(core.surface(h.dir, at, 1.2), h.amount, h.weak ? NUMBER.weak : h.crit ? NUMBER.crit : NUMBER.normal,
      h.weak ? 0.042 : h.crit ? 0.032 : 0.023, '', h.crit || h.weak ? '!' : '');
  } else if (h.hand === null) {
    fx.number(core.surface(h.dir, at, 1.2), h.amount, h.weak ? NUMBER.weak : NUMBER.crit, 0.036, '', '!');
  } else {
    // Ten ticks a second per hand would be confetti: show one running total instead.
    beamTotal.amount += h.amount;
    if (performance.now() - beamTotal.timer > 350) {
      beamTotal.timer = performance.now();
      fx.number(core.surface(h.dir, at, 1.15), beamTotal.amount, NUMBER.beam, 0.018);
      beamTotal.amount = 0;
    }
  }
});
sim.on('collect', ({ value }) => {
  audio.collect();
  holo.pulseCollector();
  income.value += value;
});
sim.on('plateBreak', () => audio.plateBreak());
sim.on('reactorChip', () => audio.plateBreak());
sim.on('weakShatter', () => audio.weakpoint());
sim.on('shockwave', ({ dir }) => {
  core.surface(dir, at, 1.03);
  fx.ring(at, core.outward(dir, new THREE.Vector3()), core.color.accent, 0.05, 0.36, 0.55, 0.3);
});
sim.on('layerBreak', () => audio.layerBreak());
sim.on('shieldHit', () => audio.shieldHit());
sim.on('shieldBreak', () => audio.shieldBreak());
sim.on('shieldUp', () => audio.shieldUp());
sim.on('sweetSpot', () => audio.sweetSpot());
sim.on('burst', ({ dir }) => {
  audio.burst();
  core.surface(dir, at, 1.02);
  const n = core.outward(dir, new THREE.Vector3());
  fx.ring(at, n, NUMBER.crit, 0.03, 0.42, 0.6, 0.3);
  fx.burst(at, n, 40, NUMBER.crit, 2.2, 0.016, 1, 0.8);
});
sim.on('detonate', ({ dir, heat }) => {
  audio.burst();
  core.surface(dir, at, 1.03);
  const n = core.outward(dir, new THREE.Vector3());
  const k = Math.min(1.5, heat);
  fx.ring(at, n, NUMBER.weak, 0.04, 0.25 + 0.35 * k, 0.55, 0.3);
  fx.burst(at, n, Math.round(16 + 34 * k), core.color.hot, 1.6 + k, 0.016, 1, 0.8);
  weapons.both(0.4 + 0.4 * k, 90 + 90 * k);
});
sim.on('coreHot', () => audio.sweetSpot());
sim.on('echo', ({ dir }) => fx.ring(core.surface(dir, at, 1.03), core.outward(dir, new THREE.Vector3()), NUMBER.beam, 0.02, 0.14, 0.35, 0.2));
sim.on('faultShatter', ({ dir }) => {
  audio.plateBreak();
  fx.ring(core.surface(dir, at, 1.05), core.outward(dir, new THREE.Vector3()), NUMBER.beam, 0.08, 0.3, 0.5, 0.2);
});
sim.on('cascade', () => {
  fx.ring(core.group.position, UP, NUMBER.crit, 0.26, 0.75, 0.6, 0.08);
  audio.lightning();
});
sim.on('overheat', () => audio.overheat());
sim.on('droneFire', () => audio.droneZap());
sim.on('sawBite', () => audio.sawBite());
sim.on('lightning', () => audio.lightning());
sim.on('shatter', ({ dark }) => {
  audio.shatterCharge(SHATTER.implodeAt);
  // Soft, so the double crack of the implosion stands out against it.
  weapons.both(0.25, SHATTER.implodeAt * 1000);
  pendingDark = dark;
  implosionDue = true;
  save();
});
sim.on('coreReady', ({ tier }) => {
  const p = sim.core.def.palette;
  env.setPalette(p.sky, p.accent);
  arena.setTier(tier);
  audio.coreReady(tier);
});
state.on('milestone', () => audio.milestone());
let pendingDark = 0;
let implosionDue = false;
env.setPalette(sim.core.def.palette.sky, sim.core.def.palette.accent, true);
arena.setTier(state.data.tier, true);

function onResize() {
  if (renderer.xr.isPresenting) return;
  camera.aspect = innerWidth / innerHeight;
  camera.fov = 55;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
}
window.addEventListener('resize', onResize);

document.addEventListener('visibilitychange', () => {
  // In VR the page itself may report hidden; the XR session's own state decides there.
  if (document.visibilityState === 'hidden') save();
  if (!rig.presenting) audio.setPaused(document.visibilityState === 'hidden');
});
window.addEventListener('pagehide', save);

// ---------------------------------------------------------------- loop

let last = 0;
let saveTimer = 0;
let wasVisible = true;
const perf = { frames: 0, since: 0, fps: 0, cpu: 0, calls: 0, triangles: 0 };

function step(dt: number, time: number, frame?: XRFrame) {
  rig.update(dt, time, frame);
  // A trigger press counts as the gesture browsers want before sound, for example when a store launch went straight to VR.
  if (rig.hands[0].pressed || rig.hands[1].pressed) audio.unlock();
  if (rig.visible !== wasVisible) {
    wasVisible = rig.visible;
    audio.setPaused(!wasVisible);
  }
  sim.playerDir = core.toCoreDir(rig.head);
  holo.update(dt, weapons.uiHover);
  weapons.update(dt);
  // The system menu pauses the game; everything stays drawn but nothing advances.
  const run = rig.visible ? dt : 0;
  sim.update(run);

  const t = sim.shatterTime;
  const slow = t >= 0 && t < SHATTER.implodeAt + 0.7 ? SHATTER.slowMo + (t > SHATTER.implodeAt ? 0.4 : 0) : 1;
  core.group.position.set(0, rig.coreHeight, 0);
  // The core reports a second implosion as the next one assembles, so only the first after a shatter counts.
  if (core.update(run) === 'implode' && implosionDue) {
    implosionDue = false;
    audio.implosion();
    env.flash(0.6);
    weapons.shatterPulse();
    at.copy(core.group.position).y += 0.12;
    fx.number(at, pendingDark, new THREE.Color(0xcf95ff), 0.07, '+');
  }
  swarm.update(run * slow);
  fx.update(run * slow);
  env.update(run, rig.head);
  arena.update(run, rig.coreHeight);
  audio.updateLaser((sim.firing[0] || sim.firing[1]) && sim.overheated <= 0 && rig.visible, !!(sim.beams[0] ?? sim.beams[1]), sim.heat, sim.inSweetSpot);

  income.timer -= run;
  if (income.value > 0 && income.timer <= 0) {
    income.timer = 0.5;
    fx.number(at.copy(fx.collector.value).setY(fx.collector.value.y + 0.02), income.value, NUMBER.shard, 0.016, '+');
    income.value = 0;
  }

  saveTimer += dt;
  if (saveTimer >= AUTOSAVE_SECONDS) {
    saveTimer = 0;
    save();
  }
  hud.update(dt, () => `${perf.fps.toFixed(0)} fps\n${perf.cpu.toFixed(1)} ms cpu\n${perf.calls} draw calls\n${(perf.triangles / 1000).toFixed(0)}k triangles`);
}

renderer.setAnimationLoop((ms, frame) => {
  const start = performance.now();
  const time = ms / 1000;
  const dt = Math.min(0.05, Math.max(0, time - last));
  last = time;
  step(dt, time, frame);
  renderer.info.reset();
  renderer.render(scene, camera);
  perf.calls = renderer.info.render.calls;
  perf.triangles = renderer.info.render.triangles;
  perf.cpu += (performance.now() - start - perf.cpu) * 0.05;
  perf.frames++;
  if (time - perf.since >= 1) {
    perf.fps = perf.frames / (time - perf.since);
    perf.frames = 0;
    perf.since = time;
    // The HTML readout is invisible in a headset, so show the numbers on the status arc there.
    if (rig.presenting && params.has('stats')) holo.setNotice(`${perf.fps.toFixed(0)} fps   ${perf.cpu.toFixed(1)} ms cpu   ${perf.calls} draw calls`, 2);
  }
});

// ---------------------------------------------------------------- start

registerServiceWorker();
void XrRig.supported().then((ok) => {
  hud.setVrSupport(ok);
  if (ok && launchedFromStore()) actions.enterVr();
});

// Handles for tests and for tuning from the browser console (?debug).
if (params.has('debug')) Object.assign(window, { cb: { sim, state, rig, core, fx, renderer, scene, camera, perf, holo, weapons, audio, step } });
