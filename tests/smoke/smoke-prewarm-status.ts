import assert from 'node:assert/strict';

import { InstancedMesh, Mesh, PerspectiveCamera, RenderTarget, Scene } from 'three/webgpu';
import type { Renderer } from 'three/webgpu';

import { prewarm } from '../../src/core/prewarm.ts';
import { isMesh } from '../../src/core/three-guards.ts';
import { FxSystem } from '../../src/fx/index.ts';
import { RadioSystem } from '../../src/radio/index.ts';
import { RenderSystem } from '../../src/render/index-webgpu.ts';
import { WorldSystem } from '../../src/world/index.ts';
import { createTestContext } from '../lib/context.ts';
import { addLifecycle, createCoreFixture } from '../lib/core-fixture.ts';
import { fixture } from '../lib/fixture.ts';

for (const failure of [null, 'compile', 'thrown', 'graph']) {
  const camera = new PerspectiveCamera();
  camera.position.set(1, 2, 3);
  const saved = camera.position.clone(),
    originalTarget = new RenderTarget();
  const quaternion = camera.quaternion.clone(),
    fov = camera.fov;
  let target: RenderTarget | null = originalTarget;
  const log: string[] = [];
  let release: (() => void) | undefined;
  const renderer = fixture<Renderer>({
    get info(): never {
      throw Error('native warmup must not read a WebGL program counter');
    },
    getRenderTarget: (): RenderTarget | null => target,
    setRenderTarget: (value): void => {
      target = value;
    },
    async compileAsync(): Promise<void> {
      log.push('compile');
      if (failure === 'compile') throw Error('compile failure');
    },
  });
  const { engine, registry } = createCoreFixture();
  engine.camera = camera;
  engine.viewCamera = camera;
  const render = new RenderSystem();
  render.renderer = renderer;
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
  registry.add('world', new WorldSystem());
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
      // FX retains an explicit compile; its rejection must still fail boot.
      await renderer.compileAsync(engine.scene, camera);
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
      ? ['stage early', 'compile', 'stage fixture', 'graph', 'cleanup fixture', 'cleanup early']
      : ['stage early', 'compile', 'cleanup early'],
    `one shared graph warm, cleanups in reverse even after failure: ${failure}`
  );
  assert.equal(result.ok, failure === null, `aggregate warmup status: ${failure}`);
  assert(camera.position.equals(saved), 'restore camera even after failure');
  assert(camera.quaternion.equals(quaternion));
  assert.equal(camera.fov, fov);
  assert.equal(target, originalTarget, 'restore render target');
  originalTarget.dispose();
}

// Stage only borrowed visual assets in the real scene until cleanup. The graph
// owns target/range restoration; radio owns scene cleanup.
{
  let patches = 0,
    disposed = 0;
  const scene = new Scene(),
    sentinel = new Scene();
  scene.add(sentinel);
  const render = new RenderSystem();
  render.renderer = fixture<Renderer>({});
  render.patchMaterials = (stage): void => {
    assert(stage);
    assert.equal(stage.parent, scene);
    patches++;
    stage.traverse((mesh): void => {
      if (!isMesh(mesh)) return;
      mesh.geometry.addEventListener('dispose', (): void => {
        disposed++;
      });
      for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        material.addEventListener('dispose', (): void => {
          disposed++;
        });
      }
    });
  };
  const radio = new RadioSystem();
  radio.active = [];
  const ctx = createTestContext({ scene, providers: { render } });
  ctx.rng.float = (): never => {
    assert.fail('warmup consumed gameplay RNG');
  };
  radio.ctx = ctx;
  const cleanup = radio.prewarmMaterials();
  assert.equal(scene.children.length, 2);
  assert.equal(patches, 1);
  cleanup();
  assert.deepEqual(scene.children, [sentinel]);
  assert.deepEqual(radio.active, []);
  assert.equal(disposed, 0, 'shared geometry/materials remain borrowed');
}
await assert.rejects(new FxSystem().prewarmMaterials(), /needs a renderer/);
for (const renderer of [
  fixture<Renderer>({}),
  fixture<Renderer>({
    async compileAsync(): Promise<void> {
      throw Error('native compile rejection');
    },
  }),
]) {
  const fx = new FxSystem();
  const render = new RenderSystem();
  render.renderer = renderer;
  fx.render = render;
  fx.ctx = createTestContext();
  fx._viewAttached = true;
  for (const key of ['lit', 'add', 'motes'] satisfies (keyof FxSystem)[]) {
    fx[key] = fixture<FxSystem['lit']>({ mesh: new Mesh() });
  }
  fx.decals = fixture<FxSystem['decals']>({ mesh: new Mesh() });
  fx.shells = fixture<FxSystem['shells']>({
    mesh: new InstancedMesh(undefined, undefined, 1),
    hullMesh: new InstancedMesh(undefined, undefined, 1),
  });
  await assert.rejects(
    (): ReturnType<FxSystem['prewarmMaterials']> => fx.prewarmMaterials(),
    /compileAsync|native compile rejection/
  );
  assert.equal(fx._warmScene?.children.length, 0, 'failed FX compile detaches borrowed meshes');
}
console.log('one shared warmup: failure status, staging cleanup and restoration preserved');
