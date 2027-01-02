import { test, vi } from 'bun:test';
import assert from 'node:assert/strict';

import { ModelSystem } from '../../src/core/models.ts';
import type { RenderSystem } from '../../src/render/index-webgpu.ts';
import { SoldierSystem } from '../../src/soldiers/model.ts';
import { createTestContext } from '../lib/context.ts';
import { fixture } from '../lib/fixture.ts';

test('eager prefetch failures are not unhandled rejections', async (): Promise<void> => {
  const delay = (ms: number): Promise<void> =>
    new Promise((resolve): void => {
      setTimeout(resolve, ms);
    });

  vi.stubGlobal('fetch', async (url: Parameters<typeof fetch>[0]): Promise<Response> => {
    const href = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
    if (href.includes('soldiers/breacher.glb')) {
      await delay(20);
      return new Response(null, { status: 503 });
    }
    return new Response(null, { status: 404 });
  });

  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown): number => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);

  const models = new ModelSystem();
  await models.init();
  const soldiers = new SoldierSystem();
  const renderer = fixture<RenderSystem['renderer']>({ hasFeature: (): boolean => false });
  soldiers.init(createTestContext({ providers: { render: fixture<RenderSystem>({ renderer }) } }));
  await delay(60);
  process.off('unhandledRejection', onUnhandled);

  assert.equal(
    unhandled.length,
    0,
    `unhandled rejection before consumer await: ${String(unhandled[0])}`
  );
  await assert.rejects(async (): Promise<unknown> => soldiers.models.get('breacher'), /HTTP 503/);
});
