import * as THREE from 'three';
import type { PlayMode } from '../game/state';
import { DesktopInput } from './desktopInput';

/** Where things sit relative to the player's eyes, in meters. Tune ergonomics here. */
export interface Ergonomics {
  /** Horizontal distance from eyes to core center. */
  reach: number;
  /** Core center below eye level. */
  coreDrop: number;
  /** Console deck center below eye level. */
  deckDrop: number;
  /** Horizontal distance from eyes to the deck panels. */
  deckReach: number;
  /** Angle between neighboring deck panels, radians. */
  deckSpread: number;
}

export const ERGONOMICS: Record<PlayMode, Ergonomics> = {
  seated: { reach: 0.72, coreDrop: 0.28, deckDrop: 0.57, deckReach: 0.46, deckSpread: 0.82 },
  standing: { reach: 0.9, coreDrop: 0.42, deckDrop: 0.64, deckReach: 0.55, deckSpread: 0.82 },
};

/** Fallback eye heights until the headset reports a pose, and for the desktop preview. */
const DEFAULT_EYE: Record<PlayMode, number> = { seated: 1.2, standing: 1.62 };

export interface HandInput {
  active: boolean;
  /** Everything below is in stage space. */
  ray: THREE.Ray;
  /** Knuckle center. */
  fist: THREE.Vector3;
  orientation: THREE.Quaternion;
  /** Point used to poke console buttons. */
  tip: THREE.Vector3;
  velocity: THREE.Vector3;
  trigger: boolean;
  /** True only on the frame the trigger went down. */
  pressed: boolean;
}

interface HandState extends HandInput {
  source: XRInputSource | null;
  wantTrigger: boolean;
  recenterHeld: boolean;
  history: Array<{ t: number; p: THREE.Vector3 }>;
  hapticUntil: number;
  hapticPower: number;
}

const FORWARD = new THREE.Vector3(0, 0, -1);
const HISTORY = 8;
/** Swing speed is measured over this window: long enough to reject tracking jitter, short enough to catch a jab. */
const VELOCITY_WINDOW = 0.05;

/**
 * Owns the XR session, both hands and the "stage": a group with the core at its
 * horizontal origin. The player never moves; recentering moves the stage to them.
 */
export class XrRig {
  readonly stage = new THREE.Group();
  readonly desktop: DesktopInput;
  readonly hands: [HandInput, HandInput];
  /** Eye position in stage space. */
  readonly head = new THREE.Vector3();
  mode: PlayMode = 'seated';
  /** Core center height above the stage floor. */
  coreHeight = 0.9;
  eyeHeight = DEFAULT_EYE.seated;
  presenting = false;
  /** False while the system menu covers the game. */
  visible = true;
  onLayout: () => void = () => {};
  onSession: (active: boolean) => void = () => {};

  private state: [HandState, HandState];
  private session: XRSession | null = null;
  private needsRecenter = false;
  private q = new THREE.Quaternion();
  private v = new THREE.Vector3();

  constructor(private renderer: THREE.WebGLRenderer, private camera: THREE.PerspectiveCamera) {
    this.desktop = new DesktopInput(renderer.domElement);
    this.desktop.onRecenter = () => this.recenter();
    const hand = (): HandState => ({
      active: false, ray: new THREE.Ray(), fist: new THREE.Vector3(), orientation: new THREE.Quaternion(),
      tip: new THREE.Vector3(), velocity: new THREE.Vector3(), trigger: false, pressed: false,
      source: null, wantTrigger: false, recenterHeld: false, history: [], hapticUntil: 0, hapticPower: 0,
    });
    this.state = [hand(), hand()];
    this.hands = this.state;
    renderer.xr.enabled = true;
    renderer.xr.setReferenceSpaceType('local-floor');
    this.layout();
  }

  static async supported(): Promise<boolean> {
    try {
      return (await navigator.xr?.isSessionSupported('immersive-vr')) ?? false;
    } catch {
      return false;
    }
  }

  async enter(): Promise<void> {
    if (this.session || !navigator.xr) return;
    const session = await navigator.xr.requestSession('immersive-vr', {
      optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking'],
    });
    this.session = session;
    // A device that refuses local-floor still works: the layout only depends on head pose.
    const granted = (session as XRSession & { enabledFeatures?: string[] }).enabledFeatures;
    this.renderer.xr.setReferenceSpaceType(!granted || granted.includes('local-floor') ? 'local-floor' : 'local');

    session.addEventListener('end', () => {
      this.session = null;
      this.presenting = false;
      this.visible = true;
      this.desktop.enabled = true;
      for (const h of this.state) this.dropHand(h);
      this.stage.position.set(0, 0, 0);
      this.stage.rotation.set(0, 0, 0);
      this.eyeHeight = DEFAULT_EYE[this.mode];
      this.layout();
      this.onSession(false);
    });
    session.addEventListener('visibilitychange', () => {
      this.visible = session.visibilityState === 'visible';
      if (!this.visible) for (const h of this.state) h.wantTrigger = false;
    });
    const trigger = (down: boolean) => (e: XRInputSourceEvent) => {
      const h = this.state.find((s) => s.source === e.inputSource);
      if (h) h.wantTrigger = down;
    };
    session.addEventListener('selectstart', trigger(true));
    session.addEventListener('selectend', trigger(false));

    try {
      await this.renderer.xr.setSession(session);
    } catch (err) {
      await session.end().catch(() => {});
      throw err;
    }
    this.renderer.xr.getReferenceSpace()?.addEventListener('reset', () => (this.needsRecenter = true));
    // 72 Hz is the budget everything is built for.
    const rates = session.supportedFrameRates;
    if (rates && Array.from(rates).includes(72)) void session.updateTargetFrameRate(72).catch(() => {});
    this.renderer.xr.setFoveation(0.6);
    this.desktop.release();
    this.desktop.enabled = false;
    this.presenting = true;
    this.needsRecenter = true;
    this.onSession(true);
  }

