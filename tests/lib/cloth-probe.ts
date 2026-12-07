import {
  BoxGeometry,
  DirectionalLight,
  DoubleSide,
  FloatType,
  Mesh,
  MeshBasicNodeMaterial,
  OrthographicCamera,
  PlaneGeometry,
  RenderTarget,
  Scene,
} from 'three/webgpu';

import { MaterialSystem } from '../../src/materials/index.ts';
import { createWebGpuRenderer } from '../../src/render/webgpu-device.ts';

/** A two-sided woven sheet seen from the back, with and without a caster. */
export async function measureCloth(): Promise<{ lit: number; shaded: number; dark: number }> {
  const renderer = await createWebGpuRenderer(document.createElement('canvas'));
  renderer.setSize(64, 64);
  renderer.shadowMap.enabled = true;
  const materials = new MaterialSystem({ renderer });
  const target = new RenderTarget(64, 64, { type: FloatType });
  const sheet = new PlaneGeometry(2, 2);
  const slab = new BoxGeometry(1, 1, 0.1);
  const slabMaterial = new MeshBasicNodeMaterial();
  const light = new DirectionalLight(0xffffff, 1);
  try {
    const engine = window.__ENGINE__!;
    await materials.init(engine.ctx);
    const fabric = materials.get('fabric', { three: { side: DoubleSide, physical: true } });
    const cloth = new Mesh(sheet, fabric);
    cloth.receiveShadow = true;
    const blocker = new Mesh(slab, slabMaterial);
    blocker.position.z = -1;
    blocker.castShadow = true;
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
    camera.position.z = 3;
    light.position.z = -3;
    light.castShadow = true;
    const scene = new Scene();
    scene.add(cloth, light);
    renderer.setRenderTarget(target);
    const luminance = async (): Promise<number> => {
      renderer.render(scene, camera);
      const rgb = await renderer.readRenderTargetPixelsAsync(target, 32, 32, 1, 1);
      return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
    };
    const lit = await luminance();
    scene.add(blocker);
    const shaded = await luminance();
    light.intensity = 0;
    const dark = await luminance();
    return { lit, shaded, dark };
  } finally {
    materials.dispose();
    light.dispose();
    sheet.dispose();
    slab.dispose();
    slabMaterial.dispose();
    target.dispose();
    await renderer.dispose();
  }
}
