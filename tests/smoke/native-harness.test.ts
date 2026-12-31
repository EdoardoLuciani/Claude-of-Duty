import { test, vi } from 'bun:test';
import assert from 'node:assert/strict';
import { runInThisContext } from 'node:vm';

import { advanceClipTo, captureFrame, waitForGame } from '../../tools/lib/native-render.ts';
import { encodePng } from '../../tools/lib/png.ts';

test('the native harness picks a device and explains readiness failures', async (): Promise<void> => {
  let dialog: { textContent: string } | null = null;
  const nativeWindow: {
    __READY__: boolean;
    __PUMP__?: (frames?: number) => Promise<number>;
    __ENGINE__?: { ctx: { get(): object } };
  } = { __READY__: false };
  vi.stubGlobal('document', { getElementById: (): typeof dialog => dialog });
  vi.stubGlobal('window', nativeWindow);
  const page = {
    async waitForFunction(predicate: () => boolean): Promise<void> {
      assert(predicate(), 'readiness must observe the boot failure immediately');
    },
    async evaluate<T>(fn: string | (() => T)): Promise<T> {
      // oxlint-disable-next-line typescript/no-unsafe-return -- the page's own untyped result.
      return typeof fn === 'string' ? runInThisContext(fn) : fn();
    },
  };
  dialog = { textContent: 'BOOT FAILURE: Unable to create WebGPU adapter' };
  await assert.rejects(waitForGame(page), /Unable to create WebGPU adapter/);
  nativeWindow.__READY__ = true; // A late error must not be mistaken for readiness.
  await assert.rejects(waitForGame(page), /BOOT FAILURE/);
  dialog = null;
  nativeWindow.__ENGINE__ = {
    ctx: {
      get: (): object => ({
        renderer: {
          backend: { isWebGPUBackend: false },
        },
      }),
    },
  };
  await assert.rejects(waitForGame(page), /native WebGPU required/);
  const renderer = {
    backend: {
      isWebGPUBackend: true,
      device: {
        adapterInfo: { vendor: 'amd', architecture: 'rdna-4', isFallbackAdapter: false },
      },
    },
  };
  nativeWindow.__ENGINE__!.ctx.get = (): object => ({ renderer });
  const adapter = renderer.backend.device.adapterInfo;
  vi.stubEnv('MESA_VK_DEVICE_SELECT', undefined);
  adapter.vendor = 'nvidia';
  assert.equal((await waitForGame(page)).vendor, 'nvidia');
  vi.stubEnv('MESA_VK_DEVICE_SELECT', '1002:7550!');
  await assert.rejects(waitForGame(page), /explicitly selected AMD/);
  adapter.vendor = 'amd';
  adapter.isFallbackAdapter = true;
  await assert.rejects(waitForGame(page), /hardware WebGPU/);
  adapter.isFallbackAdapter = false;
  assert.equal((await waitForGame(page)).architecture, 'rdna-4');
  // A HUD over a black canvas must fail, not pass as a screenshot.
  const frame = (litPixels: number): Buffer => {
    const rgba = new Uint8Array(10 * 10 * 4);
    rgba.fill(255, 0, litPixels * 4);
    return encodePng(rgba, 10, 10);
  };
  const png = frame(70);
  assert.equal(await captureFrame({ screenshot: async (): Promise<Buffer> => png }), png);
  await assert.rejects(
    captureFrame({ screenshot: async (): Promise<Buffer> => frame(5) }),
    /black capture/
  );

  // Serialize the actual browser helper: varying frame deltas must not turn
  // render-frame counts into guessed simulation seconds or capture Idle at t=0.
  let frames = 0;
  let ended = false;
  const vm = {
    holdingAccessory: false,
    clip: null as { name: string; duration: number } | null,
    clipName: null as string | null,
    clipT: 0,
    play(name: string): number {
      this.clip = { name, duration: 3.3 };
      this.clipName = name;
      this.clipT = 0;
      frames = 0;
      return this.clip.duration;
    },
  };
  nativeWindow.__ENGINE__!.ctx.get = (): object => ({ activeId: 'mcx', viewmodel: vm });
  const deltas = [1 / 30, 1 / 90, 1 / 45];
  nativeWindow.__PUMP__ = async (count = 1): Promise<number> => {
    assert.equal(count, 1, 'clip clock is observed after each engine frame');
    vm.clipT += deltas[frames % deltas.length]!;
    frames++;
    if (ended) {
      vm.clip = null;
      vm.clipName = null;
    }
    return frames;
  };
  const advance = (at: number): Promise<unknown> =>
    page.evaluate(`(${advanceClipTo.toString()})(${JSON.stringify({ name: 'reloadEmpty', at })})`);
  const at = 0.105;
  const pose = await advance(at);
  assert.deepEqual(pose, {
    weapon: 'mcx',
    clip: 'reloadEmpty',
    duration: 3.3,
    requestedTime: at,
    actualTime: vm.clipT,
    frames: 5,
  });
  assert(vm.clipT >= at && vm.clipT < at + Math.max(...deltas));
  await advance(0);
  assert.equal(frames, 1, 'zero requests the first stepped clip pose, not the adapter reset');
  vm.holdingAccessory = true;
  await assert.rejects(advance(0.1), /accessory pose/);
  vm.holdingAccessory = false;
  ended = true;
  await assert.rejects(advance(0.1), /ended or changed before capture/);
});
