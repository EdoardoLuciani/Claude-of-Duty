import type { BufferGeometry, Material, Matrix4, Mesh } from 'three';
import { Vector2 } from 'three';
import type { Renderer } from 'three/webgpu';

import type { EngineContext, SystemId } from '../core/context.ts';
import { SceneRenderer } from './scene-renderer.ts';
import { SkyTransfer } from './sky-transfer.ts';
import { createWebGpuRenderer } from './webgpu-device.ts';

type WorldMesh = Mesh<BufferGeometry, Material>;

/** Owns the canvas and the picture. Three's renderer only supplies the device, uploads textures
 * and bakes the sky; `SceneRenderer` draws every frame. */
export class RenderSystem {
  declare ctx: EngineContext;
  declare renderer: Renderer;
  /** Canvas size in pixels. */
  readonly screenSize = new Vector2(1, 1);
  /** Darkens the picture behind menus and after a blast, 0..1. Written by `ui` every frame. */
  dim = 0;
  declare private canvas: GPUCanvasContext;
  declare private format: GPUTextureFormat;
  private world: readonly WorldMesh[] = [];
  private transfer: SkyTransfer | null = null;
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
    const canvas = ctx.canvas.getContext('webgpu');
    if (!canvas) throw new Error('The game canvas has no WebGPU context');
    this.canvas = canvas;
    this.format = navigator.gpu.getPreferredCanvasFormat();
    canvas.configure({
      device: this.renderer.backend.device,
      format: this.format,
      alphaMode: 'opaque',
    });
    for (const camera of [ctx.camera, ctx.viewCamera]) {
      camera.coordinateSystem = this.renderer.coordinateSystem;
      camera.updateProjectionMatrix();
    }
    this.resize(ctx.canvas.clientWidth || 1280, ctx.canvas.clientHeight || 720);
  }

  /** World meshes that never move; the renderer cuts them up for culling. */
  setStaticWorld(meshes: readonly WorldMesh[]): void {
    this.world = meshes;
  }

  setSkyTransfer(bytes: ArrayBuffer, inverse: Matrix4): void {
    this.transfer = new SkyTransfer(bytes, inverse, this.ctx.get('sky'));
  }

  /** Upload the loaded scene and create every pipeline. Runs once, after all systems start. */
  prepare(): void {
    if (!this.transfer) throw new Error('[render] the world has no baked light');
    this.transfer.update(this.renderer, this.ctx.get('sky'));
    this.scene = new SceneRenderer(
      this.renderer,
      this.canvas,
      this.format,
      this.ctx,
      this.world,
      this.transfer
    );
  }

  render(ctx: EngineContext): void {
    if (!this.scene || !this.transfer) return;
    if (ctx.config.worldScale !== this.worldScale)
      this.resize(ctx.canvas.clientWidth, ctx.canvas.clientHeight);
    this.transfer.update(this.renderer, ctx.get('sky'));
    this.scene.render(this.dim);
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
    this.screenSize.set(canvas.width, canvas.height);
  }

  /** Destroys the GPU device, and with it every GPU resource of the session. */
  async dispose(): Promise<void> {
    this.renderer.onDeviceLost = (): void => {};
    await this.scene?.reading;
    this.scene = null;
    await this.renderer.dispose();
  }
}
