import {
  clamp,
  dot,
  exp,
  float,
  Fn,
  If,
  length,
  luminance,
  max,
  mix,
  normalize,
  screenSize,
  screenUV,
  smoothstep,
  texture,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { NoColorSpace, Texture, Vector3, Vector4 } from 'three/webgpu';
import type { Node as TslNode, UniformNode } from 'three/webgpu';

import { loadPngTexture } from '../core/pngtex.ts';
import type { LensImage } from '../render/glare-webgpu.ts';
import type { Health } from './health.ts';

/** Below these the treatment draws nothing. A splash this faint reaches no blood on the map. */
const INVISIBLE = 0.004,
  INVISIBLE_SPLASH = 0.04;

/** Injury seen through the eye: failing colour and focus, and blood on the lens.
 * Works on the exposed linear image, before tone mapping. */
export class LowHealthPass {
  /** Injury, heartbeat and hit flash, each 0..1. */
  private state: UniformNode<'vec3', Vector3> = uniform(new Vector3());
  /** Screen directions (y down) of two recent hits. */
  private splash: UniformNode<'vec4', Vector4> = uniform(new Vector4(0, 0, 0, 0));
  /** -1 mirrors the blood, so that one injury does not look like the last. */
  private mirror: UniformNode<'float', number> = uniform(1);
  /** 1 while there is anything to draw. */
  private visible: UniformNode<'float', number> = uniform(0);
  private blood = texture(new Texture());

  /** Settles once the blood map is in place. */
  loaded: Promise<void> | null = null;

  load(): void {
    this.loaded = loadPngTexture('models/proc/lens-blood.png', NoColorSpace).then((map): void => {
      this.blood.value = map;
    });
    // Whoever awaits `loaded` reports the failure, even if startup stops before that.
    this.loaded.catch((): void => {});
  }

  asColorNode(lens: LensImage): TslNode<'vec4'> {
    return Fn((): TslNode<'vec4'> => {
      const { state, splash, mirror, visible } = this;
      const injury = state.x,
        pulse = state.y,
        flash = state.z;
      const color = vec3(0).toVar();
      // Uniform branch: a healthy player pays for one comparison.
      If(visible.greaterThan(0), (): void => {
        const p = screenUV.sub(0.5).mul(2).toVar();
        const radius = length(p).toVar();
        const towards = p.div(max(radius, 0.001)).toVar();
        const edge = smoothstep(0.35, 1.3, radius).toVar();
        const side = clamp(max(dot(towards, splash.xy), dot(towards, splash.zw)), 0, 1)
          .mul(edge)
          .toVar();

        // ---- blood on the lens ------------------------------------------
        const map = this.blood
          .sample(vec2(screenUV.x.sub(0.5).mul(mirror).add(0.5), screenUV.y))
          .toVar();
        const wet = injury.mul(1.05).add(side.mul(1.1)).toVar();
        const cover = smoothstep(map.a, map.a.add(0.06), wet).toVar();
        const thickness = map.b.mul(cover).toVar();
        const slope = map.rg.sub(0.5).mul(2).mul(cover).mul(vec2(mirror, 1)).toVar();

        // ---- failing focus ----------------------------------------------
        // A beat presses the periphery outwards; the aim point never moves.
        const swell = p.mul(edge).mul(pulse).mul(-0.007);
        const bend = slope.mul(vec2(screenSize.y.div(screenSize.x), 1)).mul(0.035);
        const uv = screenUV.add(swell).add(bend).toVar();
        const strain = injury.mul(0.5).add(pulse.mul(0.5)).add(flash.mul(0.7));
        const fringe = p.mul(edge).mul(strain).mul(0.0035);
        const defocus = clamp(edge.mul(strain).mul(1.5).add(thickness.mul(0.8)), 0, 1);
        color.assign(lens.bent(uv, fringe, defocus));

        // ---- failing colour ---------------------------------------------
        const luma = luminance(color).toVar();
        // Reds outlast the other colours, so fire, blood and markings still read.
        const red = clamp(
          color.r.sub(max(color.g, color.b)).div(max(color.r, 0.001)).mul(1.6),
          0,
          1
        );
        const drained = clamp(injury.mul(0.98), 0, 0.9).mul(red.mul(0.55).oneMinus());
        color.assign(mix(color, vec3(luma).mul(vec3(0.94, 0.98, 1.06)), drained));
        // The periphery closes in with the injury, and further on each beat. Dark places
        // keep most of their light: an enemy there must stay visible.
        const ambient = lens.ambient().toVar();
        const lit = smoothstep(0.01, 0.16, luminance(ambient)).mul(0.65).add(0.35);
        const closing = injury.mul(0.85).add(pulse.mul(0.55));
        const shade = smoothstep(0.3, 1.35, radius).mul(closing).mul(lit).mul(2);
        color.mulAssign(exp(vec3(0.82, 1.12, 1.14).mul(shade).negate()));

        // ---- hit flash --------------------------------------------------
        const sting = flash.mul(edge.mul(0.4).add(side.mul(1.3)).add(0.03));
        color.mulAssign(exp(vec3(0.55, 2, 2).mul(sting).negate()));

        // ---- blood colour -----------------------------------------------
        // Thin films pass red light; pools go nearly black. Both are lit by the scene.
        const depth = thickness.mul(2.6);
        color.mulAssign(exp(vec3(1.25, 5, 5.2).mul(depth).negate()));
        color.addAssign(
          ambient.mul(vec3(0.075, 0.003, 0.003)).mul(float(1).sub(exp(depth.mul(-1.5))))
        );
        const normal = normalize(vec3(slope, 0.55));
        const glint = clamp(dot(normal, normalize(vec3(-0.35, -0.75, 0.6))), 0, 1).pow(60);
        color.addAssign(ambient.mul(glint).mul(cover).mul(length(slope)).mul(0.25));
      }).Else((): void => {
        color.assign(lens.sharp());
      });
      return vec4(color, 1);
    })();
  }

  sync({ effect, pulse, hitFlash, splashes: [a, b] }: Health): void {
    const visible =
      Math.max(effect, hitFlash) > INVISIBLE || Math.max(a.length(), b.length()) > INVISIBLE_SPLASH;
    if (this.visible.value && !visible) this.mirror.value *= -1;
    this.visible.value = Number(visible);
    this.state.value.set(effect, pulse, hitFlash);
    this.splash.value.set(a.x, a.y, b.x, b.y);
  }
}
