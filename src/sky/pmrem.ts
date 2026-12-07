import { Box3, PMREMGenerator } from 'three/webgpu';
import type { CubeRenderTarget, NodeMaterial, Renderer } from 'three/webgpu';

// Pinned r187 hook: preserve Three's allocation, source mip chain, and all
// roughness convolutions. Level zero of its GGX material is a mirror lookup.
export class SkyPMREM extends PMREMGenerator {
  private readonly cubeRegion = new Box3();

  constructor(private readonly renderer: Renderer) {
    super(renderer);
  }

  override _renderCube(target: CubeRenderTarget, lod: number, material: NodeMaterial): void {
    if (lod !== 0 || material.name !== 'PMREM_ggx') {
      super._renderCube(target, lod, material);
      return;
    }
    const source = this._getSourceTarget();
    if (!(this.renderer.backend.get(target.texture).texture instanceof GPUTexture))
      this.renderer.initRenderTarget(target);
    this.cubeRegion.min.set(0, 0, 0);
    this.cubeRegion.max.set(target.width, target.height, 6);
    this.renderer.copyTextureToTexture(source.texture, target.texture, this.cubeRegion);
  }
}
