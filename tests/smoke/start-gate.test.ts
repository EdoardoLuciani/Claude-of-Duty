import { test, vi } from 'bun:test';
import assert from 'node:assert/strict';

import { DEFAULT_PLAYABLE_MAP, PLAYABLE_MAPS } from '../../src/core/playable-maps.ts';
import type { PlayableMap } from '../../src/core/playable-maps.ts';
import { PlayerSystem } from '../../src/player/index.ts';
import { failureReport, StartGate, StartMenu } from '../../src/ui/start.ts';
import { createTestContext } from '../lib/context.ts';
import { createCoreFixture } from '../lib/core-fixture.ts';
import { fixture } from '../lib/fixture.ts';
import { installUiDocument } from '../lib/ui-fixture.ts';

test('the start gate requires intent and a pointer lock, and tears down', async (): Promise<void> => {
  const listeners = new Map<string, EventListener>();
  const frames = new Map<number, FrameRequestCallback>();
  let nextFrame = 0;
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback): number => {
    frames.set(++nextFrame, fn);
    return nextFrame;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number): void => {
    frames.delete(id);
  });
  const flush = (): void => {
    const pending = [...frames.values()];
    frames.clear();
    for (const fn of pending) fn(0);
  };
  installUiDocument();
  const elements: HTMLElement[] = [];
  const { createElement } = document;
  let pointerLockElement: Element | null = null;
  Object.defineProperties(document, {
    createElement: {
      value: (tag: string): HTMLElement => {
        const node = createElement(tag);
        elements.push(node);
        return node;
      },
    },
    pointerLockElement: { get: (): Element | null => pointerLockElement },
    exitPointerLock: { value: (): null => (pointerLockElement = null) },
    addEventListener: {
      value: (type: string, fn: EventListener): unknown => listeners.set(type, fn),
    },
    removeEventListener: { value: (type: string): unknown => listeners.delete(type) },
  });
  function dispatch(type: string): void {
    const listener = listeners.get(type);
    assert(listener);
    listener(new Event(type));
  }
  function createStartFixture(): {
    engine: ReturnType<typeof createCoreFixture>['engine'];
    gate: StartGate;
    click: () => void;
    lock: () => void;
    fail: () => void;
    order: string[];
  } {
    const order: string[] = [];
    const { engine } = createCoreFixture();
    engine._running = true;
    engine.canvas.requestPointerLock = async (): Promise<void> => {};
    const player = new PlayerSystem();
    player.setControlEnabled = (value): void => {
      order.push(`control:${value}`);
    };
    engine.ctx = createTestContext({ providers: { player } });
    const suspend = engine.setGameplaySuspended.bind(engine);
    engine.setGameplaySuspended = (value): void => {
      suspend(value);
      order.push(`suspend:${value}`);
    };
    engine.events.on('game:restart', (): void => {
      assert.equal(engine.gameplaySuspended, true, 'suspend BEFORE reset listeners');
      assert.equal(engine.viewScene.visible, false);
      order.push('reset');
    });
    const gate = new StartGate(engine, DEFAULT_PLAYABLE_MAP);
    gate.ready();
    const button = [...elements]
      .reverse()
      .find((node): boolean => typeof node.onclick === 'function');
    assert(button);
    const click = (): void => {
      assert(button.onclick);
      button.onclick(fixture<PointerEvent>({}));
    };
    const lock = (): void => {
      pointerLockElement = engine.canvas;
      dispatch('pointerlockchange');
    };
    const fail = (): void => {
      engine.error = { system: 'fixture', method: 'test', message: 'terminal failure' };
      engine.events.emit('engine:error', engine.error);
    };
    return { engine, gate, click, lock, fail, order };
  }
  const events: string[] = [];
  navigator.sendBeacon = (url): boolean => {
    events.push(new URL(url, 'https://test').searchParams.get('event') ?? '');
    return true;
  };

  const selected: PlayableMap[] = [];
  const menu = new StartMenu((map): void => {
    selected.push(map);
  }, null);
  menu.show();
  for (const map of PLAYABLE_MAPS) {
    const button = elements.find((node): boolean => node.textContent === map.label);
    assert(button?.onclick);
    button.onclick(fixture<PointerEvent>({}));
  }
  assert.deepEqual(selected, PLAYABLE_MAPS);

  // Without WebGPU the landing page says why and offers no map, instead of failing at boot (#1117).
  elements.length = 0;
  new StartMenu((): never => {
    throw new Error('an unsupported browser cannot start a map');
  }, 'needs WebGPU').show();
  assert(elements.some((node): boolean => node.textContent === 'needs WebGPU'));
  for (const map of PLAYABLE_MAPS) {
    const button = elements.find((node): boolean => node.textContent === map.label);
    assert(button && 'disabled' in button && button.disabled);
  }

  // Firefox and Safari stacks hold only frames; Chrome's already starts with the message.
  const failure = new Error('no adapter');
  failure.stack = 'init@main.js:1:2';
  assert.equal(failureReport(failure), 'no adapter\ninit@main.js:1:2');
  failure.stack = 'Error: no adapter\n    at init (main.js:1:2)';
  assert.equal(failureReport(failure), failure.stack);

  let f = createStartFixture();
  assert.equal(f.engine.viewScene.visible, false);
  assert.equal(f.gate.afterPose(), false);
  f.lock();
  flush();
  assert.equal(f.engine.gameplaySuspended, true, 'actual lock without intent is insufficient');
  pointerLockElement = null;
  f.click();
  flush();
  assert.equal(f.engine.gameplaySuspended, true, 'request is not acquisition');
  assert.deepEqual(events, [], 'requesting control does not count as playing');
  f.click();
  f.lock();
  assert.equal(f.engine.gameplaySuspended, true, 'lock event must not resume mid-dispatch');
  flush();
  assert.equal(f.engine.gameplaySuspended, false);
  assert.deepEqual(events, ['game_started']);
  assert.equal(f.engine.viewScene.visible, false, 'keep hidden until normal pose hooks');
  assert.equal(f.gate.afterPose(), true);
  assert.equal(f.engine.viewScene.visible, true);
  f.order.length = 0;
  f.gate.restart(); // Even a retained lock cannot bypass the new run's Start dialog.
  assert.deepEqual(f.order.slice(0, 3), ['suspend:true', 'control:false', 'reset']);
  assert.equal(f.engine.gameplaySuspended, true);
  flush();
  assert.equal(f.engine.gameplaySuspended, true, 'New Game is not implicit Start intent');
  assert.equal(f.engine.input.enabled, false);
  assert.equal(f.gate.afterPose(), false);
  f.lock();
  flush();
  assert.equal(
    f.engine.gameplaySuspended,
    true,
    'lock changes alone still cannot start a reset run'
  );
  f.click(); // Already-held lock can activate after explicit intent, without another lock event.
  flush();
  assert.equal(f.engine.gameplaySuspended, false);
  assert.deepEqual(events, ['game_started', 'game_started'], 'each restart is a new run');
  f.gate.afterPose();
  // A lock granted and lost before the next frame means the player left: keep waiting.
  f.gate.restart();
  f.click();
  pointerLockElement = null;
  flush();
  assert.equal(f.engine.gameplaySuspended, true);
  // A denied lock never blocks play.
  f.click();
  f.engine.input._onBlur(); // A browser prompt can take window focus before the answer.
  dispatch('pointerlockerror');
  assert.equal(f.engine.gameplaySuspended, true, 'a denial also waits for the next frame');
  flush();
  assert.equal(f.engine.gameplaySuspended, false);
  assert.equal(f.engine.input.enabled, true);
  assert.equal(f.engine.input._gameplayFocus, true, 'an unlocked run takes game input');
  f.gate.restart();
  f.click();
  f.lock();
  f.fail();
  flush();
  assert.equal(f.engine.gameplaySuspended, true);
  assert.equal(f.engine.input.enabled, false);
  assert.equal(f.gate.afterPose(), false);
  f.gate.dispose();
  assert.equal(listeners.size, 0);

  f = createStartFixture();
  f.click();
  f.lock();
  flush();
  f.gate.afterPose();
  f.gate.restart();
  f.gate.dispose();
  flush();
  assert.equal(f.engine.gameplaySuspended, true, 'disposed queued callback cannot activate');
  f = createStartFixture();
  f.click();
  f.lock();
  f.engine._running = false;
  flush();
  assert.equal(f.engine.gameplaySuspended, true, 'stopped/disposal loop cannot activate');
  f.gate.dispose();
  f = createStartFixture();
  const lateRequest = Promise.withResolvers<void>();
  f.engine.canvas.requestPointerLock = (): Promise<void> => lateRequest.promise;
  f.click();
  f.gate.dispose();
  pointerLockElement = f.engine.canvas;
  lateRequest.resolve();
  await lateRequest.promise;
  assert.equal(pointerLockElement, null, 'release a lock acquired after Start was disposed');
  assert.equal(f.engine.gameplaySuspended, true);
});
