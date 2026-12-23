import * as THREE from 'three';
import { Fn, attribute, materialColor, mix, positionLocal, positionPrevious } from 'three/tsl';
import { MeshBasicNodeMaterial, MeshStandardNodeMaterial } from 'three/webgpu';
import type { AttributeNode, Renderer } from 'three/webgpu';

import { bindingLabel } from '../core/bindings.ts';
import type { EngineContext } from '../core/context.ts';
import { disposeMaterials } from '../core/dispose-materials.ts';
import type { EngineEventMap } from '../core/events.ts';
import type { Rng } from '../core/rng.ts';
import { isMesh, isSingleMaterialMesh, isTexture } from '../core/three-guards.ts';
import { autoDimmer } from '../render/pre-gain.ts';
import { SCENE_LUX } from '../sky/atmosphere.ts';
import { loadWeaponGLTF } from './asset-loader.ts';
import { ammoPack } from './defs.ts';
import type { WeaponSystem } from './index.ts';

export const AMMO_PICKUP_URL = 'models/props/ammo-pickup.runtime.glb';
const PICKUP_RADIUS = 2.05;
const HOLD_TIME = 0.45;
const MAX_PICKUPS = 32;
/** Diffused LED strip, 5000 cd/m² in scene units: visible on sunlit ground, dimmed at night. */
const RING_PEAK = 5_000 / SCENE_LUX;
interface AmmoPickup {
  id: number;
  slot: number;
  group: THREE.Group;
  baseY: number;
  expires: number;
  phase: number;
}
type AmmoContext = EngineContext;
type AmmoOwner = Pick<
  WeaponSystem,
  | 'ctx'
  | 'rng'
  | 'ammo'
  | 'player'
  | 'disabled'
  | 'grenadeEquipped'
  | 'radioEquipped'
  | 'state'
  | 'current'
  | 'ammoBoxGain'
  | 'collectAmmoBox'
>;

function isPosition(value: unknown): value is Pick<THREE.Vector3, 'x' | 'y' | 'z'> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'x' in value &&
    typeof value.x === 'number' &&
    'y' in value &&
    typeof value.y === 'number' &&
    'z' in value &&
    typeof value.z === 'number'
  );
}

/**
 * Enemy-fed ammunition economy. Pickups last three minutes: long enough to
 * finish a fight and backtrack for supplies, while the hard pool cap prevents
 * endless waves from accumulating unbounded scene objects.
 */
export class AmmoPickups {
  owner!: AmmoOwner;
  ctx!: AmmoContext;
  rng!: Rng;
  readonly geometries: Record<'case' | 'ring', THREE.BufferGeometry>;
  readonly materials: { case: MeshStandardNodeMaterial; glow: MeshBasicNodeMaterial };
  _visual: THREE.Group | null = null;
  _batches: THREE.InstancedMesh[] = [];
  _slots: (AmmoPickup | null)[] = Array<AmmoPickup | null>(MAX_PICKUPS).fill(null);
  _renderedIds = new Float64Array(MAX_PICKUPS);
  _hiddenMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
  lifetime: number = 180;
  items: AmmoPickup[] = [];
  _nextId: number = 1;
  _nearest: AmmoPickup | null = null;
  _hold: number = 0;
  _prompting: boolean = false;

