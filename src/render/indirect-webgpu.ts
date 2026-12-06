import type { DirectionalLight, Material } from 'three';
import type NodeBuilder from 'three/src/nodes/core/NodeBuilder.js';
import {
  Break,
  Fn,
  If,
  Loop,
  abs,
  cameraPosition,
  clamp,
  dot,
  float,
  max,
  min,
  mix,
  normalView,
  normalWorld,
  normalize,
  positionViewDirection,
  positionWorld,
  renderGroup,
  roughness,
  sharedUniformGroup,
  smoothstep,
  sqrt,
  uniform,
  uniformArray,
  varying,
  vec3,
} from 'three/tsl';
import { EnvironmentNode, MeshStandardNodeMaterial, Node, Vector3, Vector4 } from 'three/webgpu';

import type { EngineContext, EngineSystems } from '../core/context.ts';
import { isRecord } from '../core/guards.ts';

// Shared indirect budget. Outside authored rooms the view also uses local visibility.
const MAX_ROOMS = 10;
const SKY_FILL = 0.32;
const GROUND_FILL = 0.013;
const BOUNCE_FILL = 0.008;
const IBL_DIFFUSE = 0.03;
const INTERIOR_FLOOR = 0.035;

class IndirectEnvironmentNode extends EnvironmentNode {
  declare fill: IndirectFill;
  declare view: boolean;

  constructor(environment: Node, fill: IndirectFill, view: boolean) {
    super(environment);
    this.fill = fill;
    this.view = view;
  }

  override setup(builder: NodeBuilder): ReturnType<EnvironmentNode['setup']> {
    super.setup(builder);
    const f = this.fill;
    const context = builder.context;
    if (!isLightingContext(context)) throw new Error('[render] missing native lighting context');
    const ao = context.ambientOcclusion;
    const eyeRoom = varying(f.roomMask(cameraPosition)).setInterpolation('flat');
    const room = this.view ? eyeRoom : f.roomMask(positionWorld).toVar();
    const aoGate = mix(1, smoothstep(0.45, 0.98, ao), 0.6);
    const worldGate = mix(INTERIOR_FLOOR, 1, clamp(min(room.oneMinus(), aoGate), 0, 1));
    const indoor = this.view ? mix(f.viewVisibility, worldGate, room) : worldGate;
    const up = clamp(normalWorld.y, -1, 1);
    const skyGate = smoothstep(-0.95, 0.85, up);
    const groundGate = smoothstep(-0.05, 0.7, up.negate());
    const fillAO = sqrt(max(ao, 0));
    const anti = normalize(
      vec3(f.sunDir.x.negate().add(1e-4), 0.28, f.sunDir.z.negate().add(1e-4))
    );
    const bounce = clamp(dot(normalWorld, anti).add(0.12).div(1.12), 0, 1);
    context.iblIrradiance.mulAssign(f.iblScale.mul(indoor));
    const fill = f.sky
      .mul(skyGate)
      .add(f.ground.mul(groundGate.add(bounce.mul(BOUNCE_FILL / GROUND_FILL))))
      .mul(indoor)
      .mul(fillAO)
      .toVar();
    context.irradiance.addAssign(fill);
    // E / π is the equivalent uniform incident radiance. Substitute it for the
    // outdoor PMREM across the room boundary, before either specular BRDF.
    // An exterior eye sees this indoor fragment through an opening. Retain
    // that sky path when the specular lobe includes the unobstructed eye ray;
    // at grazing angles a polished surface reflects away from that opening.
    const nv = dot(normalView, positionViewDirection).clamp(0, 1);
    // -R·V = 1 - 2(N·V)². Only a narrow lobe facing away from the
    // known opening is strong evidence for enclosure on an outbound path.
    const away = nv.pow2().mul(-2).add(1).max(0);
    const openLobe = away.mul(roughness.oneMinus()).pow2().oneMinus();
    const enclosure = room.mul(eyeRoom.oneMinus().mul(openLobe).oneMinus());
    const roomRadiance = context.iblIrradiance.add(fill).mul(enclosure.mul(1 / Math.PI));
    const skyWeight = this.view ? enclosure.oneMinus().mul(f.viewVisibility) : enclosure.oneMinus();
    context.radiance.assign(context.radiance.mul(skyWeight).add(roomRadiance));
    const coat = context.lightingModel.clearcoatRadiance;
    if (coat) coat.assign(coat.mul(skyWeight).add(roomRadiance));
    return;
  }
}

