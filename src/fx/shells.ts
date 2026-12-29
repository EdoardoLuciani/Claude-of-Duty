import * as THREE from 'three';
import { color, mix, positionGeometry, step } from 'three/tsl';
import { MeshStandardNodeMaterial } from 'three/webgpu';

import type { EventWeapon } from '../core/events.ts';
import { samplePackedSurface } from '../core/packed-surface.ts';
import type { RigidBody } from '../physics/rigidbody.ts';
import { buildBrassTextures, P } from './atlas.ts';
import type { FxSystem } from './index.ts';
import { resetSpawn, setSpawnPosition, setSpawnVelocity } from './particles.ts';

/** Bounded casing slots use rigid bodies and one brass InstancedMesh; shotgun hulls add one draw.
 * Bodies are spheres of the case's radius that keep their tumble until the last bounce lays
 * them flat; contacts publish audio/dust. Brass uses a hollow
 * 5.56-profile lathe with independent calibre length/radius scaling.
 */

const CAPACITY = 14;
const LIFETIME = 9.0;
const FADE = 0.7;
/** Rebound speed under which a case stops tumbling and lies on its side, m/s. */
const LAST_BOUNCE = 1.5;
/** Fastest tumble off a bounce, rad/s. */
const MAX_SPIN = 40;
/** Length of the modelled case (5.56x45), in metres — the scale=1 reference. */
const CASE_LEN = 0.045;
/** Base radius of the modelled case — the width reference: a 7.62x51 case is
 * longer AND fatter, so `weapon:shell` publishes both and the slot scales
 * length and width independently (the lathe's proportions carry over closely
 * enough between the NATO calibres). */
const CASE_RIM = 0.00495;

interface CaseScale {
  lengthScale: number;
  radiusScale: number;
}
interface ShellSlot extends CaseScale {
  shotgun: boolean;
  alive: boolean;
  age: number;
  body: RigidBody | null;
  /** Physics interpolates the body's render transform into this proxy. */
  proxy: THREE.Object3D;
  fade: number;
}
type ShellFx = Pick<FxSystem, 'rng' | 'physics' | 'audioPing' | 'emitLit'>;
export interface ShellOptions {
  caseLen?: number;
  caseRadius?: number;
  spin?: number;
  fxClass?: string;
  weapon?: EventWeapon;
}

function setCaseScale<T extends CaseScale>(out: T, caseLen?: number, caseRadius?: number): T {
  out.lengthScale = (caseLen !== undefined && caseLen > 0 ? caseLen : CASE_LEN) / CASE_LEN;
  out.radiusScale = (caseRadius !== undefined && caseRadius > 0 ? caseRadius : CASE_RIM) / CASE_RIM;
  return out;
}

function caseProfile(): THREE.Vector2[] {
  // metres; a 5.56x45 case is 45 mm long, 9.6 mm at the base
  const pts: THREE.Vector2[] = [];
  const add = (r: number, y: number): number => pts.push(new THREE.Vector2(r, y));
  add(0.0, 0.0);
  add(0.0046, 0.0);
  add(0.00475, 0.0012); // extractor rim
  add(0.00455, 0.0035);
  add(0.00452, 0.026);
  add(0.00436, 0.0315);
  add(0.0031, 0.0357); // shoulder
  add(0.00295, 0.0442);
  add(0.00285, 0.045); // mouth
  add(0.00245, 0.0438); // inner lip -> hollow
  add(0.00235, 0.008);
  add(0.0, 0.0075);
  return pts;
}

/** An open, straight-walled 12-gauge hull, modelled to the same reference size as the case. */
function hullProfile(): THREE.Vector2[] {
  return [
    [0, 0],
    [CASE_RIM, 0],
    [CASE_RIM, 0.001],
    [0.0046, 0.0015],
    [0.0046, CASE_LEN],
    [0.0042, CASE_LEN],
    [0.0042, 0.006],
    [0, 0.006],
  ].map(([r, y]): THREE.Vector2 => new THREE.Vector2(r, y));
}

/** Dynamic instances of a turned profile, with the origin at its centre of mass. */
function shellMesh(
  name: string,
  profile: THREE.Vector2[],
  segments: number,
  material: MeshStandardNodeMaterial
): THREE.InstancedMesh<THREE.LatheGeometry> {
  const geometry = new THREE.LatheGeometry(profile, segments).translate(0, -CASE_LEN / 2, 0);
  const mesh = new THREE.InstancedMesh(geometry, material, CAPACITY);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  mesh.count = 0;
  mesh.name = name;
  return mesh;
}

