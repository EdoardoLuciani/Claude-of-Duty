/**
 * Input aggregation: keyboard, mouse (pointer-locked), and movement/look gamepad axes, exposed as
 * a stable per-frame snapshot so gameplay never touches raw DOM events.
 *
 * Edge queries (`actionPressed`, `actionReleased`) are valid only during the frame in which
 * the transition happened — read them in update(), not fixedUpdate().
 */

import { DEFAULT_BINDINGS, type ActionId, type InputDevice } from './bindings.ts';
import { hasOwn } from './guards.ts';

/** Gamepad stick dead zone, rescaled so output still spans 0..1. */
const stickDeadZone = (v: number): number =>
  Math.abs(v) < 0.16 ? 0 : (v - Math.sign(v) * 0.16) / 0.84;
/** Look-stick response curve: fine aim near centre, fast flicks at the edge. */
const lookCurve = (v: number): number => Math.sign(v) * Math.abs(v) ** 2.4;
const clampAxis = (v: number): number => Math.max(-1, Math.min(1, v));

const ACTION_BY_BINDING = new Map<string, ActionId>();
for (const name of Object.keys(DEFAULT_BINDINGS)) {
  if (!hasOwn(DEFAULT_BINDINGS, name)) continue;
  for (const code of DEFAULT_BINDINGS[name]) ACTION_BY_BINDING.set(code, name);
}

/**
 * Every key code the game binds. Used to swallow
 * browser shortcuts that collide with gameplay: crouch is Ctrl, so while the
 * game owns input a plain "Ctrl + W" (close tab), "Ctrl + Q" (quit Firefox),
 * "Ctrl + E" (search) or "Ctrl + A" (select all) fires the moment the player
 * crouches and walks/leans. Only keys consumed by the game are eaten, so
 * unrelated browser shortcuts such as Ctrl+N keep working, and the menu
 * (pointer unlocked) keeps its normal modified shortcuts.
 */
const GAME_KEYS: ReadonlySet<string> = new Set(
  Object.values(DEFAULT_BINDINGS)
    .flat()
    .filter((binding): boolean => !binding.startsWith('Mouse'))
);

declare global {
  // Chromium's Keyboard Lock API is not in the bundled DOM typings yet.
  interface Navigator {
    keyboard?: { lock(codes: string[]): Promise<void>; unlock(): void };
  }
}

type InputConfig = { sensitivity: number; invertY: boolean };
type Point2 = { x: number; y: number };
type InputHandlers = {
  keydown: (event: KeyboardEvent) => void;
  keyup: (event: KeyboardEvent) => void;
  mousedown: (event: MouseEvent) => void;
  mouseup: (event: MouseEvent) => void;
  mousemove: (event: MouseEvent) => void;
  wheel: (event: WheelEvent) => void;
  lockchange: () => void;
  fullscreenchange: () => void;
  blur: () => void;
  contextmenu: (event: MouseEvent) => void;
};

export class Input {
  declare canvas: HTMLCanvasElement;
  declare config: InputConfig;
  declare _bound: InputHandlers;
  declare _keyboardCapture: AddEventListenerOptions;

  down: Set<string> = new Set(); // codes currently held
  _pressed: Set<string> = new Set(); // went down this frame
  _released: Set<string> = new Set(); // went up this frame
  _pendingCodes: string[] = [];
  _pendingStates: boolean[] = [];
  _virtualDown: Set<ActionId> = new Set();
  _virtualPressed: Set<ActionId> = new Set();
  _virtualReleased: Set<ActionId> = new Set();
  _pendingVirtualActions: ActionId[] = [];
  _pendingVirtualStates: boolean[] = [];
  _started: Set<ActionId> = new Set(); // union-held action rising edges
  /** Accumulated pointer delta for this frame, in radians after sensitivity. */
  look: Point2 = { x: 0, y: 0 };
  _rawLook: Point2 = { x: 0, y: 0 };
  _virtualLook: Point2 = { x: 0, y: 0 };
  wheel: number = 0;
  _pendingWheel: number = 0;
  _fullscreenRequest: Promise<void> | null = null;
  _ownsFullscreen = false;
  _detached = false;
  pointerLocked: boolean = false;
  /** True when the player explicitly continued without pointer lock (e.g. iframe, cooldown, touch). */
  pointerLockFallback: boolean = false;
  /** True for the frame after a held pointer lock was lost; a denied request never sets it. */
  lockLost: boolean = false;
  /** Most recently used input source; drives prompt glyphs without changing bindings. */
  activeDevice: InputDevice = 'kbm';
  // Keyboard events can still drive movement when pointer lock is denied or
  // while the pointer-lock transition is in flight. Remember that the canvas
  // was clicked so browser shortcuts are suppressed for that active game
  // session too.
  _gameplayFocus: boolean = false;
  enabled: boolean = true;
  /** Set true by capture mode so scripted shots aren't fought by real input. */
  frozen: boolean = false;
  gamepadIndex: number | null = null;
  stick: { moveX: number; moveY: number; lookX: number; lookY: number } = {
    moveX: 0,
    moveY: 0,
    lookX: 0,
    lookY: 0,
  };
  _virtualStick: { moveX: number; moveY: number; lookX: number; lookY: number } = {
    moveX: 0,
    moveY: 0,
    lookX: 0,
    lookY: 0,
  };

