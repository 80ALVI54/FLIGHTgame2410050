import { clamp } from './math';

export interface FlightControls {
  pitch: number;
  roll: number;
  yaw: number;
  throttleUp: boolean;
  throttleDown: boolean;
  afterburner: boolean;
  brake: boolean;
}

export interface InputOptions {
  getInvertPitch: () => boolean;
  getSensitivity: () => number;
}

/**
 * Keyboard / mouse / gamepad input. Keyboard and mouse provide analogue
 * filtered stick inputs so the flight model always receives smooth values.
 */
export class Input {
  readonly keys = new Set<string>();
  private pressed = new Set<string>();
  mouseDX = 0;
  mouseDY = 0;
  lookDX = 0;
  lookDY = 0;
  mouseStickX = 0;
  mouseStickY = 0;
  mouseLocked = false;
  mouseDragging = false;
  /** Pointer lock is only requested while a flight is running. */
  lockEnabled = false;
  onLockLost: (() => void) | null = null;

  private canvas: HTMLElement;
  private opts: InputOptions;
  private padPrev: boolean[] = [];
  private padAxes = [0, 0, 0, 0];
  private padButtons = new Map<number, boolean>();
  private everLocked = false;

  constructor(canvas: HTMLElement, opts: InputOptions) {
    this.canvas = canvas;
    this.opts = opts;
    this.bind();
  }