  exit() {
    void this.session?.end();
  }

  setMode(mode: PlayMode) {
    this.mode = mode;
    if (!this.presenting) this.eyeHeight = DEFAULT_EYE[mode];
    this.recenter();
  }

  /** Put the core back in front of the player at the right height for their current eyes. */
  recenter() {
    if (this.presenting) this.needsRecenter = true;
    else {
      this.desktop.yaw = 0;
      this.desktop.pitch = 0.16;
      this.desktop.zoom = 1;
      this.layout();
    }
  }

  private layout() {
    const e = ERGONOMICS[this.mode];
    this.coreHeight = Math.max(0.55, this.eyeHeight - e.coreDrop);
    this.onLayout();
  }

  private applyRecenter(headPos: THREE.Vector3, headQuat: THREE.Quaternion) {
    const e = ERGONOMICS[this.mode];
    this.v.copy(FORWARD).applyQuaternion(headQuat).setY(0);
    // Looking straight up or down leaves no heading: keep the old one.
    const yaw = this.v.lengthSq() > 0.01 ? Math.atan2(-this.v.x, -this.v.z) : this.stage.rotation.y;
    this.stage.rotation.set(0, yaw, 0);
    this.stage.position.set(headPos.x - Math.sin(yaw) * e.reach, 0, headPos.z - Math.cos(yaw) * e.reach);
    // With a floor-less reference space the eye sits near zero, so place the floor below instead.
    const eye = headPos.y;
    if (eye < 0.4) {
      this.stage.position.y = eye - DEFAULT_EYE[this.mode];
      this.eyeHeight = DEFAULT_EYE[this.mode];
    } else this.eyeHeight = eye;
    this.stage.updateMatrixWorld(true);
    for (const h of this.state) h.history.length = 0;
    this.layout();
  }

  haptic(hand: 0 | 1, power: number, ms: number) {
    const h = this.state[hand];
    const pad = h.source?.gamepad as (Gamepad & {
      hapticActuators?: Array<{ pulse?: (v: number, d: number) => Promise<boolean> }>;
    }) | undefined;
    const now = performance.now();
    // A soft beam buzz must not cut a punch short.
    if (!pad || (now < h.hapticUntil && power < h.hapticPower)) return;
    h.hapticUntil = now + ms;
    h.hapticPower = power;
    const p = Math.min(1, Math.max(0, power));
    const actuator = pad.hapticActuators?.[0];
    if (actuator?.pulse) void actuator.pulse(p, ms)?.catch?.(() => {});
    else void pad.vibrationActuator?.playEffect?.('dual-rumble', { duration: ms, strongMagnitude: p, weakMagnitude: p }).catch(() => {});
  }

  update(dt: number, time: number, frame: XRFrame | undefined) {
    if (this.presenting && frame) this.updateXr(time, frame);
    else this.updateDesktop(dt);
  }

  // ------------------------------------------------------------ headset

  private updateXr(time: number, frame: XRFrame) {
    const space = this.renderer.xr.getReferenceSpace();
    if (!space) return;
    const pose = frame.getViewerPose(space);
    if (pose) {
      const { position: p, orientation: o } = pose.transform;
      this.v.set(p.x, p.y, p.z);
      this.q.set(o.x, o.y, o.z, o.w);
      if (this.needsRecenter) {
        this.needsRecenter = false;
        this.applyRecenter(new THREE.Vector3(p.x, p.y, p.z), this.q);
        this.v.set(p.x, p.y, p.z);
      }
      this.head.copy(this.stage.worldToLocal(this.v));
    }

    const claimed: [boolean, boolean] = [false, false];
    for (const source of frame.session.inputSources) {
      if (source.targetRayMode !== 'tracked-pointer') continue;
      const i = source.handedness === 'left' ? 0 : source.handedness === 'right' ? 1 : claimed[1] ? 0 : 1;
      if (claimed[i]) continue;
      claimed[i] = true;
      this.updateHand(this.state[i], source, frame, space, time);
    }
    if (!claimed[0]) this.dropHand(this.state[0]);
    if (!claimed[1]) this.dropHand(this.state[1]);
  }