export class ShellSystem {
  fx: ShellFx;
  textures: ReturnType<typeof buildBrassTextures>;
  material: MeshStandardNodeMaterial;
  mesh: THREE.InstancedMesh;
  hullMesh: THREE.InstancedMesh;
  hullMaterial: MeshStandardNodeMaterial;
  slots: ShellSlot[] = [];
  cursor: number = 0;
  _lastCount: number = 0;
  _m: THREE.Matrix4 = new THREE.Matrix4();
  _e: THREE.Euler = new THREE.Euler();
  _spin: THREE.Vector3 = new THREE.Vector3();
  _s: THREE.Vector3 = new THREE.Vector3(1, 1, 1);
  _normal: THREE.Vector3 = new THREE.Vector3();
  _axis: THREE.Vector3 = new THREE.Vector3();
  _flat: THREE.Vector3 = new THREE.Vector3();
  _turn: THREE.Quaternion = new THREE.Quaternion();

  constructor(fx: ShellFx) {
    this.fx = fx;
    const tex = buildBrassTextures(fx.rng.fork(), 128);
    this.textures = tex;
    const mat = new MeshStandardNodeMaterial({
      color: new THREE.Color(0.78, 0.62, 0.31), // brass F0
      roughnessMap: tex.orm,
      normalMap: tex.normal,
      normalScale: new THREE.Vector2(0.7, 0.7),
      envMapIntensity: 1,
    });
    samplePackedSurface(mat);
    mat.name = 'fx-brass';
    this.material = mat;
    this.mesh = shellMesh('fx-shells', caseProfile(), 16, mat);

    this.hullMaterial = new MeshStandardNodeMaterial();
    this.hullMaterial.name = 'fx-shotgun-hull';
    // Red plastic above a brass head a quarter of the length tall.
    const plastic = step(-CASE_LEN / 4, positionGeometry.y);
    this.hullMaterial.colorNode = mix(mat.color, color(0.27, 0.025, 0.019), plastic);
    this.hullMaterial.metalnessNode = plastic.oneMinus();
    this.hullMaterial.roughnessNode = mix(0.35, 0.5, plastic);
    this.hullMesh = shellMesh('fx-shotgun-hulls', hullProfile(), 12, this.hullMaterial);

    for (let i = 0; i < CAPACITY; i++) {
      const proxy = new THREE.Object3D();
      proxy.matrixAutoUpdate = false;
      this.slots.push({
        shotgun: false,
        alive: false,
        age: 0,
        body: null,
        proxy,
        fade: 1,
        lengthScale: 1,
        radiusScale: 1,
      });
    }
  }

  spawn(position: THREE.Vector3, velocity: THREE.Vector3, opts: ShellOptions): ShellSlot {
    const fx = this.fx;
    const rng = fx.rng;
    const index = this.cursor;
    const slot = this.slots[index];
    this.cursor = (this.cursor + 1) % CAPACITY;
    if (slot.alive) this._release(slot);
    // A recycled slot must not retain its old variant before the next update.
    this._m.makeScale(0, 0, 0);
    this.mesh.setMatrixAt(index, this._m);
    this.hullMesh.setMatrixAt(index, this._m);
    this.mesh.instanceMatrix.needsUpdate = true;
    this.hullMesh.instanceMatrix.needsUpdate = true;

    const weaponClass = typeof opts.weapon === 'string' ? opts.weapon : opts.weapon?.class;
    slot.shotgun = (opts.fxClass ?? weaponClass) === 'shotgun';
    slot.alive = true;
    slot.age = 0;
    // The lathe is a 5.56x45 case. `weapons` publishes the real case dimensions
    // on `weapon:shell`, so a 9x19 pistol case comes out at 42% of the length
    // instead of wearing rifle brass, and a 7.62x51 case comes out longer AND
    // fatter.
    setCaseScale(slot, opts.caseLen, opts.caseRadius);
    slot.fade = 1;
    // Real ejection is violent and always tumbling end over end. `weapons` may
    // publish the ejector-imparted spin rate; otherwise roll one.
    const spin = opts.spin !== undefined && opts.spin > 0 ? opts.spin : 0;
    const angularVelocity = this._spin;
    if (spin) {
      angularVelocity.set(rng.signed() * spin, rng.signed() * spin * 0.7, rng.signed() * spin);
    } else {
      angularVelocity.set(rng.range(-38, 38), rng.range(-26, 26), rng.range(-38, 38));
    }
    this._e.set(rng.float() * 6.28, rng.float() * 6.28, rng.float() * 6.28);
    slot.proxy.position.copy(position);
    slot.proxy.quaternion.setFromEuler(this._e);

    slot.body = fx.physics.addRigidBody({
      radius: 0.0047 * slot.radiusScale,
      mass: 0.0115 * slot.lengthScale * slot.radiusScale ** 2, // brass volume
      position,
      quaternion: slot.proxy.quaternion,
      velocity,
      angularVelocity,
      restitution: 0.36,
      friction: 0.42,
      rollingResistance: 0,
      surfaceType: 'metal',
      object3D: slot.proxy,
      onImpact: this._onImpact,
    });
    return slot;
  }

