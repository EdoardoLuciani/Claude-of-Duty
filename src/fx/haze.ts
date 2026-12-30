import * as THREE from 'three';
import { clamp, Fn, screenUV, uniform, uniformTexture, vec2, vec4 } from 'three/tsl';
import type { JoinNode, Node, Renderer, TextureNode } from 'three/webgpu';

import { ParticleLayer, resetSpawn, setSpawnColorRamp, setSpawnPosition } from './particles.ts';

/**
 * Screen-space refraction: depth-tested distortion sprites accumulate offsets
 * in a half-resolution RG target. The graph draws it after current opaque depth,
 * before the TSL warp resamples world colour with chromatic splitting, before
 * bloom. The warp requires a texture, not an arithmetic colour expression.
 */
interface HazeOptions {
  capacity: number;
  atlas: THREE.Texture;
}
/** Peak refraction, in screen UV per unit of sprite strength. */
const STRENGTH = 0.013;

export class HazeSystem {
  scene: THREE.Scene = new THREE.Scene();
  declare layer: InstanceType<typeof ParticleLayer>;
  uActive: ReturnType<typeof uniform<'float'>> = uniform(0);
  readonly rt: THREE.RenderTarget = new THREE.RenderTarget(1, 1, {
    type: THREE.HalfFloatType,
    format: THREE.RGFormat,
    depthBuffer: false,
    stencilBuffer: false,
    generateMipmaps: false,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
  });

  constructor(o: HazeOptions) {
    this.scene.matrixAutoUpdate = false;

    this.layer = new ParticleLayer({
      capacity: o.capacity,
      mode: 'distort',
      atlas: o.atlas,
      renderOrder: 0,
    });
    // The distortion fragment fades against the scene depth itself, so hardware
    // depth-testing is off.
    this.layer.material.depthTest = false;
    this.scene.add(this.layer.mesh);
    this.rt.texture.name = 'fx-distort';
  }

  /** Stage both transparent sides of the offset sprites for the boot graph
   * warm: zero vertices, no particles. Returns the restore. */
  stageWarmup(): () => void {
    const geometry = this.layer.geometry,
      { start, count } = geometry.drawRange;
    const instances = geometry.instanceCount,
      visible = this.layer.mesh.visible;
    geometry.setDrawRange(0, 0);
    geometry.instanceCount = 1;
    this.layer.mesh.visible = true;
    return (): void => {
      geometry.setDrawRange(start, count);
      geometry.instanceCount = instances;
      this.layer.mesh.visible = visible;
    };
  }

  resize(w: number, h: number): void {
    this.rt.setSize(Math.max(1, Math.floor(w * 0.5)), Math.max(1, Math.floor(h * 0.5)));
  }

  /** Add one distortion sprite. `strength` is a screen-space offset in UV. */
  emit(
    now: number,
    x: number,
    y: number,
    z: number,
    radius: number,
    grow: number,
    life: number,
    strength: number,
    tile: number,
    seed: number
  ): void {
    const s = resetSpawn(seed);
    setSpawnPosition(s, x, y, z);
    s.size0 = radius;
    s.size1 = radius * grow;
    s.sizeCurve = 0.5;
    s.life = life;
    s.drag = 2;
    s.tile = tile;
    s.soft = 0.6;
    s.alphaCurve = 1.2;
    setSpawnColorRamp(s, strength, strength, strength, strength, strength, strength);
    s.i1 = 1;
    this.layer.emit(s, now);
  }

  update(now: number, depthTexture: THREE.Texture): void {
    this.layer.setDepth(depthTexture);
    this.layer.flush(now);
    // render() skips idle frames, leaving the last offsets in the target.
    // Gate them here so a finished shockwave cannot warp later frames.
    this.uActive.value = this.layer.mesh.visible ? 1 : 0;
  }

  /**
   * Draw the offset sprites into the half-resolution target. Called by the render
   * graph after its current prepass, with the main camera. Skips idle frames.
   */
  render(renderer: Renderer, camera: THREE.Camera): void {
    if (!this.layer.mesh.visible) return;
    const prevTarget = renderer.getRenderTarget();
    const prev = renderer.getClearColor(_col);
    const prevAlpha = renderer.getClearAlpha();
    try {
      renderer.setRenderTarget(this.rt);
      renderer.setClearColor(0x000000, 0);
      renderer.clear(true, false, false);
      renderer.render(this.scene, camera);
    } finally {
      renderer.setClearColor(prev, prevAlpha);
      renderer.setRenderTarget(prevTarget);
    }
  }

  /** Warp a resolved colour texture; build once at pipeline assembly, not per frame. */
  warpNode(colorNode: TextureNode): Node<'vec4'> {
    const distort = uniformTexture(this.rt.texture);
    distort.name = 'fx-distort-sample';
    const active = this.uActive;
    return Fn((): JoinNode<'vec4'> => {
      // Particle offsets are camera-space (Y up); native texture UVs point down.
      const raw = distort.sample(screenUV).xy.mul(vec2(1, -1)).mul(STRENGTH).mul(active);
      const d = clamp(raw, vec2(-0.03), vec2(0.03));
      // Chromatic split across the refraction so the smear reads as air, not blur.
      const r = colorNode.sample(screenUV.add(d.mul(1.08))).r;
      const c = colorNode.sample(screenUV.add(d));
      const b = colorNode.sample(screenUV.add(d.mul(0.92))).b;
      return vec4(r, c.g, b, c.a);
    })();
  }
}

const _col = new THREE.Color();
