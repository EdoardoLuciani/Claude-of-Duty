import { test } from 'bun:test';
import assert from 'node:assert/strict';

import { prewarm } from '../../src/core/prewarm.ts';
import { RenderSystem } from '../../src/render/index.ts';
import { WorldSystem } from '../../src/world/index.ts';
import { createTestContext } from '../lib/context.ts';
import { addLifecycle, createCoreFixture } from '../lib/core-fixture.ts';

test('a failed warmup reports its status and cleans up', async (): Promise<void> => {
  for (const failure of [null, 'thrown', 'prepare']) {
    const log: string[] = [];
    let release: (() => void) | undefined;
    const { engine, registry } = createCoreFixture();
    const render = new RenderSystem();
    render.prepare = (): void => {
      log.push('prepare');
      if (failure === 'prepare') throw Error('prepare failure');
    };
    engine.ctx = createTestContext({ providers: { render } });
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
        await new Promise<void>((resolve): void => {
          release = resolve;
        });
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
    assert(release, 'the async staging hook started');
    assert(!log.includes('prepare'), 'the upload waits for every staging hook');
    release();
    const result = await pending;
    const staged = failure === null || failure === 'prepare';
    assert.deepEqual(
      log,
      staged
        ? ['stage early', 'stage fixture', 'prepare', 'cleanup fixture', 'cleanup early']
        : ['stage early', 'cleanup early'],
      `one shared upload, cleanups in reverse even after failure: ${failure}`
    );
    assert.equal(result.ok, failure === null, `aggregate warmup status: ${failure}`);
    if (!result.ok) assert.match(result.reason, /failure/);
  }
});
