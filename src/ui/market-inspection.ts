import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import * as THREE from 'three/webgpu';

import { isMesh } from '../core/three-guards.ts';
import { SLOTS, type AttachmentConfig } from '../weapons/attachment-rules.ts';
import { isWeaponId } from '../weapons/defs.ts';
import type { WeaponSystem } from '../weapons/index.ts';
import { hasArt, MARKET_ART, type MarketItemId } from './market-art.ts';
import { el, setStyle, setText } from './util.ts';

/** Shows through the transparent 3D canvas, so models and artwork share it. */
const BACKDROP = '#10151b';

type InspectionModel = Awaited<ReturnType<WeaponSystem['createInspectionModel']>>;

/** Local supply artwork and one lazy 3D studio, independent of sim time. */
export class MarketInspection {
  root: HTMLElement;
  canvas: HTMLCanvasElement;
  title: HTMLElement;
  blurb: HTMLElement;
  status: HTMLElement;
  threeControls: HTMLElement;
  image: HTMLImageElement | null = null;
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(35, 1, 0.01, 100);
  controls: OrbitControls;
  renderer: THREE.Renderer | null = null;
  environment: THREE.RenderTarget | null = null;
  model: InspectionModel | null = null;
  ready: Promise<void> | null = null;
  activeId: MarketItemId | null = null;
  activeConfig: AttachmentConfig | undefined = undefined;
  active = false;
  disposed = false;
  failed = false;
  dirty = true;
  revision = 0;
  distance = 1;
  framing = new THREE.Box3();
  width = 0;
  height = 0;
  abort = new AbortController();

  weapons: WeaponSystem;

  constructor(parent: HTMLElement, weapons: WeaponSystem) {
    this.weapons = weapons;
    this.root = el('section', 'ow-market-inspection', parent);
    this.root.setAttribute('aria-label', 'Item inspection');
    const view = el('div', 'ow-market-inspect-view', this.root);
    setStyle(view, 'background', BACKDROP);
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
      btn.addEventListener('click', action, { signal: this.abort.signal });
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

    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enablePan = false;
    this.controls.enableDamping = false;
    this.controls.zoomToCursor = false;
    this.controls.addEventListener('change', (): void => {
      this.dirty = true;
    });
    this.canvas.addEventListener('keydown', (event): void => this.key(event), {
      signal: this.abort.signal,
    });
    this.canvas.addEventListener('pointerdown', (): void => this.canvas.focus(), {
      signal: this.abort.signal,
    });
    this.scene.add(new THREE.HemisphereLight(0xb9d3ff, 0x3b3025, 2));
    const key = new THREE.DirectionalLight(0xffe5c8, 4);
    key.position.set(2, 3, 4);
    const rim = new THREE.DirectionalLight(0x91b9ff, 3);
    rim.position.set(-3, 1, -2);
    this.scene.add(key, rim);
  }

  private async initRenderer(): Promise<void> {
    // Strict WebGPU, like the game: do not install Three's automatic WebGL fallback.
    const parameters = { canvas: this.canvas, antialias: true };
    const renderer = new THREE.Renderer(new THREE.WebGPUBackend(parameters), parameters);
    renderer.library = new THREE.StandardNodeLibrary();
    try {
      await renderer.init();
      if (this.disposed) {
        await renderer.dispose();
        return;
      }
      renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
      renderer.toneMapping = THREE.AgXToneMapping;
      const onDeviceLost = renderer.onDeviceLost;
      renderer.onDeviceLost = (info): void => {
        if (info.reason === 'destroyed') return;
        onDeviceLost.call(renderer, info);
        this.fail();
      };
      this.renderer = renderer;
      const room = new RoomEnvironment();
      const pmrem = new THREE.PMREMGenerator(renderer);
      try {
        this.environment = pmrem.fromScene(room);
      } finally {
        room.dispose();
        pmrem.dispose();
      }
      this.scene.environment = this.environment.texture;
      this.dirty = true;
    } catch (error) {
      // Three's cleanup awaits init too, so it can reject with the same failure.
      await renderer.dispose().catch((): void => {});
      this.renderer = null;
      throw error;
    }
  }

