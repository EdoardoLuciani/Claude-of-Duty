import { spyOn, test } from 'bun:test';
import assert from 'node:assert/strict';

import * as THREE from 'three';

import { RenderSystem } from '../../src/render/index.ts';
import { MarketInspection } from '../../src/ui/market-inspection.ts';
import { BASE_ATTACHMENTS } from '../../src/weapons/attachment-rules.ts';
import { WeaponSystem } from '../../src/weapons/index.ts';
import { installUiDocument } from '../lib/ui-fixture.ts';

test('a failed model stays local and a new build keeps the angle', (): void => {
  installUiDocument();
  const warn = spyOn(console, 'warn').mockImplementation((): void => {});
  const missing = new Error('missing rifle');
  const weapons = new WeaponSystem();
  weapons.createInspectionModel = (id): THREE.Group => {
    if (id === 'rifle') throw missing;
    return new THREE.Group().add(new THREE.Mesh(new THREE.BoxGeometry()));
  };
  // A real controller; before the first frame there is no renderer to draw with.
  const preview = new MarketInspection(document.createElement('div'), weapons, new RenderSystem());

  preview.select('rifle', 'Rifle', BASE_ATTACHMENTS);
  assert.equal(preview.model, null);
  assert.equal(preview.controls.enabled, false);
  assert.equal(preview.threeControls.hidden, true);
  assert.match(preview.status.textContent ?? '', /Select another item/);
  assert.equal(warn.mock.calls.at(-1)?.[1], missing, 'preserve the original diagnostic');

  preview.select('pistol', 'Pistol', BASE_ATTACHMENTS);
  const base = preview.model;
  assert(base, 'another weapon still renders');
  assert.equal(preview.canvas.hidden, false);
  assert.equal(preview.controls.enabled, true);

  const { camera } = preview;
  preview.zoom(0.9);
  const orbit = camera.position.clone();
  preview.select('pistol', 'Pistol', { ...BASE_ATTACHMENTS, optic: 'railway' });
  assert.notEqual(preview.model, base, 'a new build replaces the model');
  assert(camera.position.distanceTo(orbit) < 1e-10, 'attachment changes preserve the angle');
  preview.reset();
  assert(camera.position.distanceTo(orbit) > 0.01);

  preview.hide();
  assert.equal(preview.model, null);
});
