import type { Camera, RenderTarget, Scene } from 'three';
import { MeshStandardNodeMaterial, StandardDrawingPipeline } from 'three/webgpu';
import type { Object3D, Renderer } from 'three/webgpu';

import type { StaticShadowCaster } from './static-shadows-webgpu.ts';

type WorldMesh = StaticShadowCaster['mesh'];
type DrawArguments = Parameters<Renderer['renderObject']>;
type RenderItem = Parameters<StandardDrawingPipeline['pushRenderItem']>;

/** The members used here of Three's untyped src/renderers/common/RenderObject.js. */
export interface RenderObject {
  object: Object3D;
  scene: Scene;
  camera: Camera;
  lightsNode: DrawArguments[6];
  clippingContext: DrawArguments[7];
  context: { width: number; height: number };
  getBindings(): Array<{ bindings: Array<{ groupNode?: { shared: boolean } }> }>;
}

interface WorldDraw {
  mesh: WorldMesh;
  /** What Three prepared for this draw; null until Three has drawn it once. */
  prepared: RenderObject | null;
  z: number;
}

interface WorldPass {
  draws: Map<Object3D, WorldDraw>;
  visible: WorldDraw[];
  /** The anchor's render object, target size and bind groups when `draws` were prepared. */
  state: unknown[];
}

/**
 * Draws the opaque static world without Three's per-object work. Three still culls it and
 * prepares each draw once; later frames hand that prepared draw straight to the backend.
 * Three keeps drawing one anchor mesh, first in each pass. That refreshes the uniforms all
 * draws share, and when Three rebuilt the anchor it prepares the rest again too.
 */
export class WorldDrawingPipeline extends StandardDrawingPipeline {
  declare renderer: Renderer;
  readonly passes = new Map<RenderTarget, WorldPass>();
  private readonly anchor: WorldMesh;
  /** The pass whose render list Three is building. */
  private listing: WorldPass | undefined;
  private lastDrawn: RenderObject | null = null;

  constructor(
    { backend }: Renderer,
    private readonly camera: Camera,
    targets: readonly RenderTarget[],
    meshes: readonly WorldMesh[]
  ) {
    super();
    const draw = backend.draw.bind(backend);
    backend.draw = (object, info): void => {
      this.lastDrawn = object;
      draw(object, info);
    };
    // Material properties that change, such as a lamp's glow, need Three's comparison.
    const fixed = meshes.filter(
      ({ material }): boolean =>
        !material.transparent &&
        !(material instanceof MeshStandardNodeMaterial && material.emissive.getHex())
    );
    const size = ({ geometry }: WorldMesh): number => geometry.index?.count ?? Number.MAX_VALUE;
    const anchor = fixed
      .filter(({ layers }): boolean => layers.isEnabled(1)) // in the prepass too
      .reduce((a, b): WorldMesh => (size(b) < size(a) ? b : a));
    for (const target of targets) {
      const draws = new Map<Object3D, WorldDraw>();
      for (const mesh of fixed)
        if (mesh !== anchor) draws.set(mesh, { mesh, prepared: null, z: 0 });
      this.passes.set(target, { draws, visible: [], state: [] });
    }
    this.anchor = anchor;
    anchor.frustumCulled = false;
    anchor.renderOrder = -Infinity;
    anchor.onAfterRender = (_renderer, _scene, view): void => {
      const pass = this._pass(view);
      if (pass) this._draw(pass);
    };
  }

  /** The world pass being rendered; nested shadow renders have their own camera. */
  _pass(camera: Camera): WorldPass | undefined {
    const target = this.renderer.getRenderTarget();
    return target && camera === this.camera ? this.passes.get(target) : undefined;
  }

  override begin(camera: Camera, renderContext: unknown): void {
    super.begin(camera, renderContext);
    this.listing = this._pass(camera);
    if (this.listing) this.listing.visible.length = 0;
  }

  override pushRenderItem(...item: RenderItem): void {
    const [, object, , , , z] = item;
    const draw = this.listing?.draws.get(object);
    if (this.listing && draw) {
      draw.z = z;
      this.listing.visible.push(draw);
    } else super.pushRenderItem(...item);
  }

  _draw(pass: WorldPass): void {
    const anchor = this.lastDrawn;
    if (anchor?.object !== this.anchor) return; // its pipeline is not ready yet
    const { backend, info } = this.renderer;
    const { width, height } = anchor.context;
    const groups = anchor.getBindings().map((group): unknown => backend.get(group).group);
    const state = [anchor, width, height, ...groups];
    if (state.some((value, i): boolean => value !== pass.state[i])) {
      pass.state = state;
      for (const draw of pass.draws.values()) draw.prepared = null;
    }
    pass.visible.sort((a, b): number => a.z - b.z);
    for (const draw of pass.visible)
      if (draw.prepared) backend.draw(draw.prepared, info);
      else this._prepare(draw, anchor);
  }

  /** Let Three draw the mesh, and keep the result if the anchor refreshes all it shares. */
  _prepare(draw: WorldDraw, anchor: RenderObject): void {
    const { mesh } = draw;
    const { scene, camera, lightsNode, clippingContext } = anchor;
    const { geometry, material } = mesh;
    this.renderer.renderObject(
      mesh,
      scene,
      camera,
      geometry,
      material,
      null,
      lightsNode,
      clippingContext
    );
    const object = this.lastDrawn;
    if (object?.object !== mesh) return;
    const refreshed = new Set(anchor.getBindings());
    const covered = object
      .getBindings()
      .every(
        (group): boolean =>
          refreshed.has(group) ||
          !group.bindings.some(({ groupNode }): boolean => groupNode?.shared === true)
      );
    if (covered) draw.prepared = object;
  }
}
