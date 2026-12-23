import assert from 'node:assert/strict';

import { DEFAULT_BINDINGS } from '../../src/core/bindings.ts';
import { Input } from '../../src/core/input.ts';
import { fixture } from '../lib/fixture.ts';

function keyEvent(code: string, repeat = false): KeyboardEvent {
  return fixture<KeyboardEvent>({
    code,
    repeat,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    preventDefault(): void {},
  });
}

// Keep canonical coverage/conflict checks without a second literal binding table.
const owners = new Map<string, string>();
for (const [action, codes] of Object.entries(DEFAULT_BINDINGS)) {
  assert(codes.length > 0);
  for (const code of codes) {
    assert(!owners.has(code), `${code}: ${owners.get(code)} conflicts with ${action}`);
    owners.set(code, action);
  }
}

const input = new Input(fixture<HTMLCanvasElement>({}), { sensitivity: 0.001, invertY: false });
input.pointerLocked = true;
input._gameplayFocus = true;
input.gamepadIndex = 2;
for (const codes of [input.down, input._pressed, input._released]) {
  codes.add('Mouse0');
  codes.add('Space');
  codes.add('KeyW');
  codes.add('Escape');
}
input._onKeyDown(keyEvent('KeyC'));
input._onMouseDown(fixture<MouseEvent>({ target: input.canvas, button: 0 }));
input.look.x = input.look.y = input._rawLook.x = input._rawLook.y = 20;
input.wheel = input._pendingWheel = 3;
input.stick = { moveX: 1, moveY: -1, lookX: 0.5, lookY: -0.5 };
input.clear();
for (const codes of [input.down, input._pressed, input._released]) assert.equal(codes.size, 0);
assert.deepEqual(input.look, { x: 0, y: 0 });
assert.deepEqual(input._rawLook, { x: 0, y: 0 });
assert.deepEqual(input.stick, { moveX: 0, moveY: 0, lookX: 0, lookY: 0 });
assert.equal(input.wheel, 0);
assert.equal(input._pendingWheel, 0);
assert.equal(input.pointerLocked, true);
assert.equal(input._gameplayFocus, true);
assert.equal(input.gamepadIndex, 2);
assert.equal(input.enabled, true);
assert.equal(input.frozen, false);

// Holding the keyboard activation key through the handoff must not replay it
// via repeat. Its release must not generate a gameplay release edge either.
input._onKeyDown(keyEvent('Space', true));
input._onKeyUp(keyEvent('Space'));
input._onMouseUp(fixture<MouseEvent>({ button: 0 }));
input.beginFrame();
assert.equal(input.actionPressed('jump'), false);
assert.equal(input.actionReleased('jump'), false);
assert.equal(input.action('forward'), false);
assert.equal(input.fire, false);
assert.equal(input.firePressed, false);
assert.equal(input.actionReleased('fire'), false);
assert.equal(input.actionPressed('pause'), false);
assert.equal(input.action('crouch'), false);
assert.equal(input.actionStarted('crouch'), false);
assert.deepEqual(input.moveVector(), { x: 0, y: 0 });
assert.deepEqual(input.look, { x: 0, y: 0 });
assert.equal(input.wheel, 0);

// New physical actions work normally; clearing is a one-time handoff, not a
// new input mode or pointer-lock policy.
input._onKeyDown(keyEvent('Space'));
input._onMouseDown(fixture<MouseEvent>({ target: input.canvas, button: 0 }));
input._onMouseMove(fixture<MouseEvent>({ movementX: 5, movementY: -2 }));
input._onWheel(fixture<WheelEvent>({ target: input.canvas, deltaY: -1 }));
input.beginFrame();
assert.equal(input.actionPressed('jump'), true);
assert.equal(input.firePressed, true);
assert.deepEqual(input.look, { x: 0.005, y: -0.002 });
assert.equal(input.wheel, -1);

// Ordered transitions preserve both edges and the final held state for keys and buttons.
for (const [code, action] of [
  ['KeyW', 'forward'],
  ['Mouse0', 'fire'],
] as const) {
  const press = (): void => {
    if (code === 'Mouse0')
      input._onMouseDown(fixture<MouseEvent>({ target: input.canvas, button: 0 }));
    else input._onKeyDown(keyEvent(code));
  };
  const release = (): void => {
    if (code === 'Mouse0') input._onMouseUp(fixture<MouseEvent>({ button: 0 }));
    else input._onKeyUp(keyEvent(code));
  };
  input.clear();
  press();
  input.beginFrame();
  release();
  press();
  input.beginFrame();
  assert(
    input.action(action) && input.actionPressed(action) && input.actionReleased(action),
    `${code}: repress`
  );
  input.beginFrame();
  assert(input.action(action) && !input.actionPressed(action) && !input.actionReleased(action));
  input.clear();
  press();
  release();
  input.beginFrame();
  assert(
    !input.action(action) && input.actionPressed(action) && input.actionReleased(action),
    `${code}: tap`
  );
  press();
  input._onBlur();
  input.beginFrame();
  assert(
    !input.action(action) && !input.actionPressed(action),
    `${code}: blur discards pending press`
  );
  input._gameplayFocus = true;
  press();
  input.beginFrame();
  release();
  press();
  input._onBlur();
  input.beginFrame();
  assert(
    !input.action(action) && input.actionReleased(action),
    `${code}: blur releases held input`
  );
}

input.clear();
input._onKeyUp(keyEvent('Escape'));
input._onBlur();
input.beginFrame();
assert(!input.actionPressed('pause'), 'blur must not turn a lone Escape release into a press');
input._onKeyDown(keyEvent('Escape'));
input._onKeyUp(keyEvent('Escape'));
input._onBlur();
input.beginFrame();
assert(input.actionPressed('pause'), 'blur preserves the pending Escape intent');

