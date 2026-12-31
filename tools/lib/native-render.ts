import type { Page } from 'playwright';

interface ReadyPage {
  evaluate<T>(expression: string | (() => T)): Promise<T>;
  waitForFunction(
    predicate: () => boolean,
    arg: null,
    options: { timeout: number }
  ): Promise<unknown>;
}
interface NativeDevice {
  vendor: string;
  architecture: string;
  fallback: boolean;
}

/** Wait for a session on any adapter, so captures also work without a GPU. Fails on the actual
 * boot dialog, rather than spending the readiness timeout. */
export async function waitForBoot(page: ReadyPage, timeout = 120000): Promise<void> {
  await page.waitForFunction(
    (): boolean => window.__READY__ === true || !!document.getElementById('engine-failure'),
    null,
    { timeout }
  );
  const error = await page.evaluate(
    (): string | null | undefined => document.getElementById('engine-failure')?.textContent
  );
  if (error) throw new Error(error);
}

/** Wait for a session on a hardware adapter. */
export async function waitForGame(page: ReadyPage): Promise<NativeDevice> {
  await waitForBoot(page);
  const device = await page.evaluate<NativeDevice>(`(() => {
    const r = window.__ENGINE__.ctx.get('render').renderer;
    if (!r.backend.isWebGPUBackend) throw new Error('native WebGPU required');
    const a = r.backend.device.adapterInfo;
    return { vendor: a.vendor, architecture: a.architecture, fallback: a.isFallbackAdapter };
  })()`);
  if (device.fallback) throw new Error('hardware WebGPU adapter required');
  if (
    process.env.MESA_VK_DEVICE_SELECT === '1002:7550!' &&
    (device.vendor !== 'amd' || device.architecture !== 'rdna-4')
  )
    throw new Error('explicitly selected AMD RDNA 4 adapter required');
  console.error('Actual native device:', device);
  return device;
}

/** Self-contained browser function: pass to page.evaluate, without module closures.
 * Step to the first sampled pose at/after the requested time, never infer a frame rate. */
export async function advanceClipTo({ name, at }: { name: string; at: number }): Promise<{
  weapon: string;
  clip: string;
  duration: number;
  requestedTime: number;
  actualTime: number;
  frames: number;
}> {
  const weapons = window.__ENGINE__?.ctx.get('weapons');
  const pump = window.__PUMP__;
  if (!weapons || !pump) throw new Error('clip capture requires a ready capture game and pump');
  const vm = weapons.viewmodel;
  const assertWeaponPose = (): void => {
    if (vm.holdingAccessory)
      throw new Error(
        'Cannot capture a weapon clip during an accessory pose; use --shot=weapon or --shot=ads'
      );
  };
  assertWeaponPose();
  const weapon = weapons.activeId;
  const duration = vm.play(name);
  const clip = vm.clip;
  if (!clip || clip.name !== name || duration <= 0) throw new Error(`Cannot play clip: ${name}`);
  if (!Number.isFinite(at) || at < 0 || at >= duration)
    throw new Error(`--at must be inside ${name}: 0 <= time < ${duration}s`);
  let frames = 0;
  for (;;) {
    const previousTime = vm.clipT;
    // Even --at=0 needs a stepped pose: play() initially resets the adapter to Idle.
    await pump(1);
    frames++;
    assertWeaponPose();
    if (weapons.activeId !== weapon || vm.clip !== clip || vm.clipName !== name)
      throw new Error(
        `Clip ${name} ended or changed before capture at ${at}s (active: ${vm.clipName ?? 'none'})`
      );
    const actualTime = vm.clipT;
    if (!Number.isFinite(actualTime) || actualTime <= previousTime)
      throw new Error(`Clip ${name} clock did not advance: ${previousTime}s -> ${actualTime}s`);
    if (actualTime >= at)
      return { weapon, clip: name, duration, requestedTime: at, actualTime, frames };
  }
}

/** Screenshot the game and its HUD as PNG; rejects when the game itself came out black. */
export async function captureFrame(page: Pick<Page, 'evaluate' | 'screenshot'>): Promise<Buffer> {
  const png = await page.screenshot();
  const lit = await page.evaluate(
    async (data): Promise<number> => {
      const image = await createImageBitmap(await (await fetch(data)).blob());
      const context = new OffscreenCanvas(160, 90).getContext('2d')!;
      context.drawImage(image, 0, 0, 160, 90);
      const { data: rgba } = context.getImageData(0, 0, 160, 90);
      let count = 0;
      for (let i = 0; i < rgba.length; i += 4)
        if (Math.max(rgba[i], rgba[i + 1], rgba[i + 2]) > 4) count++;
      return count / (160 * 90);
    },
    `data:image/png;base64,${png.toString('base64')}`
  );
  // Moonlit shots stay well above this; a HUD over a black canvas stays below.
  if (lit < 0.2) throw new Error(`black capture: only ${(lit * 100).toFixed(1)}% of it is lit`);
  return png;
}
