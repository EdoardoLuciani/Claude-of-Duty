import {
  negateOnBackSide,
  normalWorldGeometry,
  pmremTexture,
  positionWorld,
  vec4,
} from 'three/tsl';
import { Color, MeshBasicNodeMaterial, RenderTarget } from 'three/webgpu';

import type { Engine } from '../core/engine.ts';
import { SCENE_LUX } from '../sky/atmosphere.ts';

/** Solid world geometry only. Encode incident RGB with one fixed display scale;
 * no material response, direct lights, view model, camera gain or post graph. */
export async function captureIndirect(e: Engine, whiteLux: number): Promise<string> {
  if (!Number.isFinite(whiteLux) || whiteLux <= 0)
    throw Error('indirect capture needs positive white lux');
  const r = e.ctx.get('render'),
    sky = e.ctx.get('sky'),
    field = r.indirect.transfer,
    env = sky.envMap;
  if (!field || !env) throw Error('world lighting unavailable');
  const { renderer } = r,
    { camera, scene } = e,
    n = negateOnBackSide(normalWorldGeometry);
  const mat = new MeshBasicNodeMaterial();
  mat.toneMapped = false;
  const ambient = pmremTexture(env, n, 1).rgb.mul(Math.PI * scene.environmentIntensity);
  mat.outputNode = vec4(
    field
      .sample(positionWorld, n, ambient)
      .rgb.mul(SCENE_LUX / whiteLux)
      .clamp(0, 1)
      .pow(1 / 2.2),
    1
  );
  const { width: w, height: h } = r.screenSize,
    rt = new RenderTarget(w, h),
    old = renderer.getRenderTarget(),
    face = renderer.getActiveCubeFace(),
    mip = renderer.getActiveMipmapLevel(),
    mask = camera.layers.mask,
    bg = scene.background,
    override = scene.overrideMaterial,
    clear = renderer.getClearColor(new Color()),
    alpha = renderer.getClearAlpha();
  try {
    field.update(renderer, sky);
    camera.layers.set(1);
    scene.background = null;
    scene.overrideMaterial = mat;
    renderer.setRenderTarget(rt);
    renderer.setClearColor(0, 1);
    renderer.render(scene, camera);
    const pixels = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, w, h),
      canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;
    const image = ctx.createImageData(w, h),
      stride = pixels.length === w * h * 4 ? w * 4 : Math.ceil((w * 4) / 256) * 256;
    for (let y = 0; y < h; y++)
      image.data.set(pixels.subarray(y * stride, y * stride + 4 * w), 4 * w * y);
    ctx.putImageData(image, 0, 0);
    return canvas.toDataURL('image/png').split(',')[1];
  } finally {
    renderer.setRenderTarget(old, face, mip);
    renderer.setClearColor(clear, alpha);
    scene.overrideMaterial = override;
    scene.background = bg;
    camera.layers.mask = mask;
    rt.dispose();
    mat.dispose();
  }
}
