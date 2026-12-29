import {
  abs,
  float,
  Fn,
  If,
  int,
  mix,
  normalWorldGeometry,
  positionWorld,
  step,
  storage,
  vec2,
  vec3,
} from 'three/tsl';
import { StorageBufferAttribute, Vector3 } from 'three/webgpu';
import type { Node, PointLight, SpotLight } from 'three/webgpu';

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
type ShadowedLamp = PointLight | SpotLight;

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
 * How far each street lamp's downward light travels before static geometry stops it.
 * Lamps never move, so this is traced once at load into one storage buffer and attached
 * via Three's `light.shadow.shadowNode` — no shadow maps, no extra texture slots.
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

  /** Attach each lamp's shadow node backed by the shared read-only storage buffer. */
  attach(): void {
    const table = storage(new StorageBufferAttribute(this.reach, 1), 'float').toReadOnly();
    this.lights.forEach((light, layer): void => {
      const origin = vec3(light.position.x, light.position.y, light.position.z);
      const rangeSq = float(light.distance * light.distance);
      const start = int(layer * SIZE * SIZE);
      light.castShadow = true;
      light.shadow.shadowNode = Fn((): Node<'float'> => {
        const lit = float(1).toVar();
        const ray = positionWorld.add(normalWorldGeometry.mul(NORMAL_OFFSET)).sub(origin).toVar();
        const distSq = ray.dot(ray);
        If(ray.y.lessThan(0).and(distSq.lessThan(rangeSq)), (): void => {
          const distance = distSq.sqrt().sub(BIAS).toVar();
          const sum = abs(ray.x).add(ray.y.negate()).add(abs(ray.z)).max(1e-6);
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
          const at = (dx: number, dy: number): Node<'float'> => {
            const cell = base.add(vec2(dx, dy)).min(SIZE - 1);
            const reach = table.element(start.add(int(cell.y).mul(SIZE)).add(int(cell.x)));
            return step(distance, reach);
          };
          const open = mix(mix(at(0, 0), at(1, 0), f.x), mix(at(0, 1), at(1, 1), f.x), f.y);
          lit.assign(mix(BOUNCE, 1, open));
        });
        return lit;
      })();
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
