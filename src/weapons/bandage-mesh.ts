import * as THREE from 'three';
import type { Material } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import {
  attribute,
  materialColor,
  mix,
  mx_fractal_noise_float,
  positionGeometry,
  smoothstep,
  texture,
  uniform,
  vec3,
} from 'three/tsl';
import { MeshStandardNodeMaterial } from 'three/webgpu';

import { adoptSurface } from '../core/packed-surface.ts';
import { isSingleMaterialMesh } from '../core/three-guards.ts';
import {
  BANDAGE_COLUMNS,
  BANDAGE_SEGMENTS,
  BANDAGE_TILE,
  BANDAGE_TURNS,
  BANDAGE_WIDTH,
  BANDAGE_WOUND,
} from './bandage-path.ts';

type BandageMesh = THREE.Mesh<THREE.BufferGeometry, Material>;

/** Rows of cloth between the arm and the roll. */
const RIBBON_ROWS = 18;
const SEGMENT_INDICES = (BANDAGE_COLUMNS - 1) * 6;
/** Blood spreads this far through the cotton (m), and each further lap holds it back. */
const SOAK_REACH = 0.034;
const SOAK_LAP = 0.34;
const DROPS = 16;
/** `soakAt` of cloth that never touches the wound. */
const DRY = 9;

/** When blood reaches each vertex, for `soak`; laps count outwards from the wound. */
function addSoak(geometry: THREE.BufferGeometry, lap: (vertex: number) => number): void {
  const [angle, radius, station] = BANDAGE_WOUND;
  const { position } = geometry.attributes;
  const at = new Float32Array(position.count);
  for (let i = 0; i < at.length; i++) {
    const turn = Math.atan2(position.getY(i), position.getX(i)) - angle;
    const around = Math.atan2(Math.sin(turn), Math.cos(turn)) * radius;
    at[i] = Math.hypot(around, position.getZ(i) - station) / SOAK_REACH + lap(i) * SOAK_LAP;
  }
  geometry.setAttribute('soakAt', new THREE.BufferAttribute(at, 1));
}

/** Free cloth between the last laid row and the roll. */
class BandageRibbon {
  readonly mesh: BandageMesh;
  /** How far the last laid row climbs from the elbow side to the cuff side (radians). */
  readonly slope: number;
  private readonly position: Float32Array;
  private readonly normal: Float32Array;
  private readonly uv: Float32Array;
  private readonly laid: { position: ArrayLike<number>; uv: ArrayLike<number>; rows: Uint32Array };