  private fail(): void {
    this.clearModel();
    this.failed = true;
    this.controls.enabled = false;
    // A late device-loss notification must not replace a working supply illustration.
    if (this.activeId && hasArt(this.activeId)) return;
    ++this.revision;
    this.canvas.hidden = true;
    this.threeControls.hidden = true;
    setText(this.status, '3D preview unavailable. Purchases and resupply still work.');
  }

  // Each await may race dispose(), a newer selection or a failure; re-read state after it.
  /* oxlint-disable typescript/no-unnecessary-condition */
  async select(id: MarketItemId, label: string, config?: AttachmentConfig): Promise<void> {
    if (!this.active || this.disposed) return;
    if (isWeaponId(id)) config ??= this.weapons.getAttachments(id);
    if (
      id === this.activeId &&
      SLOTS.every((slot): boolean => config?.[slot] === this.activeConfig?.[slot])
    )
      return;
    const sameWeapon = id === this.activeId && this.model !== null;
    this.activeId = id;
    this.activeConfig = config;
    const revision = ++this.revision;
    this.clearModel();
    this.clearImage();
    setText(this.title, label);
    this.canvas.hidden = true;
    this.threeControls.hidden = hasArt(id);
    this.controls.enabled = !hasArt(id) && !this.failed;
    if (hasArt(id)) {
      const art = MARKET_ART[id];
      const image = el('img', 'ow-market-inspect-art');
      this.image = image;
      image.alt = art.alt;
      image.width = 960;
      image.height = 640;
      image.hidden = true;
      image.onload = (): void => {
        if (revision !== this.revision || this.disposed) return;
        image.hidden = false;
        setText(this.status, '');
      };
      image.onerror = (): void => {
        if (revision !== this.revision || this.disposed) return;
        image.hidden = true;
        setText(this.status, 'Artwork unavailable. Purchases and resupply still work.');
      };
      setText(this.status, 'Loading illustration…');
      this.canvas.after(image);
      image.src = art.src;
      return;
    }
    if (this.failed) {
      this.fail();
      return;
    }
    setText(this.status, 'Loading preview…');
    try {
      this.ready ??= this.initRenderer();
      await this.ready;
    } catch (error) {
      if (!this.disposed && !this.failed) {
        console.warn('[market] inspection renderer initialization failed', error);
        this.fail();
      }
      return;
    }
    if (this.disposed || revision !== this.revision || this.failed) return;
    try {
      // Resolved to the stored build above for every weapon.
      const model = isWeaponId(id)
        ? await this.weapons.createInspectionModel(id, config!)
        : this.weapons.createSupplyInspection(id);
      if (this.disposed || revision !== this.revision || !this.active) {
        model.dispose();
        return;
      }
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
      this.scene.add(model.scene);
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
      this.update();
      if (!this.failed) setText(this.status, '');
    } catch (error) {
      if (this.disposed || revision !== this.revision) return;
      console.warn(`[market] inspection unavailable for ${id}`, error);
      this.clearModel();
      this.controls.enabled = false;
      this.canvas.hidden = true;
      this.threeControls.hidden = true;
      setText(this.status, 'Preview unavailable. Select another item to inspect.');
    }
  }
  /* oxlint-enable typescript/no-unnecessary-condition */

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
    if (
      !this.active ||
      !this.activeId ||
      hasArt(this.activeId) ||
      !this.renderer ||
      !this.model ||
      this.disposed ||
      this.failed
    )
      return;
    const width = Math.max(1, Math.round(this.canvas.clientWidth));
    const height = Math.max(1, Math.round(this.canvas.clientHeight));
    if (width !== this.width || height !== this.height) {
      this.width = width;
      this.height = height;
      this.renderer.setSize(width, height, false);
      this.camera.aspect = width / height;
      this.camera.updateProjectionMatrix();
      this.dirty = true;
    }
    if (!this.dirty) return;
    this.dirty = false;
    try {
      this.renderer.render(this.scene, this.camera);
    } catch (error) {
      console.warn('[market] inspection render failed', error);
      this.fail();
    }
  }

  hide(): void {
    this.active = false;
    this.controls.enabled = false;
    this.activeId = null;
    this.activeConfig = undefined;
    ++this.revision;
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
    this.disposed = true;
    this.abort.abort();
    this.controls.dispose();
    this.environment?.dispose();
    if (this.renderer) {
      this.renderer.onDeviceLost = (): void => {};
      void this.renderer.dispose();
    }
    this.root.remove();
  }
}