  private bind(): void {
    window.addEventListener('keydown', (e) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(e.code)) e.preventDefault();
      if (!e.repeat) {
        this.keys.add(e.code);
        this.pressed.add(e.code);
      }
    });
    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });
    window.addEventListener('blur', () => {
      this.keys.clear();
      this.mouseDragging = false;
      this.mouseStickX = 0;
      this.mouseStickY = 0;
    });
    this.canvas.addEventListener('pointerdown', (e) => {
      if (e.button === 0) {
        this.mouseDragging = true;
        this.pressed.add('Mouse0');
        if (!this.mouseLocked && this.lockEnabled && this.canvas.requestPointerLock) {
          try {
            const r = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
            if (r && typeof r.catch === 'function') r.catch(() => {});
          } catch {
            /* pointer lock unavailable: drag-to-fly fallback is used */
          }
        }
      }
      if (e.button === 2) {
        this.pressed.add('Mouse2');
      }
    });
    window.addEventListener('pointerup', (e) => {
      if (e.button === 0) this.mouseDragging = false;
    });
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('mousemove', (e) => {
      if (this.mouseLocked || this.mouseDragging) {
        this.mouseDX += e.movementX || 0;
        this.mouseDY += e.movementY || 0;
      }
    });
    document.addEventListener('pointerlockchange', () => {
      const locked = document.pointerLockElement === this.canvas;
      const wasLocked = this.mouseLocked;
      this.mouseLocked = locked;
      if (locked) {
        this.everLocked = true;
      } else if (wasLocked) {
        this.mouseStickX = 0;
        this.mouseStickY = 0;
        if (this.onLockLost) this.onLockLost();
      }
    });
  }

  requestLock(): void {
    if (!this.mouseLocked && this.canvas.requestPointerLock) {
      try {
        const r = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
        if (r && typeof r.catch === 'function') r.catch(() => {});
      } catch {
        /* ignore */
      }
    }
  }

  releaseLock(): void {
    if (document.pointerLockElement === this.canvas) {
      this.everLocked = false;
      document.exitPointerLock();
    }
  }

  isDown(...codes: string[]): boolean {
    return codes.some((c) => this.keys.has(c));
  }

  consume(...codes: string[]): boolean {
    let hit = false;
    for (const c of codes) {
      if (this.pressed.has(c)) {
        hit = true;
        this.pressed.delete(c);
      }
    }
    return hit;
  }

  clearPressed(): void {
    this.pressed.clear();
  }

  clearKeys(): void {
    this.keys.clear();
    this.mouseStickX = 0;
    this.mouseStickY = 0;
    this.mouseDragging = false;
  }

  /** Call once per frame before reading controls. */
  poll(dt: number): void {
    this.lookDX = this.mouseDX;
    this.lookDY = this.mouseDY;
    // Mouse stick: movement pushes the virtual stick; it self-centres when idle.
    const sens = this.opts.getSensitivity();
    if (this.mouseDX !== 0 || this.mouseDY !== 0) {
      this.mouseStickX = clamp(this.mouseStickX + this.mouseDX * 0.0024 * sens, -1, 1);
      this.mouseStickY = clamp(this.mouseStickY - this.mouseDY * 0.0024 * sens, -1, 1);
    } else {
      // Stick recentres quickly when the mouse stops, so the jet settles
      // instead of rolling or pitching on after the movement ends.
      const k = Math.exp(-6.0 * dt);
      this.mouseStickX *= k;
      this.mouseStickY *= k;
      if (Math.abs(this.mouseStickX) < 0.001) this.mouseStickX = 0;
      if (Math.abs(this.mouseStickY) < 0.001) this.mouseStickY = 0;
    }
    this.mouseDX = 0;
    this.mouseDY = 0;

    // Gamepad
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const pad = pads && pads.length ? pads[0] : null;
    if (pad) {
      const dz = (v: number) => (Math.abs(v) < 0.12 ? 0 : (v - Math.sign(v) * 0.12) / 0.88);
      this.padAxes[0] = dz(pad.axes[0] ?? 0);
      this.padAxes[1] = dz(pad.axes[1] ?? 0);
      for (let i = 0; i < pad.buttons.length && i < 16; i++) {
        const now = !!pad.buttons[i].pressed;
        const prev = this.padPrev[i] ?? false;
        if (now && !prev) this.pressed.add(`Pad${i}`);
        this.padPrev[i] = now;
        this.padButtons.set(i, now);
      }
      // Triggers may be axes on some pads and buttons on others.
      this.padButtons.set(6, !!(pad.buttons[6]?.pressed || (pad.buttons[6]?.value ?? 0) > 0.3));
      this.padButtons.set(7, !!(pad.buttons[7]?.pressed || (pad.buttons[7]?.value ?? 0) > 0.3));
    }
  }

  padDown(btn: number): boolean {
    return this.padButtons.get(btn) === true;
  }

  getFlightControls(): FlightControls {
    const inv = this.opts.getInvertPitch() ? -1 : 1;
    const kbPitch = (this.isDown('KeyS', 'ArrowDown') ? 1 : 0) - (this.isDown('KeyW', 'ArrowUp') ? 1 : 0);
    const kbRoll = (this.isDown('KeyD', 'ArrowRight') ? 1 : 0) - (this.isDown('KeyA', 'ArrowLeft') ? 1 : 0) + (this.isDown('KeyR') ? 1 : 0);
    const kbYaw = (this.isDown('KeyE') ? 1 : 0) - (this.isDown('KeyQ') ? 1 : 0);

    // Gamepad: left stick. Stick up = nose down (same as W), right = roll right.
    // Invert flips the whole pitch axis, consistent with keyboard/mouse.
    const padPitch = this.padAxes[1];
    const padRoll = this.padAxes[0];
    const padYaw = (this.padDown(5) ? 1 : 0) - (this.padDown(4) ? 1 : 0);

    let pitch = kbPitch + this.mouseStickY + padPitch;
    let roll = kbRoll + this.mouseStickX + padRoll;
    const yaw = kbYaw + padYaw;
    pitch = clamp(pitch * inv, -1, 1);
    roll = clamp(roll, -1, 1);

    const throttleUp = this.isDown('ShiftLeft', 'ShiftRight') || this.padDown(7);
    const throttleDown = this.isDown('ControlLeft', 'ControlRight') || this.padDown(6);
    const afterburner = this.isDown('Space') || this.padDown(2);
    const brake = this.isDown('KeyB') || this.padDown(1);

    return { pitch, roll, yaw: clamp(yaw, -1, 1), throttleUp, throttleDown, afterburner, brake };
  }
}
