import * as THREE from 'three';
import type { Material } from 'three';

import { loadGLTF } from '../core/gltf-loader.ts';
import { wrapAngle } from '../core/math.ts';
import { isSingleMaterialMesh } from '../core/three-guards.ts';
import { type Stain, stains } from '../render/stains.ts';
import {
  BANDAGE_COLUMNS,
  BANDAGE_SEGMENTS,
  BANDAGE_TILE,
  BANDAGE_TURNS,
  BANDAGE_WIDTH,
  BANDAGE_WOUND,
} from './bandage-path.ts';

export const BANDAGE_URL = 'models/player/bandage.glb';

type BandageMesh = THREE.Mesh<THREE.BufferGeometry, Material>;

/** Rows of cloth between the arm and the roll. */
const RIBBON_ROWS = 18;
const SEGMENT_INDICES = (BANDAGE_COLUMNS - 1) * 6;
/** Blood spreads this far through the cotton (m), and each further lap holds it back. */
const SOAK_REACH = 0.034;
const SOAK_LAP = 0.34;
/** When blood reaches cloth that never touches the wound; the shader scales colours by this. */
const DRY = 9;

/** Store in the vertex colour when blood reaches each vertex; laps count outwards from the wound. */
function addSoak(geometry: THREE.BufferGeometry, lap: (vertex: number) => number): void {
  const [angle, radius, station] = BANDAGE_WOUND;
  const { position } = geometry.attributes;
  const color = new Float32Array(position.count * 3);
  for (let i = 0; i < position.count; i++) {
    const around = wrapAngle(Math.atan2(position.getY(i), position.getX(i)) - angle) * radius;
    const at = Math.hypot(around, position.getZ(i) - station) / SOAK_REACH + lap(i) * SOAK_LAP;
    color[i * 3] = Math.min(1, at / DRY);
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(color, 3));
}

/** Cloth that stays clean. */
function keepDry(geometry: THREE.BufferGeometry, count: number): void {
  geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(count * 3).fill(1), 3));
}

/** Free cloth between the last laid row and the roll. */
class BandageRibbon {
  readonly mesh: BandageMesh;
  /** How far the last laid row climbs from the elbow side to the cuff side (radians). */
  readonly slope: number;
  private readonly position: Float32Array;
  private readonly normal: Float32Array;
  private readonly uv: Float32Array;
  /** The wrap's vertices, row after row. */
  private readonly laid: { position: ArrayLike<number>; uv: ArrayLike<number> };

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
    keepDry(geometry, count);
    geometry.setIndex(index);
    this.mesh = new THREE.Mesh(geometry, wrap.material);
    this.laid = {
      position: wrap.geometry.attributes.position.array,
      uv: wrap.geometry.attributes.uv.array,
    };
    const { position } = this.laid;
    const last = BANDAGE_SEGMENTS * BANDAGE_COLUMNS;
    const radius = (column: number): number =>
      Math.hypot(position[(last + column) * 3], position[(last + column) * 3 + 1]);
    this.slope = Math.atan2(radius(1) - radius(BANDAGE_COLUMNS - 2), BANDAGE_WIDTH * 0.9);
  }

  /** Middle of laid row `row`, fractional, in the arm's space. */
  contact(row: number, out: THREE.Vector3): THREE.Vector3 {
    const { position } = this.laid;
    const i = Math.min(BANDAGE_SEGMENTS - 1, Math.floor(row));
    const f = row - i;
    const middle = (BANDAGE_COLUMNS - 1) / 2;
    const a = (i * BANDAGE_COLUMNS + middle) * 3;
    const b = a + BANDAGE_COLUMNS * 3;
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
    const { position: laid, uv: laidUv } = this.laid;
    const { position: p, uv, normal: n } = this;
    const C = BANDAGE_COLUMNS;
    const middle = row * C + (C - 1) / 2;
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
        const from = row * C + j;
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
        uv[(i * C + j) * 2 + 1] = laidUv[from * 2 + 1] - (u * length) / BANDAGE_TILE;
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
  wound: BandageMesh;
  /** How far the wound has bled and how far that has come through the cotton, 0..1. */
  bleed: Stain;
  soak: Stain;
  reveal(row: number): void;
}

/** Authored with the player arms in .cache/blender/player/arms/player-arms.blend. */
export async function loadBandage(renderer: Parameters<typeof loadGLTF>[0]): Promise<BandageAsset> {
  const { scene } = await loadGLTF(renderer, BANDAGE_URL);
  const part = (name: string): BandageMesh => {
    const mesh = scene.getObjectByName(`Bandage_${name}`);
    if (!isSingleMaterialMesh(mesh))
      throw new Error(
        `Bandage: no ${name} in the Blender export (run tools/blender/player_arms/bandage.py)`
      );
    return mesh;
  };
  const wrap = part('wrap');
  const body = part('roll');
  const pad = part('pad');
  const clip = part('clip');
  const wound = part('wound');
  const { index } = wrap.geometry;
  // The ribbon reads the wrap's vertices row by row, so their order matters too.
  if (index?.count !== BANDAGE_SEGMENTS * SEGMENT_INDICES || index.getX(2) !== BANDAGE_COLUMNS)
    throw new Error('Bandage: stale Blender export (run tools/blender/player_arms/bandage.py)');

  const soak: Stain = { kind: 'cotton', amount: 0 };
  const bleed: Stain = { kind: 'wound', amount: 0 };
  body.material = pad.material = wrap.material;
  stains.set(wrap.material, soak);
  stains.set(wound.material, bleed);
  // Seen from outside only.
  wound.material.side = THREE.FrontSide;
  const lapsPerRow = BANDAGE_TURNS / BANDAGE_SEGMENTS;
  // The pad alone takes a while to soak, so even the first lap starts late.
  addSoak(wrap.geometry, (i): number => Math.floor(i / BANDAGE_COLUMNS) * lapsPerRow + 0.35);
  addSoak(pad.geometry, (): number => 0);
  keepDry(body.geometry, body.geometry.attributes.position.count);

  const roll = new THREE.Group();
  roll.add(body, clip);
  const ribbon = new BandageRibbon(wrap);
  return {
    wrap,
    roll,
    body,
    ribbon,
    pad,
    clip,
    wound,
    bleed,
    soak,
    reveal(row): void {
      wrap.geometry.setDrawRange(0, row * SEGMENT_INDICES);
      wrap.visible = row > 0;
    },
  };
}