// Alias edges retain physical-key semantics; a same-frame tap retains both edges.
input.clear();
input._onKeyDown(keyEvent('ControlLeft'));
input.beginFrame();
assert(input.action('crouch') && input.actionPressed('crouch'));
assert(input.actionStarted('crouch'));
input._onKeyDown(keyEvent('KeyC'));
input.beginFrame();
assert(input.action('crouch') && input.actionPressed('crouch'));
assert(!input.actionStarted('crouch'), 'alias does not restart the held union');
input._onKeyUp(keyEvent('ControlLeft'));
input.beginFrame();
assert(input.action('crouch') && input.actionReleased('crouch'));
input._onKeyUp(keyEvent('KeyC'));
input._onKeyDown(keyEvent('KeyZ'));
input._onKeyUp(keyEvent('KeyZ'));
input.beginFrame();
assert(!input.action('crouch') && !input.action('prone'));
assert(input.actionPressed('prone') && input.actionReleased('prone'));
input._onKeyDown(keyEvent('KeyF'));
assert(!input.action('flashlight'), 'DOM events wait for the next snapshot');
input.beginFrame();
for (let fixedRead = 0; fixedRead < 4; fixedRead++) assert(input.actionPressed('flashlight'));
input._onKeyDown(keyEvent('KeyF', true));
input._onWheel(fixture<WheelEvent>({ target: input.canvas, deltaY: -1 }));
input.beginFrame();
assert(
  input.action('flashlight') && !input.actionPressed('flashlight'),
  'repeat is not a new edge'
);
assert.equal(input.wheel, -1);
// Lock loss is a one-frame edge on a held lock; a denied recapture never reports it.
let lockElement: Element | null = input.canvas;
globalThis.document = fixture<Document>({
  get pointerLockElement(): Element | null {
    return lockElement;
  },
});
input._onLockChange();
lockElement = null;
input._onLockChange();
input.beginFrame();
assert(input.lockLost, 'losing a held lock is visible to the next frame');
input.endFrame();
input._onLockChange();
assert(!input.lockLost, 'lock loss lasts one frame; a denied recapture is not a loss');
input.enabled = false;
input.frozen = true;
input.clear();
assert.equal(input.enabled, false);
assert.equal(input.frozen, true);
assert.equal(input.fire, false);

// Virtual action/stick/look layer merges cleanly with snapshots, activeDevice, blur and clear.
input.enabled = true;
input.frozen = false;
input.clear();
input.activeDevice = 'kbm';
input.setVirtualAction('jump', true, 'gamepad');
assert(!input.action('jump'), 'virtual actions wait for the next snapshot');
input.beginFrame();
assert(input.action('jump') && input.actionPressed('jump') && input.actionStarted('jump'));
assert.equal(input.activeDevice, 'gamepad');
// Physical alias press while virtual action is held must not fire actionStarted again.
input._gameplayFocus = true;
input._onKeyDown(keyEvent('Space'));
input.beginFrame();
assert(input.action('jump') && input.actionPressed('jump'));
assert(!input.actionStarted('jump'), 'physical alias does not restart held virtual action');
assert.equal(input.activeDevice, 'kbm');
input.setVirtualAction('jump', false, 'gamepad');
input.beginFrame();
assert(
  input.action('jump') && input.actionReleased('jump'),
  'virtual release leaves physical held'
);
input._onKeyUp(keyEvent('Space'));
input.beginFrame();
assert(!input.action('jump'));

// Virtual stick and look delta feed moveVector/stick/look without spoofing pointer lock.
input.pointerLocked = false;
input.pointerLockFallback = false;
input.setVirtualStick(0.5, -0.5, 0.25, -0.25, 'gamepad');
input.addLookDelta(10, -4, 'gamepad');
input.beginFrame();
assert.equal(input.activeDevice, 'gamepad');
assert.deepEqual(input.stick, { moveX: 0.5, moveY: -0.5, lookX: 0.25, lookY: -0.25 });
assert.deepEqual(input.moveVector(), { x: 0.5, y: 0.5 });
assert.deepEqual(input.look, { x: 0.01, y: -0.004 });
input.setVirtualAction('fire', true, 'gamepad');
input.beginFrame();
assert(input.fire && input.activeDevice === 'gamepad');
input._onBlur();
input.beginFrame();
assert(!input.fire && input.actionReleased('fire'), 'blur releases held virtual action');
assert.deepEqual(input.stick, { moveX: 0, moveY: 0, lookX: 0, lookY: 0 });
assert.deepEqual(input.look, { x: 0, y: 0 });

// Unlocked fallback accepts relative mouse deltas only with gameplay focus on the canvas.
input.pointerLocked = false;
input.pointerLockFallback = true;
input._gameplayFocus = true;
input._onMouseMove(fixture<MouseEvent>({ target: input.canvas, movementX: 6, movementY: -3 }));
input.beginFrame();
assert.deepEqual(input.look, { x: 0.006, y: -0.003 });
assert.equal(input.activeDevice, 'kbm');
input._onBlur();
input._onMouseMove(fixture<MouseEvent>({ target: input.canvas, movementX: 6, movementY: -3 }));
input.beginFrame();
assert.deepEqual(input.look, { x: 0, y: 0 }, 'fallback ignores mouse moves without focus');

// Acquiring real pointer lock clears pointerLockFallback.
input.pointerLockFallback = true;
lockElement = input.canvas;
input._onLockChange();
assert.equal(input.pointerLockFallback, false);
assert.equal(input.pointerLocked, true);

console.log(
  'ok  input clear discards held, edge, pending, look, wheel and stick state; virtual input and fallback behave'
);
