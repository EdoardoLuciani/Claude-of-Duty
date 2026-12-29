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
  select,
  step,
  storage,
  textureLoad,
  vec2,
} from 'three/tsl';
import { StorageBufferAttribute, Vector3 } from 'three/webgpu';
import type { Camera, Light, Node, PointLight } from 'three/webgpu';

/** Directions per side of a lamp's table; 128 is about 25 cm of wall seen from 10 m. */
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

/** Octahedral map with straight down in the middle, so its seams point at the sky. */
function decode(u: number, v: number, out: Vector3): Vector3 {
  const x = u * 2 - 1,
    z = v * 2 - 1,
    y = Math.abs(x) + Math.abs(z) - 1;
  const fold = Math.max(y, 0);
  return out.set(x - Math.sign(x) * fold, y, z - Math.sign(z) * fold).normalize();
}

/**
 * How far each street lamp's light travels before static geometry stops it. The lamps never
 * move, so this is traced once at load; a shadow map per lamp would exceed the texture slots.
 */
export class LampShadows {
  readonly reach: Float32Array<ArrayBuffer>;
  readonly lights: readonly PointLight[];

  constructor(lights: readonly PointLight[], wallDistance: WallDistance) {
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
  visibility(light: PointLight, point: Vector3): number {
    const layer = this.lights.indexOf(light);
    if (layer < 0) return 1;
    const { x, y, z } = _direction.subVectors(point, light.position);
    const distance = Math.hypot(x, y, z),
      sum = Math.abs(x) + Math.abs(y) + Math.abs(z);
    let u = x / sum,
      v = z / sum;
    if (y > 0)
      [u, v] = [(1 - Math.abs(v)) * (u < 0 ? -1 : 1), (1 - Math.abs(u)) * (v < 0 ? -1 : 1)];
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

/** Rows of Three's light texture. A point light's spot offset may be any value up to -1. */
const POSITION_ROW = 0;
const SPOT_ROW = 2;

class LampLightsNode extends ClusteredLightsNode {
  private readonly lamps: readonly Light[];
  private readonly table: Node<'float'> & { element(index: Node<'int'>): Node<'float'> };

  constructor(lamps: readonly Light[], table: StorageBufferAttribute) {
    super();
    this.lamps = lamps;
    this.table = storage(table, 'float').toReadOnly();
  }

  override _updateLightsTexture(camera: Camera): void {
    super._updateLightsTexture(camera);
    const { data, width } = this._lightsTexture.image;
    for (let i = 0; i < this._lightSortOrder.length; i++) {
      const layer = this.lamps.indexOf(this.clusteredLights[this._lightSortOrder[i]]);
      if (layer >= 0) data[(SPOT_ROW * width + i) * 4 + 3] = -2 - layer;
    }
  }

  override _getLightData(index: Node<'int'>): ReturnType<ClusteredLightsNode['_getLightData']> {
    const light = super._getLightData(index);
    const position = textureLoad(this._lightsTexture, ivec2(index, POSITION_ROW)).xyz;
    return { ...light, color: light.color.mul(this.visibility(position, light.spotOffset)) };
  }

  /** The shader's copy of `LampShadows.visibility`. */
  private visibility(position: Node<'vec3'>, spotOffset: Node<'float'>): Node<'float'> {
    return Fn((): Node<'float'> => {
      const lit = float(1).toVar();
      If(spotOffset.lessThan(-1.5), (): void => {
        const ray = positionWorld.add(normalWorldGeometry.mul(NORMAL_OFFSET)).sub(position).toVar();
        const distance = ray.length().sub(BIAS).toVar();
        const size = abs(ray).toVar();
        const p = ray.xz.div(size.x.add(size.y).add(size.z)).toVar();
        const folded = abs(p.yx)
          .oneMinus()
          .mul(step(vec2(0), p).mul(2).sub(1));
        const uv = select(ray.y.greaterThan(0), folded, p).mul(0.5).add(0.5);
        const texel = uv
          .mul(SIZE)
          .sub(0.5)
          .clamp(0, SIZE - 1)
          .toVar();
        const base = texel.floor().toVar();
        const f = texel.sub(base);
        const start = int(spotOffset.negate().sub(1.5))
          .mul(SIZE * SIZE)
          .toVar();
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