  constructor(canvas: HTMLCanvasElement, config: InputConfig) {
    this.canvas = canvas;
    this.config = config;

    this._bound = {
      keydown: this._onKeyDown.bind(this),
      keyup: this._onKeyUp.bind(this),
      mousedown: this._onMouseDown.bind(this),
      mouseup: this._onMouseUp.bind(this),
      mousemove: this._onMouseMove.bind(this),
      wheel: this._onWheel.bind(this),
      lockchange: this._onLockChange.bind(this),
      fullscreenchange: (): void => {
        if (document.fullscreenElement !== document.documentElement) this._ownsFullscreen = false;
      },
      blur: this._onBlur.bind(this),
      contextmenu: (e): void => e.preventDefault(),
    };
  }

  attach(): void {
    this._detached = false;
    // Capture keyboard events before UI/browser-facing handlers. This matters
    // for modifier shortcuts: the browser must see preventDefault() before it
    // decides what Ctrl/Meta/Alt + a game key means.
    this._keyboardCapture = { capture: true };
    addEventListener('keydown', this._bound.keydown, this._keyboardCapture);
    addEventListener('keyup', this._bound.keyup, this._keyboardCapture);
    addEventListener('mousedown', this._bound.mousedown);
    addEventListener('mouseup', this._bound.mouseup);
    addEventListener('mousemove', this._bound.mousemove);
    addEventListener('wheel', this._bound.wheel, { passive: true });
    addEventListener('blur', this._bound.blur);
    document.addEventListener('pointerlockchange', this._bound.lockchange);
    document.addEventListener('fullscreenchange', this._bound.fullscreenchange);
    this.canvas.addEventListener('contextmenu', this._bound.contextmenu);
  }

  async detach(): Promise<void> {
    this._detached = true;
    removeEventListener('keydown', this._bound.keydown, this._keyboardCapture);
    removeEventListener('keyup', this._bound.keyup, this._keyboardCapture);
    removeEventListener('mousedown', this._bound.mousedown);
    removeEventListener('mouseup', this._bound.mouseup);
    removeEventListener('mousemove', this._bound.mousemove);
    removeEventListener('wheel', this._bound.wheel);
    removeEventListener('blur', this._bound.blur);
    document.removeEventListener('pointerlockchange', this._bound.lockchange);
    document.removeEventListener('fullscreenchange', this._bound.fullscreenchange);
    this.canvas.removeEventListener('contextmenu', this._bound.contextmenu);
    // A Start/Resume request may settle after the session has stopped.
    await this._fullscreenRequest;
    if (this._ownsFullscreen) {
      this._ownsFullscreen = false;
      navigator.keyboard?.unlock();
      // Leaving fullscreen is cosmetic; a rejected exit must not fail session teardown.
      if (document.fullscreenElement === document.documentElement)
        await document.exitFullscreen().catch((): void => {});
    }
  }

  /** Request settlement is not capture: dialogs resume only on pointerlockchange. */
  requestPointerLock(onRequest?: (requested: boolean) => void): void {
    try {
      void Promise.resolve(this.canvas.requestPointerLock()).then(
        (): void => onRequest?.(true),
        (): void => onRequest?.(false)
      );
    } catch {
      onRequest?.(false);
    }
  }