  constructor(wrap: BandageMesh) {
    const count = (RIBBON_ROWS + 1) * BANDAGE_COLUMNS;
    const geometry = new THREE.BufferGeometry();
    this.position = new Float32Array(count * 3);
    this.normal = new Float32Array(count * 3);
    this.uv = new Float32Array(count * 2);
    const index: number[] = [];
    for (let i = 0; i < RIBBON_ROWS; i++)
      for (let j = 0; j < BANDAGE_COLUMNS - 1; j++) {
        const v = i * BANDAGE_COLUMNS + j;
        const below = v + BANDAGE_COLUMNS;
        index.push(v, v + 1, below, v + 1, below + 1, below);
      }
    geometry.setAttribute('position', new THREE.BufferAttribute(this.position, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(this.normal, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(this.uv, 2));
    geometry.setAttribute(
      'soakAt',
      new THREE.BufferAttribute(new Float32Array(count).fill(DRY), 1)
    );
    geometry.setIndex(index);
    this.mesh = new THREE.Mesh(geometry, wrap.material);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    // The export may renumber vertices, but its triangles keep the authored order.
    const order = wrap.geometry.index!;
    const rows = new Uint32Array((BANDAGE_SEGMENTS + 1) * BANDAGE_COLUMNS);
    for (let i = 0; i <= BANDAGE_SEGMENTS; i++)
      for (let j = 0; j < BANDAGE_COLUMNS; j++) {
        const row = Math.min(i, BANDAGE_SEGMENTS - 1);
        const quad = (row * (BANDAGE_COLUMNS - 1) + Math.min(j, BANDAGE_COLUMNS - 2)) * 6;
        const right = j === BANDAGE_COLUMNS - 1;
        // Quads are (v, v+1, below) and (v+1, below+1, below).
        const corner = i === row ? (right ? 1 : 0) : right ? 4 : 2;
        rows[i * BANDAGE_COLUMNS + j] = order.getX(quad + corner);
      }
    this.laid = {
      position: wrap.geometry.attributes.position.array,
      uv: wrap.geometry.attributes.uv.array,
      rows,
    };
    const { position } = this.laid;
    const last = BANDAGE_SEGMENTS * BANDAGE_COLUMNS;
    const radius = (column: number): number =>
      Math.hypot(position[rows[last + column] * 3], position[rows[last + column] * 3 + 1]);
    this.slope = Math.atan2(radius(1) - radius(BANDAGE_COLUMNS - 2), BANDAGE_WIDTH * 0.9);
  }

  /** Middle of laid row `row`, fractional, in the arm's space. */
  contact(row: number, out: THREE.Vector3): THREE.Vector3 {
    const { position, rows } = this.laid;
    const i = Math.min(BANDAGE_SEGMENTS - 1, Math.floor(row));
    const f = row - i;
    const middle = (BANDAGE_COLUMNS - 1) / 2;
    const a = rows[i * BANDAGE_COLUMNS + middle] * 3;
    const b = rows[(i + 1) * BANDAGE_COLUMNS + middle] * 3;
    return out.set(
      position[a] + (position[b] - position[a]) * f,
      position[a + 1] + (position[b + 1] - position[a + 1]) * f,
      position[a + 2] + (position[b + 2] - position[a + 2]) * f
    );
  }

  /**
   * Stretch the cloth from laid row `row` to `end`, where it meets the roll. `sag` bows it by a
   * vector, `tension` (0..1) necks and flattens it, `time` drives its flutter.
   */
  stretch(
    row: number,
    end: THREE.Vector3,
    outward: THREE.Vector3,
    sag: THREE.Vector3,
    tension: number,
    time: number
  ): void {
    const { position: laid, uv: laidUv, rows } = this.laid;
    const { position: p, uv, normal: n } = this;
    const C = BANDAGE_COLUMNS;
    const flow = Math.sign(laidUv[rows[C] * 2 + 1] - laidUv[rows[0] * 2 + 1]);
    const middle = rows[row * C + (C - 1) / 2];
    const mx = laid[middle * 3];
    const my = laid[middle * 3 + 1];
    const mz = laid[middle * 3 + 2];
    const length = Math.hypot(end.x - mx, end.y - my, end.z - mz);
    const slack = 1 - tension;
    for (let i = 0; i <= RIBBON_ROWS; i++) {
      const u = i / RIBBON_ROWS;
      const free = Math.sin(Math.PI * u);
      const neck = 1 - 0.16 * tension * free;
      for (let j = 0; j < C; j++) {
        const from = rows[row * C + j];
        const k = (i * C + j) * 3;
        const across = laid[from * 3 + 2] - mz;
        const side = (j / (C - 1)) * 2 - 1;
        // Taut cloth pulls into lengthwise creases; loose cloth curls and ripples.
        const lift =
          free *
          (0.0011 * tension * Math.sin(side * 8.5 + 1.2 * Math.sin(u * 5 + time * 3)) +
            slack *
              (0.004 * side * side +
                0.0035 * Math.sin(u * 9 - time * 26 + side * 1.4) * length * 9));
        const seat = 1 - u;
        p[k] = laid[from * 3] * seat + end.x * u + sag.x * free + outward.x * lift;
        p[k + 1] = laid[from * 3 + 1] * seat + end.y * u + sag.y * free + outward.y * lift;
        p[k + 2] = mz + (end.z - mz) * u + across * neck + sag.z * free + outward.z * lift;
        uv[(i * C + j) * 2] = laidUv[from * 2];
        uv[(i * C + j) * 2 + 1] = laidUv[from * 2 + 1] + (flow * u * length) / BANDAGE_TILE;
      }
    }
    for (let i = 0; i <= RIBBON_ROWS; i++)
      for (let j = 0; j < C; j++) {
        const back = (Math.max(0, i - 1) * C + j) * 3;
        const on = (Math.min(RIBBON_ROWS, i + 1) * C + j) * 3;
        const left = (i * C + Math.max(0, j - 1)) * 3;
        const right = (i * C + Math.min(C - 1, j + 1)) * 3;
        const ax = p[right] - p[left];
        const ay = p[right + 1] - p[left + 1];
        const az = p[right + 2] - p[left + 2];
        const bx = p[on] - p[back];
        const by = p[on + 1] - p[back + 1];
        const bz = p[on + 2] - p[back + 2];
        const x = ay * bz - az * by;
        const y = az * bx - ax * bz;
        const z = ax * by - ay * bx;
        const inverse = 1 / (Math.hypot(x, y, z) || 1);
        const k = (i * C + j) * 3;
        n[k] = x * inverse;
        n[k + 1] = y * inverse;
        n[k + 2] = z * inverse;
      }
    const { attributes } = this.mesh.geometry;
    attributes.position.needsUpdate = true;
    attributes.normal.needsUpdate = true;
    attributes.uv.needsUpdate = true;
  }
}

interface BandageAsset {
  /** Laid cloth, revealed row by row with `reveal`. */
  wrap: BandageMesh;
  /** The held dressing; its axle is X. `body` turns and thins as cloth pays out. */
  roll: THREE.Group;
  body: BandageMesh;
  ribbon: BandageRibbon;
  pad: BandageMesh;
  clip: BandageMesh;
  pouch: BandageMesh;
  wound: BandageMesh;
  drops: THREE.InstancedMesh;
  /** How far the wound has bled and how far that has come through the cotton, 0..1. */
  bleed: { value: number };
  soak: { value: number };
  reveal(row: number): void;
}

/** Authored with the player arms in .cache/blender/player/arms/player-arms.blend. */
export async function loadBandage(): Promise<BandageAsset> {
  const { scene } = await new GLTFLoader().loadAsync('models/player/bandage.glb');
  const part = (name: string): BandageMesh => {
    const mesh = scene.getObjectByName(`Bandage_${name}`);
    if (!isSingleMaterialMesh(mesh))
      throw new Error(
        `Bandage: no ${name} in the Blender export (run tools/blender/player_arms/bandage.py)`
      );
    mesh.frustumCulled = false;
    mesh.position.set(0, 0, 0);
    return mesh;
  };
  const wrap = part('wrap');
  const body = part('roll');
  const pad = part('pad');
  const clip = part('clip');
  const pouch = part('pouch');
  const wound = part('wound');
  if (wrap.geometry.index?.count !== BANDAGE_SEGMENTS * SEGMENT_INDICES)
    throw new Error('Bandage: stale Blender export (run tools/blender/player_arms/bandage.py)');

  const soak = uniform(0);
  const bleed = uniform(0);
  const crepe = adoptSurface(wrap.material);
  crepe.side = THREE.DoubleSide;
  // Blood wicks along the yarns: a wet, nearly black heart with a thin rust rim.
  const wick = mx_fractal_noise_float(positionGeometry.mul(vec3(190, 190, 130)), 3).mul(0.24);
  const front = soak
    .mul(1.75)
    .sub(attribute<'float'>('soakAt', 'float').add(wick))
    .toVar('soakFront');
  const wet = smoothstep(-0.02, 0.1, front);
  const heart = smoothstep(0.08, 0.75, front);
  const cotton = materialColor.rgb;
  const blood = mix(vec3(0.36, 0.04, 0.028), vec3(0.105, 0.0045, 0.005), heart);
  crepe.colorNode = mix(cotton, cotton.mul(blood).mul(1.5), wet);
  if (!crepe.roughnessMap) throw new Error('Bandage: the crepe has no packed surface');
  const weave = texture(crepe.roughnessMap);
  crepe.aoNode = weave.r;
  crepe.roughnessNode = mix(weave.g, 0.42, heart.mul(0.85));
  wrap.material = body.material = pad.material = crepe;
  const { uv } = wrap.geometry.attributes;
  const order = wrap.geometry.index;
  const start = uv.getY(order.getX(0));
  const length = uv.getY(order.getX(order.count - 2)) - start;
  // The pad alone takes a while to soak, so even the first lap starts late.
  addSoak(wrap.geometry, (i): number => ((uv.getY(i) - start) / length) * BANDAGE_TURNS + 0.35);
  addSoak(pad.geometry, (): number => 0);
  body.geometry.setAttribute(
    'soakAt',
    new THREE.BufferAttribute(
      new Float32Array(body.geometry.attributes.position.count).fill(DRY),
      1
    )
  );

  const kit = adoptSurface(pouch.material);
  kit.side = THREE.DoubleSide;
  pouch.material = clip.material = kit;

  // The packed red channel holds when blood gets there, not occlusion.
  const open = adoptSurface(wound.material);
  const { map, roughnessMap } = open;
  if (!map || !roughnessMap) throw new Error('Bandage: the wound has no baked maps');
  const color = texture(map);
  const packed = texture(roughnessMap);
  open.aoNode = null;
  open.colorNode = color.rgb;
  open.opacityNode = color.a.mul(smoothstep(packed.r.sub(0.05), packed.r.add(0.03), bleed));
  open.transparent = true;
  open.depthWrite = false;
  open.polygonOffset = true;
  open.polygonOffsetFactor = -2;
  open.polygonOffsetUnits = -2;
  wound.material = open;

  const fresh = new MeshStandardNodeMaterial({ color: 0x5a0304, roughness: 0.12 });
  const drops = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), fresh, DROPS);
  drops.frustumCulled = false;

  const roll = new THREE.Group();
  roll.add(body, clip, pouch);
  const ribbon = new BandageRibbon(wrap);
  for (const mesh of [wrap, roll, pad, wound, drops]) mesh.visible = false;
  return {
    wrap,
    roll,
    body,
    ribbon,
    pad,
    clip,
    pouch,
    wound,
    drops,
    bleed,
    soak,
    reveal(row): void {
      wrap.geometry.setDrawRange(0, row * SEGMENT_INDICES);
      wrap.visible = row > 0;
    },
  };
}
