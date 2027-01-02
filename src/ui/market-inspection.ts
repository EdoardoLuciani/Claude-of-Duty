import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

import { hasOwn } from '../core/guards.ts';
import { isMesh } from '../core/three-guards.ts';
import type { MarketItemId } from '../market/index.ts';
import type { RenderSystem } from '../render/index.ts';
import { type AttachmentConfig, SLOTS } from '../weapons/attachment-rules.ts';
import { isWeaponId } from '../weapons/defs.ts';
import type { WeaponSystem } from '../weapons/index.ts';
import { MARKET_ART } from './market-art.ts';
import { el, setText } from './util.ts';

type InspectionModel = ReturnType<WeaponSystem['createInspectionModel']>;

/** Supply artwork, and a 3D view that the game's renderer draws when it changes. */
export class MarketInspection {
  root: HTMLElement;
  canvas: HTMLCanvasElement;
  title: HTMLElement;
  blurb: HTMLElement;
  status: HTMLElement;
  threeControls: HTMLElement;
  image: HTMLImageElement | null = null;
  camera = new THREE.PerspectiveCamera(35, 1, 0.01, 100);
  controls: OrbitControls;
  context: GPUCanvasContext | null = null;
  model: InspectionModel | null = null;
  activeId: MarketItemId | null = null;
  activeConfig: AttachmentConfig | undefined = undefined;
  active = false;
  dirty = true;
  distance = 1;
  framing = new THREE.Box3();

  constructor(
    parent: HTMLElement,
    readonly weapons: WeaponSystem,
    readonly render: RenderSystem
  ) {
    this.root = el('section', 'ow-market-inspection', parent);
    this.root.setAttribute('aria-label', 'Item inspection');
    const view = el('div', 'ow-market-inspect-view', this.root);
    // Titles, status and 3D controls overlay the view so the item gets the whole space.
    const head = el('div', 'ow-market-inspect-head', view);
    this.title = el('h2', 'ow-market-inspect-title', head);
    this.blurb = el('p', null, head);
    this.canvas = el('canvas', 'ow-market-inspect-canvas', view);
    this.canvas.hidden = true;
    this.canvas.tabIndex = 0;
    this.canvas.setAttribute(
      'aria-label',
      '3D item view. Arrow keys rotate, plus and minus zoom, Home resets.'
    );
    this.status = el('p', null, head);
    this.status.setAttribute('role', 'status');
    this.threeControls = el('div', 'ow-market-inspect-3d', view);
    this.threeControls.hidden = true;
    const toolbar = el('div', 'ow-market-inspect-tools', this.threeControls);
    const button = (label: string, action: () => void): HTMLButtonElement => {
      const btn = el('button', null, toolbar, label);
      btn.type = 'button';
      btn.onclick = action;
      return btn;
    };
    button('Zoom in', (): void => this.zoom(0.8));
    button('Zoom out', (): void => this.zoom(1.25));
    button('Reset view', (): void => this.reset());
    el(
      'p',
      'ow-market-inspect-help',
      this.threeControls,
      'Drag / arrows rotate · Scroll / + / − zoom · Home resets'
    );

    this.camera.coordinateSystem = THREE.WebGPUCoordinateSystem;
    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enablePan = false;
    this.controls.enableDamping = false;
    this.controls.zoomToCursor = false;
    this.controls.addEventListener('change', (): void => {
      this.dirty = true;
    });
    this.canvas.addEventListener('keydown', (event): void => this.key(event));
    this.canvas.addEventListener('pointerdown', (): void => this.canvas.focus());
  }

  select(id: MarketItemId, label: string, config?: AttachmentConfig): void {
    if (!this.active) return;
    if (isWeaponId(id)) config ??= this.weapons.getAttachments(id);
    if (
      id === this.activeId &&
      SLOTS.every((slot): boolean => config?.[slot] === this.activeConfig?.[slot])
    )
      return;
    const sameWeapon = id === this.activeId && this.model !== null;
    this.activeId = id;
    this.activeConfig = config;
    this.clearModel();
    this.clearImage();
    setText(this.title, label);
    this.canvas.hidden = true;
    const illustrated = hasOwn(MARKET_ART, id);
    this.threeControls.hidden = illustrated;
    this.controls.enabled = !illustrated;
    if (illustrated) {
      const art = MARKET_ART[id];
      const image = el('img', 'ow-market-inspect-art');
      this.image = image;
      image.alt = art.alt;
      image.width = 960;
      image.height = 640;
      image.hidden = true;
      image.onload = (): void => {
        image.hidden = false;
        setText(this.status, '');
      };
      image.onerror = (): void => {
        image.hidden = true;
        setText(this.status, 'Artwork unavailable. Purchases and resupply still work.');
      };
      setText(this.status, 'Loading illustration…');
      this.canvas.after(image);
      image.src = art.src;
      return;
    }
    try {
      // Resolved to the stored build above for every weapon.
      const model = isWeaponId(id)
        ? this.weapons.createInspectionModel(id, config!)
        : this.weapons.createSupplyInspection(id);
      this.model = model;
      // Bound visible meshes only: authored spare magazines/cases must not spoil framing.
      const bounds = new THREE.Box3();
      const box = new THREE.Box3();
      model.scene.updateMatrixWorld(true);
      model.scene.traverseVisible((node): void => {
        if (!isMesh(node)) return;
        const mesh = node;
        mesh.geometry.computeBoundingBox();
        if (mesh.geometry.boundingBox)
          bounds.union(box.copy(mesh.geometry.boundingBox).applyMatrix4(mesh.matrixWorld));
      });
      const center = bounds.getCenter(new THREE.Vector3());
      model.scene.position.sub(center);
      const radius = Math.max(bounds.getSize(new THREE.Vector3()).length() / 2, 0.05);
      this.framing.copy(bounds).translate(center.negate());
      this.controls.minDistance = radius * 0.65;
      this.camera.near = radius * 0.01;
      this.canvas.hidden = false;
      if (!sameWeapon) this.reset();
      else {
        this.camera.updateProjectionMatrix();
        this.controls.update();
        this.dirty = true;
      }
      setText(this.status, '');
    } catch (error) {
      console.warn(`[market] inspection unavailable for ${id}`, error);
      this.clearModel();
      this.controls.enabled = false;
      this.canvas.hidden = true;
      this.threeControls.hidden = true;
      setText(this.status, 'Preview unavailable. Select another item to inspect.');
    }
  }

