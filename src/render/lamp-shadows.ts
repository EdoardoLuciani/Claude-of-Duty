import { ClusteredLighting } from 'three/addons/lighting/ClusteredLighting.js';
import ClusteredLightsNode from 'three/addons/tsl/lighting/ClusteredLightsNode.js';
import {
  abs,
  float,
  Fn,
  If,
  int,
  ivec2,
  mix,
  normalWorldGeometry,
  positionWorld,
  step,
  storage,
  textureLoad,
  vec2,
} from 'three/tsl';
import { StorageBufferAttribute, Vector3 } from 'three/webgpu';
import type { Camera, Light, Node, PointLight, SpotLight } from 'three/webgpu';

export type ShadowedLamp = PointLight | SpotLight;

/** Directions per side of a lamp's lower-hemisphere table; 128 is ~12 cm of wall at 5 m. */
const SIZE = 128;
/** Rays start clear of the lamp's own glass and bracket. */
const CLEARANCE = 0.6;
/** Metres a surface may lie behind the recorded one and still be that surface. */
const BIAS = 0.15;
const NORMAL_OFFSET = 0.1;
/** Light kept in shadow, standing in for bounces. Pure black would send the camera's
 * exposure to its limit and burn out whatever the lamp does reach. */
const BOUNCE = 0.06;

/** Distance from `origin` along `direction` to the first wall, or `far`. */
export type WallDistance = (origin: Vector3, direction: Vector3, far: number) => number;

const _direction = new Vector3();
const _origin = new Vector3();

/** Lower-hemisphere octahedral map: straight down at the center, horizon on the edges. */
function decode(u: number, v: number, out: Vector3): Vector3 {
  const s = u * 2 - 1,
    t = v * 2 - 1;
  const x = (s + t) * 0.5,
    z = (s - t) * 0.5;
  return out.set(x, -(1 - Math.abs(x) - Math.abs(z)), z).normalize();
}

/**
 * How far each street lamp's downward light travels before static geometry stops it. The lamps
 * never move, so this is traced once at load; a shadow map per lamp would exceed texture slots.
 */
export class LampShadows {
  readonly reach: Float32Array<ArrayBuffer>;
  readonly lights: readonly ShadowedLamp[];

  constructor(lights: readonly ShadowedLamp[], wallDistance: WallDistance) {
    this.lights = lights;
    this.reach = new Float32Array(Math.max(1, lights.length) * SIZE * SIZE);
    const traced = new Float32Array(SIZE * SIZE);
    lights.forEach((light, layer): void => {
      for (let i = 0; i < traced.length; i++) {
        decode(((i % SIZE) + 0.5) / SIZE, (Math.floor(i / SIZE) + 0.5) / SIZE, _direction);
        _origin.copy(light.position).addScaledVector(_direction, CLEARANCE);
        traced[i] = CLEARANCE + wallDistance(_origin, _direction, light.distance);
      }
      // Keep the farthest neighbour: a grazing street must not shadow itself.
      for (let y = 0; y < SIZE; y++)
        for (let x = 0; x < SIZE; x++) {
          let far = 0;
          for (let v = Math.max(0, y - 1); v <= Math.min(SIZE - 1, y + 1); v++)
            for (let u = Math.max(0, x - 1); u <= Math.min(SIZE - 1, x + 1); u++)
              far = Math.max(far, traced[v * SIZE + u]);
          this.reach[(layer * SIZE + y) * SIZE + x] = far;
        }
    });
  }

  /** Share of `light` that reaches `point`: 1 for lights without a table. */
  visibility(light: ShadowedLamp, point: Vector3): number {
    const layer = this.lights.indexOf(light);
    if (layer < 0) return 1;
    const { x, y, z } = _direction.subVectors(point, light.position);
    const distance = Math.hypot(x, y, z);
    const ry = Math.min(y, 0);
    const sum = Math.max(Math.abs(x) - ry + Math.abs(z), 1e-6);
    const px = x / sum,
      pz = z / sum;
    const u = px + pz,
      v = px - pz;
    const s = Math.min(SIZE - 1, Math.max(0, (u * 0.5 + 0.5) * SIZE - 0.5)),
      t = Math.min(SIZE - 1, Math.max(0, (v * 0.5 + 0.5) * SIZE - 0.5));
    const x0 = Math.floor(s),
      y0 = Math.floor(t);
    let lit = 0;
    for (let i = 0; i < 4; i++) {
      const dx = i & 1,
        dy = i >> 1;
      const at = Math.min(SIZE - 1, y0 + dy) * SIZE + Math.min(SIZE - 1, x0 + dx);
      if (distance - BIAS <= this.reach[layer * SIZE * SIZE + at])
        lit += (dx ? s - x0 : 1 - s + x0) * (dy ? t - y0 : 1 - t + y0);
    }
    return BOUNCE + (1 - BOUNCE) * lit;
  }
}