/** Live sky-driven, per-fragment two-band fill and coarse world-space room gate. */
type IndirectContext = Pick<EngineContext, 'viewCamera' | 'peek'>;
type IndirectSky = Pick<EngineSystems['sky'], 'ambientColor' | 'indirectScale'>;
type IndirectLight = Pick<DirectionalLight, 'intensity' | 'color'>;
type NodeValue<T extends string, V> = Node<T> & { value: V };
type UniformVec4Array = ReturnType<typeof uniformArray<'vec4'>>;
interface LightingNodeContext {
  ambientOcclusion: Node<'float'>;
  iblIrradiance: Node<'vec3'>;
  radiance: Node<'vec3'>;
  irradiance: Node<'vec3'>;
  lightingModel: { clearcoatRadiance?: Node<'vec3'> | null };
}
function isLightingContext(value: unknown): value is LightingNodeContext {
  if (!isRecord(value) || !isRecord(value.lightingModel)) return false;
  for (const name of ['ambientOcclusion', 'iblIrradiance', 'radiance', 'irradiance']) {
    const node = value[name];
    if (!(node instanceof Node)) return false;
  }
  const clearcoat = value.lightingModel.clearcoatRadiance;
  return clearcoat == null || clearcoat instanceof Node;
}
export class IndirectFill {
  declare ctx: IndirectContext;
  // The custom environment hook is not a material node property, so rigid
  // unchanged meshes can receive only SHARED refreshes. These genuinely
  // per-render fields must live in a shared render group, not object uniforms.
  // Reuse the native group: no extra bind group or identity color-node hack.
  sky: NodeValue<'vec3', Vector3> = uniform(new Vector3()).setGroup(renderGroup);
  ground: NodeValue<'vec3', Vector3> = uniform(new Vector3()).setGroup(renderGroup);
  sunDir: NodeValue<'vec3', Vector3> = uniform(new Vector3(0, 1, 0)).setGroup(renderGroup);
  iblScale: NodeValue<'float', number> = uniform(IBL_DIFFUSE).setGroup(renderGroup);
  viewVisibility: NodeValue<'float', number> = uniform(1).setGroup(renderGroup);
  roomXf: NodeValue<'vec4', Vector4> = uniform(new Vector4(1, 0, 0, 0));
  roomCount: NodeValue<'int', number> = uniform(0, 'int');
  declare roomBoxes: UniformVec4Array;
  declare roomHeights: UniformVec4Array;
  // Node updateType stops CPU packing; a shared immutable binding group also
  // prevents per-object GPU uploads. Publish once when world data is ready.
  roomGroup: ReturnType<typeof sharedUniformGroup> = sharedUniformGroup('owRooms', 1, 'none');
  declare _roomsReady: boolean;
  declare roomMask: (worldPos: Node<'vec3'>) => Node<'float'>;

  rooms: Vector4[] = Array.from({ length: MAX_ROOMS }, (): Vector4 => new Vector4());
  roomsY: Vector4[] = Array.from({ length: MAX_ROOMS }, (): Vector4 => new Vector4());
  _hue: Vector3 = new Vector3();
  _ground: Vector3 = new Vector3();
  _tmp: Vector3 = new Vector3();
  _tmp2: Vector3 = new Vector3();
  _patches = new Map<MeshStandardNodeMaterial, () => void>();

