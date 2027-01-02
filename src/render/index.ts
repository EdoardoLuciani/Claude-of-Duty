import type { Matrix4 } from 'three';
import type { Renderer } from 'three/webgpu';

import type { EngineContext, SystemId } from '../core/context.ts';
import { SceneRenderer } from './scene-renderer.ts';
import { SkyTransfer } from './sky-transfer.ts';
import { createWebGpuRenderer } from './webgpu-device.ts';

/** Owns the canvas and the picture. Three's renderer only supplies the device, uploads textures
 * and bakes the sky; `SceneRenderer` draws every frame. */
export class RenderSystem {
  declare ctx: EngineContext;
  declare renderer: Renderer;
  /** Darkens the picture behind menus and after a blast, 0..1. Written by `ui` every frame. */
  dim = 0;
  declare private canvas: GPUCanvasContext;
  declare private format: GPUTextureFormat;
  transfer: SkyTransfer | null = null;
  private worldScale = 1;
  scene: SceneRenderer | null = null;

  static readonly id = 'render';
  static readonly deps: SystemId[] = [];

  async init(ctx: EngineContext): Promise<void> {
    this.ctx = ctx;
    this.renderer = await createWebGpuRenderer((error): void => {
      ctx.engine.fail('render', 'deviceLost', error);
      ctx.engine.stop();
    });
    this.format = navigator.gpu.getPreferredCanvasFormat();
    this.canvas = this.open(ctx.canvas, 'opaque');
    for (const camera of [ctx.camera, ctx.viewCamera]) {
      camera.coordinateSystem = this.renderer.coordinateSystem;
      camera.updateProjectionMatrix();
    }
    this.resize(ctx.canvas.clientWidth || 1280, ctx.canvas.clientHeight || 720);
  }

  setSkyTransfer(bytes: ArrayBuffer, inverse: Matrix4): void {
    this.transfer = new SkyTransfer(bytes, inverse, this.ctx.get('sky'));
  }

  render(ctx: EngineContext): void {
    if (!this.transfer) throw new Error('[render] the world has no baked light');
    if (ctx.config.worldScale !== this.worldScale)
      this.resize(ctx.canvas.clientWidth, ctx.canvas.clientHeight);
    this.transfer.update(this.renderer, ctx.get('sky'));
    // Made with the first frame, when every system has put its meshes in place.
    this.scene ??= new SceneRenderer(this.renderer, this.canvas, this.format, ctx, this.transfer);
    this.scene.render(this.dim);
  }

  /** Let the game's GPU device draw to a canvas. */
  open(canvas: HTMLCanvasElement, alphaMode: GPUCanvasAlphaMode): GPUCanvasContext {
    const context = canvas.getContext('webgpu');
    if (!context) throw new Error('The canvas has no WebGPU context');
    context.configure({ device: this.renderer.backend.device, format: this.format, alphaMode });
    return context;
  }

  /** Metered display gain, for CPU display-referred limits such as the photosensitive flash cap. */
  get cameraGain(): number {
    return this.scene?.gain ?? 1;
  }

  resize(w: number, h: number): void {
    // Never render above CSS resolution; the browser scales a smaller picture up.
    const { q, worldScale } = this.ctx.config;
    const scale = Math.min(globalThis.devicePixelRatio || 1, 1) * q.renderScale * worldScale;
    this.worldScale = worldScale;
    const { canvas } = this.ctx;
    canvas.width = Math.max(1, Math.floor(w * scale));
    canvas.height = Math.max(1, Math.floor(h * scale));
  }

  /** Destroys the GPU device, and with it every GPU resource of the session. */
  async dispose(): Promise<void> {
    this.renderer.onDeviceLost = (): void => {};
    await this.scene?.reading;
    this.scene = null;
    await this.renderer.dispose();
  }
}
