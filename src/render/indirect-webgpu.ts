import { SkinnedMesh, type Material } from 'three';
import type NodeBuilder from 'three/src/nodes/core/NodeBuilder.js';
import { mix, negateOnBackSide, normalWorldGeometry, positionWorld } from 'three/tsl';
import { EnvironmentNode, MeshStandardNodeMaterial, Node, type Renderer } from 'three/webgpu';

import type { EngineContext } from '../core/context.ts';
import { isRecord } from '../core/guards.ts';
import type { SkyTransfer } from './sky-transfer.ts';

class IndirectEnvironmentNode extends EnvironmentNode {
  declare fill: IndirectLighting;
  declare view: boolean;

  constructor(environment: Node, fill: IndirectLighting, view: boolean) {
    super(environment);
    this.fill = fill;
    this.view = view;
  }

  override setup(builder: NodeBuilder): ReturnType<EnvironmentNode['setup']> {
    super.setup(builder);
    const f = this.fill;
    const context = builder.context;
    if (!isLightingContext(context)) throw new Error('[render] missing native lighting context');
    const coat = context.lightingModel.clearcoatRadiance;
    const transfer = f.transfer;
    if (transfer) {
      const n = negateOnBackSide(normalWorldGeometry);
      const field = (
        this.view
          ? transfer.local.sampleView(positionWorld, n, (eye): Node<'vec4'> =>
              transfer.sampleAir(eye, n, context.iblIrradiance)
            )
          : builder.object instanceof SkinnedMesh
            ? transfer.local.sampleCharacter(positionWorld, n, (): Node<'vec4'> =>
                transfer.sampleAir(positionWorld, n, context.iblIrradiance)
              )
            : transfer.sample(positionWorld, n, context.iblIrradiance)
      ).toVar();
      context.iblIrradiance.assign(field.rgb);
      const access = field.a,
        local = field.rgb.mul(1 / Math.PI);
      context.radiance.assign(mix(local, context.radiance, access));
      if (coat) coat.assign(mix(local, coat, access));
    }
    return;
  }
}
interface LightingNodeContext {
  iblIrradiance: Node<'vec3'>;
  radiance: Node<'vec3'>;
  lightingModel: { clearcoatRadiance?: Node<'vec3'> | null };
}
function isLightingContext(value: unknown): value is LightingNodeContext {
  if (!isRecord(value) || !isRecord(value.lightingModel)) return false;
  for (const name of ['iblIrradiance', 'radiance']) {
    const node = value[name];
    if (!(node instanceof Node)) return false;
  }
  const clearcoat = value.lightingModel.clearcoatRadiance;
  return clearcoat == null || clearcoat instanceof Node;
}
export class IndirectLighting {
  transfer: SkyTransfer | null = null;
  private _patches = new Map<MeshStandardNodeMaterial, () => void>();
  constructor(
    private readonly ctx: Pick<EngineContext, 'viewCamera'>,
    private readonly renderer: Renderer
  ) {}
  patch(material: Material | null | undefined): void {
    if (!(material instanceof MeshStandardNodeMaterial) || this._patches.has(material)) return;
    // oxlint-disable-next-line typescript/unbound-method -- preserve hook identity; call with its original receiver below.
    const original = material.setupEnvironment;
    const restore = (): void => {
      material.setupEnvironment = original;
      material.removeEventListener('dispose', restore);
      this._patches.delete(material);
      material.needsUpdate = true;
    };
    this._patches.set(material, restore);
    material.addEventListener('dispose', restore);
    const renderer = this.renderer,
      viewCamera = this.ctx.viewCamera;
    const wrapEnvironment = (node: Node, view: boolean): IndirectEnvironmentNode =>
      new IndirectEnvironmentNode(node, this, view);
    // NodeMaterial's public lighting hook: preserve the actual environment
    // sampling and modify the indirect terms in the same PBR lighting context.
    material.setupEnvironment = function (builder: NodeBuilder): EnvironmentNode | null {
      const env = original.call(material, builder);
      // Other renderers (the market preview) share these materials but not
      // this device's lighting field.
      if (builder.renderer !== renderer) return env;
      // Shared library materials can appear in BOTH passes. Viewmodel prewarm
      // compiles them in a temporary scene, but always with the view camera.
      return env instanceof EnvironmentNode && env.envNode !== null
        ? wrapEnvironment(env.envNode, builder.camera === viewCamera)
        : env;
    };
    material.needsUpdate = true; // also correct materials compiled before they were registered
  }

  dispose(): void {
    // Shared materials can outlive the renderer that supplied their lighting.
    for (const restore of this._patches.values()) restore();
    this.transfer?.dispose();
  }
}