  _release(slot: ShellSlot): void {
    if (slot.body) this.fx.physics.removeRigidBody(slot.body);
    slot.body = null;
    slot.alive = false;
  }

  _onImpact = (
    body: RigidBody,
    px: number,
    py: number,
    pz: number,
    nx: number,
    ny: number,
    nz: number,
    speed: number
  ): void => {
    this._normal.set(nx, ny, nz);
    if (ny > 0.5 && body.linearVelocity.dot(this._normal) < LAST_BOUNCE) this._layFlat(body);
    // Friction spins up a ball this small far faster than a real case tumbles.
    else body.angularVelocity.clampLength(0, MAX_SPIN);
    const fx = this.fx;
    if (speed < 0.7) return;
    const rng = fx.rng;
    const gain = Math.min(1, speed / 3.5);
    fx.audioPing(px, py, pz, gain);
    // a tick of dust and a metallic glint where it struck
    const s = resetSpawn();
    setSpawnPosition(s, px, py + 0.005, pz);
    setSpawnVelocity(s, nx * 0.25, ny * 0.3 + 0.15, nz * 0.25);
    s.tile = P.DUST;
    s.size0 = 0.012;
    s.size1 = 0.07;
    s.sizeCurve = 0.5;
    s.life = 0.3;
    s.drag = 5;
    s.gravity = -0.4;
    s.rot = rng.float() * 6.28;
    s.r0 = 0.55;
    s.g0 = 0.53;
    s.b0 = 0.5;
    s.r1 = 0.5;
    s.g1 = 0.48;
    s.b1 = 0.46;
    s.alpha = 0.3 * gain;
    s.alphaCurve = 1.6;
    s.soft = 0.1;
    s.seed = rng.float();
    fx.emitLit(s);
  };

  /** Turn the case's long axis into the surface it lies on, and stop the tumble. */
  _layFlat(body: RigidBody): void {
    const axis = this._axis.set(0, 1, 0).applyQuaternion(body.quaternion);
    const flat = this._flat.copy(axis).projectOnPlane(this._normal);
    if (flat.lengthSq() > 1e-8)
      body.quaternion.premultiply(this._turn.setFromUnitVectors(axis, flat.normalize()));
    body.angularVelocity.set(0, 0, 0);
  }

  update(dt: number): void {
    let count = 0;
    let brassCount = 0,
      hullCount = 0;
    // Manual index: `.entries()` allocates per iteration on this per-frame path.
    let i = -1;
    for (const slot of this.slots) {
      i++;
      if (!slot.alive) continue;
      slot.age += dt;
      if (slot.age > LIFETIME) {
        this._release(slot);
        continue;
      }
      const fadeAt = LIFETIME - FADE;
      slot.fade = slot.age > fadeAt ? Math.max(0, 1 - (slot.age - fadeAt) / FADE) : 1;
      count = i + 1;
      if (slot.shotgun) hullCount = count;
      else brassCount = count;
    }
    if (count === 0 && this._lastCount === 0) {
      this.mesh.visible = false;
      this.hullMesh.visible = false;
      return;
    }
    this._lastCount = count;
    // Write instance matrices; dead slots collapse to zero scale.
    i = -1;
    for (const slot of this.slots) {
      i++;
      // Overwrite BOTH matrices, including a recycled slot's former variant.
      for (let variant = 0; variant < 2; variant++) {
        const mesh = variant === 0 ? this.mesh : this.hullMesh;
        const fade = slot.alive && slot.shotgun === (mesh === this.hullMesh) ? slot.fade : 0;
        this._s.set(fade * slot.radiusScale, fade * slot.lengthScale, fade * slot.radiusScale);
        this._m.compose(slot.proxy.position, slot.proxy.quaternion, this._s);
        mesh.setMatrixAt(i, this._m);
      }
    }
    this.mesh.count = brassCount;
    this.hullMesh.count = hullCount;
    this.hullMesh.instanceMatrix.needsUpdate = true;
    this.hullMesh.visible = hullCount > 0;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.visible = brassCount > 0;
  }

  dispose(): void {
    for (const s of this.slots) if (s.alive) this._release(s);
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.textures.normal.dispose();
    this.textures.orm.dispose();
    this.mesh.dispose();
    this.hullMesh.geometry.dispose();
    this.hullMaterial.dispose();
    this.hullMesh.dispose();
  }
}