  static async load(
    owner: AmmoOwner,
    renderer: Pick<Renderer, 'hasFeature'>
  ): Promise<AmmoPickups> {
    const { scene } = await loadWeaponGLTF(renderer, AMMO_PICKUP_URL);
    const mesh = scene.children.at(0);
    mesh?.updateMatrix();
    if (
      scene.children.length === 1 &&
      isSingleMaterialMesh(mesh) &&
      mesh.name === 'Ammo_Case' &&
      mesh.children.length === 0 &&
      mesh.matrix.equals(new THREE.Matrix4()) &&
      mesh.material instanceof THREE.MeshStandardMaterial &&
      mesh.material.map &&
      mesh.material.roughnessMap &&
      mesh.material.roughnessMap === mesh.material.metalnessMap
    ) {
      const source = mesh.material;
      const material = new MeshStandardNodeMaterial().copy(source);
      source.dispose();
      return new AmmoPickups(owner, mesh.geometry, material);
    }
    const materials = new Set<THREE.Material>();
    const textures = new Set<THREE.Texture>();
    scene.traverse((node): void => {
      if (!isMesh(node)) return;
      node.geometry.dispose();
      for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
        materials.add(material);
        for (const value of Object.values(material)) if (isTexture(value)) textures.add(value);
      }
    });
    disposeMaterials({ materials, textures });
    throw new Error('[weapons] ammo-pickup.runtime.glb: expected one untransformed PBR Ammo_Case');
  }

  /** Take ownership of the case geometry, material and its atlases. */
  constructor(
    owner: AmmoOwner,
    geometry: THREE.BufferGeometry,
    material: MeshStandardNodeMaterial
  ) {
    this.owner = owner;
    this.ctx = owner.ctx;
    this.rng = owner.rng;
    this.geometries = {
      case: geometry,
      ring: new THREE.TorusGeometry(0.29, 0.011, 6, 28).rotateX(Math.PI / 2).translate(0, 0.035, 0),
    };
    this.materials = {
      case: material,
      glow: new MeshBasicNodeMaterial({
        color: new THREE.Color(0xffb02a).multiplyScalar(RING_PEAK),
        transparent: true,
        opacity: 0.52,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    };
    this.materials.glow.colorNode = materialColor.mul(autoDimmer(RING_PEAK));
    geometry.setAttribute(
      'ammoHistoryValid',
      new THREE.InstancedBufferAttribute(new Float32Array(MAX_PICKUPS), 1).setUsage(
        THREE.DynamicDrawUsage
      )
    );
    material.positionNode = Fn((): AttributeNode<'vec3'> => {
      // Native history remains slot-indexed. Only a newly assigned identity
      // lacks a previous pose; preserve real motion for every surviving slot.
      positionPrevious.assign(
        mix(positionLocal, positionPrevious, attribute('ammoHistoryValid', 'float'))
      );
      return positionLocal;
    })();
  }

  createCase(): THREE.Mesh {
    return new THREE.Mesh(this.geometries.case, this.materials.case);
  }

  // The boot hook borrows these same batches, warming the actual instanced
  // variants without creating a pickup, consuming RNG or allocating a second pool.
  _makeVisual(): THREE.Group {
    if (this._visual) return this._visual;
    const root = new THREE.Group();
    root.name = 'ammo-pickups';
    for (const name of ['case', 'ring'] as const) {
      const ring = name === 'ring';
      const mesh = new THREE.InstancedMesh(
        this.geometries[name],
        this.materials[ring ? 'glow' : name],
        MAX_PICKUPS
      );
      mesh.name = `ammo-pickups-${name}`;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.count = 1;
      mesh.castShadow = !ring;
      mesh.receiveShadow = !ring;
      if (!ring)
        mesh.onAfterRender = (_renderer, _scene, camera): void => {
          // Layer 1 on the world camera is the actual opaque/velocity prepass,
          // not a shadow. An unrendered batch cannot validate fresh slots.
          if (camera !== this.ctx.camera || camera.layers.mask !== 2) return;
          for (const item of this.items) this._renderedIds[item.slot] = item.id;
        };
      root.add(mesh);
      this._batches.push(mesh);
    }
    this._visual = root;
    return root;
  }

  _syncVisuals(): void {
    let count = MAX_PICKUPS;
    while (count > 0 && !this._slots[count - 1]) count--;
    // Empty frames neither upload matrices nor rebuild unchanged empty bounds.
    if (count === 0) {
      for (const mesh of this._batches) mesh.count = 0;
      return;
    }
    for (const item of this.items) item.group.updateMatrix();
    this._hiddenMatrix.setPosition(this.items[0].group.position);
    for (const mesh of this._batches) {
      const geometry = mesh.geometry;
      const valid = geometry.hasAttribute('ammoHistoryValid')
        ? geometry.getAttribute('ammoHistoryValid')
        : null;
      mesh.count = count;
      for (let slot = 0; slot < count; slot++) {
        const item = this._slots[slot];
        mesh.setMatrixAt(slot, item ? item.group.matrix : this._hiddenMatrix);
        if (valid) valid.setX(slot, item && this._renderedIds[slot] === item.id ? 1 : 0);
      }
      if (valid) valid.needsUpdate = true;
      mesh.instanceMatrix.needsUpdate = true;
      // Sparse holes collapse inside the live bounds, never at the world origin.
      mesh.computeBoundingSphere();
    }
  }

  onActorDeath(e: EngineEventMap['actor:death']): AmmoPickup | null {
    const actor = e.actor;
    const actorObject =
      (typeof actor === 'object' || typeof actor === 'function') && actor !== null ? actor : null;
    if (
      !actor ||
      (actorObject &&
        (('friendly' in actorObject && actorObject.friendly) ||
          ('isPlayerCorpse' in actorObject && actorObject.isPlayerCorpse)))
    )
      return null;
    const ammo = this.owner.ammo;
    const low = ammo.total <= ammo.magSize * 1.25;
    if (!low && this.rng.float() >= 0.38) return null;
    const position = actorObject && 'position' in actorObject ? actorObject.position : null;
    return this.spawn(isPosition(position) ? position : e.point);
  }

  spawn(position: Pick<THREE.Vector3, 'x' | 'y' | 'z'>): AmmoPickup {
    if (this.items.length >= MAX_PICKUPS) this._remove(this.items[0]);
    // Creation order owns gameplay priority; stable slots own native history.
    const group = new THREE.Group();
    group.position.set(position.x, position.y + 0.035, position.z);
    group.rotation.y = this.rng.range(0, Math.PI * 2);
    this.ctx.scene.add(this._makeVisual());
    const item = {
      id: this._nextId++,
      slot: this._slots.indexOf(null),
      group,
      baseY: group.position.y,
      expires: this.ctx.time.elapsed + this.lifetime,
      phase: this.rng.range(0, Math.PI * 2),
    };
    this.items.push(item);
    this._slots[item.slot] = item;
    this._syncVisuals();
    return item;
  }

  update(dt: number): void {
    const now = this.ctx.time.elapsed;
    for (let i = this.items.length - 1; i >= 0; i--) {
      const p = this.items[i];
      if (now >= p.expires) {
        this._remove(p);
        continue;
      }
      p.group.rotation.y += dt * 0.28;
      p.group.position.y = p.baseY + Math.sin(now * 1.8 + p.phase) * 0.025;
    }

    this._syncVisuals();

    const player = this.owner.player ?? this.ctx.peek('player');
    if (
      !player ||
      player.dead ||
      this.owner.disabled ||
      !player.controlEnabled ||
      dt <= 0 ||
      this.ctx.time.scale <= 0 ||
      this.ctx.input.frozen ||
      !this.ctx.input.enabled ||
      player.healCtrl.active ||
      this.owner.grenadeEquipped ||
      this.owner.radioEquipped ||
      this.ctx.peek('intel')?.blocksUse()
    ) {
      this._clearInteraction();
      return;
    }

    const pos = player.feetPosition;
    const state = this.owner.state;
    const gain = this.owner.ammoBoxGain;
    if (!state || gain <= 0) {
      this._clearInteraction();
      return;
    }

    let nearest: AmmoPickup | null = null;
    let best = PICKUP_RADIUS * PICKUP_RADIUS;
    for (const p of this.items) {
      const dx = p.group.position.x - pos.x;
      const dy = p.group.position.y - pos.y;
      const dz = p.group.position.z - pos.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < best) {
        best = d2;
        nearest = p;
      }
    }
    if (!nearest) {
      this._clearInteraction();
      return;
    }

    if (this._nearest !== nearest) this._hold = 0;
    this._nearest = nearest;
    if (this.ctx.input.action('use')) this._hold = Math.min(HOLD_TIME, this._hold + dt);
    else this._hold = Math.max(0, this._hold - dt * 2.5);

    const pack = ammoPack(state.def);
    const replacedSpare = gain < state.def.magSize;
    this.ctx.peek('ui')?.setPrompt(
      {
        key: bindingLabel('use'),
        text: 'Resupply ammunition',
        sub: replacedSpare ? 'Replace lowest spare · hold' : `+1 full ${pack} · hold`,
        progress: this._hold / HOLD_TIME,
      },
      'ammo'
    );
    this._prompting = true;

    if (this._hold < HOLD_TIME) return;
    const taken = this.owner.collectAmmoBox();
    const point = nearest.group.position.clone();
    this._remove(nearest);
    this._clearInteraction();
    this.ctx.events.emit('ammo:pickup', {
      amount: taken,
      pack,
      replacedSpare,
      weapon: this.owner.current,
      position: point,
    });
  }

  _clearInteraction(): void {
    this._nearest = null;
    this._hold = 0;
    if (this._prompting) this.ctx.peek('ui')?.clearPrompt('ammo');
    this._prompting = false;
  }

  _remove(item: AmmoPickup): void {
    const i = this.items.indexOf(item);
    if (i < 0) return;
    this.items.splice(i, 1);
    this._slots[item.slot] = null;
    this._syncVisuals();
    if (this._nearest === item) this._clearInteraction();
  }

  clear(): void {
    this._clearInteraction();
    this.items.length = 0;
    this._slots.fill(null);
    this._syncVisuals();
    this._visual?.removeFromParent();
  }

  dispose(): void {
    this.clear();
    for (const mesh of this._batches) mesh.dispose();
    for (const g of Object.values(this.geometries)) g.dispose();
    this.materials.glow.dispose();
    const { case: material } = this.materials;
    const textures = new Set<THREE.Texture>();
    for (const value of Object.values(material)) if (isTexture(value)) textures.add(value);
    disposeMaterials({ materials: new Set([material]), textures });
  }
}