  /**
   * Fullscreen with keyboard lock on game keys. Call after requestPointerLock:
   * the fullscreen request consumes the click's user activation.
   */
  requestFullscreen(): void {
    if (
      this._detached ||
      !document.fullscreenEnabled ||
      document.fullscreenElement ||
      this._fullscreenRequest
    )
      return;
    this._fullscreenRequest = document.documentElement
      .requestFullscreen({ keyboardLock: 'browser' })
      .then((): void => {
        if (document.fullscreenElement !== document.documentElement) return;
        this._ownsFullscreen = true;
        // unlock() also cancels a pending keyboard-lock request.
        if (!this._detached) void navigator.keyboard?.lock([...GAME_KEYS]).catch((): void => {});
      })
      .catch((): void => {}) // Windowed play remains supported.
      .finally((): void => {
        this._fullscreenRequest = null;
      });
  }

  /** True while keyboard input belongs to the active game rather than the menu. */
  _gameplayInputActive(): boolean {
    // Check the DOM as well as the cached flag. pointerlockchange is delivered
    // asynchronously, so the cache can briefly lag the browser's state.
    const locked =
      this.pointerLocked ||
      (typeof document !== 'undefined' && document.pointerLockElement === this.canvas);
    return locked || this._gameplayFocus;
  }

  /** Stop browser defaults for keys the game consumes. */
  _preventBrowserShortcut(e: KeyboardEvent): void {
    // Unlocked DOM controls keep all native keys (including arrows/range
    // sliders), not just Tab/Space.
    if (GAME_KEYS.has(e.code) && this._gameplayInputActive()) e.preventDefault();
  }

  _onKeyDown(e: KeyboardEvent): void {
    if (!this.enabled) return;
    this._preventBrowserShortcut(e);
    if (this.frozen) return;
    if (e.code === DEFAULT_BINDINGS.pause[0]) {
      this._onBlur();
    } else if (!this._gameplayInputActive()) {
      return;
    }
    this.activeDevice = 'kbm';
    if (e.repeat) return;
    this._queueTransition(e.code, true);
  }

  _onKeyUp(e: KeyboardEvent): void {
    if (!this.enabled) return;
    // Some browser actions are committed on keyup. Repeat the cancellation for
    // the matching release while the game is active, rather than relying only
    // on keydown.
    this._preventBrowserShortcut(e);
    if (this.frozen) return;
    this._queueTransition(e.code, false);
  }

  _onMouseDown(e: MouseEvent): void {
    if (!this.enabled || this.frozen) return;
    if (e.target !== this.canvas) {
      if (!this.pointerLocked) this._onBlur();
      return;
    }
    this.activeDevice = 'kbm';
    this._gameplayFocus = true;
    // Only the game canvas re-locks the pointer: clicking DOM UI (menus, the
    // supply market) must not grab the cursor mid-interaction.
    if (!this.pointerLocked && !this.pointerLockFallback && e.button === 0)
      this.requestPointerLock();
    this._queueTransition(`Mouse${e.button}`, true);
  }

  _onMouseUp(e: MouseEvent): void {
    if (!this.enabled || this.frozen) return;
    this._queueTransition(`Mouse${e.button}`, false);
  }

  _onMouseMove(e: MouseEvent): void {
    if (!this.enabled || this.frozen) return;
    const fallbackLook =
      this.pointerLockFallback && this._gameplayFocus && e.target === this.canvas;
    if (!this.pointerLocked && !fallbackLook) return;
    if (e.movementX || e.movementY) this.activeDevice = 'kbm';
    // movementX/Y is already relative and unaffected by cursor clamping.
    this._rawLook.x += e.movementX;
    this._rawLook.y += e.movementY;
  }

  _onWheel(e: WheelEvent): void {
    // Native DOM scrolling never queues a weapon switch, even during resume.
    if (!this.enabled || this.frozen || !this._gameplayInputActive() || e.target !== this.canvas)
      return;
    this.activeDevice = 'kbm';
    this._pendingWheel += Math.sign(e.deltaY);
  }

  _onLockChange(): void {
    const locked = document.pointerLockElement === this.canvas;
    if (this.pointerLocked && !locked) this.lockLost = true;
    this.pointerLocked = locked;
    if (locked) this.pointerLockFallback = false;
    else this._onBlur();
  }