  reset(): void {
    this.controls.target.set(0, 0, 0);
    // Authored weapons point down -Z: start nearly broadside, slightly above. Supplies are
    // compact, so they get a three-quarter view and more room.
    const supply = this.activeId !== null && !isWeaponId(this.activeId);
    this.camera.position.set(1, supply ? 0.55 : 0.3, supply ? 0.8 : 0.35).normalize();
    this.camera.lookAt(0, 0, 0);
    this.camera.aspect =
      Math.max(1, this.canvas.clientWidth) / Math.max(1, this.canvas.clientHeight);
    if (!this.framing.isEmpty()) {
      const rotation = new THREE.Matrix4().makeRotationFromQuaternion(
        this.camera.quaternion.clone().invert()
      );
      const box = this.framing.clone().applyMatrix4(rotation);
      const tan = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
      this.distance =
        (Math.max(box.max.x / (tan * this.camera.aspect), box.max.y / tan) + box.max.z) *
        (supply ? 1.75 : 1.3);
      this.controls.maxDistance = this.distance * 2.5;
      this.camera.far = this.distance * 10;
    }
    this.camera.position.multiplyScalar(this.distance);
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.dirty = true;
  }

  zoom(factor: number): void {
    const offset = this.camera.position.clone().sub(this.controls.target);
    offset.setLength(
      THREE.MathUtils.clamp(
        offset.length() * factor,
        this.controls.minDistance,
        this.controls.maxDistance
      )
    );
    this.camera.position.copy(this.controls.target).add(offset);
    this.controls.update();
  }

  private key(event: KeyboardEvent): void {
    if (!this.controls.enabled) return;
    const x = Number(event.key === 'ArrowRight') - Number(event.key === 'ArrowLeft');
    const y = Number(event.key === 'ArrowUp') - Number(event.key === 'ArrowDown');
    if (x || y) {
      const offset = this.camera.position.clone().sub(this.controls.target);
      const spherical = new THREE.Spherical().setFromVector3(offset);
      spherical.theta += x * 0.12;
      spherical.phi -= y * 0.12;
      spherical.makeSafe();
      this.camera.position.copy(this.controls.target).add(offset.setFromSpherical(spherical));
      this.controls.update();
    } else if (event.key === '+' || event.key === '=') this.zoom(0.8);
    else if (event.key === '-' || event.key === '_') this.zoom(1.25);
    else if (event.key === 'Home') this.reset();
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  update(): void {
    const { canvas, model, camera } = this;
    const { scene } = this.render;
    if (!model || !scene) return;
    // Twice the size it is shown at, as the picture has no other anti-aliasing.
    const width = Math.max(1, Math.round(canvas.clientWidth * 2));
    const height = Math.max(1, Math.round(canvas.clientHeight * 2));
    if (width !== canvas.width || height !== canvas.height) {
      canvas.width = width;
      canvas.height = height;
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      this.dirty = true;
    }
    if (!this.dirty) return;
    this.dirty = false;
    this.context ??= this.render.open(canvas, 'premultiplied');
    scene.preview(this.context, model.scene, camera);
  }

  hide(): void {
    this.active = false;
    this.controls.enabled = false;
    this.activeId = null;
    this.activeConfig = undefined;
    this.clearModel();
    this.clearImage();
    this.canvas.hidden = true;
    this.threeControls.hidden = true;
    setText(this.status, '');
  }

  private clearImage(): void {
    if (!this.image) return;
    this.image.onload = null;
    this.image.onerror = null;
    this.image.removeAttribute('src');
    this.image.remove();
    this.image = null;
  }

  private clearModel(): void {
    this.model?.dispose();
    this.model = null;
    this.dirty = true;
  }

  dispose(): void {
    this.hide();
    this.controls.dispose();
  }
}
