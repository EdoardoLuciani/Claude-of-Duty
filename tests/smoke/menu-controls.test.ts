import { test, vi } from 'bun:test';
import assert from 'node:assert/strict';

import { AudioSystem } from '../../src/audio/index.ts';
import { bindingLabel, bindingLabels, DEFAULT_BINDINGS } from '../../src/core/bindings.ts';
import { createConfig } from '../../src/core/config.ts';
import {
  forgetPreferences,
  loadPreferences,
  rememberSuggestedQuality,
  savePreference,
} from '../../src/core/preferences.ts';
import { CONTROL_SECTIONS } from '../../src/ui/controls.ts';
import { PauseMenu } from '../../src/ui/menu.ts';
import { Prompt } from '../../src/ui/prompts.ts';
import { fixtureKeys } from '../lib/audio-fixture.ts';
import { createTestContext, createTestInput } from '../lib/context.ts';
import type { TestProviders } from '../lib/context.ts';
import { initializePlayer } from '../lib/player-fixture.ts';
import { installUiDocument, memoryStorage } from '../lib/ui-fixture.ts';

test('menus show canonical labels and contextual prompts', async (): Promise<void> => {
  installUiDocument();
  const makeEl = (): HTMLDivElement => document.createElement('div');
  const controls = CONTROL_SECTIONS.flatMap(
    (section): (typeof CONTROL_SECTIONS)[number]['controls'] => section.controls
  );
  const labels = new Set(controls.flatMap((control): readonly string[] => control.keys));
  for (const action of fixtureKeys(DEFAULT_BINDINGS)) {
    for (const label of bindingLabels(action))
      assert.ok(labels.has(label), `${action}: missing ${label}`);
  }
  assert.ok(labels.has('Mouse') && labels.has('Mouse wheel'), 'mouse reference retained');
  // Gameplay eligibility belongs to intel.test.ts; this suite
  // owns canonical labels, DOM accessibility, pause/focus and contextual prompts.
  const pauses: boolean[] = [];
  const controlChanges: boolean[] = [];
  const lockRequests: string[] = [];
  const providers: TestProviders = { audio: new AudioSystem() };
  const input = createTestInput();
  input.requestPointerLock = (): void => {
    lockRequests.push('pointer');
  };
  input.requestFullscreen = (): void => {
    lockRequests.push('fullscreen');
  };
  const ctx = createTestContext({ input, providers });
  ctx.time.scale = 0.5;
  const player = initializePlayer(ctx);
  player.setControlEnabled = (value: boolean): void => {
    controlChanges.push(value);
  };
  providers.player = player;
  ctx.events.on('ui:pause', ({ paused }): number => pauses.push(paused));
  const menu = new PauseMenu(makeEl(), ctx);
  menu.worldScale.set(75);
  assert.equal(ctx.config.worldScale, 0.75, 'world resolution applies without a preset reload');

  // Menu settings persist across reloads; corrupt or blocked storage falls back to defaults.
  const PREFS_KEY = 'ow:preferences:v1';
  const storage = memoryStorage();
  const stored = storage.items;
  let reloads = 0;
  vi.stubGlobal('window', {
    location: {
      reload: (): number => (reloads += 1),
    },
  });
  stored.set(PREFS_KEY, 'not json');
  assert.deepEqual(loadPreferences(), {}, 'corrupt storage');
  stored.set(PREFS_KEY, JSON.stringify({ quality: 'cinematic', fov: 95 }));
  assert.deepEqual(loadPreferences(), { fov: 95 }, 'a retired preset is dropped');
  // Only what the player changes is saved: not defaults, nor the unsaved world scale above.
  stored.clear();
  ctx.config.fov = 101;
  menu.save('fov');
  assert.deepEqual(loadPreferences(), { fov: 101 });
  savePreference('invertY', true);
  assert.deepEqual(loadPreferences(), { fov: 101, invertY: true }, 'saves merge');
  menu.resetToDefaults(['fov', 'invertY']);
  assert.deepEqual(loadPreferences(), {}, 'a reset forgets saved values');
  assert.equal(ctx.config.fov, createConfig().fov, 'and applies the defaults');

  // A GPU suggestion fills only an unset preset, and never one chosen while it was pending.
  stored.clear();
  await rememberSuggestedQuality(async (): Promise<'low'> => 'low');
  assert.deepEqual(loadPreferences(), { quality: 'low' }, 'no other defaults are frozen');
  await rememberSuggestedQuality(async (): Promise<'medium'> => 'medium');
  assert.equal(loadPreferences().quality, 'low');
  stored.clear();
  await rememberSuggestedQuality(async (): Promise<'low'> => {
    savePreference('quality', 'ultra');
    return 'low';
  });
  assert.equal(loadPreferences().quality, 'ultra');
  stored.clear();
  await rememberSuggestedQuality(async (): Promise<null> => null);
  assert.deepEqual(loadPreferences(), {}, 'no adapter, nothing saved');

  menu.setQuality(ctx.config.quality === 'ultra' ? 'low' : 'ultra');
  assert.equal(loadPreferences().quality, ctx.config.quality === 'ultra' ? 'low' : 'ultra');
  assert.equal(reloads, 1, 'a preset change reloads with the saved choice');
  storage.blocked = true;
  assert.deepEqual(loadPreferences(), {});
  savePreference('fov', 80);
  assert.deepEqual(loadPreferences(), { fov: 80 }, 'a refused write lasts for this page');
  savePreference('invertY', true);
  forgetPreferences(['invertY']);
  assert.deepEqual(loadPreferences(), { fov: 80 }, 'and so does a refused reset');
  storage.blocked = false;
  savePreference('fov', 90);
  const recovered = { quality: ctx.config.quality === 'ultra' ? 'low' : 'ultra', fov: 90 };
  assert.deepEqual(loadPreferences(), recovered, 'an accepted write keeps earlier settings');
  stored.clear();
  assert.deepEqual(loadPreferences(), {}, 'storage takes over once it accepts a write');
  const flatten = (node: Element): Element[] => [
    node,
    ...Array.from(node.children).flatMap(flatten),
  ];
  const nodes = flatten(menu.root);
  assert.equal(menu.pages[3].tabIndex, 0, 'reference is keyboard scrollable');
  assert.equal(nodes.filter((node): boolean => node.tagName === 'DD').length, controls.length);
  for (const control of controls) {
    assert.ok(control.description.length < 80, 'descriptions stay concise');
    assert.ok(
      nodes.some((node): boolean => node.textContent === control.description),
      'description rendered'
    );
    assert.ok(
      nodes.some((node): boolean => node.textContent === control.keys.join(' / ')),
      'canonical keys rendered'
    );
  }
  for (const label of ['Mouse Sensitivity', 'Field Of View', 'Firing Camera Shake']) {
    assert.ok(
      nodes.some(
        (node): boolean => node.tagName === 'INPUT' && node.getAttribute('aria-label') === label
      )
    );
  }
  const visiblePages = (): boolean[] => menu.pages.map((page): boolean => !page.hidden);
  assert.deepEqual(visiblePages(), [true, false, false, false], 'opens on Gameplay');
  menu.selectTab('Controls');
  assert.deepEqual(visiblePages(), [false, false, false, true], 'one page at a time');
  assert.equal(menu.tabs[3].getAttribute('aria-selected'), 'true');
  menu.show();
  assert.equal(ctx.time.scale, 0);
  assert.equal(menu.root.open, true, 'pause menu is a native modal');
  assert.equal(menu.resumeBtn.autofocus, true, 'modal opens on Resume');
  menu.show(); // idempotent: do not overwrite the pre-pause scale
  menu.close();
  assert.equal(menu.root.open, false);
  assert.equal(ctx.time.scale, 0.5);
  assert.deepEqual(lockRequests, ['pointer', 'fullscreen'], 'resume requests mouse capture first');
  assert.deepEqual(controlChanges, [false, true]);
  assert.deepEqual(pauses, [true, false]);
  const prompt = new Prompt();
  assert.equal(prompt.key, bindingLabel('use'), 'initial prompt key derives from interact');
  prompt.set({ text: 'ammo', progress: 0.4 });
  assert.equal(prompt.key, bindingLabel('use'), 'fallback prompt key derives from interact');
  assert.equal(prompt.progress, 0.4);
  assert(prompt.hasProgress);
  prompt.set({ key: bindingLabel('heal'), text: 'bandaging' });
  assert.equal(prompt.key, bindingLabel('heal'), 'contextual prompt override preserved');
  assert.equal(prompt.hasProgress, false);
});