  /** Losing focus must release every held key, or the player runs forever. */
  _onBlur(): void {
    this._gameplayFocus = false;
    // Discard not-yet-snapshotted gameplay presses, but keep the modal Escape
    // intent if the browser delivers pointerlockchange before beginFrame().
    const pause = DEFAULT_BINDINGS.pause[0];
    const pausePending = this._pendingCodes.some(
      (code, index): boolean => code === pause && this._pendingStates[index]
    );
    this._pendingCodes.length = this._pendingStates.length = 0;
    if (pausePending) this._queueTransition(pause, true);
    for (const code of this.down) this._queueTransition(code, false);
    this._pendingVirtualActions.length = this._pendingVirtualStates.length = 0;
    for (const action of this._virtualDown) this._queueVirtualAction(action, false);
    this._virtualStick.moveX =
      this._virtualStick.moveY =
      this._virtualStick.lookX =
      this._virtualStick.lookY =
        0;
    this._virtualLook.x = this._virtualLook.y = 0;
    this._pendingWheel = 0;
    this._rawLook.x = 0;
    this._rawLook.y = 0;
  }

  /** Discard all gameplay state at a control handoff, without changing focus or lock. */
  clear(): void {
    this.down.clear();
    this._pressed.clear();
    this._released.clear();
    this._pendingCodes.length = this._pendingStates.length = 0;
    this._virtualDown.clear();
    this._virtualPressed.clear();
    this._virtualReleased.clear();
    this._pendingVirtualActions.length = this._pendingVirtualStates.length = 0;
    this._started.clear();
    this.look.x = this.look.y = this._rawLook.x = this._rawLook.y = 0;
    this._virtualLook.x = this._virtualLook.y = 0;
    this.wheel = this._pendingWheel = 0;
    this.lockLost = false;
    this.stick.moveX = this.stick.moveY = this.stick.lookX = this.stick.lookY = 0;
    this._virtualStick.moveX =
      this._virtualStick.moveY =
      this._virtualStick.lookX =
      this._virtualStick.lookY =
        0;
  }

  _queueTransition(code: string, held: boolean): void {
    this._pendingCodes.push(code);
    this._pendingStates.push(held);
  }

  _queueVirtualAction(action: ActionId, held: boolean): void {
    this._pendingVirtualActions.push(action);
    this._pendingVirtualStates.push(held);
  }

  /** Inject an action transition from non-DOM sources (touch controls, gamepad buttons, tests). */
  setVirtualAction(action: ActionId, held: boolean, device: InputDevice = 'touch'): void {
    if (!this.enabled || this.frozen) return;
    if (held) this.activeDevice = device;
    this._queueVirtualAction(action, held);
  }

  /** Set virtual movement/look stick axes in -1..1. Merged after gamepad polling in beginFrame(). */
  setVirtualStick(
    moveX: number,
    moveY: number,
    lookX = 0,
    lookY = 0,
    device: InputDevice = 'touch'
  ): void {
    if (!this.enabled || this.frozen) return;
    this._virtualStick.moveX = clampAxis(moveX);
    this._virtualStick.moveY = clampAxis(moveY);
    this._virtualStick.lookX = clampAxis(lookX);
    this._virtualStick.lookY = clampAxis(lookY);
    if (
      this._virtualStick.moveX ||
      this._virtualStick.moveY ||
      this._virtualStick.lookX ||
      this._virtualStick.lookY
    )
      this.activeDevice = device;
  }

  /** Accumulate relative look delta (same unscaled units as MouseEvent movementX/Y). */
  addLookDelta(dx: number, dy: number, device: InputDevice = 'touch'): void {
    if (!this.enabled || this.frozen) return;
    if (dx || dy) this.activeDevice = device;
    this._virtualLook.x += dx;
    this._virtualLook.y += dy;
  }

