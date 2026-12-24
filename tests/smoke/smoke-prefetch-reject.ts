/**
 * Eager model prefetches must not become unhandled rejections before boot awaits them.
 *
 *   bun test ./tests/smoke/smoke-prefetch-reject.ts
 */
import assert from 'node:assert/strict';

import { SoldierSystem } from '../../src/ai/soldier.ts';
import { ModelSystem } from '../../src/core/models.ts';
import type { RenderSystem } from '../../src/render/index-webgpu.ts';
import { createTestContext } from '../lib/context.ts';
import { fixture } from '../lib/fixture.ts';

const delay = (ms: number): Promise<void> =>
  new Promise((resolve): void => {
    setTimeout(resolve, ms);
  });

globalThis.fetch = Object.assign(
  async (url: Parameters<typeof fetch>[0]): Promise<Response> => {
    const href = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
    if (href.includes('soldiers/breacher.glb')) {
      await delay(20);
      return new Response(null, { status: 503 });
    }
    if (href.includes('level.json')) {
      await delay(80);
      return Response.json({ version: 2, assets: { visual: 'v.glb', collision: 'c.glb' } });
    }
    return new Response(null, { status: 404 });
  },
  { preconnect: globalThis.fetch.preconnect }
);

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
console.log('smoke-prefetch-reject: ok');