  constructor(ctx: IndirectContext) {
    this.ctx = ctx;
    this.roomBoxes = uniformArray<'vec4'>(this.rooms, 'vec4');
    this.roomHeights = uniformArray<'vec4'>(this.roomsY, 'vec4');
    this.roomBoxes.setGroup(this.roomGroup);
    this.roomHeights.setGroup(this.roomGroup);
    this.roomBoxes.updateType = 'none';
    this.roomHeights.updateType = 'none';
    this.roomMask = Fn<[Node<'vec3'>], Node<'float'>>(([worldPos]): Node<'float'> => {
      const lx = worldPos.x
        .mul(this.roomXf.x)
        .add(worldPos.z.mul(this.roomXf.y))
        .add(this.roomXf.z);
      const lz = worldPos.z
        .mul(this.roomXf.x)
        .sub(worldPos.x.mul(this.roomXf.y))
        .add(this.roomXf.w);
      const indoor = float(0).toVar();
      Loop(MAX_ROOMS, ({ i }): void => {
        If(i.greaterThanEqual(this.roomCount), (): void => {
          Break();
        });
        const r = this.roomBoxes.element(i),
          ry = this.roomHeights.element(i);
        const dx = r.z.sub(abs(lx.sub(r.x))),
          dz = r.w.sub(abs(lz.sub(r.y)));
        const dy = min(worldPos.y.sub(ry.x), ry.y.sub(worldPos.y));
        indoor.assign(max(indoor, smoothstep(0.06, 0.3, min(min(dx, dz), dy))));
      });
      return indoor;
    });
  }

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
    const viewCamera = this.ctx.viewCamera;
    const wrapEnvironment = (node: Node, view: boolean): IndirectEnvironmentNode =>
      new IndirectEnvironmentNode(node, this, view);
    // NodeMaterial's public lighting hook: preserve the actual environment
    // sampling and modify the indirect terms in the same PBR lighting context.
    material.setupEnvironment = function (builder: NodeBuilder): EnvironmentNode | null {
      const env = original.call(material, builder);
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
  }

  update(light: IndirectLight, sky: IndirectSky): void {
    const hue = this._hue;
    const ambient = sky.ambientColor;
    hue.set(ambient.r, ambient.g, ambient.b);
    const level = Math.max(hue.x, hue.y, hue.z);
    hue.divideScalar(Math.max(level, 1e-6));
    const l = hue.x * 0.2126 + hue.y * 0.7152 + hue.z * 0.0722;
    hue.set(
      Math.max(0, l + (hue.x - l) * 1.18),
      Math.max(0, l + (hue.y - l) * 1.18),
      Math.max(0, l + (hue.z - l) * 1.18)
    );
    hue.divideScalar(Math.max(hue.x, hue.y, hue.z, 1e-6));
    this.sky.value.copy(hue).multiplyScalar((SKY_FILL * level) / 0.15);
    const c = light.color;
    const ground = this._ground.set(c.r * 0.33, c.g * 0.29, c.b * 0.225);
    ground.divideScalar(Math.max(ground.x, ground.y, ground.z, 1e-6));
    this.ground.value.copy(ground).multiplyScalar(GROUND_FILL * light.intensity);
    this.iblScale.value = IBL_DIFFUSE * sky.indirectScale;
    this._updateRooms();
  }

  _updateRooms(): void {
    if (this._roomsReady) return;
    const world = this.ctx.peek('world');
    if (!world?.buildings) return;
    const origin = world.levelToWorld(0, 0, 0, this._tmp);
    const ox = origin.x,
      oz = origin.z;
    const axis = world.levelToWorld(1, 0, 0, this._tmp2);
    const dx = axis.x - ox,
      dz = axis.z - oz;
    const inv = 1 / Math.max(1e-6, Math.hypot(dx, dz));
    const cs = dx * inv,
      sn = dz * inv;
    this.roomXf.value.set(cs, sn, -(ox * cs + oz * sn), ox * sn - oz * cs);
    let count = 0;
    for (const building of world.buildings) {
      const sp = building.spec;
      if (!sp.enterable || sp.collapse || sp.ruin) continue;
      // Both uniform pools hold MAX_ROOMS entries; stop when they are full.
      const room = this.rooms.at(count);
      const roomY = this.roomsY.at(count);
      if (!room || !roomY) break;
      room.set(sp.x, sp.z, sp.w * 0.5, sp.d * 0.5);
      let top = (building.roofY ?? 12) - 0.06;
      const sb = sp.setback?.from;
      if (sb !== undefined && building.floorY?.[sb] !== undefined) top = building.floorY[sb] - 0.06;
      roomY.set(-0.8, top, 0, 0);
      count++;
    }
    this.roomCount.value = count;
    // Usually shader setup follows this call. Also handle an already-compiled
    // early variant: pack its allocated arrays and invalidate the binding once.
    // Typed as present, but a uniform array has no packed value until it compiles.
    if ((this.roomBoxes.value as unknown) !== null) this.roomBoxes.updateBuffer();
    if ((this.roomHeights.value as unknown) !== null) this.roomHeights.updateBuffer();
    this.roomGroup.needsUpdate = true;
    this._roomsReady = true;
    console.info(`[render] indirect gate: ${count} interior volumes`);
  }
}
