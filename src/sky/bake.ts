import {
  ClampToEdgeWrapping,
  FloatType,
  HalfFloatType,
  LinearFilter,
  MeshBasicNodeMaterial,
  NoColorSpace,
  QuadMesh,
  RenderTarget,
  RGBAFormat,
} from 'three/webgpu';

// QuadMesh supplies native texture UVs. Between passes it holds a never-rendered
// material, so this module does not retain a finished session's shader graph.
const idleMaterial = new MeshBasicNodeMaterial();
const quad = new QuadMesh(idleMaterial);

/** A full-screen TSL node step. */
export class BakePass {
  material: MeshBasicNodeMaterial;
  constructor(name: string, colorNode: NonNullable<MeshBasicNodeMaterial['colorNode']>) {
    this.material = new MeshBasicNodeMaterial({
      name,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.material.colorNode = colorNode;
  }

  /** Draws the whole target, or only what its scissor leaves. */
  render(renderer: Parameters<typeof quad.render>[0], target: RenderTarget): void {
    const previous = renderer.getRenderTarget();
    const { autoClear } = renderer;
    renderer.autoClear = false;
    quad.material = this.material;
    try {
      renderer.setRenderTarget(target);
      quad.render(renderer);
    } finally {
      renderer.setRenderTarget(previous);
      renderer.autoClear = autoClear;
      quad.material = idleMaterial;
    }
  }
}

/** Half-float colour target. Sky radiance is HDR and physically scaled. */
type TargetOptions = ConstructorParameters<typeof RenderTarget>[2] & { name?: string };
export function hdrTarget(width: number, height: number, opts: TargetOptions): RenderTarget {
  const rt = new RenderTarget(width, height, {
    type: HalfFloatType,
    format: RGBAFormat,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    wrapS: ClampToEdgeWrapping,
    wrapT: ClampToEdgeWrapping,
    colorSpace: NoColorSpace,
    depthBuffer: false,
    ...opts,
  });
  rt.texture.name = opts.name ?? 'sky-hdr';
  return rt;
}

/** Float32 target — used for the transmittance LUT, where banding shows. */
export function floatTarget(width: number, height: number, opts: TargetOptions = {}): RenderTarget {
  return hdrTarget(width, height, { ...opts, type: FloatType });
}
