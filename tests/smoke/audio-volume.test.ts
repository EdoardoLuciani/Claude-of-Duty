import { test } from 'bun:test';
import assert from 'node:assert/strict';

import { AudioSystem } from '../../src/audio/index.ts';
import { defaultVolumes, loadVolumes, volumeGain } from '../../src/audio/settings.ts';
import { loadSavedVolumes } from '../../src/core/preferences.ts';
import { createAudioContext, FixtureGainNode, fixtureMixer } from '../lib/audio-fixture.ts';
import { memoryStorage } from '../lib/ui-fixture.ts';

function events(node: AudioNode): Array<Array<string | number>> {
  assert(node instanceof FixtureGainNode);
  return node.gain.events;
}
function lastTarget(node: AudioNode): number | string | undefined {
  return events(node).findLast((event): boolean => event[0] === 'target')?.[1];
}

test('volumes are saved, follow the loudness curve and apply live', (): void => {
  const KEY = 'ow:preferences:v1';
  const storage = memoryStorage();
  // Saved volumes overlay the defaults; corrupt or blocked storage restores them, never throws.
  storage.items.set(KEY, 'not json');
  assert.deepEqual(loadVolumes(), defaultVolumes());
  storage.items.set(KEY, JSON.stringify({ fov: 90, volumes: { foley: 34 } }));
  assert.deepEqual(loadVolumes(), { ...defaultVolumes(), foley: 34 });
  storage.blocked = true;
  assert.deepEqual(loadVolumes(), defaultVolumes());

  assert(Math.abs(20 * Math.log10(volumeGain(50)) + 10) < 1e-9, 'half is -10 dB');

  // Settings apply immediately, save on request and are restored by the next boot's graph.
  storage.blocked = false;
  storage.items.clear();
  const actx = createAudioContext(5);
  const audio = new AudioSystem();
  audio.mixer = fixtureMixer(actx);
  audio.setVolume('foley', 40);
  audio.setVolume('master', 0);
  assert.equal(lastTarget(audio.mixer.buses.foley.level), 0.6 * volumeGain(40));
  assert.equal(lastTarget(audio.mixer.masterGain), 0);
  assert.deepEqual(loadVolumes(), defaultVolumes(), 'dragging does not write storage');
  audio.saveVolume('foley');
  audio.saveVolume('master');
  assert.deepEqual(loadVolumes(), { ...defaultVolumes(), foley: 40, master: 0 });
  assert.deepEqual(
    loadSavedVolumes(),
    { foley: 40, master: 0 },
    'unchanged volumes follow the defaults'
  );
  storage.blocked = true;
  audio.setVolume('music', 55);
  audio.saveVolume('music');
  storage.blocked = false;
  audio.setVolume('ui', 70);
  audio.saveVolume('ui');
  assert.deepEqual(
    loadSavedVolumes(),
    { foley: 40, master: 0, music: 55, ui: 70 },
    'a refused save keeps the other volumes'
  );
});

// Categories are independent: dry and wet follow the player, the shop dip and
// ducking compose with it, and a muted source neither leaks nor pumps others.
test('volume categories are independent', (): void => {
  const actx = createAudioContext(5);
  const mixer = fixtureMixer(actx, undefined, { busVolumes: { ambience: 0.5, explosions: 0 } });
  const ambience = mixer.buses.ambience;
  assert.equal(ambience.level.gain.value, ambience.baseTrim * 0.5, 'restored before play');
  assert.equal(mixer.buses.explosions.send.gain.value, 0, 'reverb send is muted too');
  assert.equal(mixer.buses.explosions.direct?.gain.value, 0, 'ear ringing follows Explosions');

  mixer.setShopMix(true);
  assert.equal(lastTarget(ambience.level), ambience.baseTrim * 0.5 * ambience.shop);
  mixer.setShopMix(false);
  assert.equal(lastTarget(ambience.send), ambience.baseTrim * 0.5, 'shop restores user volume');

  mixer.duck(0.85, 0.35, 'explosions');
  assert.equal(ambience.duckAmount, 0, 'a muted category does not duck others');
  mixer.duck(0.5, 0.1, 'weapons');
  assert.equal(ambience.duckAmount, 0.5);
  assert.equal(mixer.buses.weapons.duckAmount, 0, 'gunfire does not duck itself');
  mixer.duck(0.4, 0.1, 'ui', 1);
  assert.equal(mixer.buses.weapons.duckAmount, 0.4, 'a hit on the player dips gunfire');
});
