import * as THREE from 'three';

/** Mouse, touch and keyboard for the flat preview. Produces intents; the game decides what they mean. */
export class DesktopInput {
  yaw = 0;
  pitch = 0.16;
  zoom = 1;
  readonly pointer = new THREE.Vector2(0, 0);
  /** Beam trigger: right mouse button or E. */
  firing = false;
  /** Seconds the punch button has been held: longer wind-up, faster swing. */
  windup = 0;
  /** Asked on press: true when the pointer is on a console button, which then gets the click. */
  onPress: () => boolean = () => false;
  onPunch: (speed: number) => void = () => {};
  onRecenter: () => void = () => {};
  onToggleOverlay: () => void = () => {};
  enabled = true;

  private down = false;
  private moved = 0;
  private onUi = false;
  private rightDown = false;
  private keyFire = false;
  private space = false;
  private spaceTimer = 0;
  private touches = new Map<number, { x: number; y: number }>();

  constructor(private el: HTMLElement) {
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('pointerdown', (e) => {
      if (!this.enabled) return;
      this.aim(e);
      if (e.pointerType === 'touch') this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.touches.size === 2) {
        // Two fingers: lasers on touch screens.
        this.rightDown = true;
        this.down = false;
        return;
      }
      if (e.button === 2) this.rightDown = true;
      if (e.button === 0) {
        this.down = true;
        this.moved = 0;
        this.windup = 0;
        this.onUi = this.onPress();
      }
      el.setPointerCapture(e.pointerId);
    });
    el.addEventListener('pointermove', (e) => {
      if (!this.enabled) return;
      this.aim(e);
      if (!this.down || this.onUi) return;
      this.moved += Math.abs(e.movementX) + Math.abs(e.movementY);
      if (this.moved < 7) return;
      this.yaw -= e.movementX * 0.006;
      this.pitch = THREE.MathUtils.clamp(this.pitch + e.movementY * 0.005, -0.35, 1.1);
    });
    const up = (e: PointerEvent) => {
      this.touches.delete(e.pointerId);
      if (e.button === 2 || this.touches.size < 2 && e.pointerType === 'touch') this.rightDown = false;
      if (e.button === 0 && this.down) {
        if (!this.onUi && this.moved < 7 && e.type === 'pointerup') this.onPunch(this.swingSpeed());
        this.down = false;
        this.windup = 0;
      }
    };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.zoom = THREE.MathUtils.clamp(this.zoom * Math.exp(e.deltaY * 0.001), 0.6, 1.7);
    }, { passive: false });
    window.addEventListener('keydown', (e) => {
      if (!this.enabled || e.repeat || e.target instanceof HTMLTextAreaElement) return;
      if (e.code === 'Space') {
        e.preventDefault();
        this.space = true;
        this.spaceTimer = 0;
      } else if (e.code === 'KeyE') this.keyFire = true;
      else if (e.code === 'KeyR') this.onRecenter();
      else if (e.code === 'Tab') {
        e.preventDefault();
        this.onToggleOverlay();
      }
    });
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') this.space = false;
      if (e.code === 'KeyE') this.keyFire = false;
    });
    window.addEventListener('blur', () => this.release());
  }

  setCursor(c: string) {
    if (this.el.style.cursor !== c) this.el.style.cursor = c;
  }

  /** Drop everything held, so nothing sticks when focus moves to a headset or another window. */
  release() {
    this.down = this.rightDown = this.keyFire = this.space = this.firing = false;
    this.touches.clear();
  }

  private aim(e: PointerEvent) {
    const r = this.el.getBoundingClientRect();
    this.pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2);
  }

  private swingSpeed() {
    return 2.1 + 2.2 * Math.min(1, this.windup / 0.6);
  }

  update(dt: number) {
    this.firing = this.rightDown || this.keyFire;
    if (this.down && !this.onUi && this.moved < 7) this.windup += dt;
    // Holding Space throws a steady flurry.
    if (this.space && (this.spaceTimer -= dt) <= 0) {
      this.spaceTimer = 0.32;
      this.onPunch(2.1);
    }
  }
}
