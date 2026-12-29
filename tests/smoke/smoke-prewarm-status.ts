import assert from 'node:assert/strict';

import { PerspectiveCamera } from 'three/webgpu';

import { prewarm } from '../../src/core/prewarm.ts';
import { RenderSystem } from '../../src/render/index-webgpu.ts';
import { WorldSystem } from '../../src/world/index.ts';
import { createTestContext } from '../lib/context.ts';
import { addLifecycle, createCoreFixture } from '../lib/core-fixture.ts';

for (const failure of [null, 'thrown', 'graph']) {
  const camera = new PerspectiveCamera();
  camera.position.set(1, 2, 3);
  const saved = camera.position.clone();
  const quaternion = camera.quaternion.clone(),
    fov = camera.fov;
  const log: string[] = [];
  let release: (() => void) | undefined;
  const { engine, registry } = createCoreFixture();
  engine.camera = camera;
  engine.viewCamera = camera;
  const render = new RenderSystem();
  render.patchMaterials = (): void => {};
  render.warmGraph = async (): ReturnType<RenderSystem['warmGraph']> => {
    log.push('graph');
    if (failure === 'graph') throw Error('graph failure');
    return { ms: 0, geometries: 0, frameUnchanged: true };
  };
  engine.ctx = createTestContext({
    engine,
    camera,
    viewCamera: camera,
    scene: engine.scene,
    viewScene: engine.viewScene,
    providers: { render },
  });
  registry.addConstructor(WorldSystem);
  for (const dep of WorldSystem.deps) addLifecycle(registry, dep, {});
  addLifecycle(registry, 'early', {
    prewarmMaterials(): () => void {
      log.push('stage early');
      return (): void => {
        log.push('cleanup early');
      };
    },
  });
  addLifecycle(registry, 'fixture', {
    async prewarmMaterials(): Promise<() => void> {
      assert(camera.position.equals(saved), 'hooks start at the untouched spawn camera');
      await new Promise<void>((resolve): void => {
        release = resolve;
      });
      camera.position.set(9, 8, 7);
      camera.rotation.set(0.1, 0.2, 0.3);
      camera.fov = 40;
      if (failure === 'thrown') throw Error('hook failure');
      log.push('stage fixture');
      return (): void => {
        log.push('cleanup fixture');
      };
    },
  });
  const pending = prewarm(engine);
  await new Promise((resolve): void => {
    setTimeout(resolve, 0);
  });
  assert.equal(typeof release, 'function', 'no pose/world compiles before the owning hooks');
  assert(!log.includes('graph'), 'the graph warm waits for every staging hook');
  assert(release);
  release();
  const result = await pending;
  const staged = failure === null || failure === 'graph';
  assert.deepEqual(
    log,
    staged
      ? ['stage early', 'stage fixture', 'graph', 'cleanup fixture', 'cleanup early']
      : ['stage early', 'cleanup early'],
    `one shared graph warm, cleanups in reverse even after failure: ${failure}`
  );
  assert.equal(result.ok, failure === null, `aggregate warmup status: ${failure}`);
  assert(camera.position.equals(saved), 'restore camera even after failure');
  assert(camera.quaternion.equals(quaternion));
  assert.equal(camera.fov, fov);
}

console.log('one shared warmup: failure status, staging cleanup and restoration preserved');