/** Position row of Three's clustered light texture. */
const POSITION_ROW = 0;

class LampLightsNode extends ClusteredLightsNode {
  private readonly lamps: readonly Light[];
  private readonly table: Node<'float'> & { element(index: Node<'int'>): Node<'float'> };
  private readonly layerData: Int32Array;
  private readonly layerAttr: StorageBufferAttribute;
  private readonly layers: Node<'int'> & { element(index: Node<'int'>): Node<'int'> };

  constructor(lamps: readonly Light[], table: StorageBufferAttribute) {
    super();
    this.lamps = lamps;
    this.table = storage(table, 'float').toReadOnly();
    this.layerData = new Int32Array(this.maxLights).fill(-1);
    this.layerAttr = new StorageBufferAttribute(this.layerData, 1);
    this.layers = storage(this.layerAttr, 'int').toReadOnly();
  }

  override _updateLightsTexture(camera: Camera): void {
    super._updateLightsTexture(camera);
    let dirty = false;
    for (let i = 0; i < this._lightSortOrder.length; i++) {
      const layer = this.lamps.indexOf(this.clusteredLights[this._lightSortOrder[i]]);
      if (this.layerData[i] !== layer) {
        this.layerData[i] = layer;
        dirty = true;
      }
    }
    if (dirty) this.layerAttr.needsUpdate = true;
  }

  override _getLightData(index: Node<'int'>): ReturnType<ClusteredLightsNode['_getLightData']> {
    const light = super._getLightData(index);
    const position = textureLoad(this._lightsTexture, ivec2(index, POSITION_ROW)).xyz;
    const layer = this.layers.element(index);
    return { ...light, color: light.color.mul(this.visibility(position, layer)) };
  }

  /** The shader's copy of `LampShadows.visibility`. */
  private visibility(position: Node<'vec3'>, layer: Node<'int'>): Node<'float'> {
    return Fn((): Node<'float'> => {
      const lit = float(1).toVar();
      If(layer.greaterThanEqual(int(0)), (): void => {
        const ray = positionWorld.add(normalWorldGeometry.mul(NORMAL_OFFSET)).sub(position).toVar();
        const distance = ray.length().sub(BIAS).toVar();
        const ry = ray.y.min(0);
        const sum = abs(ray.x).add(ry.negate()).add(abs(ray.z)).max(1e-6);
        const px = ray.x.div(sum),
          pz = ray.z.div(sum);
        const uv = vec2(px.add(pz), px.sub(pz)).mul(0.5).add(0.5);
        const texel = uv
          .mul(SIZE)
          .sub(0.5)
          .clamp(0, SIZE - 1)
          .toVar();
        const base = texel.floor().toVar();
        const f = texel.sub(base);
        const start = layer.mul(SIZE * SIZE).toVar();
        const at = (dx: number, dy: number): Node<'float'> => {
          const cell = base.add(vec2(dx, dy)).min(SIZE - 1);
          const reach = this.table.element(start.add(int(cell.y).mul(SIZE)).add(int(cell.x)));
          return step(distance, reach);
        };
        const open = mix(mix(at(0, 0), at(1, 0), f.x), mix(at(0, 1), at(1, 1), f.x), f.y);
        lit.assign(mix(BOUNCE, 1, open));
      });
      return lit;
    })();
  }
}

/** Three's clustered lighting with street lamps stopped by walls. */
export class LampLighting extends ClusteredLighting {
  private readonly shadows: LampShadows;
  private readonly table: StorageBufferAttribute;

  constructor(shadows: LampShadows) {
    super();
    this.shadows = shadows;
    this.table = new StorageBufferAttribute(shadows.reach, 1);
  }

  override createNode(lights: Light[] = []): ClusteredLightsNode {
    return new LampLightsNode(this.shadows.lights, this.table).setLights(lights);
  }
}
