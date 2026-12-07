import { float, screenCoordinate, uniform, vec2, vec3, vec4 } from 'three/tsl';
import {
  BoxGeometry,
  DataTexture,
  DirectionalLight,
  DoubleSide,
  FloatType,
  Mesh,
  MeshBasicNodeMaterial,
  type Node,
  OrthographicCamera,
  PerspectiveCamera,
  PlaneGeometry,
  RenderPipeline,
  RenderTarget,
  Scene,
} from 'three/webgpu';

import { MaterialSystem } from '../../src/materials/index.ts';
import { createWebGpuRenderer } from '../../src/render/webgpu-device.ts';
import { createVolumetricNodes } from '../../src/sky/volumetrics.ts';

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

/** Recover the phase's zeroth and first moments from a unit beam in a uniform medium. */
export async function measureFog(): Promise<
  { transmittance: number; albedo: number; asymmetry: number }[]
> {
  const count = 1024;
  const renderer = await createWebGpuRenderer(document.createElement('canvas'));
  renderer.setSize(count, 1);
  const target = new RenderTarget(count, 1, { type: FloatType, depthBuffer: false });
  const ambientTex = new DataTexture(new Uint8Array(4), 1, 1);
  ambientTex.needsUpdate = true;
  const camera = new PerspectiveCamera(60, 1, 0.1, 100);
  const cos = screenCoordinate.x.mul(2 / count).sub(1);
  const medium = {
    uFog: vec4(0.01, 0, 0, 100),
    uFogOptics: vec2(0.9, 0.85),
    uKeyDir: vec3(cos.mul(cos).oneMinus().max(0).sqrt(), 0, cos.negate()),
    uKeyIrr: vec3(1, 0, 0),
    ambientTex,
    skCloudShadow: (): Node<'float'> => float(1),
  };
  const report = [];
  try {
    for (const march of [false, true]) {
      const fog = createVolumetricNodes(medium, { march });
      const rgb = fog.createNode({
        color: vec3(0, 1, 0), // green measures extinction; red measures inscatter
        depth: float(50),
        invProj: uniform(camera.projectionMatrixInverse),
        camWorld: uniform(camera.matrixWorld),
        camPos: vec3(0),
        uv: vec2(0.5),
      });
      const pipeline = new RenderPipeline(renderer, vec4(rgb, 1));
      pipeline.outputColorTransform = false;
      try {
        renderer.setRenderTarget(target);
        pipeline.render();
        const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, count, 1);
        const transmittance = pixels[1];
        let mass = 0,
          moment = 0;
        for (let i = 0; i < count; i++) {
          const scattered = pixels[4 * i];
          mass += scattered;
          moment += scattered * ((2 * (i + 0.5)) / count - 1);
        }
        report.push({
          transmittance,
          albedo: (mass * 4 * Math.PI) / (count * (1 - transmittance)),
          asymmetry: moment / mass,
        });
      } finally {
        pipeline.dispose();
      }
    }
    return report;
  } finally {
    ambientTex.dispose();
    target.dispose();
    await renderer.dispose();
  }
}