  beginFrame(): void {
    this._pressed.clear();
    this._released.clear();
    this._virtualPressed.clear();
    this._virtualReleased.clear();
    this._started.clear();

    for (let i = 0; i < this._pendingCodes.length; i++) {
      const code = this._pendingCodes[i];
      if (this._pendingStates[i]) {
        if (!this.down.has(code)) {
          const action = ACTION_BY_BINDING.get(code);
          if (action && !this.action(action)) this._started.add(action);
          this.down.add(code);
          this._pressed.add(code);
        }
      } else if (this.down.delete(code)) {
        this._released.add(code);
      }
    }
    this._pendingCodes.length = this._pendingStates.length = 0;

    for (let i = 0; i < this._pendingVirtualActions.length; i++) {
      const action = this._pendingVirtualActions[i];
      if (this._pendingVirtualStates[i]) {
        if (!this._virtualDown.has(action)) {
          if (!this.action(action)) this._started.add(action);
          this._virtualDown.add(action);
          this._virtualPressed.add(action);
        }
      } else if (this._virtualDown.delete(action)) {
        this._virtualReleased.add(action);
      }
    }
    this._pendingVirtualActions.length = this._pendingVirtualStates.length = 0;

    const s = this.config.sensitivity;
    const rawX = this._rawLook.x + this._virtualLook.x;
    const rawY = this._rawLook.y + this._virtualLook.y;
    this.look.x = this.frozen ? 0 : rawX * s;
    this.look.y = this.frozen ? 0 : rawY * s * (this.config.invertY ? -1 : 1);
    this._rawLook.x = 0;
    this._rawLook.y = 0;
    this._virtualLook.x = 0;
    this._virtualLook.y = 0;

    this.wheel = this._pendingWheel;
    this._pendingWheel = 0;

    this._pollGamepad();
    if (!this.enabled) {
      this._virtualStick.moveX =
        this._virtualStick.moveY =
        this._virtualStick.lookX =
        this._virtualStick.lookY =
          0;
    } else if (
      this._virtualStick.moveX ||
      this._virtualStick.moveY ||
      this._virtualStick.lookX ||
      this._virtualStick.lookY
    ) {
      this.stick.moveX = clampAxis(this.stick.moveX + this._virtualStick.moveX);
      this.stick.moveY = clampAxis(this.stick.moveY + this._virtualStick.moveY);
      this.stick.lookX = clampAxis(this.stick.lookX + this._virtualStick.lookX);
      this.stick.lookY = clampAxis(this.stick.lookY + this._virtualStick.lookY);
    }
  }

  endFrame(): void {
    this.lockLost = false;
  }

  _pollGamepad(): void {
    if (!this.enabled) {
      this.stick.moveX = this.stick.moveY = this.stick.lookX = this.stick.lookY = 0;
      return;
    }
    // Node smoke tests (and some embedded browsers) lack the Gamepad API.
    const pads = (navigator as Partial<Navigator>).getGamepads?.() ?? [];
    const pad =
      pads[this.gamepadIndex ?? 0] ??
      pads.find((candidate): candidate is Gamepad => candidate !== null);
    if (!pad) {
      this.stick.moveX = this.stick.moveY = this.stick.lookX = this.stick.lookY = 0;
      return;
    }
    this.stick.moveX = stickDeadZone(pad.axes[0] ?? 0);
    this.stick.moveY = stickDeadZone(pad.axes[1] ?? 0);
    this.stick.lookX = lookCurve(stickDeadZone(pad.axes[2] ?? 0));
    this.stick.lookY = lookCurve(stickDeadZone(pad.axes[3] ?? 0));
    if (this.stick.moveX || this.stick.moveY || this.stick.lookX || this.stick.lookY)
      this.activeDevice = 'gamepad';
  }

  _actionIn(name: ActionId, snapshot: ReadonlySet<string>): boolean {
    for (const code of DEFAULT_BINDINGS[name]) if (snapshot.has(code)) return true;
    return false;
  }

  /** True while any key/button bound to the action is held. Wheel remains Input.wheel. */
  action(name: ActionId): boolean {
    return this._actionIn(name, this.down) || this._virtualDown.has(name);
  }

  /** Per-physical-binding edges, preserving alias behavior; movement owns union-held stance edges. */
  actionPressed(name: ActionId): boolean {
    return this._actionIn(name, this._pressed) || this._virtualPressed.has(name);
  }

  /** Union-held rising edge: alias presses while the action is held do not restart it. */
  actionStarted(name: ActionId): boolean {
    return this._started.has(name);
  }

  /** Any bound key/button released this frame. */
  actionReleased(name: ActionId): boolean {
    return this._actionIn(name, this._released) || this._virtualReleased.has(name);
  }

  get fire(): boolean {
    return this.action('fire');
  }

  get firePressed(): boolean {
    return this.actionPressed('fire');
  }

  get ads(): boolean {
    return this.action('ads');
  }

  /** Normalised WASD + left-stick movement, clamped to the unit disc so
   *  diagonals aren't faster than cardinals. */
  moveVector(out: Point2 = { x: 0, y: 0 }): Point2 {
    let x = (this.action('right') ? 1 : 0) - (this.action('left') ? 1 : 0);
    let y = (this.action('forward') ? 1 : 0) - (this.action('back') ? 1 : 0);
    x += this.stick.moveX;
    y -= this.stick.moveY;
    const len = Math.hypot(x, y);
    if (len > 1) {
      x /= len;
      y /= len;
    }
    out.x = x;
    out.y = y;
    return out;
  }
}
