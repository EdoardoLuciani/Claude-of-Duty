import type { Camera, RenderTarget, Scene } from 'three';
import { Color, StandardDrawingPipeline } from 'three/webgpu';
import type { BufferGeometry, Material, Mesh, Object3D, Renderer } from 'three/webgpu';

type WorldMesh = Mesh<BufferGeometry, Material>;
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
  anchor: RenderObject | null;
  groups: Array<GPUBindGroup | undefined>;
  width: number;
  height: number;
}

/**
 * Draws the opaque static world without Three's per-object work. Three still culls it and
 * prepares each draw once; later frames hand that prepared draw straight to the backend.
 * Three keeps drawing one anchor mesh, first in each pass. That refreshes the uniforms all
 * draws share, and when Three rebuilt the anchor it prepares the rest again too.
 */
export class WorldDrawingPipeline extends StandardDrawingPipeline {
  readonly passes = new Map<RenderTarget, WorldPass>();
  private readonly anchor: WorldMesh;
  /** The pass whose render list Three is building. */
  private listing: WorldPass | null = null;
  private lastDrawn: RenderObject | null = null;
  private readonly submit: (object: RenderObject) => void;

  constructor(
    renderer: Renderer,
    private readonly camera: Camera,
    targets: readonly RenderTarget[],
    meshes: readonly WorldMesh[]
  ) {
    super();
    const { backend, info } = renderer;
    const draw = backend.draw.bind(backend);
    backend.draw = (object, drawInfo): void => {
      this.lastDrawn = object;
      draw(object, drawInfo);
    };
    this.submit = (object): void => draw(object, info);
    // Material properties that change, such as a lamp's glow, need Three's comparison.
    const fixed = meshes.filter(
      ({ material }): boolean =>
        !material.transparent &&
        !(
          'emissive' in material &&
          material.emissive instanceof Color &&
          material.emissive.getHex()
        )
    );
    const size = ({ geometry }: WorldMesh): number => geometry.index?.count ?? Number.MAX_VALUE;
    const anchor = fixed
      .filter(({ layers }): boolean => layers.isEnabled(1)) // in the prepass too
      .reduce((a, b): WorldMesh => (size(b) < size(a) ? b : a));
    this.anchor = anchor;
    for (const target of targets) {
      const draws = new Map<Object3D, WorldDraw>();
      for (const mesh of fixed)
        if (mesh !== anchor) draws.set(mesh, { mesh, prepared: null, z: 0 });
      this.passes.set(target, {
        draws,
        visible: [],
        anchor: null,
        groups: [],
        width: 0,
        height: 0,
      });
    }
    anchor.onAfterRender = (_renderer, _scene, camera): void => {
      const target = renderer.getRenderTarget();
      const pass = target && camera === this.camera && this.passes.get(target);
      if (pass && renderer.drawingPipeline === this) this._draw(renderer, pass);
    };
  }

  override begin(camera: Camera, renderContext: unknown): void {
    super.begin(camera, renderContext);
    const target = this.renderer?.getRenderTarget();
    this.listing = (target && camera === this.camera && this.passes.get(target)) || null;
    if (this.listing) this.listing.visible.length = 0;
  }

  override isCulled(object: Object3D, camera: Camera): boolean {
    return !(this.listing && object === this.anchor) && super.isCulled(object, camera);
  }

  override pushRenderItem(...item: RenderItem): void {
    const [, object, , , , z] = item;
    const { listing } = this;
    const draw = listing?.draws.get(object);
    if (listing && draw) {
      draw.z = z;
      listing.visible.push(draw);
      return;
    }
    if (listing && object === this.anchor) item[4] = -Infinity; // the group order: draw it first
    super.pushRenderItem(...item);
  }

  _draw(renderer: Renderer, pass: WorldPass): void {
    const anchor = this.lastDrawn;
    if (anchor?.object !== this.anchor) return; // its pipeline is not ready yet
    const groups = this._groups(renderer, anchor);
    const { width, height } = anchor.context;
    if (
      anchor !== pass.anchor ||
      width !== pass.width ||
      height !== pass.height ||
      groups.some((group, i): boolean => group !== pass.groups[i])
    ) {
      Object.assign(pass, { anchor, groups, width, height });
      for (const draw of pass.draws.values()) draw.prepared = null;
    }
    pass.visible.sort((a, b): number => a.z - b.z);
    for (const draw of pass.visible)
      if (draw.prepared) this.submit(draw.prepared);
      else this._prepare(renderer, draw, anchor);
  }

  /** Let Three draw the mesh, and keep the result if the anchor refreshes all it shares. */
  _prepare(renderer: Renderer, draw: WorldDraw, anchor: RenderObject): void {
    const { mesh } = draw;
    const { scene, camera, lightsNode, clippingContext } = anchor;
    const { geometry, material } = mesh;
    renderer.renderObject(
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

  _groups(renderer: Renderer, object: RenderObject): WorldPass['groups'] {
    return object
      .getBindings()
      .map((group): GPUBindGroup | undefined => renderer.backend.get(group).group);
  }
}