  private updateHand(h: HandState, source: XRInputSource, frame: XRFrame, space: XRReferenceSpace, time: number) {
    if (h.source !== source) {
      this.dropHand(h);
      h.source = source;
    }
    const ray = frame.getPose(source.targetRaySpace, space);
    if (!ray) {
      // Tracking lost: hide and disarm instead of freezing in mid-air.
      h.active = false;
      h.history.length = 0;
      h.trigger = h.pressed = false;
      return;
    }
    const stageQuat = this.q.copy(this.stage.quaternion).invert();
    const { position: rp, orientation: ro } = ray.transform;
    this.stage.worldToLocal(h.ray.origin.set(rp.x, rp.y, rp.z));
    h.orientation.set(ro.x, ro.y, ro.z, ro.w).premultiply(stageQuat);
    h.ray.direction.copy(FORWARD).applyQuaternion(h.orientation);

    const joint = (name: XRHandJoint, out: THREE.Vector3): boolean => {
      const s = source.hand?.get(name);
      const p = s && frame.getJointPose?.(s, space);
      if (!p) return false;
      this.stage.worldToLocal(out.set(p.transform.position.x, p.transform.position.y, p.transform.position.z));
      return true;
    };
    if (source.hand && joint('middle-finger-phalanx-proximal', h.fist)) {
      if (!joint('index-finger-tip', h.tip)) h.tip.copy(h.fist);
      // Aim the gauntlet along the hand, not along the pinch ray.
      if (joint('wrist', this.v)) {
        this.v.subVectors(h.fist, this.v).normalize();
        h.orientation.setFromUnitVectors(FORWARD, this.v);
      }
    } else {
      const grip = source.gripSpace && frame.getPose(source.gripSpace, space);
      const g = grip ? grip.transform.position : rp;
      this.stage.worldToLocal(h.fist.set(g.x, g.y, g.z));
      // Knuckles sit a little ahead of the grip center.
      h.fist.addScaledVector(h.ray.direction, 0.035);
      h.tip.copy(h.fist).addScaledVector(h.ray.direction, 0.075);
    }
    h.active = true;

    // Swing velocity over a short window.
    const recycled = h.history.length >= HISTORY ? h.history.shift()! : { t: 0, p: new THREE.Vector3() };
    recycled.t = time;
    recycled.p.copy(h.fist);
    h.history.push(recycled);
    let k = h.history.length - 1;
    while (k > 0 && time - h.history[k]!.t < VELOCITY_WINDOW) k--;
    const old = h.history[k]!;
    const span = time - old.t;
    if (span > 0.004) h.velocity.subVectors(h.fist, old.p).divideScalar(span);
    else h.velocity.set(0, 0, 0);

    h.pressed = h.wantTrigger && !h.trigger;
    h.trigger = h.wantTrigger;

    // Thumbstick click or B / Y recenters.
    const b = source.gamepad?.buttons;
    const held = !source.hand && !!(b?.[3]?.pressed || b?.[5]?.pressed);
    if (held && !h.recenterHeld) this.needsRecenter = true;
    h.recenterHeld = held;
  }

  private dropHand(h: HandState) {
    h.active = h.trigger = h.pressed = h.wantTrigger = h.recenterHeld = false;
    h.source = null;
    h.history.length = 0;
    h.velocity.set(0, 0, 0);
  }

  // ------------------------------------------------------------ desktop

  /** Point both desktop hands at the cursor. Also called on press, since a tap can land between two frames. */
  aimPointer() {
    const d = this.desktop;
    this.v.set(d.pointer.x, d.pointer.y, 0.5).unproject(this.camera).sub(this.camera.position).normalize();
    for (const h of this.state) {
      h.ray.origin.copy(this.camera.position);
      h.ray.direction.copy(this.v);
    }
  }

  private updateDesktop(dt: number) {
    const d = this.desktop;
    d.update(dt);
    // Pull back on narrow windows to keep the console in frame. Portrait phones use the Upgrades drawer instead.
    const dist = 1.62 * d.zoom * THREE.MathUtils.clamp(1.65 / this.camera.aspect, 1, 1.8);
    const y = this.coreHeight - 0.13;
    this.camera.position.set(
      Math.sin(d.yaw) * Math.cos(d.pitch) * dist, Math.max(0.1, y + Math.sin(d.pitch) * dist), Math.cos(d.yaw) * Math.cos(d.pitch) * dist,
    );
    this.camera.lookAt(0, y, 0);
    this.camera.updateMatrixWorld();
    this.head.copy(this.camera.position);

    this.aimPointer();
    for (let i = 0; i < 2; i++) {
      const h = this.state[i]!;
      h.active = true;
      h.orientation.copy(this.camera.quaternion);
      h.fist.set(i ? 0.3 : -0.3, -0.3, -0.72).applyQuaternion(this.camera.quaternion).add(this.camera.position);
      h.tip.copy(h.fist);
      h.velocity.set(0, 0, 0);
      h.pressed = false;
      h.trigger = d.firing;
    }
  }
}
